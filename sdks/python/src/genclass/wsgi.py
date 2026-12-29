# `genclass.wsgi.Middleware(app)`: a server span per request for any WSGI app (Flask, Django, Bottle, Falcon...).
#
# Invariants:
# - The app is called with the server's environ and a start_response that passes the app's own arguments on; its
#   result is returned as it is when it is a list, a tuple or the server's file wrapper, else wrapped only to know
#   when the body ends. What the app raises (when called, while its body is read, or in close) is reported and
#   raised again unchanged.
# - The server's file wrapper: one that is a class (gunicorn, wsgiref, Waitress) is told by isinstance and left alone.
#   One that is a function (uWSGI's returns the file itself, and uWSGI uses sendfile only when the app returns that
#   very object) is, for the app's call only, a per-request stand-in in the same environ dict: it calls the server's
#   function with the app's own arguments and remembers what it returned, and a result that is one of those is
#   returned as it is. The same dict, not a copy, so what the app or an inner middleware writes to the environ is
#   seen by the server and the outer middlewares as before. Once the app returns, the server's function is put back
#   (unless the app set a wrapper of its own), so a server that reads the environ again finds what it put there.
# - The only change to a response is one added header, `Server-Timing: traceparent;desc="..."`, when server_timing is
#   on and the app did not set a traceparent metric itself.
# - With no active client the app is called directly, with nothing added; so it is by a second middleware on the same
#   request (an app wrapped twice, or mounted under a wrapped one).
# - The span and the request are set in the context while the app runs and while its body is read, and reset after.
# - Flask's route template is read from the request Werkzeug keeps in the environ, without importing Flask.
# - Flask catches a view's exception and answers 500 itself, so the exception never reaches this middleware. When the
#   app has imported Flask, the middleware listens to Flask's got_request_exception signal (once per process) and the
#   exception is reported with the request when it ends with a status of 500 or more.

from __future__ import annotations

import sys
from typing import Any, Callable, Iterable, Iterator, List, Optional, Tuple

from . import _state
from ._checks import duplicate_key
from ._server import Request, begin, finish, inside, note_caught, respond, server_timing

__all__ = ["Middleware"]

_flask_listening = False

#: Objects a function-style file wrapper returned that one request remembers.
FILES_MAX = 8


class _FileWrapper:
    """
    The server's `wsgi.file_wrapper` when it is a function (uWSGI), for one request: calls it with the app's own
    arguments, returns what it returned, and remembers that object so the app's result can be recognised by identity.
    """

    __slots__ = ("wrapper", "returned")

    def __init__(self, wrapper: Callable[..., Any]) -> None:
        self.wrapper = wrapper
        self.returned: List[Any] = []

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        out = self.wrapper(*args, **kwargs)
        try:
            if len(self.returned) < FILES_MAX:
                self.returned.append(out)
        except Exception:
            pass
        return out

    def gave(self, result: Any) -> bool:
        """Whether `result` is an object the server's wrapper returned in this request."""
        return any(result is r for r in self.returned)


def _stand_in(environ: Any) -> Tuple[Optional[_FileWrapper], Any]:
    """Puts a per-request stand-in for a function-style wsgi.file_wrapper in the environ: (the stand-in, the server's)."""
    try:
        if isinstance(environ, dict):
            server = environ.get("wsgi.file_wrapper")
            if server is not None and callable(server) and not isinstance(server, type):
                shim = _FileWrapper(server)
                environ["wsgi.file_wrapper"] = shim
                return shim, server
    except Exception:
        pass
    return None, None


def _put_back(environ: Any, shim: Optional[_FileWrapper], server: Any) -> None:
    """The server's own wrapper back in the environ, unless the app replaced the stand-in with a wrapper of its own."""
    if shim is None:
        return
    try:
        if environ.get("wsgi.file_wrapper") is shim:
            environ["wsgi.file_wrapper"] = server
    except Exception:
        pass


def _on_flask_exception(sender: Any, exception: Any = None, **extra: Any) -> None:
    """Flask's got_request_exception: the app caught a view's exception and answers 500 for it."""
    note_caught(exception)


def _listen_to_flask() -> None:
    """Connects to Flask's got_request_exception once, if the app has imported Flask (Flask is never imported here)."""
    global _flask_listening
    if _flask_listening:
        return
    flask = sys.modules.get("flask")
    if flask is None:
        return
    _flask_listening = True
    try:
        signal = getattr(flask, "got_request_exception", None)
        if signal is not None:
            signal.connect(_on_flask_exception, weak=False)
    except Exception:
        pass


def _flask_route(environ: Any) -> Optional[str]:
    """The matched Flask rule (/users/<int:id>) from the request object Werkzeug stores in the environ."""
    req = environ.get("werkzeug.request") if isinstance(environ, dict) else None
    if req is None:
        return None
    rule = getattr(req, "url_rule", None)
    value = getattr(rule, "rule", None) if rule is not None else None
    if not isinstance(value, str) or not value:
        return None
    prefix = environ.get("SCRIPT_NAME") or ""
    return (prefix.rstrip("/") + value) if isinstance(prefix, str) and prefix else value


def _begin(client: Any, environ: Any) -> Optional[Request]:
    get = environ.get
    method = str(get("REQUEST_METHOD") or "GET")
    path = str(get("SCRIPT_NAME") or "") + str(get("PATH_INFO") or "")
    if inside(client, method, path or "/"):
        return None
    key = None
    if client.checks is not None:
        key = duplicate_key(
            method,
            path,
            str(get("QUERY_STRING") or ""),
            get("CONTENT_LENGTH"),
            get("HTTP_TRANSFER_ENCODING"),
            get("HTTP_IDEMPOTENCY_KEY"),
            get("REMOTE_ADDR"),
            get("HTTP_X_FORWARDED_FOR"),
            get("HTTP_COOKIE"),
            get("HTTP_AUTHORIZATION"),
        )
    return begin(client, method, path or "/", get("HTTP_TRACEPARENT"), lambda: _flask_route(environ), key)


def _headers_with_timing(req: Request, headers: Any) -> Any:
    """The app's headers with the Server-Timing metric added (a new list; the app's own is not changed)."""
    try:
        if not req.client.server_timing:
            return headers
        listed = list(headers)
        for name, value in listed:
            if str(name).lower() == "server-timing" and "traceparent" in str(value).lower():
                return headers
        listed.append(("Server-Timing", server_timing(req)))
        return listed
    except Exception:
        return headers


class _Body:
    """The app's body iterable, passed through, with the request's context set while it is read."""

    def __init__(self, result: Iterable[bytes], req: Request) -> None:
        self._result = result
        self._req = req
        self._it: Optional[Iterator[bytes]] = None

    def __iter__(self) -> "_Body":
        return self

    def __next__(self) -> bytes:
        req = self._req
        tokens = _enter(req)
        try:
            if self._it is None:
                self._it = iter(self._result)
            return next(self._it)
        except StopIteration:
            _finish(req, None)
            raise
        except BaseException as exc:
            _finish(req, exc)
            raise
        finally:
            _leave(tokens)

    def close(self) -> None:
        req = self._req
        tokens = _enter(req)
        try:
            close = getattr(self._result, "close", None)
            if close is not None:
                close()
        except BaseException as exc:
            _finish(req, exc)
            raise
        finally:
            _finish(req, None)
            _leave(tokens)


def _enter(req: Request) -> Tuple[Any, Any]:
    try:
        return (_state.SPAN.set(req.span), _state.REQUEST.set(req))
    except Exception:
        return (None, None)


def _leave(tokens: Tuple[Any, Any]) -> None:
    span_token, req_token = tokens
    for var, token in ((_state.REQUEST, req_token), (_state.SPAN, span_token)):
        if token is None:
            continue
        try:
            var.reset(token)
        except Exception:
            pass


def _finish(req: Request, exc: Optional[BaseException]) -> None:
    try:
        finish(req, exc)
    except Exception:
        pass


class Middleware:
    """
    Wraps a WSGI app: `app.wsgi_app = genclass.wsgi.Middleware(app.wsgi_app)` (Flask) or
    `application = genclass.wsgi.Middleware(get_wsgi_application())` (Django).
    """

    def __init__(self, app: Callable[..., Any], client: Any = None) -> None:
        self.app = app
        self._client = client

    def _active(self) -> Any:
        client = self._client
        if client is not None:
            return client if getattr(client, "active", False) else None
        return _state.active()

    def __call__(self, environ: Any, start_response: Callable[..., Any]) -> Any:
        client = self._active()
        req: Optional[Request] = None
        if client is not None:
            try:
                _listen_to_flask()
                req = _begin(client, environ)
            except Exception:
                req = None
        if req is None:
            return self.app(environ, start_response)
        the_req = req

        def start(status: Any, headers: Any, *rest: Any, **named: Any) -> Any:
            try:
                respond(the_req, status)
                headers = _headers_with_timing(the_req, headers)
            except Exception:
                pass
            return start_response(status, headers, *rest, **named)

        shim, server_wrapper = _stand_in(environ)
        tokens = _enter(req)
        try:
            try:
                result = self.app(environ, start)
            except BaseException as exc:
                _finish(req, exc)
                raise
            finally:
                _put_back(environ, shim, server_wrapper)
            try:
                wrapper = environ.get("wsgi.file_wrapper") if isinstance(environ, dict) else None
                plain = (
                    isinstance(result, (list, tuple))
                    or (isinstance(wrapper, type) and isinstance(result, wrapper))
                    or (shim is not None and shim.gave(result))
                )
            except Exception:
                plain = False
            if plain:
                # the body is ready (or the server sends a file): the app's work is done
                _finish(req, None)
                return result
            return _Body(result, req)
        finally:
            _leave(tokens)
