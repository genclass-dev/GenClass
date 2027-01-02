# Checks that need no exception: measured facts about server requests, reported as warnings with a fixed fingerprint.
# They are measurements with the thresholds below (README "Checks"), never a diagnosis; `checks=False` turns them off.
#
# - DuplicateRequest: two POST, PUT, PATCH or DELETE requests with the same method, path and query, body length and
#   client (the address, the first X-Forwarded-For hop when there is one, and the same Cookie and Authorization
#   headers, compared in memory and never sent), the second arriving while the first is in flight and at most
#   DUPLICATE_WINDOW_SECONDS after it, neither carrying an Idempotency-Key header. Reported when the second finishes,
#   at most once per REPORT_EVERY_SECONDS per method and route.
# - RequestStalled: a request that has not started its response STALL_SECONDS after it arrived. Reported by the
#   watchdog that runs in the sender thread while requests are in flight, at most once per REPORT_EVERY_SECONDS per
#   method and route: an endpoint that waits on purpose (long polling) must not fill the queue of errors.
#
# Invariants:
# - Memory is bounded: at most INFLIGHT_MAX requests are tracked (the rest are not checked), at most REPORTED_MAX routes
#   remembered for the rate limit.
# - Work per request is bounded: an arriving request looks at the identical requests in flight newest first and stops
#   at the first one older than the window (at most SCAN_MAX of them); leaving is one dictionary removal.
# - Time comes from the client's injected clock. Nothing here raises into the app.
# - The lock is re-entrant (a signal handler or a finalizer may run while its thread holds it). Each change under it is
#   one dictionary operation, and the requests in flight are read from a copy (one that a re-entered call changed
#   while it was being made is not looked at), so a call that re-enters between two steps finds every dictionary
#   whole and nothing raises; at worst a duplicate is missed or reported twice.

from __future__ import annotations

import itertools
import re
import threading
from typing import Any, Dict, List, Optional, Tuple

DUPLICATE_WINDOW_SECONDS = 2.0
REPORT_EVERY_SECONDS = 60.0
STALL_SECONDS = 30.0
INFLIGHT_MAX = 10000
REPORTED_MAX = 1000
#: Identical requests in flight an arriving request is compared with, newest first.
SCAN_MAX = 64

_LENGTH = re.compile(r"^[0-9]{1,20}$")


def duplicate_key(
    method: str,
    path: str,
    query: str,
    content_length: Any,
    transfer_encoding: Any,
    idempotency_key: Any,
    address: Any,
    forwarded_for: Any,
    cookie: Any,
    authorization: Any,
) -> Optional[Tuple[Any, ...]]:
    """What two requests must share to count as the same one sent twice; None when the request is not compared."""
    if idempotency_key:
        return None
    if transfer_encoding:
        # a streamed body has no length to compare
        return None
    length = str(content_length).strip()[:21] if content_length not in (None, "") else "0"
    if not _LENGTH.match(length):
        # not a length (the message reports it): not compared
        return None
    client = ""
    if isinstance(forwarded_for, str) and forwarded_for.strip():
        client = forwarded_for.split(",", 1)[0].strip()[:100]
    elif address:
        client = str(address)[:100]
    # the credentials only tell two clients behind one proxy apart; their hash stays in this process
    who = hash((str(cookie or "")[:8192], str(authorization or "")[:8192]))
    return ((method or "").upper(), (path or "")[:2000], (query or "")[:2000], length, client, who)


class Checks:
    """The checks of one client."""

    def __init__(self, client: Any) -> None:
        self._client = client
        self._lock = threading.RLock()
        self._inflight: Dict[int, Any] = {}
        # identical requests in flight by their key, in the order they arrived
        self._by_key: Dict[Tuple[Any, ...], Dict[int, Any]] = {}
        self._reported: Dict[Tuple[str, str], float] = {}

    def arrive(self, req: Any) -> None:
        """A request arrived: it is tracked, and compared with the identical requests in flight."""
        now = req.arrival
        with self._lock:
            if len(self._inflight) >= INFLIGHT_MAX:
                return
            self._inflight[id(req)] = req
            req.tracked = True
            key = req.dup_key
            if key is not None:
                same = self._by_key.setdefault(key, {})
                try:
                    # the newest SCAN_MAX, copied before they are looked at
                    newest = list(itertools.islice(reversed(same.values()), SCAN_MAX))
                except RuntimeError:
                    # changed meanwhile by a call that re-entered (dictionary changed size): not looked at this time
                    newest = []
                for other in newest:
                    gap = now - other.arrival
                    if gap > DUPLICATE_WINDOW_SECONDS:
                        # the ones before it arrived earlier still
                        break
                    if not other.done and gap >= 0:
                        req.dup_gap = gap
                        break
                same[id(req)] = req
        try:
            self._client.transport.watch(1)
        except Exception:
            pass

    def leave(self, req: Any) -> None:
        """A request finished: it is no longer tracked; a duplicate is reported now that its route is known."""
        if not req.tracked:
            return
        with self._lock:
            req.tracked = False
            self._inflight.pop(id(req), None)
            key = req.dup_key
            if key is not None:
                same = self._by_key.get(key)
                if same is not None:
                    same.pop(id(req), None)
                    # a leave that re-entered after the line above may have removed this dict (and an arrive put a new one)
                    if not same and self._by_key.get(key) is same:
                        self._by_key.pop(key, None)
        try:
            self._client.transport.watch(-1)
        except Exception:
            pass
        if req.dup_gap is not None:
            self._report_duplicate(req)

    def scan(self) -> int:
        """The watchdog: reports each request that has had no response for STALL_SECONDS. The number reported."""
        now = self._client.clock.monotonic()
        stalled: List[Any] = []
        with self._lock:
            for req in list(self._inflight.values()):
                if not req.responded and not req.stall_reported and not req.done and now - req.arrival >= STALL_SECONDS:
                    req.stall_reported = True
                    stalled.append(req)
        reported = 0
        for req in stalled:
            waited = now - req.arrival
            route = req.route()
            if not self._due("RequestStalled", "%s %s" % (req.method, route)):
                continue
            reported += 1
            self._client.capture_check(
                "RequestStalled",
                "%s %s: no response %d s after the request arrived" % (req.method, route, int(waited)),
                ["check", "request-stalled", "%s %s" % (req.method, route)],
                req,
            )
        return reported

    def _due(self, kind: str, name: str) -> bool:
        """Whether a check may report this method and route now: once per REPORT_EVERY_SECONDS."""
        now = self._client.clock.monotonic()
        with self._lock:
            last = self._reported.get((kind, name))
            if last is not None and now - last < REPORT_EVERY_SECONDS:
                return False
            if len(self._reported) >= REPORTED_MAX:
                self._reported.clear()
            self._reported[(kind, name)] = now
            return True

    def _report_duplicate(self, req: Any) -> None:
        route = req.route()
        name = "%s %s" % (req.method, route)
        if not self._due("DuplicateRequest", name):
            return
        length = req.dup_key[3] if req.dup_key else "0"
        self._client.capture_check(
            "DuplicateRequest",
            "%s: two requests with the same path, body length (%s bytes) and client arrived %.2f s apart, the second while the first was in flight; neither had an Idempotency-Key header"
            % (name, length, req.dup_gap or 0.0),
            ["check", "duplicate-request", name],
            req,
        )
