# `genclass.asgi.Middleware(app)`: a server span per HTTP request for any ASGI 3 app (FastAPI, Starlette, Django's
# ASGI handler, Quart...).
#
# Invariants:
# - Scopes other than "http" (lifespan, websocket) go to the app untouched, and so does everything with no active
#   client, and what a second middleware on the same request sees (a mounted app with a middleware of its own).
# - A request's time ends when its response has been sent in full. What the app does after that before it returns
#   (Starlette runs BackgroundTasks there) is not part of it, but an exception it raises is still reported.
# - The app gets the server's scope and receive, and a send that passes every message on in order. The only change is
#   one header added to `http.response.start` (`Server-Timing: traceparent;desc="..."`) when server_timing is on and
#   the app did not set a traceparent metric itself; the message is copied, never changed in place.
# - What the app raises is reported and raised again unchanged; a cancelled request (the client went away) is not
#   reported as an error.
# - The route template is FastAPI's `scope["route"].path`, else the path of the one Starlette route whose endpoint
#   answered, read after the app has routed the request.

from __future__ import annotations

from typing import Any, Callable, Dict, Optional

from . import _state
from ._checks import duplicate_key
from ._server import Request, answered, begin, finish, inside, respond, server_timing

__all__ = ["Middleware"]

_WANTED = (b"traceparent", b"content-length", b"transfer-encoding", b"idempotency-key", b"x-forwarded-for", b"cookie", b"authorization")


def _headers(scope: Any) -> Dict[bytes, str]:
    out: Dict[bytes, str] = {}
    try:
        for i, pair in enumerate(scope.get("headers") or ()):
            if i >= 300:
                break
            name = bytes(pair[0]).lower()
            if name in _WANTED and name not in out:
                out[name] = bytes(pair[1]).decode("latin-1")
    except Exception:
        pass
    return out


def _route_path(scope: Any) -> Optional[str]:
    route = scope.get("route")
    path = getattr(route, "path", None) if route is not None else None
    if isinstance(path, str) and path:
        return path
    router = scope.get("router")
    endpoint = scope.get("endpoint")
    if router is None or endpoint is None:
        return None
    found: Optional[str] = None
    routes = getattr(router, "routes", None) or []
    for i, r in enumerate(routes):
        if i >= 1000:
            return None
        if getattr(r, "endpoint", None) is endpoint:
            p = getattr(r, "path", None)
            if found is not None:
                # two routes share this endpoint: which one answered is not known
                return None
            found = p if isinstance(p, str) and p else None
    return found


def _asgi_route(scope: Any, root_path: str) -> Optional[str]:
    """The framework's route template, with the prefix of a mounted sub-app put in front."""
    path = _route_path(scope)
    if not path:
        return None
    prefix = scope.get("root_path") or ""
    if isinstance(prefix, str) and prefix.startswith(root_path):
        mount = prefix[len(root_path) :].rstrip("/")
        if mount and not path.startswith(mount + "/") and path != mount:
            path = mount + (path if path.startswith("/") else "/" + path)
    return path


def _begin(client: Any, scope: Any) -> Optional[Request]:
    headers = _headers(scope)
    method = str(scope.get("method") or "GET")
    path = scope.get("path")
    path = path if isinstance(path, str) and path else "/"
    root_path = scope.get("root_path") or ""
    root_path = root_path if isinstance(root_path, str) else ""
    # the path with what the app is mounted under, which some frameworks leave in it and others take off
    whole = path if path.startswith(root_path) else root_path.rstrip("/") + path
    if inside(client, method, whole):
        return None
    key = None
    if client.checks is not None:
        query = scope.get("query_string") or b""
        address = scope.get("client")
        key = duplicate_key(
            method,
            path,
            query.decode("latin-1") if isinstance(query, bytes) else str(query),
            headers.get(b"content-length"),
            headers.get(b"transfer-encoding"),
            headers.get(b"idempotency-key"),
            address[0] if isinstance(address, (list, tuple)) and address else None,
            headers.get(b"x-forwarded-for"),
            headers.get(b"cookie"),
            headers.get(b"authorization"),
        )
    req = begin(client, method, path, headers.get(b"traceparent"), lambda: _asgi_route(scope, root_path), key)
    req.whole_path = whole
    return req


def _with_timing(req: Request, message: Any) -> Any:
    if not req.client.server_timing:
        return message
    # the copy is what is sent from here on: the app's headers may be an iterator that can be read once
    headers = list(message.get("headers") or [])
    copy = dict(message)
    copy["headers"] = headers
    if not any(bytes(pair[0]).lower() == b"server-timing" and b"traceparent" in bytes(pair[1]).lower() for pair in headers):
        headers.append((b"server-timing", server_timing(req).encode("latin-1")))
    return copy


class Middleware:
    """Wraps an ASGI 3 app: `app = genclass.asgi.Middleware(app)`, or `app.add_middleware(genclass.asgi.Middleware)`."""

    def __init__(self, app: Callable[..., Any], client: Any = None) -> None:
        self.app = app
        self._client = client

    def _active(self) -> Any:
        client = self._client
        if client is not None:
            return client if getattr(client, "active", False) else None
        return _state.active()

    async def __call__(self, scope: Any, receive: Callable[..., Any], send: Callable[..., Any]) -> Any:
        client = None
        try:
            if isinstance(scope, dict) and scope.get("type") == "http":
                client = self._active()
        except Exception:
            client = None
        req: Optional[Request] = None
        if client is not None:
            try:
                req = _begin(client, scope)
            except Exception:
                req = None
        if req is None:
            return await self.app(scope, receive, send)
        the_req = req

        async def send_on(message: Any) -> Any:
            out = message
            try:
                if isinstance(message, dict) and message.get("type") == "http.response.start" and not the_req.responded:
                    respond(the_req, message.get("status"))
                    out = _with_timing(the_req, message)
            except Exception:
                out = message
            result = await send(out)
            try:
                kind = message.get("type") if isinstance(message, dict) else None
                if (kind == "http.response.body" and not message.get("more_body")) or kind == "http.response.pathsend":
                    answered(the_req)
            except Exception:
                pass
            return result

        try:
            span_token = _state.SPAN.set(req.span)
            req_token = _state.REQUEST.set(req)
        except Exception:
            span_token = req_token = None
        try:
            result = await self.app(scope, receive, send_on)
        except BaseException as exc:
            try:
                finish(req, exc)
            except Exception:
                pass
            raise
        else:
            try:
                finish(req, None)
            except Exception:
                pass
            return result
        finally:
            for var, token in ((_state.REQUEST, req_token), (_state.SPAN, span_token)):
                if token is not None:
                    try:
                        var.reset(token)
                    except Exception:
                        pass
