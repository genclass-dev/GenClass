# The sender: protocol body and headers, gzip, per-request limits, splitting, back-off on 429 and 503, the one retry,
# the stop after three failures, no redirects, bounded queues and a bounded flush.

from __future__ import annotations

import gzip
import json
import time
import unittest
from email.utils import formatdate

from collector_stub import KEY, FakeClock, Stub, closed_port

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


if __name__ == "__main__":
    unittest.main()
