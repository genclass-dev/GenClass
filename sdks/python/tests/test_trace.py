# Traces: the traceparent header, which traces are sent, and genclass.span as a context manager and decorator, nested
# across threads and asyncio tasks.

from __future__ import annotations

import asyncio
import contextvars
import inspect
import json
import threading
import unittest
from typing import Any, Dict, List

from collector_stub import FakeClock, Stub, make_client

import genclass
from genclass import wsgi
from genclass._trace import HELD_MAX, in_sample, parse_traceparent

TRACE = "0af7651916cd43dd8448eb211c80319c"
PARENT = "b7ad6b7169203331"


class TraceparentTest(unittest.TestCase):
    def test_valid(self) -> None:
        got = parse_traceparent("00-%s-%s-01" % (TRACE, PARENT))
        assert got is not None
        self.assertEqual((got.trace_id, got.parent_id, got.sampled), (TRACE, PARENT, True))
        got = parse_traceparent(b"00-%s-%s-00" % (TRACE.encode(), PARENT.encode()))
        assert got is not None
        self.assertFalse(got.sampled)
        # a later version may carry more after the flags
        got = parse_traceparent("01-%s-%s-03-what-comes-next" % (TRACE, PARENT))
        assert got is not None
        self.assertTrue(got.sampled)

    def test_invalid(self) -> None:
        for value in (
            None,
            "",
            "00-%s-%s-01" % (TRACE.upper(), PARENT),
            "00-%s-%s-01" % ("0" * 32, PARENT),
            "00-%s-%s-01" % (TRACE, "0" * 16),
            "ff-%s-%s-01" % (TRACE, PARENT),
            "00-%s-%s-01-extra" % (TRACE, PARENT),
            "00-%s-%s-1" % (TRACE, PARENT),
            "00-%s-%s" % (TRACE, PARENT),
            "x" * 600,
            12,
        ):
            self.assertIsNone(parse_traceparent(value), value)

    def test_sampling_is_decided_by_the_trace_id(self) -> None:
        self.assertTrue(in_sample("f" * 24 + "00000000", 0.01))
        self.assertFalse(in_sample("0" * 24 + "ffffffff", 0.99))
        self.assertFalse(in_sample(TRACE, 0))
        self.assertTrue(in_sample(TRACE, 1))
        ids = ["%032x" % (i * 2654435761 % (1 << 128)) for i in range(1, 2001)]
        share = sum(in_sample(t, 0.2) for t in ids) / len(ids)
        self.assertAlmostEqual(share, 0.2, delta=0.05)


class SpanTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def spans(self) -> Dict[str, Dict[str, Any]]:
        self.assertTrue(genclass.flush(5))
        return {s["name"]: s for s in self.stub.records("spans")}

    def test_nesting_and_attributes(self) -> None:
        with genclass.span("outer", op="task", route="/jobs/{id}", secret="no") as outer:
            self.assertIs(genclass.current_span(), outer)
            with genclass.span("inner", rows=3) as inner:
                inner.set_attr("cache", "hit")
                inner.set_attr("password", "never")
            self.assertEqual(genclass.traceparent(), "00-%s-%s-01" % (outer.trace_id, outer.span_id))
        self.assertIsNone(genclass.current_span())
        self.assertIsNone(genclass.traceparent())
        spans = self.spans()
        o, i = spans["outer"], spans["inner"]
        self.assertEqual(o["kind"], "internal")
        self.assertEqual(o["op"], "task")
        self.assertNotIn("parentId", o)
        self.assertEqual(i["traceId"], o["traceId"])
        self.assertEqual(i["parentId"], o["spanId"])
        self.assertEqual(o["attrs"], {"route": "/jobs/{id}"})
        self.assertEqual(i["attrs"], {"rows": 3, "cache": "hit"})
        self.assertEqual(o["status"], "ok")
        self.assertEqual(len(o["traceId"]), 32)
        self.assertEqual(len(o["spanId"]), 16)

    def test_decorator_sync_and_async_and_errors(self) -> None:
        @genclass.span("charge", op="function")
        def charge(amount: int) -> int:
            if amount < 0:
                raise ValueError("negative")
            return amount * 2

        @genclass.span("fetch")
        async def fetch(n: int) -> int:
            await asyncio.sleep(0)
            return n + 1

        self.assertEqual(charge.__name__, "charge")
        self.assertEqual(charge(2), 4)
        with self.assertRaises(ValueError):
            charge(-1)
        self.assertEqual(asyncio.run(fetch(1)), 2)
        self.assertTrue(inspect.iscoroutinefunction(fetch))
        self.assertTrue(genclass.flush(5))
        spans = self.stub.records("spans")
        charges = [s for s in spans if s["name"] == "charge"]
        self.assertEqual(sorted(s["status"] for s in charges), ["error", "ok"])
        failed = [s for s in charges if s["status"] == "error"][0]
        self.assertEqual(failed["attrs"]["error"], "ValueError")
        self.assertEqual(len([s for s in spans if s["name"] == "fetch"]), 1)
        self.assertNotEqual(charges[0]["traceId"], charges[1]["traceId"], "each call outside a trace starts its own")

    def test_async_with(self) -> None:
        async def main() -> None:
            async with genclass.span("block") as s:
                await asyncio.sleep(0)
                self.assertIs(genclass.current_span(), s)

        asyncio.run(main())
        self.assertIn("block", self.spans())

    def test_threads_do_not_share_spans_unless_the_context_is_copied(self) -> None:
        seen: Dict[str, Any] = {}
        barrier = threading.Barrier(2)

        def plain(name: str) -> None:
            seen[name + ".before"] = genclass.current_span()
            with genclass.span(name) as s:
                barrier.wait(5)
                seen[name] = genclass.current_span() is s

        with genclass.span("request") as parent:
            a = threading.Thread(target=plain, args=("a",))
            b = threading.Thread(target=plain, args=("b",))
            a.start()
            b.start()
            a.join()
            b.join()
            ctx = contextvars.copy_context()
            c = threading.Thread(target=lambda: ctx.run(lambda: genclass.span("copied").__call__(lambda: None)()))
            c.start()
            c.join()
        self.assertIsNone(seen["a.before"])
        self.assertTrue(seen["a"] and seen["b"])
        spans = self.spans()
        self.assertNotIn("parentId", spans["a"])
        self.assertNotIn("parentId", spans["b"])
        self.assertNotEqual(spans["a"]["traceId"], spans["b"]["traceId"])
        self.assertEqual(spans["copied"]["parentId"], parent.span_id)
        self.assertEqual(spans["copied"]["traceId"], parent.trace_id)

    def test_asyncio_tasks_nest_under_the_span_that_made_them(self) -> None:
        async def step(name: str) -> None:
            with genclass.span(name):
                await asyncio.sleep(0.01)
                with genclass.span(name + ".db"):
                    await asyncio.sleep(0)

        async def main() -> None:
            with genclass.span("handler"):
                await asyncio.gather(step("a"), step("b"))

        asyncio.run(main())
        spans = self.spans()
        self.assertEqual(spans["a"]["parentId"], spans["handler"]["spanId"])
        self.assertEqual(spans["b"]["parentId"], spans["handler"]["spanId"])
        self.assertEqual(spans["a.db"]["parentId"], spans["a"]["spanId"])
        self.assertEqual(spans["b.db"]["parentId"], spans["b"]["spanId"])
        self.assertEqual({s["traceId"] for s in spans.values()}, {spans["handler"]["traceId"]})


class SharedScopeTest(unittest.TestCase):
    """One genclass.span(...) object entered by two threads or two tasks at once: each keeps its own context."""

    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def test_two_threads(self) -> None:
        shared = genclass.span("step")
        a_in, b_in, a_out = threading.Event(), threading.Event(), threading.Event()
        after: Dict[str, Any] = {}

        def request(name: str, first: bool) -> None:
            with genclass.span("request-" + name) as req:
                if not first:
                    a_in.wait(5)  # b enters the shared object while a is inside it
                with shared as step:
                    if first:
                        a_in.set()
                        b_in.wait(5)  # a leaves while b is still inside
                    else:
                        b_in.set()
                        a_out.wait(5)
                after[name] = (genclass.current_span() is req, step.ended)
                if first:
                    a_out.set()

        a = threading.Thread(target=request, args=("a", True))
        b = threading.Thread(target=request, args=("b", False))
        a.start()
        b.start()
        a.join(10)
        b.join(10)
        self.assertEqual(after, {"a": (True, True), "b": (True, True)}, "each thread is back in its own request")
        self.assertTrue(genclass.flush(5))
        spans = self.stub.records("spans")
        by_id = {s["spanId"]: s for s in spans}
        steps = [s for s in spans if s["name"] == "step"]
        self.assertEqual(sorted(by_id[s["parentId"]]["name"] for s in steps), ["request-a", "request-b"])
        for s in steps:
            self.assertEqual(s["traceId"], by_id[s["parentId"]]["traceId"])

    def test_two_tasks(self) -> None:
        shared = genclass.span("step")
        seen: Dict[str, bool] = {}

        async def request(name: str, delay: float) -> None:
            with genclass.span("request-" + name) as req:
                async with shared:
                    await asyncio.sleep(delay)
                seen[name] = genclass.current_span() is req

        async def main() -> None:
            await asyncio.gather(request("a", 0.01), request("b", 0.03))

        asyncio.run(main())
        self.assertEqual(seen, {"a": True, "b": True})


class SpanAttrsTest(unittest.TestCase):
    """What the app passes as a span's attributes is cut as the collector would cut it, before it leaves."""

    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def test_route_host_and_method(self) -> None:
        with genclass.span("call", route="/users/bob@example.com/orders/12345?token=abc", host="https://user:pw@DB.Example.com:5432/x", method="get it") as s:
            s.set_attr("db", "postgresql")
            s.set_attr(12, "not a name")  # type: ignore[arg-type]
        with genclass.span("templated", route="/users/{user_id}", host="redis", method="post"):
            pass
        self.assertTrue(genclass.flush(5))
        spans = {s["name"]: s for s in self.stub.records("spans")}
        self.assertEqual(spans["call"]["attrs"], {"route": "/users/:id/orders/:id", "host": "db.example.com", "db": "postgresql"})
        self.assertEqual(spans["templated"]["attrs"], {"route": "/users/{user_id}", "host": "redis", "method": "POST"})
        self.assertNotIn("user:pw", json.dumps([r["body"] for r in self.stub.requests]))


class SamplingTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()

    def tearDown(self) -> None:
        genclass.close(1)
        self.stub.close()

    def test_unsampled_traces_are_left_out_unless_they_fail_or_are_slow(self) -> None:
        make_client(self.stub, traces_sample_rate=0.0, clock=self.clock)
        with genclass.span("quiet"):
            with genclass.span("quiet.child"):
                pass
        with self.assertRaises(KeyError):
            with genclass.span("failing"):
                with genclass.span("failing.child"):
                    pass
                raise KeyError("x")
        with genclass.span("errored"):
            try:
                raise ValueError("caught")
            except ValueError:
                genclass.capture_exception()
            with genclass.span("errored.after"):
                pass
        self.assertTrue(genclass.flush(5))
        names = sorted(s["name"] for s in self.stub.records("spans"))
        self.assertEqual(names, ["errored", "errored.after", "failing", "failing.child"])

    def test_a_slow_server_span_is_sent(self) -> None:
        from genclass import wsgi

        def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
            self.clock.advance(1.5 if environ["PATH_INFO"] == "/slow" else 0.01)
            start_response("200 OK", [])
            return [b"ok"]

        make_client(self.stub, traces_sample_rate=0.0, clock=self.clock)
        mw = wsgi.Middleware(app)
        for path in ("/fast", "/slow"):
            mw({"REQUEST_METHOD": "GET", "PATH_INFO": path}, lambda s, h, *a: None)
        self.assertTrue(genclass.flush(5))
        spans = self.stub.records("spans")
        self.assertEqual([s["name"] for s in spans], ["GET /slow"])
        self.assertEqual(spans[0]["ms"], 1500.0)

    def test_a_full_trace_keeps_its_root(self) -> None:
        for n in (HELD_MAX - 1, HELD_MAX, HELD_MAX + 200):
            del self.stub.requests[:]
            client = make_client(self.stub, traces_sample_rate=1.0)
            root = client.tracer.start("GET /orders", "server", "http")
            for _ in range(n):
                client.tracer.start("SELECT ?", "client", "db", parent=root).end()
            root.end()
            self.assertTrue(client.flush(5))
            spans = self.stub.records("spans")
            self.assertEqual([s["name"] for s in spans if s["kind"] == "server"], ["GET /orders"], n)
            self.assertEqual(len(spans), min(n, HELD_MAX) + 1)

    def test_a_task_that_outlives_its_request_does_not_send_for_ever(self) -> None:
        clock = FakeClock()
        client = make_client(self.stub, traces_sample_rate=0, clock=clock)
        steps: List[Any] = []

        def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
            steps.append(contextvars.copy_context())  # what asyncio.create_task takes: the request's context
            start_response("200 OK", [])
            return [b""]

        wsgi.Middleware(app)({"REQUEST_METHOD": "GET", "PATH_INFO": "/health"}, lambda *a: None)

        def consume(fail: bool) -> None:
            for _ in range(600):
                with genclass.span("job"):
                    pass
            if fail:
                genclass.capture_exception(RuntimeError("job failed"))

        steps[0].run(genclass.capture_exception, KeyError("sku"))
        clock.advance(3600)
        for i in range(4):
            steps[0].run(consume, i == 0)
        self.assertTrue(client.flush(5))
        self.assertLessEqual(len(self.stub.records("spans")), HELD_MAX + 1)
        soon, late = self.stub.records("errors")
        self.assertEqual(soon["route"], "/health", "an error right after the request, in work it started")
        self.assertNotIn("route", late, "an hour later it is not the request's error")

    def test_the_callers_sampled_flag_is_followed(self) -> None:
        from genclass import wsgi

        def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
            start_response("200 OK", [])
            return [b"ok"]

        make_client(self.stub, traces_sample_rate=0.0, clock=self.clock)
        mw = wsgi.Middleware(app)
        mw({"REQUEST_METHOD": "GET", "PATH_INFO": "/a", "HTTP_TRACEPARENT": "00-%s-%s-01" % (TRACE, PARENT)}, lambda s, h, *a: None)
        mw({"REQUEST_METHOD": "GET", "PATH_INFO": "/b", "HTTP_TRACEPARENT": "00-%s-%s-00" % ("1" * 32, PARENT)}, lambda s, h, *a: None)
        self.assertTrue(genclass.flush(5))
        spans = self.stub.records("spans")
        self.assertEqual([(s["name"], s["traceId"], s["parentId"]) for s in spans], [("GET /a", TRACE, PARENT)])


if __name__ == "__main__":
    unittest.main()
