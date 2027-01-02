# The measured checks with an injected clock: DuplicateRequest (both middlewares, positive and negative cases, the
# rate limit) and RequestStalled (found by the watchdog, once per request), and the off switch.

from __future__ import annotations

import asyncio
import threading
import time
import types
import unittest
from typing import Any, Dict, List, Optional

from collector_stub import FakeClock, Stub, make_client

import genclass
from genclass import asgi, wsgi
from genclass._checks import INFLIGHT_MAX, Checks, duplicate_key


def env(method: str = "POST", path: str = "/orders", length: Optional[str] = "512", addr: str = "203.0.113.9", **extra: Any) -> Dict[str, Any]:
    e: Dict[str, Any] = {"REQUEST_METHOD": method, "PATH_INFO": path, "QUERY_STRING": "", "REMOTE_ADDR": addr, "HTTP_COOKIE": "session=abc"}
    if length is not None:
        e["CONTENT_LENGTH"] = length
    e.update(extra)
    return e


def ignore(*args: Any) -> None:
    return None


class DuplicateWsgiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()
        self.client = make_client(self.stub, clock=self.clock, sender_thread=True)

    def tearDown(self) -> None:
        genclass.close(2)
        self.stub.close()

    def pair(self, first: Dict[str, Any], second: Dict[str, Any], gap: float = 0.5, first_done: bool = False) -> None:
        """The first request held in the app (in a thread) while the second arrives `gap` seconds later."""
        entered = threading.Event()
        release = threading.Event()

        def app(e: Dict[str, Any], start_response: Any) -> List[bytes]:
            if e.get("test.first"):
                entered.set()
                release.wait(5)
            start_response("200 OK", [])
            return [b""]

        mw = wsgi.Middleware(app)
        t = threading.Thread(target=mw, args=({**first, "test.first": True}, ignore))
        t.start()
        self.assertTrue(entered.wait(5))
        self.clock.advance(gap)
        if first_done:
            release.set()
            t.join(5)
        mw(second, ignore)
        release.set()
        t.join(5)

    def warnings(self) -> List[Dict[str, Any]]:
        self.assertTrue(genclass.flush(5))
        return [e for e in self.stub.records("errors") if e["type"] == "DuplicateRequest"]

    def test_the_same_request_twice_while_the_first_is_in_flight(self) -> None:
        self.pair(env(), env())
        (w,) = self.warnings()
        self.assertEqual(w["level"], "warning")
        self.assertEqual(w["fingerprint"], ["check", "duplicate-request", "POST /orders"])
        self.assertEqual(w["route"], "/orders")
        self.assertNotIn("handled", w)
        self.assertEqual(w["frames"], [])
        self.assertEqual(
            w["message"],
            "POST /orders: two requests with the same path, body length (512 bytes) and client arrived 0.50 s apart, the second while the first was in flight; neither had an Idempotency-Key header",
        )
        self.assertNotIn("bug", w["message"].lower())
        spans = {s["spanId"]: s for s in self.stub.records("spans")}
        self.assertIn(w["spanId"], spans)

    def test_negative_cases(self) -> None:
        cases = [
            ("an Idempotency-Key on the first", env(HTTP_IDEMPOTENCY_KEY="k1"), env(), {}),
            ("an Idempotency-Key on the second", env(), env(HTTP_IDEMPOTENCY_KEY="k2"), {}),
            ("more than 2 s apart", env(), env(), {"gap": 2.5}),
            ("the first already finished", env(), env(), {"first_done": True}),
            ("another body length", env(), env(length="513"), {}),
            ("another client", env(), env(addr="198.51.100.7"), {}),
            ("another user behind one address", env(), env(HTTP_COOKIE="session=xyz"), {}),
            ("another path", env(), env(path="/orders/2"), {}),
            ("another query", env(QUERY_STRING="page=1"), env(QUERY_STRING="page=2"), {}),
            ("a GET", env("GET"), env("GET"), {}),
            ("a streamed body", env(HTTP_TRANSFER_ENCODING="chunked", length=None), env(HTTP_TRANSFER_ENCODING="chunked", length=None), {}),
        ]
        for name, first, second, kw in cases:
            with self.subTest(name):
                self.pair(first, second, **kw)
                self.assertEqual(self.warnings(), [], name)

    def test_behind_a_proxy_the_forwarded_client_counts(self) -> None:
        self.pair(env(addr="10.0.0.1", HTTP_X_FORWARDED_FOR="203.0.113.1"), env(addr="10.0.0.1", HTTP_X_FORWARDED_FOR="203.0.113.2"))
        self.assertEqual(self.warnings(), [])
        self.pair(env(addr="10.0.0.1", HTTP_X_FORWARDED_FOR="203.0.113.1, 10.0.0.1"), env(addr="10.0.0.2", HTTP_X_FORWARDED_FOR="203.0.113.1"))
        self.assertEqual(len(self.warnings()), 1)

    def test_at_most_once_a_minute_per_route(self) -> None:
        self.pair(env(), env())
        self.clock.advance(10)
        self.pair(env(), env())
        self.assertEqual(len(self.warnings()), 1)
        self.clock.advance(61)
        self.pair(env(), env())
        self.assertEqual(len(self.warnings()), 2)

    def test_delete_without_a_body(self) -> None:
        self.pair(env("DELETE", "/items/5", length=None), env("DELETE", "/items/5", length=None))
        (w,) = self.warnings()
        self.assertEqual(w["fingerprint"], ["check", "duplicate-request", "DELETE /items/:id"])

    def test_off_switch(self) -> None:
        genclass.close(1)
        make_client(self.stub, clock=self.clock, checks=False)
        self.pair(env(), env())
        self.assertEqual(self.warnings(), [])


class DuplicateBoundsTest(unittest.TestCase):
    """The comparison stays cheap when many identical requests are in flight at once (it runs under a lock)."""

    def fake_request(self, clock: FakeClock, key: Any) -> Any:
        return types.SimpleNamespace(arrival=clock.monotonic(), dup_key=key, done=False, tracked=False, dup_gap=None)

    def test_many_identical_requests_in_flight(self) -> None:
        clock = FakeClock()
        client = types.SimpleNamespace(clock=clock, transport=types.SimpleNamespace(watch=lambda delta: None), capture_check=lambda *a: True)
        checks = Checks(client)
        key = duplicate_key("POST", "/orders", "", "10", None, None, "203.0.113.9", None, None, None)
        self.assertIsNotNone(key)
        reqs = []
        start = time.perf_counter()
        for _ in range(INFLIGHT_MAX):
            clock.advance(0.01)  # 100 s in all: almost every earlier one is past the 2 s window
            r = self.fake_request(clock, key)
            checks.arrive(r)
            reqs.append(r)
        took = time.perf_counter() - start
        self.assertLess(took, 0.5, "arrivals took %.2f s" % took)
        self.assertTrue(all(r.dup_gap is not None for r in reqs[1:]), "each one is a duplicate of the one 10 ms before it")
        start = time.perf_counter()
        for r in reqs:
            r.done = True
            r.dup_gap = None
            checks.leave(r)
        self.assertLess(time.perf_counter() - start, 0.5)
        self.assertEqual(checks._by_key, {})

    def test_a_duplicate_behind_finished_ones_is_still_found(self) -> None:
        clock = FakeClock()
        client = types.SimpleNamespace(clock=clock, transport=types.SimpleNamespace(watch=lambda delta: None), capture_check=lambda *a: True)
        checks = Checks(client)
        key = ("POST", "/orders", "", "10", "203.0.113.9", 0)
        first = self.fake_request(clock, key)
        checks.arrive(first)
        clock.advance(0.5)
        finished = self.fake_request(clock, key)
        checks.arrive(finished)
        finished.done = True  # finished, not yet removed
        clock.advance(0.5)
        third = self.fake_request(clock, key)
        checks.arrive(third)
        self.assertEqual(third.dup_gap, 1.0, "compared with the first, which is still in flight")

    def test_a_call_that_re_enters_finds_the_dictionaries_whole(self) -> None:
        # a signal handler or a finalizer may finish or start a request with the same key while its thread is inside
        # arrive or leave (the lock is re-entrant): nothing raises, and every request is counted in and out once
        watched: List[int] = []
        clock = FakeClock()
        client = types.SimpleNamespace(clock=clock, transport=types.SimpleNamespace(watch=watched.append), capture_check=lambda *a: True)
        checks = Checks(client)
        key = ("POST", "/orders", "", "10", "203.0.113.9", 0)
        first, second = self.fake_request(clock, key), self.fake_request(clock, key)
        checks.arrive(first)
        checks.arrive(second)
        second.dup_gap = None

        class LeavesInPop(dict):
            def pop(self, *args: Any) -> Any:
                out = dict.pop(self, *args)
                if args[0] == id(first):
                    checks.leave(second)  # the same key, after the outer leave took its own request out
                return out

        checks._by_key[key] = LeavesInPop(checks._by_key[key])
        checks.leave(first)
        self.assertEqual((checks._by_key, checks._inflight), ({}, {}))
        self.assertEqual(watched, [1, 1, -1, -1])

        third, fourth = self.fake_request(clock, key), self.fake_request(clock, key)
        checks.arrive(third)

        class ArrivesInValues(dict):
            def values(self) -> Any:
                outer = self

                class View:
                    def __reversed__(self) -> Any:
                        newest = reversed(dict.values(outer))
                        outer[id(fourth)] = fourth  # an arrival between making the iterator and reading it
                        return newest

                return View()

        checks._by_key[key] = ArrivesInValues(checks._by_key[key])
        late = self.fake_request(clock, key)
        checks.arrive(late)
        self.assertIsNone(late.dup_gap, "a copy that changed while it was made is not looked at")
        self.assertIn(id(late), checks._inflight)
        self.assertIs(checks._by_key[key][id(late)], late)

    def test_a_length_that_is_not_a_number_is_not_compared(self) -> None:
        self.assertIsNone(duplicate_key("POST", "/o", "", "bob@example.com", None, None, "203.0.113.9", None, None, None))
        self.assertIsNone(duplicate_key("POST", "/o", "", "1" * 21, None, None, "203.0.113.9", None, None, None))
        self.assertIsNotNone(duplicate_key("POST", "/o", "", " 42 ", None, None, "203.0.113.9", None, None, None))
        self.assertIsNotNone(duplicate_key("DELETE", "/o", "", None, None, None, "203.0.113.9", None, None, None))


class DuplicateAsgiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()
        self.client = make_client(self.stub, clock=self.clock)

    def tearDown(self) -> None:
        genclass.close(2)
        self.stub.close()

    def run_pair(self, second_headers: List[List[bytes]], gap: float = 0.3) -> List[Dict[str, Any]]:
        def scope(headers: List[List[bytes]]) -> Dict[str, Any]:
            return {"type": "http", "method": "PATCH", "path": "/profile", "root_path": "", "query_string": b"", "headers": headers, "client": ["203.0.113.9", 4000]}

        base = [[b"content-length", b"40"], [b"authorization", b"Bearer t1"]]

        async def main() -> None:
            release = asyncio.Event()
            entered = asyncio.Event()

            async def app(sc: Dict[str, Any], receive: Any, send: Any) -> None:
                if sc.get("test.first"):
                    entered.set()
                    await release.wait()
                await send({"type": "http.response.start", "status": 200, "headers": []})
                await send({"type": "http.response.body", "body": b""})

            async def send(message: Any) -> None:
                pass

            async def receive() -> Dict[str, Any]:
                return {"type": "http.request", "body": b""}

            mw = asgi.Middleware(app)
            first = asyncio.ensure_future(mw({**scope(base), "test.first": True}, receive, send))
            await entered.wait()
            self.clock.advance(gap)
            await mw(scope(second_headers), receive, send)
            release.set()
            await first

        asyncio.run(main())
        self.assertTrue(genclass.flush(5))
        return [e for e in self.stub.records("errors") if e["type"] == "DuplicateRequest"]

    def test_positive(self) -> None:
        (w,) = self.run_pair([[b"content-length", b"40"], [b"authorization", b"Bearer t1"]])
        self.assertEqual(w["fingerprint"], ["check", "duplicate-request", "PATCH /profile"])
        self.assertIn("0.30 s apart", w["message"])

    def test_negative(self) -> None:
        self.assertEqual(self.run_pair([[b"content-length", b"40"], [b"authorization", b"Bearer t1"], [b"idempotency-key", b"x"]]), [])
        self.assertEqual(self.run_pair([[b"content-length", b"40"], [b"authorization", b"Bearer t2"]]), [])


class StalledTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()

    def tearDown(self) -> None:
        genclass.close(2)
        self.stub.close()

    def hold(self, respond_first: bool, path: str = "/reports/2024") -> threading.Event:
        """A GET held in the app (in a thread) until the returned event is set."""
        entered = threading.Event()
        release = threading.Event()

        def app(e: Dict[str, Any], start_response: Any) -> Any:
            if respond_first:
                start_response("200 OK", [])

                def body() -> Any:
                    entered.set()
                    release.wait(10)
                    yield b"done"

                return body()
            entered.set()
            release.wait(10)
            start_response("200 OK", [])
            return [b"done"]

        def serve() -> None:
            result = wsgi.Middleware(app)(env("GET", path, length=None), ignore)
            for _ in result:
                pass
            getattr(result, "close", lambda: None)()

        threading.Thread(target=serve, daemon=True).start()
        self.assertTrue(entered.wait(5))
        return release

    def stalled(self) -> List[Dict[str, Any]]:
        self.assertTrue(genclass.flush(5))
        return [e for e in self.stub.records("errors") if e["type"] == "RequestStalled"]

    def test_reported_once_after_30_seconds(self) -> None:
        client = make_client(self.stub, clock=self.clock, sender_thread=False)
        release = self.hold(False)
        self.clock.advance(29)
        client._tick()
        self.assertEqual(self.stalled(), [])
        self.clock.advance(2)
        client._tick()
        client._tick()
        (w,) = self.stalled()
        self.assertEqual(w["level"], "warning")
        self.assertEqual(w["message"], "GET /reports/:id: no response 31 s after the request arrived")
        self.assertEqual(w["fingerprint"], ["check", "request-stalled", "GET /reports/:id"])
        self.clock.advance(60)
        client._tick()
        release.set()
        self.assertEqual(len(self.stalled()), 1)

    def test_at_most_once_a_minute_per_route(self) -> None:
        clock = FakeClock()
        reported: List[Any] = []
        client = types.SimpleNamespace(clock=clock, transport=types.SimpleNamespace(watch=lambda delta: None), capture_check=lambda *a: reported.append(a[2][2]))
        checks = Checks(client)

        def polls(path: str, n: int) -> None:
            for _ in range(n):
                req = types.SimpleNamespace(
                    arrival=clock.monotonic(), dup_key=None, done=False, tracked=False, dup_gap=None, responded=False, stall_reported=False, method="GET", route=lambda: path
                )
                checks.arrive(req)

        polls("/events", 200)
        polls("/report", 1)
        clock.advance(31)
        checks.scan()
        checks.scan()
        self.assertEqual(sorted(reported), ["GET /events", "GET /report"], "long polls do not fill the queue of errors")
        polls("/events", 200)
        clock.advance(61)
        checks.scan()
        self.assertEqual(sorted(reported), ["GET /events", "GET /events", "GET /report"])

    def test_a_request_that_has_started_its_response_is_not_stalled(self) -> None:
        client = make_client(self.stub, clock=self.clock, sender_thread=False)
        release = self.hold(True)
        self.clock.advance(45)
        client._tick()
        release.set()
        self.assertEqual(self.stalled(), [])

    def test_the_watchdog_in_the_sender_thread_finds_it(self) -> None:
        client = make_client(self.stub, clock=self.clock)
        release = self.hold(False, "/export")
        self.clock.advance(31)
        # the sender thread looks at the requests in flight every second; the frozen clock never makes its record due,
        # so the test waits for the record to be queued and then sends it
        deadline = time.monotonic() + 5
        while client.transport.pending() == 0 and time.monotonic() < deadline:
            time.sleep(0.05)
        release.set()
        found = self.stalled()
        self.assertEqual([e["type"] for e in found], ["RequestStalled"])
        self.assertEqual(found[0]["route"], "/export")

    def test_off_switch(self) -> None:
        client = make_client(self.stub, clock=self.clock, sender_thread=False, checks=False)
        release = self.hold(False)
        self.clock.advance(120)
        client._tick()
        release.set()
        self.assertEqual(self.stalled(), [])


if __name__ == "__main__":
    unittest.main()
