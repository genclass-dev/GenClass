# The client: its options, and what turns the app's errors, log lines, metrics and job runs into protocol records
# (docs/platform/PROTOCOL.md section 2) that its transport sends.
#
# Invariants:
# - Without a valid project key, with enabled=False, or with an endpoint that is not http(s), the client is inert: it
#   starts no thread, installs no hook, patches nothing, and every method returns at once.
# - No method raises into the app. A record that cannot be built is dropped.
# - Of an exception only its type, its message (with its causes' types), and per frame the function, the file and the
#   line are read (genclass._frames). Never local variables, never source lines, never request data.
# - install() chains sys.excepthook and threading.excepthook (and the running asyncio loop's handler), registers one
#   atexit flush (EXIT_FLUSH_SECONDS); close() undoes all of it and sends what is held, with a bounded wait.
# - A forked child starts afresh: new locks, an empty queue and a sender thread of its own at its first record. Python
#   says when it forks; for a host that forks in C without telling it (uWSGI), `active`, which every call reads first,
#   compares the process id. A multiprocessing child, which ends without atexit, sends what it holds as it ends.
# - Every lock the SDK takes on the app's threads is re-entrant, so a signal handler that logs, counts, ends a span,
#   flushes or closes never waits on its own thread (genclass._transport and genclass._trace say how a call that
#   re-enters a change in progress is held until it ends).

from __future__ import annotations

import atexit
import os
import re
import sys
import threading
import uuid
import weakref
from typing import Any, Dict, List, Mapping, Optional, Sequence, Set, Tuple

from . import _state
from ._checks import Checks
from ._frames import Paths, from_stack, from_traceback
from ._hooks import EXIT_FLUSH_SECONDS, Hooks
from ._hosts import HostRule, host_matcher
from ._scrub import scrub, scrub_name
from ._server import ROUTE_AFTER_SECONDS, Request
from ._trace import Span, Tracer, current_span, reset_scopes_after_fork
from ._transport import Transport, in_sender_thread
from ._util import Clock, Ids, clean_route, finite, level_name, metric_name, metric_unit, one_line, pairs, text
from ._util import debug as debug_line
from ._version import SDK

#: The collector when the app sets none. genclass.dev sends only /api/* (and a few page paths) to the collector, so the
#: default carries /api: records go to https://genclass.dev/api/v1/ingest.
DEFAULT_ENDPOINT = "https://genclass.dev/api"
KEY_RE = re.compile(r"^gc_[A-Za-z0-9]{22}$")
MESSAGE_MAX = 300
#: Kinds of error remembered outside a request, to mark the first of each (the `first` field).
KINDS_MAX = 2000
#: Causes named in an error's message.
CAUSES_MAX = 4
#: An exit wait that ended this long before the next one does not shorten it.
EXIT_GAP_SECONDS = 1.0
#: The wait of a multiprocessing child as it ends: whoever joins a pool of them waits for each.
CHILD_FLUSH_SECONDS = 1.0

_SLUG_BAD = re.compile(r"[^a-z0-9_-]+")
_CHECKIN_ID = re.compile(r"^[0-9a-fA-F-]{8,36}$")
_INTERVAL_UNITS = ("minute", "hour", "day", "week", "month")
_REPORTED = "_genclass_reported"

_clients: "weakref.WeakSet[Client]" = weakref.WeakSet()
# Held while a forked child starts afresh, so two of its threads do not do it at once.
_fork_lock = threading.RLock()


def _after_fork_in_child() -> None:
    global _fork_lock
    _fork_lock = threading.RLock()
    for client in list(_clients):
        try:
            client._reset_after_fork()
        except Exception:
            pass


def _flush_as_child_ends(client: "Client") -> None:
    """In a multiprocessing child, before its work starts: what it records is sent before it ends (os._exit skips atexit)."""
    util = sys.modules.get("multiprocessing.util")
    if util is not None:
        client._exit_seconds = CHILD_FLUSH_SECONDS
        util.Finalize(None, client.flush_at_exit, exitpriority=0)


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork_in_child)


def _env(name: str) -> Optional[str]:
    try:
        value = os.environ.get(name)
    except Exception:
        return None
    return value.strip() if isinstance(value, str) and value.strip() else None


def _scrubbed(values: Dict[str, Any]) -> Dict[str, Any]:
    """A log's attributes or a metric's tags with their text values scrubbed; a value scrubbed to nothing is left out."""
    out: Dict[str, Any] = {}
    for key, value in values.items():
        if isinstance(value, str):
            value = scrub(value)
            if not value:
                continue
        out[key] = value
    return out


def type_name(exc: BaseException) -> str:
    """An exception's class as a traceback names it: the module and the class, the module left out for builtins."""
    cls = type(exc)
    qual = getattr(cls, "__qualname__", None) or cls.__name__
    module = getattr(cls, "__module__", None)
    if not isinstance(module, str) or module in ("builtins", "__main__"):
        return str(qual)[:60]
    full = "%s.%s" % (module, qual)
    return full if len(full) <= 60 else str(qual)[:60]


def error_message(exc: BaseException) -> str:
    """
    The exception's message on one line, followed by the types of what caused it: "(caused by X)" for an explicit
    cause (`raise ... from X`), "(while handling X)" for the exception being handled when it was raised.
    """
    try:
        message = scrub(one_line(str(exc), 2000))
    except Exception:
        message = ""
    parts: List[str] = []
    seen = {id(exc)}
    cur: Optional[BaseException] = exc
    while cur is not None and len(parts) < CAUSES_MAX:
        cause = getattr(cur, "__cause__", None)
        if isinstance(cause, BaseException):
            nxt, how = cause, "caused by"
        else:
            context = getattr(cur, "__context__", None)
            if isinstance(context, BaseException) and not getattr(cur, "__suppress_context__", False):
                nxt, how = context, "while handling"
            else:
                break
        if id(nxt) in seen:
            break
        seen.add(id(nxt))
        parts.append("%s %s" % (how, type_name(nxt)))
        cur = nxt
    if not parts:
        return message[:MESSAGE_MAX]
    suffix = "(" + ", ".join(parts) + ")"
    room = MESSAGE_MAX - len(suffix) - 1
    if not message or room <= 0:
        return suffix[:MESSAGE_MAX]
    return message[:room] + " " + suffix


def monitor_config(
    config: Optional[Mapping[str, Any]] = None,
    schedule: Any = None,
    margin_min: Any = None,
    max_runtime_min: Any = None,
    timezone: Any = None,
) -> Optional[Dict[str, Any]]:
    """
    A check-in's `config` in the protocol's names. `schedule` is a crontab text ("0 3 * * *", "@daily"), a pair
    (15, "minute") or a protocol dict; `config` may use the protocol's names or margin_min / max_runtime_min.
    """
    src: Dict[str, Any] = dict(config) if isinstance(config, Mapping) else {}
    if schedule is None:
        schedule = src.get("schedule")
    if margin_min is None:
        margin_min = src.get("marginMin", src.get("margin_min"))
    if max_runtime_min is None:
        max_runtime_min = src.get("maxRuntimeMin", src.get("max_runtime_min"))
    if timezone is None:
        timezone = src.get("timezone")
    out: Dict[str, Any] = {}
    sch: Optional[Dict[str, Any]] = None
    if isinstance(schedule, str) and schedule.strip():
        sch = {"type": "crontab", "value": schedule.strip()[:200]}
    elif isinstance(schedule, (tuple, list)) and len(schedule) == 2:
        value, unit = schedule
        unit = str(unit).rstrip("s") if isinstance(unit, str) else unit
        if finite(value) is not None and unit in _INTERVAL_UNITS:
            sch = {"type": "interval", "value": int(value), "unit": unit}
    elif isinstance(schedule, Mapping):
        if schedule.get("type") == "crontab" and isinstance(schedule.get("value"), str):
            sch = {"type": "crontab", "value": schedule["value"].strip()[:200]}
        elif schedule.get("type") == "interval" and finite(schedule.get("value")) is not None and schedule.get("unit") in _INTERVAL_UNITS:
            sch = {"type": "interval", "value": int(schedule["value"]), "unit": schedule["unit"]}
    if sch is not None:
        out["schedule"] = sch
    for name, value in (("marginMin", margin_min), ("maxRuntimeMin", max_runtime_min)):
        number = finite(value)
        if number is not None and number >= 1:
            out[name] = int(number)
    if isinstance(timezone, str) and timezone.strip():
        out["timezone"] = timezone.strip()[:64]
    return out or None


class Client:
    """
    One reporting client. `genclass.init(...)` makes one and installs it; it can also be made directly and installed
    with `install()`.
    """

    def __init__(
        self,
        key: Optional[str] = None,
        endpoint: Optional[str] = None,
        service: Optional[str] = None,
        release: Optional[str] = None,
        environment: Optional[str] = None,
        enabled: bool = True,
        debug: bool = False,
        flush_seconds: float = 5,
        traces_sample_rate: float = 0.2,
        propagate_to: Optional[Sequence[HostRule]] = None,
        server_timing: bool = True,
        checks: bool = True,
        *,
        clock: Optional[Clock] = None,
        ids: Optional[Ids] = None,
        sender_thread: bool = True,
        cwd: Optional[str] = None,
    ) -> None:
        self.debug = bool(debug)
        self.clock = clock if clock is not None else Clock()
        self.ids = ids if ids is not None else Ids()
        self.server_timing = bool(server_timing)
        self.http_on = False
        self._closed = False
        self._installed = False
        self._pid = os.getpid()
        self._follows_children = False
        # re-entrant: a signal handler that logs an exception or closes the client may run while this thread holds it.
        # What it guards stays consistent after every step: the exit wait and the kinds seen are single assignments,
        # and a close that re-enters close only repeats undoing that is idempotent.
        self._lock = threading.RLock()
        self._kinds: Set[Tuple[Any, ...]] = set()
        #: When the exit wait that is running ends (the client's monotonic clock), or None.
        self._exit_until: Optional[float] = None
        self._exit_seconds = EXIT_FLUSH_SECONDS
        self.hooks = Hooks(self)

        key = key if key is not None else _env("GENCLASS_KEY")
        endpoint = endpoint if endpoint is not None else (_env("GENCLASS_ENDPOINT") or DEFAULT_ENDPOINT)
        self.service = one_line(service if service is not None else _env("GENCLASS_SERVICE") or "", 60) or None
        self.release = one_line(release if release is not None else _env("GENCLASS_RELEASE") or "", 64) or None
        self.environment = one_line(environment if environment is not None else _env("GENCLASS_ENVIRONMENT") or "", 40) or None
        rate = finite(traces_sample_rate)
        self.traces_sample_rate = min(1.0, max(0.0, float(rate))) if rate is not None else 0.0

        reason = None
        if not enabled:
            reason = "enabled=False"
        elif not isinstance(key, str) or not key.strip():
            reason = "no key (GENCLASS_KEY)"
        elif not KEY_RE.match(key.strip()):
            reason = "the key is not a GenClass project key (gc_ and 22 letters or digits)"
        url = ""
        if reason is None:
            url = self._ingest_url(endpoint)
            if not url:
                reason = "the endpoint is not an http or https address"
        self._active = reason is None
        #: Why the client is inert, or None.
        self.inert_reason = reason
        self.endpoint = url

        self.paths = Paths(cwd)
        self.tracer = Tracer(self.traces_sample_rate, self.ids, self.clock, self._emit_span)
        self.propagate = host_matcher(propagate_to)
        head: Dict[str, Any] = {"schema": "genclass-ingest/1", "source": "python", "sdk": SDK, "platform": "python"}
        for name, value in (("service", self.service), ("release", self.release), ("environment", self.environment)):
            if value:
                head[name] = value
        self.transport = Transport(url, key.strip() if isinstance(key, str) else "", head, flush_seconds, self.clock, self.debug, thread=sender_thread, tick=self._tick)
        self.checks: Optional[Checks] = Checks(self) if self.active and checks else None
        if reason is not None:
            debug_line(self.debug, "inert: " + reason)
        _clients.add(self)

    @property
    def active(self) -> bool:
        """True while the client reports. False: inert."""
        if self._pid != os.getpid():
            with _fork_lock:
                if self._pid != os.getpid():
                    self._reset_after_fork()
        return self._active

    def _reset_after_fork(self) -> None:
        """In a forked child: fresh locks, nothing held, and no request of the parent counted as in flight."""
        self._lock = threading.RLock()
        reset_scopes_after_fork()
        self.transport._reset_after_fork()
        self.tracer.reset_after_fork()
        if self.checks is not None:
            self.checks = Checks(self)
        self._exit_until = None
        self._pid = os.getpid()
        self._follow_children()

    def _follow_children(self) -> None:
        """Has multiprocessing, once the app uses it, call _flush_as_child_ends in each child; each inherits that."""
        util = sys.modules.get("multiprocessing.util")
        if util is None or self._follows_children or not self._installed:
            return
        try:
            util.register_after_fork(self, _flush_as_child_ends)
            self._follows_children = True
            process = sys.modules.get("multiprocessing.process")
            if process is not None and process.parent_process() is not None:
                # init was called inside the child's work: too late for the call above in this one
                _flush_as_child_ends(self)
        except Exception:
            pass

    @staticmethod
    def _ingest_url(endpoint: Any) -> str:
        if not isinstance(endpoint, str):
            return ""
        base = endpoint.strip()
        if not re.match(r"^https?://[^/\s]+", base, re.IGNORECASE) or len(base) > 2000:
            return ""
        base = base.rstrip("/")
        if base.endswith("/v1/ingest"):
            return base
        return base + "/v1/ingest"

    # ------------------------------------------------------------------------------------------- lifecycle

    def install(self) -> "Client":
        """
        Makes this the client the module functions and middlewares use, and (when it reports) chains the exception
        hooks and registers the exit flush. A client installed before is closed first.
        """
        try:
            previous = _state.current
            if previous is not None and previous is not self:
                try:
                    previous.close()
                except Exception:
                    pass
            _state.current = self
            if self.active and not self._installed:
                self._installed = True
                self.hooks.install()
                self.hooks.install_asyncio()
                atexit.register(self._at_exit)
                self._follow_children()
        except Exception:
            pass
        return self

    def install_asyncio(self, loop: Any = None) -> bool:
        """Chains the exception handler of `loop` (the running loop when None). False when there is no loop or the client is inert."""
        if not self.active:
            return False
        return self.hooks.install_asyncio(loop)

    def flush(self, timeout: float = 2.0) -> bool:
        """Sends what is held and waits at most `timeout` seconds. True when nothing is left to send."""
        if not self.active and not self._closed:
            return True
        try:
            return self.transport.flush(timeout)
        except Exception:
            return False

    def close(self, timeout: float = 2.0) -> None:
        """Sends what is held (waiting at most `timeout` seconds), undoes the hooks and patches; later calls do nothing."""
        was_active = self.active
        with self._lock:
            if self._closed:
                return
            self._closed = True
        self._active = False
        try:
            self.hooks.uninstall()
        except Exception:
            pass
        if self.http_on:
            self.http_on = False
            try:
                from . import _http

                _http.uninstall()
            except Exception:
                pass
        if self._installed:
            try:
                atexit.unregister(self._at_exit)
            except Exception:
                pass
        if _state.current is self:
            _state.current = None
        if was_active:
            try:
                self.transport.close(timeout)
            except Exception:
                pass

    def flush_at_exit(self) -> bool:
        """
        Sends what is held as the process ends. The uncaught-exception hook and the atexit handler that follows it
        share one wait of `_exit_seconds` in all, counted from the first of them. A call that comes more than
        EXIT_GAP_SECONDS after that wait ended (the process went on: other threads ran, or the hook was called by
        something that did not end it) gets a wait of its own.
        """
        try:
            if not self.active:
                return True
            now = self.clock.monotonic()
            with self._lock:
                until = self._exit_until
                if until is None or now > until + EXIT_GAP_SECONDS:
                    until = now + self._exit_seconds
                    self._exit_until = until
            return self.transport.flush(max(0.0, until - now))
        except Exception:
            return False

    def _at_exit(self) -> None:
        self.flush_at_exit()

    def _tick(self) -> None:
        checks = self.checks
        if checks is not None and self.active:
            checks.scan()

    def _emit_span(self, record: Dict[str, Any]) -> None:
        if self.active:
            self.transport.add("spans", record)

    # ------------------------------------------------------------------------------------------- errors

    def capture_exception(
        self,
        exc: Optional[BaseException] = None,
        handled: bool = True,
        level: str = "error",
        route: Optional[str] = None,
        fingerprint: Optional[Sequence[str]] = None,
        _tb: Any = None,
    ) -> bool:
        """Reports an exception (the one being handled when `exc` is None). True when it was queued."""
        if not self.active:
            return False
        try:
            if exc is None:
                exc = sys.exc_info()[1]
            if not isinstance(exc, BaseException):
                return False
            req = _state.REQUEST.get()
            if isinstance(req, Request) and req.ended_at is not None and self.clock.monotonic() - req.ended_at > ROUTE_AFTER_SECONDS:
                # a task the request started and that goes on for long: its errors are not that request's
                req = None
            return self._capture(exc, handled, level, route, fingerprint, req, current_span(), _tb)
        except Exception:
            return False

    def capture_for_request(self, exc: BaseException, req: Request) -> bool:
        """An exception the app raised while answering `req`: reported as not handled, on the request's span."""
        if not self.active:
            return False
        try:
            return self._capture(exc, False, "error", None, None, req, req.span, None)
        except Exception:
            return False

    def _capture(
        self,
        exc: BaseException,
        handled: Optional[bool],
        level: Any,
        route: Any,
        fingerprint: Optional[Sequence[str]],
        req: Any,
        span: Optional[Span],
        tb: Any,
    ) -> bool:
        reported = getattr(exc, _REPORTED, None)
        if isinstance(reported, float) and not (isinstance(req, Request) and req.arrival > reported):
            # reported already, further down; an object raised again by a request that came since is a new error
            if span is not None:
                self.tracer.force(span.trace)
            return False
        tb = tb if tb is not None else getattr(exc, "__traceback__", None)
        if tb is not None:
            frames = from_traceback(self.paths, tb)
        else:
            # an exception that was never raised: where it is reported from
            frames = from_stack(self.paths, sys._getframe(1))
        record = self._error(type_name(exc), error_message(exc), level, handled, frames, route, fingerprint, req, span)
        try:
            setattr(exc, _REPORTED, float(self.clock.monotonic()))
        except Exception:
            pass
        return self.transport.add("errors", record, urgent=True)

    def capture_check(self, kind: str, message: str, fingerprint: List[str], req: Any) -> bool:
        """A check's warning about a request (genclass._checks): a record with no stack and a fixed fingerprint."""
        if not self.active:
            return False
        try:
            record = self._error(kind, message, "warning", None, [], None, fingerprint, req, req.span if req is not None else None)
            return self.transport.add("errors", record, urgent=True)
        except Exception:
            return False

    def _error(
        self,
        kind: str,
        message: str,
        level: Any,
        handled: Optional[bool],
        frames: List[Dict[str, Any]],
        route: Any,
        fingerprint: Optional[Sequence[str]],
        req: Any,
        span: Optional[Span],
    ) -> Dict[str, Any]:
        record: Dict[str, Any] = {"type": kind}
        if message:
            record["message"] = message
        record["level"] = level_name(level, "error")
        if handled is not None:
            record["handled"] = bool(handled)
        record["frames"] = frames
        record["ts"] = int(self.clock.time() * 1000)
        if route:
            record["route"] = clean_route(route)
        elif isinstance(req, Request):
            record["route"] = clean_route(req.route())
        if span is None and isinstance(req, Request):
            span = req.span
        if isinstance(span, Span):
            record["traceId"] = span.trace_id
            record["spanId"] = span.span_id
            self.tracer.force(span.trace)
        top = frames[-1] if frames else {}
        place = (kind, top.get("file"), top.get("line"))
        if isinstance(req, Request):
            first = req.first(place)
        else:
            with self._lock:
                first = place not in self._kinds
                if first:
                    if len(self._kinds) >= KINDS_MAX:
                        self._kinds.clear()
                    self._kinds.add(place)
        if first:
            record["first"] = True
        if fingerprint:
            parts = [scrub_name(one_line(p, 80)) for p in list(fingerprint)[:4] if isinstance(p, str) and p.strip()]
            parts = [p for p in parts if p]
            if parts:
                record["fingerprint"] = parts
        return record

    # ------------------------------------------------------------------------------------------- logs

    def log(self, level: Any, message: Any, attrs: Optional[Mapping[str, Any]] = None) -> bool:
        """One log line, with the trace and span open in this context. True when it was queued."""
        if not self.active:
            return False
        try:
            return self._log(level, message, attrs, self.clock.time() * 1000)
        except Exception:
            return False

    def _log(self, level: Any, message: Any, attrs: Optional[Mapping[str, Any]], ts: float) -> bool:
        body = scrub(one_line(message, 2000))[:1000].strip()
        if not body:
            return False
        record: Dict[str, Any] = {"ts": int(ts), "level": level_name(level, "info"), "body": body}
        kept = _scrubbed(pairs(attrs, 16, False, 200))
        if kept:
            record["attrs"] = kept
        span = current_span()
        if span is not None:
            record["traceId"] = span.trace_id
            record["spanId"] = span.span_id
        return self.transport.add("logs", record)

    def log_record(self, record: Any) -> None:
        """A logging.LogRecord as a log line; one with exc_info also as an error."""
        if not self.active or in_sender_thread():
            return
        try:
            try:
                body = record.getMessage()
            except Exception:
                body = text(getattr(record, "msg", ""), 1000)
            created = finite(getattr(record, "created", None))
            ts = created * 1000 if created is not None else self.clock.time() * 1000
            attrs = {"logger": text(getattr(record, "name", ""), 100)} if getattr(record, "name", None) else None
            self._log(getattr(record, "levelno", 20), body, attrs, ts)
            info = getattr(record, "exc_info", None)
            if isinstance(info, tuple) and len(info) == 3 and isinstance(info[1], Exception):
                self.capture_exception(info[1], handled=True, level=level_name(getattr(record, "levelno", 40), "error"), _tb=info[2])
        except Exception:
            pass

    # ------------------------------------------------------------------------------------------- metrics

    def metric(self, kind: str, name: Any, value: Any, unit: Any = None, tags: Optional[Mapping[str, Any]] = None) -> bool:
        """One metric point: a counter (summed per name, unit and tags until the next send), a gauge or a distribution."""
        if not self.active:
            return False
        try:
            good = metric_name(name)
            number = finite(value)
            if good is None or number is None or kind not in ("counter", "gauge", "distribution"):
                debug_line(self.debug, "metric left out: %r" % (text(name, 60),))
                return False
            kept = _scrubbed(pairs(tags, 8, True, 60))
            return self.transport.add_metric(kind, good, float(number), metric_unit(unit), kept, int(self.clock.time() * 1000))
        except Exception:
            return False

    # ------------------------------------------------------------------------------------------- check-ins

    def check_in(self, slug: Any, status: Any, id: Optional[str] = None, ms: Any = None, config: Optional[Mapping[str, Any]] = None) -> Optional[str]:
        """
        Reports a scheduled job's start ("in_progress"), end ("ok") or failure ("error"). Returns the id that ties a
        start to its end (a new one for a start without an id), or None when nothing was queued.
        """
        if not self.active:
            return None
        try:
            name = _SLUG_BAD.sub("-", str(slug).strip().lower()).strip("-")[:50] if isinstance(slug, str) else ""
            if not name or status not in ("in_progress", "ok", "error"):
                debug_line(self.debug, "check-in left out: slug %r, status %r" % (text(slug, 60), text(status, 20)))
                return None
            if isinstance(id, str) and _CHECKIN_ID.match(id):
                run_id: Optional[str] = id.lower()
            elif status == "in_progress":
                run_id = uuid.uuid4().hex
            else:
                run_id = None
            record: Dict[str, Any] = {"slug": name, "status": status, "ts": int(self.clock.time() * 1000)}
            if run_id:
                record["id"] = run_id
            duration = finite(ms)
            if duration is not None and duration >= 0:
                record["ms"] = int(round(duration))
            cfg = monitor_config(config)
            if cfg:
                record["config"] = cfg
            if self.transport.add("checkins", record, urgent=True):
                return run_id or ""
            return None
        except Exception:
            return None
