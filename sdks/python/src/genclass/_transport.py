# The sender: a bounded queue of records, and a daemon thread that posts them to the collector in
# `genclass-ingest/1` batches (docs/platform/PROTOCOL.md).
#
# Invariants:
# - Nothing here blocks the app or raises into it. `add` and its relatives take a lock for a few statements and
#   return; every request to the collector is made by the sender thread (or by `flush` when no thread can run).
# - Memory is bounded: QUEUE_MAX records of each kind wait at most, FOLD_MAX folded counters and gauges. What does
#   not fit is dropped and counted in `dropped`.
# - A request holds at most LIMITS records of each kind, at most MAX_DECODED bytes of JSON and MAX_BODY bytes as
#   sent; a batch over a size is split in two. A body over GZIP_OVER bytes is sent gzip-compressed.
# - 429: what is held is dropped and nothing is sent for Retry-After seconds. 503, another 5xx, a timeout or a
#   network error: the batch is sent once more after a wait, then dropped. Any other refusal drops the batch. No
#   batch is sent more than twice.
# - FAILS_MAX failed requests in a row stop the sender: what is held is dropped, new records are dropped as they
#   arrive, and nothing is sent for STOP_SECONDS (doubling per stop in a row, at most STOP_MAX_SECONDS). After that
#   one request is tried; if it fails the sender stops again.
# - Redirects are never followed, so the project key goes only to the configured collector.
# - Time comes from the injected Clock. `step` does one pass with no sleep in it, so tests drive it directly.
# - The lock is re-entrant, so a thread never waits on itself: a signal handler (Python runs it in the main thread,
#   between two steps of whatever that thread was doing) or a finalizer may log, count, end a span or flush while its
#   thread is in the middle of a change here. Such a call never touches the state: it is held in `_later` (at most
#   LATER_MAX calls; the rest are dropped and counted) and applied when the change in progress ends, before the lock
#   is let go. A flush or close made that way returns at once (flush returns False): a wait would hand the lock to the
#   sender thread in the middle of the change.

from __future__ import annotations

import gzip
import json
import os
import threading
import time
import urllib.error
import urllib.request
import weakref
from collections import deque
from email.utils import parsedate_to_datetime
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

from ._util import Clock, debug, reentry_check
from ._version import SDK

SCHEMA = "genclass-ingest/1"

# Records of each kind one request may carry (model.ts LIMITS).
LIMITS: Dict[str, int] = {"errors": 20, "spans": 500, "logs": 500, "metrics": 500, "checkins": 20, "sessions": 50}
# Records of each kind that may wait to be sent.
QUEUE_MAX: Dict[str, int] = {"errors": 100, "spans": 2000, "logs": 2000, "metrics": 2000, "checkins": 100}
# Distinct counters and gauges (a name with its unit and tags) folded between two sends.
FOLD_MAX = 2000
MAX_BODY = 1024 * 1024
MAX_DECODED = 4 * 1024 * 1024
GZIP_OVER = 1024
# Seconds until a batch that holds an error or a check-in, or is full, is sent.
URGENT_SECONDS = 1.0
# Seconds before the one retry after a timeout, a network error or a 5xx with no Retry-After.
RETRY_SECONDS = 1.0
# Seconds of back-off after a 429 or a 503 with no Retry-After header.
BACKOFF_SECONDS = 60.0
BACKOFF_MAX_SECONDS = 300.0
FAILS_MAX = 3
STOP_SECONDS = 300.0
STOP_MAX_SECONDS = 3600.0
# Batches one pass of the sender may send.
STEP_BATCHES = 10
# Seconds between two looks at the requests in flight (the client's watchdog), while there are any.
TICK_SECONDS = 1.0
HTTP_TIMEOUT_SECONDS = 5.0
# Calls held while a change they re-entered is in progress (see the header).
LATER_MAX = 1000

_KINDS = ("errors", "spans", "logs", "metrics", "checkins")
_RETRYABLE = frozenset([0, 408, 500, 502, 503, 504])

_sender = threading.local()


def in_sender_thread() -> bool:
    """True in the SDK's own sender thread: its requests to the collector are never traced."""
    return bool(getattr(_sender, "active", False))


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is an error: the key is sent to the configured collector and nowhere else."""

    def redirect_request(self, req: Any, fp: Any, code: Any, msg: Any, headers: Any, newurl: Any) -> None:
        return None


class _Body:
    __slots__ = ("data", "gzip", "records")

    def __init__(self, data: bytes, gzipped: bool, records: int) -> None:
        self.data = data
        self.gzip = gzipped
        self.records = records


_transports: "weakref.WeakSet[Transport]" = weakref.WeakSet()


def _after_fork_in_child() -> None:
    for transport in list(_transports):
        try:
            transport._reset_after_fork()
        except Exception:
            pass


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork_in_child)


class Transport:
    """The queue and the sender thread of one client."""

    def __init__(
        self,
        url: str,
        key: str,
        head: Dict[str, Any],
        flush_seconds: float,
        clock: Clock,
        debug_on: bool = False,
        thread: bool = True,
        tick: Optional[Callable[[], None]] = None,
        timeout: float = HTTP_TIMEOUT_SECONDS,
    ) -> None:
        self._url = url
        self._key = key
        self._head = dict(head)
        self._flush_seconds = min(3600.0, max(0.05, float(flush_seconds)))
        self._clock = clock
        self._debug = debug_on
        self._use_thread = thread
        self._tick = tick
        self._timeout = timeout
        # No system proxy lookup (on macOS it is not safe after a fork); the proxy variables of the environment apply.
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler(urllib.request.getproxies_environment()), _NoRedirect())
        self._new_lock()
        #: Calls that re-entered a change in progress on the same thread, applied when it ends (see the header).
        self._later: Deque[Tuple[Any, ...]] = deque()
        self._later_lost = 0
        self._q: Dict[str, Deque[Dict[str, Any]]] = {kind: deque() for kind in _KINDS}
        self._counters: Dict[Tuple[Any, ...], List[float]] = {}
        self._gauges: Dict[Tuple[Any, ...], List[float]] = {}
        self._sessions: Dict[str, List[float]] = {}
        self._due: Optional[float] = None
        self._force = False
        self._sending = False
        self._hold_until = 0.0
        self._retry: Optional[_Body] = None
        self._fails = 0
        self._stopped = False
        self._pause = STOP_SECONDS
        self._watching = 0
        self._thread: Optional[threading.Thread] = None
        self._closed = False
        #: Records dropped by kind, since the client was made.
        self.dropped: Dict[str, int] = {}
        #: Requests made to the collector, and those it accepted.
        self.requests = 0
        self.accepted = 0
        _transports.add(self)

    # ------------------------------------------------------------------------------------------- adding

    def add(self, kind: str, record: Dict[str, Any], urgent: bool = False) -> bool:
        """
        Queues one record of a kind. False when it was dropped (the queue is full, or the sender has stopped). A call
        that re-entered a change in progress is held until the change ends (True unless too many are held).
        """
        try:
            if self._reentered():
                return self._defer(("add", kind, record, urgent))
            with self._cond:
                try:
                    ok = self._add_locked(kind, record, urgent)
                finally:
                    self._settle_locked()
            self._settle()
            self._ensure_thread()
            return ok
        except Exception:
            return False

    def add_metric(self, kind: str, name: str, value: float, unit: Optional[str], tags: Dict[str, str], ts: int) -> bool:
        """
        One metric point. A counter is summed and a gauge keeps its last value, per name, unit and tags, until the
        next send; a distribution's points are sent one by one.
        """
        try:
            if self._reentered():
                return self._defer(("metric", kind, name, value, unit, tags, ts))
            with self._cond:
                try:
                    ok = self._metric_locked(kind, name, value, unit, tags, ts)
                finally:
                    self._settle_locked()
            self._settle()
            self._ensure_thread()
            return ok
        except Exception:
            return False

    def add_session(self, status: str, ts: int) -> bool:
        """Counts one session that ended with a status; the counts are sent as one record per status."""
        try:
            if self._reentered():
                return self._defer(("session", status, ts))
            with self._cond:
                try:
                    ok = self._session_locked(status, ts)
                finally:
                    self._settle_locked()
            self._settle()
            self._ensure_thread()
            return ok
        except Exception:
            return False

    def watch(self, delta: int) -> None:
        """A request came into flight (+1) or left it (-1): while there are any, the sender thread ticks every second."""
        try:
            if self._reentered():
                self._defer(("watch", delta))
                return
            with self._cond:
                try:
                    self._watch_locked(delta)
                finally:
                    self._settle_locked()
            self._settle()
            if delta > 0:
                self._ensure_thread()
        except Exception:
            pass

    def pending(self) -> int:
        """Records that wait to be sent."""
        if self._reentered():
            return self._pending_locked() + len(self._later)
        with self._cond:
            self._settle_locked()
            return self._pending_locked()

    # ------------------------------------------------------------------------------------------- sending

    def step(self, force: bool = False) -> None:
        """
        One pass of the sender, with no sleep in it: nothing while a back-off or a stop lasts; else the retry that is
        due, then every batch that is due (all of them with force), at most STEP_BATCHES. Nothing when it re-entered a
        change in progress: the sender's next pass does the work.
        """
        if self._reentered():
            return
        now = self._clock.monotonic()
        with self._cond:
            try:
                if self._sending or now < self._hold_until:
                    return
                self._stopped = False
                retry = self._retry
                self._retry = None
                due = force or self._force or (self._due is not None and now >= self._due)
                if retry is None and not due:
                    return
                self._sending = True
            finally:
                self._settle_locked()
        try:
            go = True
            if retry is not None:
                go = self._deliver(retry, True)
            sent = 0
            while go and due and sent < STEP_BATCHES:
                with self._cond:
                    try:
                        payload = self._take_locked()
                    finally:
                        self._settle_locked()
                if payload is None:
                    break
                sent += 1
                bodies = self._encode(payload)
                for i, body in enumerate(bodies):
                    go = self._deliver(body, False)
                    if not go:
                        # a batch that was split: the parts after the one that failed are not kept
                        self._drop("records", sum(b.records for b in bodies[i + 1 :]))
                        break
        finally:
            with self._cond:
                try:
                    self._sending = False
                    self._settle_locked()
                    if self._pending_locked() == 0:
                        self._due = None
                        self._force = False
                    elif self._due is None or self._due <= now:
                        self._due = self._clock.monotonic() + (0.0 if self._force else self._flush_seconds)
                    self._cond.notify_all()
                finally:
                    self._settle_locked()

    def flush(self, timeout: float = 2.0) -> bool:
        """
        Sends what is held now and waits at most `timeout` seconds for it. True when nothing is left to send and no
        record was dropped meanwhile; False when the wait ran out, a back-off holds the sender, the sender is stopped
        after failures, or records were dropped. A flush that re-entered a change in progress (a signal handler) only
        asks for a send when the change ends and returns False at once: it cannot wait.
        """
        if self._reentered():
            self._defer(("flush",))
            return False
        try:
            # the wait is real time, whatever clock the records use
            deadline = time.monotonic() + max(0.0, float(timeout))
            with self._cond:
                try:
                    self._settle_locked()
                    before = sum(self.dropped.values())
                    if self._idle_locked():
                        return self._delivered_locked(before)
                    self._force = True
                    self._cond.notify_all()
                finally:
                    self._settle_locked()
            self._settle()
            self._ensure_thread()
            thread = self._thread
            if thread is None or not thread.is_alive():
                # no thread can run (the interpreter is shutting down): one pass here, bounded by the request timeout
                saved = self._timeout
                was = in_sender_thread()
                self._timeout = max(0.1, min(saved, float(timeout)))
                _sender.active = True
                try:
                    self.step(True)
                finally:
                    self._timeout = saved
                    _sender.active = was
                with self._cond:
                    self._settle_locked()
                    return self._idle_locked() and self._delivered_locked(before)
            with self._cond:
                while True:
                    # what a signal handler or a finalizer held meanwhile is added before the look
                    self._settle_locked()
                    if self._idle_locked():
                        return self._delivered_locked(before)
                    left = deadline - time.monotonic()
                    if left <= 0 or (not self._sending and self._hold_until - self._clock.monotonic() > left):
                        return False
                    self._cond.wait(min(0.05, max(0.001, left)))
        except Exception:
            return False
        finally:
            self._settle()

    def close(self, timeout: float = 2.0) -> None:
        """
        Sends what is held (bounded by `timeout`), then ends the sender thread. Later records are dropped. A close that
        re-entered a change in progress (a signal handler) cannot wait: the sender stops when the change ends, and what
        is held then is not sent.
        """
        if self._reentered():
            self._defer(("close",))
            return
        try:
            self.flush(timeout)
        except Exception:
            pass
        with self._cond:
            try:
                self._closed = True
                self._cond.notify_all()
            finally:
                self._settle_locked()
        self._settle()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            try:
                thread.join(0.5)
            except Exception:
                pass

    # ------------------------------------------------------------------------------------------- inside

    def _new_lock(self) -> None:
        lock = threading.RLock()
        self._cond = threading.Condition(lock)
        #: True when this thread holds the lock already: the call re-entered a change in progress.
        self._reentered = reentry_check(lock)

    def _defer(self, call: Tuple[Any, ...]) -> bool:
        """
        A call that re-entered a change in progress on this thread (only that thread holds the lock, so only it and
        what interrupts it reach here): held, to be applied when the change ends. False when LATER_MAX calls are held
        already; it is dropped and counted then.
        """
        if len(self._later) >= LATER_MAX:
            self._later_lost += 1
            return False
        self._later.append(call)
        return True

    def _settle_locked(self) -> None:
        """Ends a change: the calls that re-entered it are applied now, still under the lock."""
        if self._later or self._later_lost:
            self._drain_locked()

    def _settle(self) -> None:
        """
        With the lock let go: applies the calls that re-entered a change after its last look at `_later` and before
        the lock was let go. Does nothing in a call that is itself re-entered.
        """
        while (self._later or self._later_lost) and not self._reentered():
            with self._cond:
                self._drain_locked()

    def _drain_locked(self) -> None:
        """Applies the held calls in order (one that re-enters meanwhile joins them), then counts those dropped."""
        later = self._later
        while later:
            try:
                self._apply_locked(later.popleft())
            except Exception:
                pass
        lost = self._later_lost
        if lost:
            # less what was read, not zero: a call that re-enters between the two lines keeps its count
            self._later_lost -= lost
            self._count_drop("records", lost)

    def _apply_locked(self, call: Tuple[Any, ...]) -> None:
        what = call[0]
        if what == "add":
            self._add_locked(call[1], call[2], call[3])
        elif what == "metric":
            self._metric_locked(call[1], call[2], call[3], call[4], call[5], call[6])
        elif what == "session":
            self._session_locked(call[1], call[2])
        elif what == "watch":
            self._watch_locked(call[1])
        elif what == "flush":
            self._force = True
            self._cond.notify_all()
        elif what == "close":
            self._closed = True
            self._cond.notify_all()

    def _add_locked(self, kind: str, record: Dict[str, Any], urgent: bool) -> bool:
        if not self._open_locked():
            self._count_drop(kind, 1)
            return False
        queue = self._q[kind]
        if len(queue) >= QUEUE_MAX[kind]:
            self._count_drop(kind, 1)
            return False
        queue.append(record)
        self._schedule_locked(urgent or len(queue) >= LIMITS[kind])
        return True

    def _metric_locked(self, kind: str, name: str, value: float, unit: Optional[str], tags: Dict[str, str], ts: int) -> bool:
        if not self._open_locked():
            self._count_drop("metrics", 1)
            return False
        if kind == "distribution":
            queue = self._q["metrics"]
            if len(queue) >= QUEUE_MAX["metrics"]:
                self._count_drop("metrics", 1)
                return False
            point: Dict[str, Any] = {"name": name, "type": "distribution", "value": value, "ts": ts}
            if unit:
                point["unit"] = unit
            if tags:
                point["tags"] = tags
            queue.append(point)
            self._schedule_locked(len(queue) >= LIMITS["metrics"])
            return True
        folded = self._counters if kind == "counter" else self._gauges
        key = (name, unit, tuple(sorted(tags.items())))
        held = folded.get(key)
        if held is None:
            if len(folded) >= FOLD_MAX:
                self._count_drop("metrics", 1)
                return False
            folded[key] = [value, ts]
        else:
            held[0] = held[0] + value if kind == "counter" else value
            held[1] = ts
        self._schedule_locked(False)
        return True

    def _session_locked(self, status: str, ts: int) -> bool:
        if not self._open_locked():
            self._count_drop("sessions", 1)
            return False
        held = self._sessions.get(status)
        if held is None:
            self._sessions[status] = [1, ts]
        else:
            held[0] += 1
            held[1] = ts
        self._schedule_locked(False)
        return True

    def _watch_locked(self, delta: int) -> None:
        before = self._watching
        self._watching = max(0, before + delta)
        if before == 0 and self._watching > 0:
            self._cond.notify_all()

    def _drop(self, kind: str, n: int) -> None:
        """Counts records dropped by the sender, outside a change."""
        with self._cond:
            try:
                self._count_drop(kind, n)
            finally:
                self._settle_locked()

    def _open_locked(self) -> bool:
        """False while the sender is closed or stopped; a stop that has run out ends here."""
        if self._closed:
            return False
        if self._stopped:
            if self._clock.monotonic() < self._hold_until:
                return False
            self._stopped = False
        return True

    def _count_drop(self, kind: str, n: int) -> None:
        if n > 0:
            self.dropped[kind] = self.dropped.get(kind, 0) + n

    def _pending_locked(self) -> int:
        return sum(len(q) for q in self._q.values()) + len(self._counters) + len(self._gauges) + len(self._sessions)

    def _idle_locked(self) -> bool:
        return self._pending_locked() == 0 and self._retry is None and not self._sending

    def _delivered_locked(self, dropped_before: int) -> bool:
        """Nothing was dropped since `dropped_before` was counted, and the sender is not stopped."""
        if self._stopped and self._clock.monotonic() < self._hold_until:
            return False
        return sum(self.dropped.values()) == dropped_before

    def _schedule_locked(self, early: bool) -> None:
        due = self._clock.monotonic() + (min(URGENT_SECONDS, self._flush_seconds) if early else self._flush_seconds)
        if self._due is None or due < self._due:
            self._due = due
            self._cond.notify_all()

    def _take_locked(self) -> Optional[Dict[str, Any]]:
        """The next batch as a request body, at most LIMITS of each kind; None when nothing is held."""
        payload: Dict[str, Any] = dict(self._head)
        total = 0
        for kind in ("errors", "spans", "logs", "checkins"):
            queue = self._q[kind]
            if queue:
                taken = [queue.popleft() for _ in range(min(len(queue), LIMITS[kind]))]
                payload[kind] = taken
                total += len(taken)
        metrics: List[Dict[str, Any]] = []
        for folded, kind in ((self._counters, "counter"), (self._gauges, "gauge")):
            while folded and len(metrics) < LIMITS["metrics"]:
                key, (value, ts) = folded.popitem()
                point: Dict[str, Any] = {"name": key[0], "type": kind, "value": value, "ts": int(ts)}
                if key[1]:
                    point["unit"] = key[1]
                if key[2]:
                    point["tags"] = dict(key[2])
                metrics.append(point)
        queue = self._q["metrics"]
        while queue and len(metrics) < LIMITS["metrics"]:
            metrics.append(queue.popleft())
        if metrics:
            payload["metrics"] = metrics
            total += len(metrics)
        if self._sessions:
            payload["sessions"] = [{"status": status, "count": int(count), "ts": int(ts)} for status, (count, ts) in self._sessions.items()]
            total += len(self._sessions)
            self._sessions = {}
        return payload if total else None

    def _encode(self, payload: Dict[str, Any]) -> List[_Body]:
        """A batch as one request body, or as several when it is over a size limit; a record that alone is over one is dropped."""
        records = sum(len(payload[kind]) for kind in LIMITS if kind in payload)
        try:
            raw = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("ascii")
        except Exception:
            self._drop("records", records)
            return []
        gzipped = len(raw) > GZIP_OVER
        data = gzip.compress(raw, 6, mtime=0) if gzipped else raw
        if len(raw) <= MAX_DECODED and len(data) <= MAX_BODY:
            return [_Body(data, gzipped, records)]
        if records <= 1:
            self._drop("records", records)
            return []
        first: Dict[str, Any] = {}
        second: Dict[str, Any] = {}
        for name, value in payload.items():
            if name in LIMITS:
                half = (len(value) + 1) // 2
                if value[:half]:
                    first[name] = value[:half]
                if value[half:]:
                    second[name] = value[half:]
            else:
                first[name] = value
                second[name] = value
        out: List[_Body] = []
        for part in (first, second):
            if any(kind in part for kind in LIMITS):
                out.extend(self._encode(part))
        return out

    def _post(self, body: _Body) -> Tuple[int, Optional[float]]:
        """One request. The answer's status (0 when there was none) and its Retry-After in seconds."""
        headers = {"content-type": "application/json", "authorization": "Bearer " + self._key, "user-agent": SDK}
        if body.gzip:
            headers["content-encoding"] = "gzip"
        self.requests += 1
        try:
            request = urllib.request.Request(self._url, data=body.data, headers=headers, method="POST")
            with self._opener.open(request, timeout=self._timeout) as response:
                response.read(65536)
                return int(response.status), None
        except urllib.error.HTTPError as error:
            try:
                wait = self._retry_after(error.headers.get("retry-after") if error.headers is not None else None)
                error.close()
            except Exception:
                wait = None
            return int(error.code), wait
        except Exception:
            return 0, None

    def _retry_after(self, value: Any) -> Optional[float]:
        """A Retry-After header (seconds, or a date) as seconds from now, at most BACKOFF_MAX_SECONDS."""
        if not isinstance(value, str) or not value.strip():
            return None
        s = value.strip()[:64]
        seconds: Optional[float] = None
        if s.isdigit():
            seconds = float(int(s))
        else:
            try:
                seconds = parsedate_to_datetime(s).timestamp() - self._clock.time()
            except Exception:
                seconds = None
        if seconds is None:
            return None
        return min(BACKOFF_MAX_SECONDS, max(1.0, seconds))

    def _deliver(self, body: _Body, retried: bool) -> bool:
        """Sends one body and applies the answer. True when the sender may go on with the next batch."""
        status, wait = self._post(body)
        now = self._clock.monotonic()
        with self._cond:
            try:
                return self._answer_locked(body, retried, status, wait, now)
            finally:
                self._settle_locked()

    def _answer_locked(self, body: _Body, retried: bool, status: int, wait: Optional[float], now: float) -> bool:
        """Applies the collector's answer to one body. True when the sender may go on with the next batch."""
        if 200 <= status < 300:
            self.accepted += 1
            self._fails = 0
            self._pause = STOP_SECONDS
            debug(self._debug, "sent %d records" % body.records)
            return True
        if status == 429:
            # slow down: what is held is dropped, and nothing is sent for a while
            self._count_drop("records", body.records + self._clear_locked())
            self._hold_until = now + (wait if wait is not None else BACKOFF_SECONDS)
            debug(self._debug, "the collector answered 429; waiting %.0f s" % (self._hold_until - now))
            return False
        self._fails += 1
        if self._fails >= FAILS_MAX:
            self._count_drop("records", body.records + self._clear_locked())
            self._stopped = True
            self._hold_until = now + self._pause
            debug(self._debug, "%d requests failed in a row (last status %d); stopped for %.0f s" % (self._fails, status, self._pause))
            self._pause = min(STOP_MAX_SECONDS, self._pause * 2)
            return False
        self._hold_until = now + (wait if wait is not None else (BACKOFF_SECONDS if status == 503 else RETRY_SECONDS))
        if status in _RETRYABLE and not retried:
            self._retry = body
            debug(self._debug, "request failed (status %d); one retry in %.0f s" % (status, self._hold_until - now))
            return False
        self._count_drop("records", body.records)
        debug(self._debug, "request failed (status %d); %d records dropped" % (status, body.records))
        return False

    def _clear_locked(self) -> int:
        """Drops everything that is held. The number of records dropped."""
        n = self._pending_locked() + (self._retry.records if self._retry is not None else 0)
        for queue in self._q.values():
            queue.clear()
        self._counters.clear()
        self._gauges.clear()
        self._sessions.clear()
        self._retry = None
        self._due = None
        self._force = False
        return n

    def _wait_locked(self) -> Optional[float]:
        """Seconds the sender thread may sleep; None until something is added."""
        now = self._clock.monotonic()
        waits: List[float] = []
        if self._retry is not None:
            waits.append(self._hold_until - now)
        elif self._force and self._pending_locked():
            waits.append(self._hold_until - now)
        elif self._due is not None:
            waits.append(max(self._due, self._hold_until) - now)
        if self._watching > 0 and self._tick is not None:
            waits.append(TICK_SECONDS)
        return max(0.0, min(waits)) if waits else None

    def _ensure_thread(self) -> None:
        if not self._use_thread or self._closed:
            return
        thread = self._thread
        if thread is not None and thread.is_alive():
            return
        if self._reentered():
            # in the middle of a change on this thread: the call that is making it starts the thread when it ends
            return
        with self._cond:
            try:
                thread = self._thread
                if self._closed or (thread is not None and thread.is_alive()):
                    return
                try:
                    thread = threading.Thread(target=self._run, name="genclass-sender", daemon=True)
                    thread.start()
                    self._thread = thread
                except Exception:
                    # a thread cannot start while the interpreter shuts down: flush sends from the caller then
                    self._thread = None
            finally:
                self._settle_locked()

    def _run(self) -> None:
        _sender.active = True
        while True:
            try:
                with self._cond:
                    try:
                        # what re-entered the last change on this thread, after its last look, is added first
                        self._settle_locked()
                        if self._closed:
                            return
                        wait = self._wait_locked()
                        if wait is None:
                            self._cond.wait()
                        elif wait > 0:
                            self._cond.wait(wait)
                        if self._closed:
                            return
                    finally:
                        self._settle_locked()
                if self._tick is not None:
                    try:
                        self._tick()
                    except Exception:
                        pass
                self.step()
            except Exception:
                # the sender never dies of its own error; a short wait keeps a repeating one from spinning
                try:
                    with self._cond:
                        self._cond.wait(1.0)
                except Exception:
                    return

    def _reset_after_fork(self) -> None:
        """In a forked child: fresh locks, no thread, and nothing held (the parent sends its own records)."""
        self._new_lock()
        self._later.clear()
        self._later_lost = 0
        self._thread = None
        self._sending = False
        self._watching = 0
        self._retry = None
        self._due = None
        self._force = False
        for queue in self._q.values():
            queue.clear()
        self._counters.clear()
        self._gauges.clear()
        self._sessions.clear()
