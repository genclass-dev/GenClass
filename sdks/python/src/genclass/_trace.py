# Traces: the W3C `traceparent` header, which traces are sent, the span the app gets, and `genclass.span`.
#
# Invariants:
# - A trace is sent whole or not at all, decided when its first span in this process (its root here) ends: sent when
#   it was sampled (the caller's sampled flag, or `traces_sample_rate` applied to the trace id, so every service with
#   the same rate picks the same traces), when one of its spans failed or an error was captured in it, or when its
#   server span took SLOW_MS or more. Until then its finished spans are held, at most HELD_MAX of them and the root,
#   which is never the one left out.
# - An error seen in a trace that was not going to be sent turns sending on from then on. Work that outlives the root (a
#   task the first request started) sends at most HELD_MAX more spans in its trace.
# - A span ends once; ending it again does nothing. Nothing here raises into the app: a span that cannot be recorded
#   is dropped.
# - Only the attribute names the collector keeps (docs/platform/PROTOCOL.md 2.2) are recorded on a span, cut as the
#   collector cuts them (model.ts attrValue): a route with `:id` parts and no query, a host name with no address,
#   credentials or port, a method of letters only, a statement without literals, other text scrubbed of addresses.
# - One `genclass.span(...)` object may be entered by several threads or tasks at once: each exit closes the span its
#   own context opened.
# - The locks are re-entrant, so a thread never waits on itself: a signal handler (run by Python in the main thread
#   between two steps of whatever it was doing) or a finalizer may end a span or capture an error in the middle of
#   Tracer.ended. Such a call never touches a trace mid-decision: it is held (at most LATER_MAX) and applied, in order,
#   when the decision in progress ends.

from __future__ import annotations

import functools
import inspect
import re
import threading
from collections import deque
from typing import Any, Callable, Deque, Dict, List, NamedTuple, Optional, Tuple, TypeVar

from . import _state
from ._scrub import scrub, scrub_name
from ._util import Clock, Ids, clean_route, one_line, reentry_check, span_attrs, sql_shape

#: A server span that took this long makes its trace sent whatever the sample rate.
SLOW_MS = 1000.0
#: Finished spans held per trace until it is decided.
HELD_MAX = 300
#: Span ends and forced traces held while a decision they re-entered is in progress (see the header).
LATER_MAX = 1000

SPAN_KINDS = ("server", "client", "internal", "producer", "consumer")

_TRACEPARENT = re.compile(r"^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-|$)")
_METHOD = re.compile(r"^[A-Za-z]{1,10}$")
_HOST_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]{0,30}://", re.IGNORECASE)
_HOST_USERINFO = re.compile(r"^[^@/]{0,200}@")
_HOST = re.compile(r"^[A-Za-z0-9.-]{1,253}")

# Entries of SpanScope objects are taken under this lock (one object may be used by several threads). Re-entrant: a
# signal handler may enter a span while its thread is in `_take`; it appends and takes its own entry, so the list is
# as it was when the handler returns.
_SCOPES_LOCK = threading.RLock()


def reset_scopes_after_fork() -> None:
    """In a forked child: another thread of the parent may have held the lock at the fork."""
    global _SCOPES_LOCK
    _SCOPES_LOCK = threading.RLock()


def attr_text(key: str, value: str) -> str:
    """A text attribute as it is recorded, cut by the collector's rules for its name; "" when nothing is kept."""
    if key == "db.query":
        return scrub(sql_shape(value))
    if key == "route":
        return clean_route(value)
    if key == "method":
        return value.upper() if _METHOD.match(value) else ""
    if key == "host":
        m = _HOST.match(_HOST_USERINFO.sub("", _HOST_SCHEME.sub("", value, count=1), count=1))
        return m.group(0).lower() if m else ""
    return scrub_name(value)

F = TypeVar("F", bound=Callable[..., Any])


class Incoming(NamedTuple):
    """A caller's trace, from a valid `traceparent` header."""

    trace_id: str
    parent_id: str
    sampled: bool


def parse_traceparent(value: Any) -> Optional[Incoming]:
    """
    A `traceparent` header's trace id, parent id and sampled flag (W3C Trace Context). None for anything that is not
    valid: a wrong length for version 00, version ff, upper-case hex, an id of zeros.
    """
    if isinstance(value, bytes):
        try:
            value = value.decode("latin-1")
        except Exception:
            return None
    if not isinstance(value, str) or len(value) > 512:
        return None
    s = value.strip()
    if len(s) < 55:
        return None
    m = _TRACEPARENT.match(s)
    if not m or m.group(1) == "ff":
        return None
    if m.group(1) == "00" and len(s) != 55:
        return None
    trace_id, parent_id = m.group(2), m.group(3)
    if trace_id == "0" * 32 or parent_id == "0" * 16:
        return None
    return Incoming(trace_id, parent_id, (int(m.group(4), 16) & 1) == 1)


def format_traceparent(trace_id: str, span_id: str, sampled: bool) -> str:
    """A version-00 `traceparent` value."""
    return "00-%s-%s-%s" % (trace_id, span_id, "01" if sampled else "00")


def in_sample(trace_id: str, rate: float) -> bool:
    """Whether a trace id falls under a sample rate: the same id gives the same answer in every process and SDK."""
    try:
        if not rate > 0:
            return False
        if rate >= 1:
            return True
        return int(trace_id[24:32], 16) / 4294967296.0 < rate
    except Exception:
        return False


class Trace:
    """One trace as this process sees it."""

    __slots__ = ("trace_id", "sampled", "keep", "held", "over", "late")

    def __init__(self, trace_id: str, sampled: bool) -> None:
        self.trace_id = trace_id
        #: Picked by the caller's sampled flag or by the sample rate.
        self.sampled = sampled
        #: None until decided; then whether its spans are sent.
        self.keep: Optional[bool] = None
        self.held: List[Dict[str, Any]] = []
        #: Whether the root has ended, and the spans sent since.
        self.over = False
        self.late = 0


class Tracer:
    """Starts spans, decides which traces are sent and hands their spans on."""

    def __init__(self, rate: float, ids: Ids, clock: Clock, emit: Callable[[Dict[str, Any]], None], slow_ms: float = SLOW_MS) -> None:
        self.rate = rate
        self.ids = ids
        self.clock = clock
        self._emit = emit
        self._slow_ms = slow_ms
        self.reset_after_fork()

    def reset_after_fork(self) -> None:
        """A fresh lock and nothing held (also how the lock is first made)."""
        self._lock = threading.RLock()
        #: True when this thread holds the lock already: the call re-entered a decision in progress.
        self._reentered = reentry_check(self._lock)
        #: (span, record) of a span that ended, or (None, trace) of a trace forced, during a decision in progress.
        self._later: Deque[Tuple[Any, Any]] = deque()

    def begin(self, incoming: Optional[Incoming] = None) -> Trace:
        """A new trace, or the caller's when a valid `traceparent` came in."""
        trace_id = incoming.trace_id if incoming is not None else self.ids.trace_id()
        sampled = (incoming is not None and incoming.sampled) or in_sample(trace_id, self.rate)
        return Trace(trace_id, sampled)

    def start(
        self,
        name: str,
        kind: str = "internal",
        op: Optional[str] = None,
        attrs: Optional[Dict[str, Any]] = None,
        parent: Optional["Span"] = None,
        incoming: Optional[Incoming] = None,
    ) -> "Span":
        """
        A span that is open now. With `incoming` it continues the caller's trace; else with `parent` it is a child of
        that span; else it starts a trace of its own.
        """
        if incoming is not None:
            trace, parent_id, root = self.begin(incoming), incoming.parent_id, True
        elif parent is not None and isinstance(parent, Span):
            trace, parent_id, root = parent.trace, parent.span_id, False
        else:
            trace, parent_id, root = self.begin(None), None, True
        kind = kind if kind in SPAN_KINDS else "internal"
        if kind == "internal":
            # a name the app wrote; HTTP and database spans are named from a cleaned route or statement
            name = scrub(one_line(name, 2000))
        span = Span(self, trace, self.ids.span_id(), parent_id, name, kind, op, root)
        if attrs:
            span.set_attrs(**attrs)
        return span

    def ended(self, span: "Span", record: Dict[str, Any]) -> None:
        """A span has ended: it is sent, held or left out as its trace is decided."""
        if self._reentered():
            self._defer((span, record))
            return
        out: List[Dict[str, Any]] = []
        with self._lock:
            try:
                self._end_locked(span, record, out)
            finally:
                self._settle_locked(out)
        self._send(out)

    def force(self, trace: Optional[Trace]) -> None:
        """An error was seen in the trace: what is held is sent, and so is every span that ends from now on."""
        if trace is None:
            return
        if self._reentered():
            self._defer((None, trace))
            return
        out: List[Dict[str, Any]] = []
        with self._lock:
            try:
                out.extend(self._force_locked(trace))
            finally:
                self._settle_locked(out)
        self._send(out)

    def _end_locked(self, span: "Span", record: Dict[str, Any], out: List[Dict[str, Any]]) -> None:
        trace = span.trace
        if record.get("status") == "error":
            out.extend(self._force_locked(trace))
        if trace.keep is True:
            if trace.over:
                trace.late += 1
            if trace.late <= HELD_MAX:
                out.append(record)
        elif trace.keep is None:
            if span.root or len(trace.held) < HELD_MAX:
                trace.held.append(record)
            if span.root:
                keep = trace.sampled or (span.kind == "server" and record.get("ms", 0) >= self._slow_ms)
                trace.keep = keep
                held, trace.held = trace.held, []
                if keep:
                    out.extend(held)
        if span.root:
            trace.over = True

    def _defer(self, item: Tuple[Any, Any]) -> None:
        """A span end or a force that re-entered a decision in progress on this thread: applied when it ends."""
        if len(self._later) < LATER_MAX:
            self._later.append(item)

    def _settle_locked(self, out: List[Dict[str, Any]]) -> None:
        """Ends a decision: the span ends and forces that re-entered it are applied now, in order."""
        later = self._later
        while later:
            try:
                span, value = later.popleft()
                if span is None:
                    out.extend(self._force_locked(value))
                else:
                    self._end_locked(span, value, out)
            except Exception:
                pass

    def _send(self, out: List[Dict[str, Any]]) -> None:
        """Hands the spans on, with the lock let go; first applies what re-entered after the last look at `_later`."""
        while self._later and not self._reentered():
            with self._lock:
                self._settle_locked(out)
        for r in out:
            try:
                self._emit(r)
            except Exception:
                pass

    @staticmethod
    def _force_locked(trace: Trace) -> List[Dict[str, Any]]:
        if trace.keep is True:
            return []
        trace.keep = True
        held, trace.held = trace.held, []
        return held


class Span:
    """A span that is open. `genclass.span(...)` hands one out; its attributes and status can be set until it ends."""

    __slots__ = ("_tracer", "trace", "span_id", "parent_id", "name", "kind", "op", "start_ms", "_t0", "_t1", "attrs", "status", "_ended", "root")

    def __init__(self, tracer: Tracer, trace: Trace, span_id: str, parent_id: Optional[str], name: str, kind: str, op: Optional[str], root: bool) -> None:
        self._tracer = tracer
        self.trace = trace
        self.span_id = span_id
        self.parent_id = parent_id
        self.name = one_line(name, 120) or "span"
        self.kind = kind
        self.op = one_line(op, 24) if op else None
        self.start_ms = tracer.clock.time() * 1000.0
        self._t0 = tracer.clock.monotonic()
        self._t1: Optional[float] = None
        self.attrs: Dict[str, Any] = {}
        self.status = "ok"
        self._ended = False
        #: The trace's first span in this process: the trace is decided when it ends.
        self.root = root

    @property
    def trace_id(self) -> str:
        return self.trace.trace_id

    @property
    def ended(self) -> bool:
        return self._ended

    def set_attr(self, name: str, value: Any) -> None:
        """Sets one attribute; only the names the collector keeps are recorded (method, route, status, db...)."""
        try:
            self.set_attrs(**{name: value})
        except Exception:
            pass

    def set_attrs(self, **attrs: Any) -> None:
        """Sets attributes; only the names the collector keeps are recorded, cut as the collector cuts them."""
        try:
            if self._ended:
                return
            for key, value in span_attrs(attrs).items():
                if isinstance(value, str):
                    value = attr_text(key, value)
                    if not value:
                        continue
                self.attrs[key] = value
        except Exception:
            pass

    def set_status(self, status: str) -> None:
        """"ok" or "error"."""
        if not self._ended and status in ("ok", "error"):
            self.status = status

    def fail(self, exc: Optional[BaseException] = None) -> None:
        """Marks the span failed, with the error's type."""
        try:
            if self._ended:
                return
            self.status = "error"
            if exc is not None:
                self.attrs["error"] = type(exc).__name__[:80]
        except Exception:
            pass

    def traceparent(self) -> str:
        """This span as a `traceparent` value, for a request it makes."""
        return format_traceparent(self.trace.trace_id, self.span_id, self.trace.sampled)

    def stop(self) -> None:
        """What the span measures is over now, though it ends later. A second call does nothing."""
        if self._t1 is None:
            self._t1 = self._tracer.clock.monotonic()

    def end(self) -> None:
        """Ends the span now. A second call does nothing."""
        if self._ended:
            return
        self._ended = True
        try:
            self.stop()
            ms = max(0.0, ((self._t1 or 0.0) - self._t0) * 1000.0)
            record: Dict[str, Any] = {"traceId": self.trace.trace_id, "spanId": self.span_id}
            if self.parent_id:
                record["parentId"] = self.parent_id
            record["name"] = self.name
            record["kind"] = self.kind
            if self.op:
                record["op"] = self.op
            record["start"] = round(self.start_ms, 3)
            record["ms"] = round(ms, 3)
            record["status"] = self.status
            if self.attrs:
                record["attrs"] = dict(self.attrs)
            self._tracer.ended(self, record)
        except Exception:
            pass


class _NoSpan:
    """The span handed out when the SDK is off: it holds nothing and does nothing."""

    __slots__ = ()
    trace_id = ""
    span_id = ""
    ended = True

    def set_attr(self, name: str, value: Any) -> None:
        pass

    def set_attrs(self, **attrs: Any) -> None:
        pass

    def set_status(self, status: str) -> None:
        pass

    def fail(self, exc: Optional[BaseException] = None) -> None:
        pass

    def traceparent(self) -> str:
        return ""

    def end(self) -> None:
        pass


NO_SPAN = _NoSpan()


def current_span() -> Optional[Span]:
    """The span open in this context, or None."""
    try:
        span = _state.SPAN.get()
        return span if isinstance(span, Span) else None
    except Exception:
        return None


def _reset(token: Any, fallback: Any) -> None:
    try:
        _state.SPAN.reset(token)
    except Exception:
        # a token from another context (a generator resumed elsewhere): put the parent back by hand
        try:
            _state.SPAN.set(fallback)
        except Exception:
            pass


class SpanScope:
    """
    `genclass.span(name, op=None, **attrs)`: a context manager (with and async with) and a decorator (sync and async
    functions) that makes a span around its block or each call. An exception marks the span failed and goes on up.
    """

    __slots__ = ("_name", "_op", "_attrs", "_stack")

    def __init__(self, name: str, op: Optional[str] = None, attrs: Optional[Dict[str, Any]] = None) -> None:
        self._name = name
        self._op = op
        self._attrs = attrs or {}
        self._stack: List[Any] = []

    def __enter__(self) -> Any:
        entry = None
        try:
            client = _state.active()
            if client is not None:
                parent = _state.SPAN.get()
                span = client.tracer.start(self._name, "internal", self._op or "function", self._attrs, parent=parent if isinstance(parent, Span) else None)
                entry = (span, _state.SPAN.set(span), parent)
        except Exception:
            entry = None
        with _SCOPES_LOCK:
            self._stack.append(entry)
        return entry[0] if entry is not None else NO_SPAN

    def _take(self) -> Any:
        """
        The entry this context opened: the one whose span is the span open here (another thread or task may have
        entered the same object since); else an entry of an inert enter; else the last one.
        """
        with _SCOPES_LOCK:
            stack = self._stack
            if not stack:
                return None
            here = _state.SPAN.get()
            for i in range(len(stack) - 1, -1, -1):
                entry = stack[i]
                if entry is not None and entry[0] is here:
                    return stack.pop(i)
            for i in range(len(stack) - 1, -1, -1):
                if stack[i] is None:
                    return stack.pop(i)
            return stack.pop()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> bool:
        try:
            entry = self._take()
            if entry is not None:
                span, token, parent = entry
                if isinstance(exc, Exception):
                    span.fail(exc)
                span.end()
                _reset(token, parent)
        except Exception:
            pass
        return False

    async def __aenter__(self) -> Any:
        return self.__enter__()

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> bool:
        return self.__exit__(exc_type, exc, tb)

    def __call__(self, fn: F) -> F:
        name, op, attrs = self._name, self._op, self._attrs
        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def run_async(*args: Any, **kwargs: Any) -> Any:
                with SpanScope(name, op, attrs):
                    return await fn(*args, **kwargs)

            return run_async  # type: ignore[return-value]

        @functools.wraps(fn)
        def run(*args: Any, **kwargs: Any) -> Any:
            with SpanScope(name, op, attrs):
                return fn(*args, **kwargs)

        return run  # type: ignore[return-value]
