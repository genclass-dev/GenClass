# Client spans for the app's outgoing HTTP requests: `genclass.instrument_http()` patches http.client.HTTPConnection,
# which urllib.request, urllib3 and so requests send through.
#
# It patches putrequest (the span starts), putheader (notes a traceparent the app set itself), endheaders (adds
# `traceparent` when the host is allowed) and getresponse (the span ends with the status). http.client's own
# `request` goes through these four; urllib3 2 calls them directly.
#
# Invariants:
# - The original method is always called, with the app's own arguments, and its result or exception is passed on
#   unchanged. The SDK's work around it runs in try blocks.
# - A span is made only inside a trace (a span is open in the context): requests outside a request or `genclass.span`
#   are not traced. The SDK's own requests to the collector are never traced.
# - `traceparent` is added only for hosts that `propagate_to` allows (private names by default), never when the app
#   already set one, and never by changing a dict the app passed. The host is the one the request is for: through a
#   proxy, the tunnel's host (CONNECT) or the host of the absolute address the proxy is asked for, never the proxy's.
# - uninstall() puts the originals back when the class still holds our wrappers; a wrapper someone else wrapped stays
#   and only passes calls on while no client is active.

from __future__ import annotations

import http.client
import re
import threading
from typing import Any, Callable, Dict, Optional

from . import _state
from ._hosts import host_name
from ._trace import Span, current_span
from ._transport import in_sender_thread
from ._util import clean_route

_NAMES = ("putrequest", "putheader", "endheaders", "getresponse")
_SPAN_ATTR = "_genclass_span"
_SET_ATTR = "_genclass_traceparent_set"
_HOST_ATTR = "_genclass_host"
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]{0,30}$")

# re-entrant: a signal handler that closes the client (uninstall) may run while its thread is in install
_lock = threading.RLock()
_originals: Dict[str, Callable[..., Any]] = {}
_wrappers: Dict[str, Callable[..., Any]] = {}
_inside = threading.local()


def _client() -> Any:
    if in_sender_thread():
        return None
    client = _state.active()
    if client is None or not getattr(client, "http_on", False):
        return None
    return client


def _end(conn: Any, status: Optional[int] = None, exc: Optional[BaseException] = None) -> None:
    try:
        span = conn.__dict__.pop(_SPAN_ATTR, None)
        if not isinstance(span, Span):
            return
        if status is not None:
            span.set_attrs(status=status)
            if status >= 500:
                span.set_status("error")
        if exc is not None:
            span.fail(exc)
        span.end()
    except Exception:
        pass


def target_host(conn: Any, url: Any) -> str:
    """
    The host a request is for: the tunnel's host when the connection goes through a proxy with CONNECT, the host of
    an absolute address (what a plain HTTP proxy is asked for), else the host the connection was made to.
    """
    tunnel = getattr(conn, "_tunnel_host", None)
    if isinstance(tunnel, str) and tunnel:
        return host_name(tunnel)
    if isinstance(url, str):
        scheme = url.find("://", 0, 40)
        if scheme > 0 and _SCHEME.match(url[:scheme]):
            authority = url[scheme + 3 : scheme + 3 + 300]
            for mark in "/?#":
                i = authority.find(mark)
                if i >= 0:
                    authority = authority[:i]
            return host_name(authority.rsplit("@", 1)[-1])
    return host_name(getattr(conn, "host", "") or "")


def _start(conn: Any, method: Any, url: Any) -> None:
    try:
        _end(conn)
        conn.__dict__.pop(_SET_ATTR, None)
        conn.__dict__.pop(_HOST_ATTR, None)
        client = _client()
        if client is None:
            return
        parent = current_span()
        if parent is None:
            return
        verb = str(method or "GET").upper()[:16]
        path = clean_route(url)
        host = target_host(conn, url)
        conn.__dict__[_HOST_ATTR] = host
        attrs: Dict[str, Any] = {"method": verb, "route": path}
        if host:
            attrs["host"] = host
        span = client.tracer.start(verb + " " + path, "client", "http", attrs, parent=parent)
        conn.__dict__[_SPAN_ATTR] = span
    except Exception:
        pass


def _make(name: str, original: Callable[..., Any]) -> Callable[..., Any]:
    """Our wrapper of one method. A call made from inside our own wrapper of the same name (a second copy of the
    patch under someone else's) goes straight to the original."""
    if name == "putrequest":

        def work(self: Any, args: Any, kwargs: Any) -> Any:
            _start(self, args[0] if args else kwargs.get("method"), args[1] if len(args) > 1 else kwargs.get("url"))
            try:
                return original(self, *args, **kwargs)
            except BaseException as exc:
                _end(self, exc=exc)
                raise

    elif name == "putheader":

        def work(self: Any, args: Any, kwargs: Any) -> Any:
            try:
                header = args[0] if args else None
                if isinstance(header, bytes):
                    named = header.strip().lower() == b"traceparent"
                else:
                    named = isinstance(header, str) and header.strip().lower() == "traceparent"
                if named:
                    self.__dict__[_SET_ATTR] = True
            except Exception:
                pass
            return original(self, *args, **kwargs)

    elif name == "endheaders":

        def work(self: Any, args: Any, kwargs: Any) -> Any:
            try:
                span = self.__dict__.get(_SPAN_ATTR)
                client = _client()
                if isinstance(span, Span) and client is not None and not self.__dict__.get(_SET_ATTR) and client.propagate(self.__dict__.get(_HOST_ATTR) or ""):
                    _originals["putheader"](self, "traceparent", span.traceparent())
            except Exception:
                pass
            try:
                return original(self, *args, **kwargs)
            except BaseException as exc:
                _end(self, exc=exc)
                raise

    else:

        def work(self: Any, args: Any, kwargs: Any) -> Any:
            try:
                response = original(self, *args, **kwargs)
            except BaseException as exc:
                _end(self, exc=exc)
                raise
            try:
                status = getattr(response, "status", None)
                _end(self, status=status if isinstance(status, int) and not isinstance(status, bool) else None)
            except Exception:
                pass
            return response

    def wrapper(self: Any, *args: Any, **kwargs: Any) -> Any:
        inside = _inside.__dict__
        if inside.get(name):
            return original(self, *args, **kwargs)
        inside[name] = True
        try:
            return work(self, args, kwargs)
        finally:
            inside[name] = False

    try:
        wrapper.__name__ = getattr(original, "__name__", name)
        wrapper.__qualname__ = getattr(original, "__qualname__", name)
        wrapper.__doc__ = getattr(original, "__doc__", None)
        wrapper.__wrapped__ = original  # type: ignore[attr-defined]
    except Exception:
        pass
    return wrapper


def install() -> bool:
    """Patches http.client.HTTPConnection. True when the patches are in place."""
    with _lock:
        try:
            cls = http.client.HTTPConnection
            for name in _NAMES:
                current = getattr(cls, name)
                if _wrappers.get(name) is current:
                    continue
                _originals[name] = current
                _wrappers[name] = _make(name, current)
                setattr(cls, name, _wrappers[name])
            return True
        except Exception:
            return False


def uninstall() -> None:
    """Puts the original methods back where our wrappers are still in place."""
    with _lock:
        cls = http.client.HTTPConnection
        for name in _NAMES:
            try:
                wrapper = _wrappers.get(name)
                if wrapper is not None and getattr(cls, name) is wrapper:
                    setattr(cls, name, _originals[name])
                    del _wrappers[name]
            except Exception:
                pass


def installed() -> bool:
    """True while every patch is in place."""
    cls = http.client.HTTPConnection
    return all(_wrappers.get(name) is not None and getattr(cls, name, None) is _wrappers.get(name) for name in _NAMES)
