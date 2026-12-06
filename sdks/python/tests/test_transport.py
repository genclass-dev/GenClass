# The sender: protocol body and headers, gzip, per-request limits, splitting, back-off on 429 and 503, the one retry,
# the stop after three failures, no redirects, bounded queues and a bounded flush.

from __future__ import annotations

import gzip
import json
import os
import signal
import subprocess
import sys
import time
import unittest
from email.utils import formatdate

from collector_stub import HERE, KEY, SRC, FakeClock, Stub, closed_port

from genclass import _transport
from genclass._transport import Transport
from genclass._version import SDK

HEAD = {"schema": "genclass-ingest/1", "source": "python", "sdk": SDK, "platform": "python", "service": "api"}


def error(i: int, pad: int = 0) -> dict:
    return {"type": "ValueError", "message": "boom %d %s" % (i, "x" * pad), "level": "error", "frames": [], "ts": 1}


class TransportBodyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()

    def tearDown(self) -> None:
        self.stub.close()

    def transport(self, **kw: object) -> Transport:
        return Transport(self.stub.url + "/v1/ingest", KEY, HEAD, 5, self.clock, thread=False, **kw)  # type: ignore[arg-type]

    def test_body_is_the_protocol_with_the_key_in_the_header(self) -> None:
        t = self.transport()
        self.assertTrue(t.add("errors", error(1)))
        t.step(force=True)
        self.assertEqual(len(self.stub.requests), 1)
        req = self.stub.requests[0]
        self.assertEqual(req["path"], "/v1/ingest")
        self.assertEqual(req["headers"]["authorization"], "Bearer " + KEY)
        self.assertEqual(req["headers"]["content-type"], "application/json")
        self.assertEqual(req["headers"]["user-agent"], SDK)
        body = req["body"]
        self.assertEqual(body["schema"], "genclass-ingest/1")
        self.assertEqual(body["source"], "python")
        self.assertEqual(body["service"], "api")
        self.assertNotIn("token", body)
        self.assertEqual(body["errors"][0]["message"], "boom 1 ")
        self.assertEqual(t.accepted, 1)

    def test_gzip_only_over_one_kib(self) -> None:
        t = self.transport()
        t.add("errors", error(1))
        t.step(force=True)
        small = self.stub.requests[0]
        self.assertNotIn("content-encoding", small["headers"])
        self.assertLessEqual(small["size"], _transport.GZIP_OVER)
        t.add("errors", error(2, pad=3000))
        t.step(force=True)
        big = self.stub.requests[1]
        self.assertEqual(big["headers"].get("content-encoding"), "gzip")
        self.assertEqual(json.loads(gzip.decompress(big["raw"]))["errors"][0]["type"], "ValueError")

    def test_per_request_limits(self) -> None:
        t = self.transport()
        for i in range(45):
            t.add("errors", error(i))
        for i in range(600):
            t.add("spans", {"traceId": "a" * 32, "spanId": "%016x" % (i + 1), "name": "s", "kind": "internal", "start": 1, "ms": 1, "status": "ok"})
        t.step(force=True)
        self.assertEqual(len(self.stub.records("errors")), 45)
        self.assertEqual(len(self.stub.records("spans")), 600)
        for req in self.stub.requests:
            self.assertLessEqual(len(req["body"].get("errors") or []), 20)
            self.assertLessEqual(len(req["body"].get("spans") or []), 500)

    def test_a_body_over_the_size_limit_is_split_and_a_record_alone_over_it_is_dropped(self) -> None:
        saved = (_transport.MAX_BODY, _transport.MAX_DECODED, _transport.GZIP_OVER)
        _transport.MAX_BODY, _transport.MAX_DECODED, _transport.GZIP_OVER = 4000, 4000, 10**9
        try:
            t = self.transport()
            for i in range(10):
                t.add("errors", error(i, pad=900))
            t.add("errors", error(99, pad=5000))
            t.step(force=True)
        finally:
            _transport.MAX_BODY, _transport.MAX_DECODED, _transport.GZIP_OVER = saved
        got = self.stub.records("errors")
        self.assertEqual(sorted(int(e["message"].split()[1]) for e in got), list(range(10)))
        self.assertGreater(len(self.stub.requests), 2)
        for req in self.stub.requests:
            self.assertLessEqual(req["size"], 4000)
        self.assertEqual(t.dropped.get("records"), 1)

    def test_queues_are_bounded(self) -> None:
        t = self.transport()
        for i in range(_transport.QUEUE_MAX["logs"] + 5):
            t.add("logs", {"ts": 1, "level": "info", "body": "x"})
        self.assertEqual(t.dropped.get("logs"), 5)
        self.assertEqual(t.pending(), _transport.QUEUE_MAX["logs"])

    def test_redirects_are_not_followed(self) -> None:
        other = Stub()
        try:
            self.stub.answers = [(307, {"location": other.url + "/v1/ingest"})]
            t = self.transport()
            t.add("errors", error(1))
            t.step(force=True)
            time.sleep(0.1)
            self.assertEqual(len(other.requests), 0)
            self.assertEqual(len(self.stub.requests), 1)
        finally:
            other.close()


class TransportBackoffTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()
        self.t = Transport(self.stub.url + "/v1/ingest", KEY, HEAD, 5, self.clock, thread=False)

    def tearDown(self) -> None:
        self.stub.close()

    def test_429_drops_what_is_held_and_waits_retry_after(self) -> None:
        self.stub.answers = [(429, {"retry-after": "30"})]
        self.t.add("errors", error(1))
        self.t.add("logs", {"ts": 1, "level": "info", "body": "held"})
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 1)
        self.assertEqual(self.t.pending(), 0)
        self.assertEqual(self.t.dropped.get("records"), 2)
        self.t.add("errors", error(2))
        self.clock.advance(29)
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 1, "nothing is sent while Retry-After lasts")
        self.clock.advance(2)
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 2)
        self.assertEqual(self.stub.requests[1]["body"]["errors"][0]["message"], "boom 2 ")

    def test_retry_after_as_a_date(self) -> None:
        when = formatdate(self.clock.time() + 120, usegmt=True)
        self.stub.answers = [(429, {"retry-after": when})]
        self.t.add("errors", error(1))
        self.t.step(force=True)
        self.t.add("errors", error(2))
        self.clock.advance(100)
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 1)
        self.clock.advance(25)
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 2)

    def test_503_is_retried_once_after_retry_after_then_dropped(self) -> None:
        self.stub.answers = [(503, {"retry-after": "10"}), (503, {"retry-after": "10"})]
        self.t.add("errors", error(1))
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 1)
        self.clock.advance(5)
        self.t.step()
        self.assertEqual(len(self.stub.requests), 1, "the retry waits for Retry-After")
        self.clock.advance(6)
        self.t.step()
        self.assertEqual(len(self.stub.requests), 2)
        self.assertEqual(self.stub.requests[1]["body"]["errors"][0]["message"], "boom 1 ")
        self.clock.advance(60)
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 2, "at most one retry")
        self.assertEqual(self.t.dropped.get("records"), 1)

    def test_a_retry_that_succeeds_delivers_the_batch(self) -> None:
        self.stub.answers = [(503, {})]
        self.t.add("errors", error(1))
        self.t.step(force=True)
        self.clock.advance(_transport.BACKOFF_SECONDS + 1)
        self.t.step()
        self.assertEqual([r["status"] for r in self.stub.requests], [503, 202])
        self.assertEqual(self.t.dropped, {})

    def test_three_failures_in_a_row_stop_the_sender(self) -> None:
        port = closed_port()
        t = Transport("http://127.0.0.1:%d/v1/ingest" % port, KEY, HEAD, 5, self.clock, thread=False, timeout=1.0)
        t.add("errors", error(1))
        t.step(force=True)  # failure 1, kept for one retry
        self.clock.advance(_transport.RETRY_SECONDS + 0.1)
        t.step()  # failure 2 (the retry), dropped
        t.add("errors", error(2))
        self.clock.advance(_transport.RETRY_SECONDS + 0.1)
        t.step(force=True)  # failure 3: stop
        self.assertEqual(t.requests, 3)
        self.assertFalse(t.add("errors", error(3)), "records are dropped while stopped")
        self.clock.advance(_transport.STOP_SECONDS - 10)
        t.step(force=True)
        self.assertEqual(t.requests, 3)
        self.clock.advance(20)
        self.assertTrue(t.add("errors", error(4)))
        t.step(force=True)
        self.assertEqual(t.requests, 4, "one request is tried after the stop")

    def test_other_refusals_drop_the_batch_without_a_retry(self) -> None:
        self.stub.answers = [(400, {})]
        self.t.add("errors", error(1))
        self.t.step(force=True)
        self.clock.advance(10)
        self.t.step(force=True)
        self.assertEqual(len(self.stub.requests), 1)
        self.assertEqual(self.t.dropped.get("records"), 1)


class TransportThreadTest(unittest.TestCase):
    def test_flush_waits_for_the_sender_thread(self) -> None:
        stub = Stub()
        try:
            t = Transport(stub.url + "/v1/ingest", KEY, HEAD, 60, FakeClock())
            t.add("logs", {"ts": 1, "level": "info", "body": "a"})
            self.assertTrue(t.flush(5))
            self.assertEqual(len(stub.records("logs")), 1)
            thread = t._thread
            self.assertIsNotNone(thread)
            assert thread is not None
            self.assertTrue(thread.daemon)
            t.close(1)
            self.assertFalse(t.add("logs", {"ts": 1, "level": "info", "body": "b"}))
        finally:
            stub.close()

    def test_flush_is_bounded_when_the_collector_does_not_answer(self) -> None:
        stub = Stub(delay=3.0)
        try:
            t = Transport(stub.url + "/v1/ingest", KEY, HEAD, 60, FakeClock())
            t.add("logs", {"ts": 1, "level": "info", "body": "a"})
            start = time.monotonic()
            self.assertFalse(t.flush(0.5))
            self.assertLess(time.monotonic() - start, 1.5)
        finally:
            stub.close()


# Run in a child process: a deadlock there cannot hang the suite (the child is killed with SIGKILL at the timeout; a
# SIGTERM would only run the same handler again).
REENTRY_SCRIPT = r"""
import json, logging, signal, sys, time
import genclass
from genclass import _trace
from collector_stub import KEY, Stub

def owned(lock):
    check = getattr(lock, "_is_owned", None)
    return bool(check()) if check is not None else bool(lock.locked())

stub = Stub()
client = genclass.Client(key=KEY, endpoint=stub.url, flush_seconds=60, traces_sample_rate=1.0, checks=False).install()
t, tracer = client.transport, client.tracer
log = logging.getLogger("reentry")
log.propagate = False
log.addHandler(genclass.logging_handler())
took, held = [], []

def on_term(signum, frame):
    start = time.monotonic()
    held.append([owned(t._cond), owned(tracer._lock)])
    log.warning("shutting down %d", len(took))
    genclass.log("warning", "handler line", n=len(took))
    genclass.count("handler.count")
    with genclass.span("handler span"):
        genclass.capture_exception(ValueError("in the handler"))
    genclass.flush(0.2)
    took.append(time.monotonic() - start)

signal.signal(signal.SIGTERM, on_term)

# 1. every lock the handler's calls take, held by the main thread
with t._cond, tracer._lock, _trace._SCOPES_LOCK, client._lock:
    signal.raise_signal(signal.SIGTERM)

# 2. the main thread in the middle of Transport.add: the record is in the queue, its send not scheduled yet
schedule = t._schedule_locked
def schedule_hooked(early):
    t._schedule_locked = schedule
    signal.raise_signal(signal.SIGTERM)
    return schedule(early)
t._schedule_locked = schedule_hooked
genclass.log("info", "outer line")

# 3. the main thread in the middle of Tracer.ended: a failed span's trace is being forced
force = tracer._force_locked
def force_hooked(trace):
    tracer._force_locked = force
    signal.raise_signal(signal.SIGTERM)
    return force(trace)
tracer._force_locked = force_hooked
try:
    with genclass.span("outer span"):
        raise KeyError("sku")
except KeyError:
    pass

flushed = genclass.flush(5)
out = {"took": took, "held": held, "flushed": flushed, "dropped": dict(t.dropped)}
for kind in ("logs", "metrics", "spans", "errors"):
    out[kind] = stub.records(kind)

# 4. a close made in the middle of a change returns at once; the sender stops when the change ends
def close_hooked(early):
    t._schedule_locked = schedule
    start = time.monotonic()
    genclass.close(5)
    out["close_took"] = time.monotonic() - start
    out["closed_inside"] = t._closed
    return schedule(early)
t._schedule_locked = close_hooked
genclass.log("info", "last line")
out["closed_after"] = t._closed
t._thread.join(2)
out["sender_alive"] = t._thread.is_alive()
stub.close()
print(json.dumps(out))
"""


@unittest.skipUnless(hasattr(signal, "SIGTERM") and hasattr(signal, "raise_signal") and sys.platform != "win32", "needs POSIX signals")
class ReentryTest(unittest.TestCase):
    """A signal handler that logs, counts, ends a span or flushes while the main thread holds the SDK's locks."""

    def test_a_signal_handler_that_logs_returns_while_the_main_thread_holds_the_locks(self) -> None:
        env = dict(os.environ)
        for name in ("GENCLASS_KEY", "GENCLASS_ENDPOINT", "PYTHONWARNINGS"):
            env.pop(name, None)
        env["PYTHONPATH"] = os.pathsep.join([SRC, HERE])
        done = None
        try:
            done = subprocess.run([sys.executable, "-W", "error", "-c", REENTRY_SCRIPT], env=env, capture_output=True, text=True, timeout=30)
        except subprocess.TimeoutExpired:
            pass
        if done is None:
            self.fail("the signal handler never returned: a lock the SDK holds is not re-entrant")
        self.assertEqual(done.returncode, 0, done.stderr)
        out = json.loads(done.stdout.strip().splitlines()[-1])
        self.assertEqual(out["held"], [[True, True], [True, False], [False, True]], "each handler ran while the locks were held")
        self.assertEqual(len(out["took"]), 3)
        for took in out["took"]:
            self.assertLess(took, 1.0)
        self.assertTrue(out["flushed"])
        self.assertEqual(out["dropped"], {})
        # what the handlers sent while a change was in progress is applied once it ends: nothing is lost or doubled
        bodies = sorted(r["body"] for r in out["logs"])
        self.assertEqual(bodies, sorted(["outer line"] + ["handler line"] * 3 + ["shutting down %d" % i for i in range(3)]))
        self.assertEqual({m["name"] for m in out["metrics"]}, {"handler.count"})
        self.assertEqual(sum(m["value"] for m in out["metrics"]), 3, "a counter is summed per send; none is lost")
        self.assertEqual(sorted(s["name"] for s in out["spans"]), ["handler span"] * 3 + ["outer span"])
        outer = [s for s in out["spans"] if s["name"] == "outer span"][0]
        inner = [s for s in out["spans"] if s["name"] == "handler span" and s.get("parentId") == outer["spanId"]]
        self.assertEqual(len(inner), 1, "the span ended in the handler during the outer span's end is kept with its trace")
        self.assertEqual([e["type"] for e in out["errors"]], ["ValueError"] * 3)
        self.assertLess(out["close_took"], 1.0, "a close in the middle of a change does not wait")
        self.assertFalse(out["closed_inside"], "the change in progress is not cut short")
        self.assertTrue(out["closed_after"])
        self.assertFalse(out["sender_alive"])


if __name__ == "__main__":
    unittest.main()
