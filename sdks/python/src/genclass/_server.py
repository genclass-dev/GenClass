# One server request as the WSGI and ASGI middlewares see it: its server span, its route, its status, the session it
# counts as, and what the checks need to know about it.
#
# Invariants:
# - The server span continues an incoming valid `traceparent`; else it is a child of the span open in the context (an
#   in-process test client); else it starts a trace.
# - A request counts as one session: "errored" when the app raised an Exception, the worker was stopped before the app
#   answered, or the status is 500 or more, else "ok". It is counted once, when the request finishes.
# - An exception the framework caught and answered for itself (Flask's got_request_exception, Django's
#   process_exception) is noted on the request and reported when the request ends with a status of 500 or more; one
#   that became another answer (a 404, a 403) is not reported.
# - The route is, in this order: what the app gave with `set_route`, the framework's route template, the path with
#   `:id` for a part that names one thing.
# - Nothing here raises into the app: every function is called inside the middleware's own try.

from __future__ import annotations

from typing import Any, Callable, Optional, Set, Tuple

from . import _state
from ._trace import Span, current_span, parse_traceparent
from ._util import clean_route, route_template

#: Seconds after a request ended in which an error in work it started (a task has its context) still gets its route.
ROUTE_AFTER_SECONDS = 10.0

#: Methods the duplicate-request check looks at.
UNSAFE_METHODS = frozenset(["POST", "PUT", "PATCH", "DELETE"])


class Request:
    """A request in flight."""

    __slots__ = (
        "client",
        "method",
        "path",
        "span",
        "arrival",
        "status",
        "responded",
        "done",
        "explicit_route",
        "framework_route",
        "_route_getter",
        "_kinds",
        "dup_key",
        "dup_gap",
        "stall_reported",
        "tracked",
        "caught",
        "whole_path",
        "ended_at",
    )

    def __init__(self, client: Any, method: str, path: str, span: Span, route_getter: Optional[Callable[[], Optional[str]]]) -> None:
        self.client = client
        self.method = method
        self.path = path
        self.span = span
        #: Monotonic seconds on the client's clock when the request arrived.
        self.arrival = client.clock.monotonic()
        self.status: Optional[int] = None
        self.responded = False
        self.done = False
        self.explicit_route: Optional[str] = None
        self.framework_route: Optional[str] = None
        self._route_getter = route_getter
        self._kinds: Set[Tuple[Any, ...]] = set()
        #: What the duplicate-request check compares (method, path and query, length, client); None: not compared.
        self.dup_key: Optional[Tuple[Any, ...]] = None
        #: Seconds after an identical request still in flight that this one arrived; None: no such request.
        self.dup_gap: Optional[float] = None
        self.stall_reported = False
        self.tracked = False
        #: An exception the framework caught and answered for itself (note_caught), or None.
        self.caught: Optional[BaseException] = None
        #: The path with what the app is mounted under (see `inside`).
        self.whole_path = path
        #: Monotonic seconds when the request was over; None before.
        self.ended_at: Optional[float] = None

    def read_framework_route(self) -> None:
        """Asks the framework for the route template, once it has one."""
        if self.framework_route is not None or self._route_getter is None:
            return
        try:
            found = self._route_getter()
        except Exception:
            found = None
        if isinstance(found, str) and found:
            self.framework_route = route_template(found)

    def route(self) -> str:
        """The route as it is reported."""
        if self.explicit_route:
            return self.explicit_route
        self.read_framework_route()
        if self.framework_route:
            return self.framework_route
        return clean_route(self.path)

    def first(self, kind: Tuple[Any, ...]) -> bool:
        """True the first time an error of this kind is seen in this request."""
        if kind in self._kinds:
            return False
        if len(self._kinds) < 100:
            self._kinds.add(kind)
        return True


def inside(client: Any, method: str, path: str) -> bool:
    """
    Whether this context is already answering this very request: a second middleware on it adds nothing (it would make
    a second span and session, and find the request to be a duplicate of itself).
    """
    req = _state.REQUEST.get()
    return isinstance(req, Request) and not req.done and req.client is client and req.whole_path == path and req.method == (method or "GET").upper()[:16]


def begin(
    client: Any,
    method: str,
    path: str,
    traceparent: Any,
    route_getter: Optional[Callable[[], Optional[str]]],
    dup_key: Optional[Tuple[Any, ...]],
) -> Request:
    """A request that has arrived: its server span is open and the checks know of it."""
    method = (method or "GET").upper()[:16]
    incoming = parse_traceparent(traceparent)
    parent = None if incoming is not None else current_span()
    span = client.tracer.start(method + " " + clean_route(path), "server", "http", {"method": method}, parent=parent, incoming=incoming)
    req = Request(client, method, path, span, route_getter)
    req.dup_key = dup_key if method in UNSAFE_METHODS else None
    checks = client.checks
    if checks is not None:
        checks.arrive(req)
    return req


def respond(req: Request, status: Any) -> None:
    """The app started its response with this status."""
    try:
        code = int(str(status).split(" ", 1)[0].strip()[:3])
    except Exception:
        code = 0
    if 100 <= code <= 999:
        req.status = code
    req.responded = True
    req.read_framework_route()


def server_timing(req: Request) -> str:
    """The `Server-Timing` value that names the request's server span (docs/platform/PROTOCOL.md section 5)."""
    return 'traceparent;desc="00-%s-%s-01"' % (req.span.trace_id, req.span.span_id)


def answered(req: Request) -> None:
    """The response has been sent in full: the span's time stops, and the checks no longer see the request in flight."""
    req.span.stop()
    checks = req.client.checks
    if checks is not None:
        checks.leave(req)


def finish(req: Request, exc: Optional[BaseException] = None) -> None:
    """The request is over: its error (if the app raised one) is captured, its span ends and its session is counted."""
    if req.done:
        return
    req.done = True
    client = req.client
    req.ended_at = client.clock.monotonic()
    failed = isinstance(exc, Exception)
    # the worker was stopped before the app answered (gunicorn's timeout raises SystemExit in the request)
    stopped = isinstance(exc, SystemExit) and exc.code not in (None, 0) and not req.responded
    status = req.status if req.status is not None else (500 if failed else None)
    caught = req.caught if not failed and status is not None and status >= 500 else None
    req.caught = None
    try:
        if failed:
            client.capture_for_request(exc, req)
        elif caught is not None:
            client.capture_for_request(caught, req)
    except Exception:
        pass
    route = req.route()
    span = req.span
    try:
        span.name = req.method + " " + route
        attrs = {"route": route}
        if status is not None:
            attrs["status"] = status
        span.set_attrs(**attrs)
        if failed:
            span.fail(exc)
        elif caught is not None:
            span.fail(caught)
        elif stopped or (status is not None and status >= 500):
            span.set_status("error")
    except Exception:
        pass
    checks = client.checks
    if checks is not None:
        try:
            checks.leave(req)
        except Exception:
            pass
    span.end()
    try:
        client.transport.add_session("errored" if failed or stopped or (status is not None and status >= 500) else "ok", int(client.clock.time() * 1000))
    except Exception:
        pass


def note_caught(exc: Any) -> None:
    """
    The framework caught an exception of the app's and answers for itself (Flask's got_request_exception, Django's
    process_exception): it is reported with the request being answered in this context if that request ends with a
    status of 500 or more.
    """
    try:
        req = _state.REQUEST.get()
        if isinstance(req, Request) and not req.done and isinstance(exc, Exception):
            req.caught = exc
    except Exception:
        pass


def set_route(template: Any) -> None:
    """Names the route of the request being answered in this context (a template such as /orders/{id})."""
    try:
        req = _state.REQUEST.get()
        if isinstance(req, Request) and not req.done and isinstance(template, str) and template.strip():
            req.explicit_route = route_template(template)
    except Exception:
        pass
