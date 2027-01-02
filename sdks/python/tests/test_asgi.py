# The ASGI middleware, driven with scope dictionaries (no framework installed): the server span, traceparent in,
# Server-Timing out (on a copy of the message), FastAPI's and Starlette's route templates, a mounted sub-app, errors
# raised again, cancellation, and scopes that are not HTTP.

from __future__ import annotations

import asyncio
import types
import unittest
from typing import Any, Callable, Dict, List, Optional

from collector_stub import FakeClock, Stub, make_client

import genclass
from genclass import asgi

TRACE = "0af7651916cd43dd8448eb211c80319c"
PARENT = "b7ad6b7169203331"


def scope(path: str = "/", method: str = "GET", headers: Optional[List[List[bytes]]] = None, **extra: Any) -> Dict[str, Any]:
    s: Dict[str, Any] = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "path": path,
        "root_path": "",
        "query_string": b"",
        "headers": headers or [],
        "client": ["10.0.0.5", 51000],
    }
    s.update(extra)
    return s


async def receive() -> Dict[str, Any]:
    return {"type": "http.request", "body": b"", "more_body": False}


def drive(app: Callable[..., Any], sc: Dict[str, Any]) -> List[Dict[str, Any]]:
    sent: List[Dict[str, Any]] = []

    async def send(message: Dict[str, Any]) -> None:
        sent.append(message)

    asyncio.run(asgi.Middleware(app)(sc, receive, send))
    return sent


def responding(status: int = 200, before: Optional[Callable[[Dict[str, Any]], None]] = None, headers: Optional[List[Any]] = None) -> Callable[..., Any]:
    async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
        if before is not None:
            before(sc)
        await send({"type": "http.response.start", "status": status, "headers": headers if headers is not None else [(b"content-type", b"text/plain")]})
        await send({"type": "http.response.body", "body": b"ok"})

    return app


class AsgiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def spans(self) -> List[Dict[str, Any]]:
        self.assertTrue(genclass.flush(5))
        return self.stub.records("spans")

    def test_server_span_and_server_timing_on_a_copy(self) -> None:
        original = [(b"content-type", b"text/plain")]
        start_messages: List[Dict[str, Any]] = []

        async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
            self.assertIsNotNone(genclass.current_span())
            message = {"type": "http.response.start", "status": 200, "headers": original}
            start_messages.append(message)
            await send(message)
            await send({"type": "http.response.body", "body": b"ok"})

        sent = drive(app, scope("/items/9f8e7d6c5b4a39281706"))
        self.assertEqual(original, [(b"content-type", b"text/plain")], "the app's headers are not changed")
        self.assertIsNot(sent[0], start_messages[0])
        self.assertEqual(sent[1], {"type": "http.response.body", "body": b"ok"})
        (span,) = self.spans()
        self.assertEqual(sent[0]["headers"][-1], (b"server-timing", ('traceparent;desc="00-%s-%s-01"' % (span["traceId"], span["spanId"])).encode()))
        self.assertEqual(span["name"], "GET /items/:id")
        self.assertEqual(span["attrs"], {"method": "GET", "route": "/items/:id", "status": 200})
        self.assertEqual([s["status"] for s in self.stub.records("sessions")], ["ok"])

    def test_an_incoming_traceparent_is_continued(self) -> None:
        drive(responding(), scope("/", headers=[[b"traceparent", ("00-%s-%s-01" % (TRACE, PARENT)).encode()]]))
        (span,) = self.spans()
        self.assertEqual((span["traceId"], span["parentId"]), (TRACE, PARENT))

    def test_fastapi_route(self) -> None:
        def route(sc: Dict[str, Any]) -> None:
            sc["route"] = types.SimpleNamespace(path="/items/{item_id}")

        drive(responding(before=route), scope("/items/42"))
        self.assertEqual(self.spans()[0]["name"], "GET /items/{item_id}")

    def test_starlette_route_by_its_endpoint(self) -> None:
        def endpoint() -> None:
            pass

        def other() -> None:
            pass

        router = types.SimpleNamespace(routes=[types.SimpleNamespace(path="/health", endpoint=other), types.SimpleNamespace(path="/users/{user_id:int}", endpoint=endpoint)])

        def route(sc: Dict[str, Any]) -> None:
            sc["router"] = router
            sc["endpoint"] = endpoint

        drive(responding(before=route), scope("/users/5"))
        self.assertEqual(self.spans()[0]["name"], "GET /users/{user_id:int}")

    def test_two_routes_with_one_endpoint_fall_back_to_the_path(self) -> None:
        def endpoint() -> None:
            pass

        router = types.SimpleNamespace(routes=[types.SimpleNamespace(path="/a/{x}", endpoint=endpoint), types.SimpleNamespace(path="/b/{x}", endpoint=endpoint)])

        def route(sc: Dict[str, Any]) -> None:
            sc["router"] = router
            sc["endpoint"] = endpoint

        drive(responding(before=route), scope("/a/123"))
        self.assertEqual(self.spans()[0]["name"], "GET /a/:id")

    def test_a_mounted_app_keeps_its_prefix(self) -> None:
        def route(sc: Dict[str, Any]) -> None:
            sc["root_path"] = "/api/v2"
            sc["route"] = types.SimpleNamespace(path="/orders/{id}")

        drive(responding(before=route), scope("/api/v2/orders/7"))
        self.assertEqual(self.spans()[0]["name"], "GET /api/v2/orders/{id}")

    def test_an_error_is_reported_and_raised_again(self) -> None:
        async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
            raise LookupError("no such order")

        with self.assertRaises(LookupError):
            drive(app, scope("/orders/1", "DELETE"))
        self.assertTrue(genclass.flush(5))
        (err,) = self.stub.records("errors")
        (span,) = self.stub.records("spans")
        self.assertIs(err["handled"], False)
        self.assertEqual(err["route"], "/orders/:id")
        self.assertEqual(err["spanId"], span["spanId"])
        self.assertEqual(span["status"], "error")
        self.assertEqual([s["status"] for s in self.stub.records("sessions")], ["errored"])

    def test_a_cancelled_request_is_not_an_error(self) -> None:
        async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
            raise asyncio.CancelledError()

        with self.assertRaises(asyncio.CancelledError):
            drive(app, scope())
        self.assertTrue(genclass.flush(5))
        self.assertEqual(self.stub.records("errors"), [])
        self.assertEqual([s["status"] for s in self.stub.records("sessions")], ["ok"])

    def test_work_after_the_response_is_not_part_of_the_request(self) -> None:
        genclass.close(1)
        clock = FakeClock()
        self.client = make_client(self.stub, clock=clock, traces_sample_rate=0)

        async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"o", "more_body": True})
            clock.advance(0.25)
            await send({"type": "http.response.body", "body": b"k"})
            clock.advance(1.2)  # Starlette runs BackgroundTasks here, inside the app's call
            answered.set()
            await asyncio.sleep(0.01)
            if sc["path"] == "/fails":
                raise ValueError("the mail server refused")

        async def both() -> None:
            nonlocal answered
            answered = asyncio.Event()
            mw = asgi.Middleware(app)
            sc = scope("/signup", "POST", [[b"content-length", b"2"]])

            async def send(message: Dict[str, Any]) -> None:
                pass

            first = asyncio.ensure_future(mw(dict(sc), receive, send))
            await answered.wait()
            await mw(dict(sc), receive, send)  # the same request again, once the first was answered in full
            await first
            with self.assertRaises(ValueError):
                await mw(scope("/fails"), receive, send)

        answered: Any = None
        asyncio.run(both())
        spans = self.spans()
        self.assertEqual([e["type"] for e in self.stub.records("errors")], ["ValueError"], "no false duplicate; what fails after the response is still reported")
        self.assertEqual([(s["name"], s["ms"], s["status"]) for s in spans], [("GET /fails", 250.0, "error")], "250 ms, not 1450 ms: not slow, not sent")
        self.assertEqual(sorted((s["status"], s["count"]) for s in self.stub.records("sessions")), [("errored", 1), ("ok", 2)])

    def test_two_middlewares_on_one_request_are_one_request(self) -> None:
        inner = asgi.Middleware(responding())

        def mounted(changed: Dict[str, Any]) -> Callable[..., Any]:
            async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
                await inner({**sc, **changed}, rcv, send)

            return app

        # Starlette's Mount: the path whole with the mount in root_path, and (before 0.33) the path without the mount
        for changed in ({}, {"root_path": "/api"}, {"root_path": "/api", "path": "/things/7"}):
            sent = drive(mounted(changed), scope("/api/things/7", "POST", [[b"content-length", b"2"]]))
            self.assertEqual(len([h for h in sent[0]["headers"] if h[0] == b"server-timing"]), 1)
        # an app that calls another app in process, for another path: a request of its own
        drive(mounted({"path": "/stock"}), scope("/orders"))
        names = [s["name"] for s in self.spans()]
        self.assertEqual(names, ["POST /api/things/:id"] * 3 + ["GET /stock", "GET /orders"])
        self.assertEqual(self.stub.records("errors"), [], "a request is not a duplicate of itself")
        self.assertEqual(sum(s["count"] for s in self.stub.records("sessions")), 5)

    def test_headers_given_as_an_iterator_reach_the_server(self) -> None:
        for own in ([], [(b"server-timing", b"traceparent;desc=x")]):
            headers = [(b"content-type", b"text/plain")] + own
            sent = drive(responding(headers=iter(headers)), scope("/"))  # type: ignore[arg-type]
            self.assertEqual(list(sent[0]["headers"])[: len(headers)], headers)

    def test_other_scopes_go_through_untouched(self) -> None:
        got: Dict[str, Any] = {}

        async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
            got["scope"], got["receive"], got["send"] = sc, rcv, send

        async def send(message: Any) -> None:
            pass

        lifespan = {"type": "lifespan"}
        asyncio.run(asgi.Middleware(app)(lifespan, receive, send))
        self.assertIs(got["scope"], lifespan)
        self.assertIs(got["send"], send)
        ws = {"type": "websocket", "path": "/ws", "headers": []}
        asyncio.run(asgi.Middleware(app)(ws, receive, send))
        self.assertIs(got["send"], send)
        self.assertTrue(genclass.flush(5))
        self.assertEqual(self.stub.records("spans"), [])

    def test_server_timing_off(self) -> None:
        self.client.close(1)
        make_client(self.stub, server_timing=False)
        sent = drive(responding(headers=[]), scope())
        self.assertEqual(sent[0]["headers"], [])


class AsgiInertTest(unittest.TestCase):
    def test_without_a_client_the_app_gets_the_servers_send(self) -> None:
        genclass.close()
        got: Dict[str, Any] = {}

        async def app(sc: Dict[str, Any], rcv: Any, send: Any) -> None:
            got["send"] = send

        async def send(message: Any) -> None:
            pass

        asyncio.run(asgi.Middleware(app)(scope(), receive, send))
        self.assertIs(got["send"], send)


if __name__ == "__main__":
    unittest.main()
