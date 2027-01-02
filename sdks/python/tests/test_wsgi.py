# The WSGI middleware, driven with environ dictionaries (no framework installed): the server span, traceparent in,
# Server-Timing out, route templates (Flask's rule, set_route, the path), errors raised again, sessions, and a body
# read lazily.

from __future__ import annotations

import sys
import time
import types
import unittest
from typing import Any, Dict, Iterator, List, Optional, Tuple

from collector_stub import Stub, make_client

import genclass
from genclass import wsgi

TRACE = "0af7651916cd43dd8448eb211c80319c"
PARENT = "b7ad6b7169203331"


def environ(path: str = "/", method: str = "GET", **extra: Any) -> Dict[str, Any]:
    env: Dict[str, Any] = {"REQUEST_METHOD": method, "PATH_INFO": path, "SCRIPT_NAME": "", "QUERY_STRING": "", "REMOTE_ADDR": "10.0.0.5"}
    env.update(extra)
    return env


class Recorder:
    """A server's start_response that records what it was given."""

    def __init__(self) -> None:
        self.calls: List[Tuple[Any, ...]] = []

    def __call__(self, status: str, headers: List[Tuple[str, str]], *rest: Any) -> Any:
        self.calls.append((status, headers) + rest)
        return self.write

    def write(self, data: bytes) -> None:
        pass

    def header(self, name: str) -> Optional[str]:
        for k, v in self.calls[-1][1]:
            if k.lower() == name.lower():
                return v
        return None


def run(app: Any, env: Dict[str, Any]) -> Tuple[Recorder, bytes]:
    rec = Recorder()
    result = wsgi.Middleware(app)(env, rec)
    try:
        body = b"".join(result)
    finally:
        close = getattr(result, "close", None)
        if close is not None:
            close()
    return rec, body


class WsgiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def flushed(self) -> None:
        self.assertTrue(genclass.flush(5))

    def test_server_span_server_timing_and_session(self) -> None:
        app_headers = [("Content-Type", "text/plain")]

        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            self.assertIsNotNone(genclass.current_span())
            start_response("200 OK", app_headers)
            return [b"hello"]

        rec, body = run(app, environ("/items/12345", QUERY_STRING="token=abc"))
        self.assertEqual(body, b"hello")
        self.assertEqual(app_headers, [("Content-Type", "text/plain")], "the app's own list is not changed")
        timing = rec.header("Server-Timing")
        self.flushed()
        (span,) = self.stub.records("spans")
        self.assertEqual(timing, 'traceparent;desc="00-%s-%s-01"' % (span["traceId"], span["spanId"]))
        self.assertEqual(span["name"], "GET /items/:id")
        self.assertEqual(span["kind"], "server")
        self.assertEqual(span["op"], "http")
        self.assertEqual(span["attrs"], {"method": "GET", "route": "/items/:id", "status": 200})
        self.assertEqual(self.stub.records("sessions"), [{"status": "ok", "count": 1, "ts": self.stub.records("sessions")[0]["ts"]}])
        self.assertIsNone(genclass.current_span(), "the context is reset after the request")

    def test_an_incoming_traceparent_is_continued(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            start_response("201 Created", [])
            return []

        rec, _ = run(app, environ("/a", "POST", HTTP_TRACEPARENT="00-%s-%s-01" % (TRACE, PARENT)))
        self.flushed()
        (span,) = self.stub.records("spans")
        self.assertEqual(span["traceId"], TRACE)
        self.assertEqual(span["parentId"], PARENT)
        self.assertIn(TRACE, rec.header("Server-Timing") or "")
        rec, _ = run(app, environ("/b", HTTP_TRACEPARENT="00-%s-%s-01" % (TRACE.upper(), PARENT)))
        self.flushed()
        other = [s for s in self.stub.records("spans") if s["name"] == "GET /b"][0]
        self.assertNotEqual(other["traceId"], TRACE.upper().lower())
        self.assertNotIn("parentId", other)

    def test_server_timing_can_be_off_and_is_not_doubled(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            start_response("200 OK", [("Server-Timing", 'traceparent;desc="00-%s-%s-01"' % (TRACE, PARENT))])
            return [b""]

        rec, _ = run(app, environ())
        self.assertEqual([h for h in rec.calls[0][1] if h[0].lower() == "server-timing"], [("Server-Timing", 'traceparent;desc="00-%s-%s-01"' % (TRACE, PARENT))])
        self.client.close(1)
        make_client(self.stub, server_timing=False)

        def plain(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            start_response("200 OK", [])
            return [b""]

        rec, _ = run(plain, environ())
        self.assertEqual(rec.calls[0][1], [])

    def test_flask_rule_is_read_from_the_environ(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            # what Werkzeug and Flask leave in the environ once the URL is matched
            env["werkzeug.request"] = types.SimpleNamespace(url_rule=types.SimpleNamespace(rule="/users/<int:user_id>"))
            start_response("200 OK", [])
            return [b""]

        run(app, environ("/users/42", SCRIPT_NAME="/shop"))
        self.flushed()
        (span,) = self.stub.records("spans")
        self.assertEqual(span["name"], "GET /shop/users/<int:user_id>")
        self.assertEqual(span["attrs"]["route"], "/shop/users/<int:user_id>")

    def test_set_route_wins(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            genclass.set_route("/orders/{order_id}")
            start_response("200 OK", [])
            return [b""]

        run(app, environ("/orders/abc-123"))
        self.flushed()
        self.assertEqual(self.stub.records("spans")[0]["name"], "GET /orders/{order_id}")

    def test_an_error_is_reported_and_raised_again(self) -> None:
        class Boom(Exception):
            pass

        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            raise Boom("no stock")

        mw = wsgi.Middleware(app)
        with self.assertRaises(Boom) as caught:
            mw(environ("/cart/7", "POST"), Recorder())
        self.assertEqual(str(caught.exception), "no stock")
        self.flushed()
        (err,) = self.stub.records("errors")
        (span,) = self.stub.records("spans")
        self.assertIs(err["handled"], False)
        self.assertEqual(err["route"], "/cart/:id")
        self.assertEqual(err["traceId"], span["traceId"])
        self.assertEqual(err["spanId"], span["spanId"])
        self.assertIs(err["first"], True)
        self.assertEqual(span["status"], "error")
        self.assertEqual(span["attrs"]["status"], 500)
        self.assertEqual([s["status"] for s in self.stub.records("sessions")], ["errored"])

    def test_a_500_counts_as_errored(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            start_response("503 Service Unavailable", [])
            return [b""]

        def ok(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            start_response("404 Not Found", [])
            return [b""]

        run(app, environ())
        run(ok, environ())
        run(ok, environ())
        self.flushed()
        counts = {s["status"]: s["count"] for s in self.stub.records("sessions")}
        self.assertEqual(counts, {"errored": 1, "ok": 2})
        bad = [s for s in self.stub.records("spans") if s["attrs"]["status"] == 503][0]
        self.assertEqual(bad["status"], "error")

    def test_a_lazy_body_runs_inside_the_request(self) -> None:
        closed: List[bool] = []

        class Body:
            def __iter__(self) -> Iterator[bytes]:
                with genclass.span("render"):
                    yield b"a"
                yield b"b"

            def close(self) -> None:
                closed.append(True)

        def app(env: Dict[str, Any], start_response: Any) -> Any:
            start_response("200 OK", [])
            return Body()

        rec, body = run(app, environ("/stream"))
        self.assertEqual(body, b"ab")
        self.assertEqual(closed, [True])
        self.flushed()
        spans = {s["name"]: s for s in self.stub.records("spans")}
        self.assertEqual(spans["render"]["parentId"], spans["GET /stream"]["spanId"])

    def test_an_error_while_the_body_is_read_is_reported(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> Any:
            start_response("200 OK", [])

            def gen() -> Iterator[bytes]:
                yield b"a"
                raise RuntimeError("half way")

            return gen()

        result = wsgi.Middleware(app)(environ(), Recorder())
        with self.assertRaises(RuntimeError):
            list(result)
        result.close()
        self.flushed()
        self.assertEqual([e["type"] for e in self.stub.records("errors")], ["RuntimeError"])
        self.assertEqual([s["status"] for s in self.stub.records("sessions")], ["errored"])

    def test_lists_and_file_wrappers_are_returned_as_they_are(self) -> None:
        class FileWrapper:
            def __init__(self, f: Any) -> None:
                self.f = f

            def __iter__(self) -> Iterator[bytes]:
                return iter([b"file"])

        body = [b"x"]
        wrapped = FileWrapper(None)

        def app(env: Dict[str, Any], start_response: Any) -> Any:
            start_response("200 OK", [])
            return body if env["PATH_INFO"] == "/list" else wrapped

        self.assertIs(wsgi.Middleware(app)(environ("/list"), Recorder()), body)
        env = environ("/file", **{"wsgi.file_wrapper": FileWrapper})
        self.assertIs(wsgi.Middleware(app)(env, Recorder()), wrapped)
        self.assertIs(env["wsgi.file_wrapper"], FileWrapper, "a class-style wrapper is left in the environ as it is")

    def test_a_function_style_file_wrapper_result_is_returned_as_it_is(self) -> None:
        # uWSGI's wsgi.file_wrapper is a function that returns the file itself, and it sends with sendfile only when
        # the app returns that very object (Flask's send_file and Django's FileResponse return it)
        calls: List[Tuple[Any, ...]] = []

        def server_file_wrapper(filelike: Any, block_size: int = 8192) -> Any:
            calls.append((filelike, block_size))
            return filelike

        class File:
            def read(self, n: int = -1) -> bytes:
                return b""

            def close(self) -> None:
                pass

        the_file = File()
        seen: Dict[str, Any] = {}

        def app(env: Dict[str, Any], start_response: Any) -> Any:
            seen["wrapper"] = env["wsgi.file_wrapper"]
            start_response("200 OK", [("Content-Type", "application/octet-stream")])
            if env["PATH_INFO"] == "/stream":
                return iter([b"not the file"])
            return env["wsgi.file_wrapper"](the_file, 4096)

        env = environ("/download/7", **{"wsgi.file_wrapper": server_file_wrapper})
        result = wsgi.Middleware(app)(env, Recorder())
        self.assertIs(result, the_file, "the object the server's wrapper returned, unchanged")
        self.assertEqual(calls, [(the_file, 4096)], "the server's own wrapper was called with the app's arguments")
        self.assertIsNot(seen["wrapper"], server_file_wrapper, "the app was given the per-request stand-in")
        self.assertIs(env["wsgi.file_wrapper"], server_file_wrapper, "the server's wrapper is back once the app returned")
        self.flushed()
        (span,) = self.stub.records("spans")
        self.assertEqual(span["name"], "GET /download/:id")
        self.assertEqual(span["attrs"]["status"], 200)
        self.assertEqual([s["status"] for s in self.stub.records("sessions")], ["ok"])

        # an app that does not return what the wrapper gave is read through as before
        env = environ("/stream", **{"wsgi.file_wrapper": server_file_wrapper})
        rec = Recorder()
        result = wsgi.Middleware(app)(env, rec)
        self.assertIsInstance(result, wsgi._Body)
        self.assertEqual(b"".join(result), b"not the file")
        result.close()

        # a wrapper the app put in the environ itself stays there
        def own_wrapper(filelike: Any, block_size: int = 8192) -> Any:
            return filelike

        def replacing(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            env["wsgi.file_wrapper"] = own_wrapper
            start_response("200 OK", [])
            return [b""]

        env = environ("/own", **{"wsgi.file_wrapper": server_file_wrapper})
        wsgi.Middleware(replacing)(env, Recorder())
        self.assertIs(env["wsgi.file_wrapper"], own_wrapper)

    def test_start_response_takes_exc_info_by_name(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            try:
                raise ValueError("no such order")
            except ValueError:
                start_response("500 Internal Server Error", [("Content-Type", "text/plain")], exc_info=sys.exc_info())
            return [b"sorry"]

        given: List[Any] = []

        def server(status: str, headers: List[Tuple[str, str]], exc_info: Any = None) -> None:
            given.append((status, exc_info))

        self.assertEqual(wsgi.Middleware(app)(environ("/pay"), server), [b"sorry"])
        self.assertEqual(given[0][0], "500 Internal Server Error")
        self.assertIs(given[0][1][0], ValueError)

    def test_two_middlewares_on_one_request_are_one_request(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> Iterator[bytes]:
            start_response("200 OK", [])
            yield b"ok"

        def mount(env: Dict[str, Any], start_response: Any) -> Any:
            # as werkzeug's DispatcherMiddleware hands a request to a mounted app
            return inner({**env, "SCRIPT_NAME": "/api", "PATH_INFO": "/things/7"}, start_response)

        inner = wsgi.Middleware(app)
        for outer in (inner, mount):
            rec, body = run(outer, environ("/api/things/7", "POST", CONTENT_LENGTH="2"))
            self.assertEqual(body, b"ok")
            self.assertEqual([k for k, _ in rec.calls[0][1]], ["Server-Timing"])
        self.flushed()
        self.assertEqual(self.stub.records("errors"), [], "a request is not a duplicate of itself")
        self.assertEqual(len(self.stub.records("spans")), 2)
        self.assertEqual(sum(s["count"] for s in self.stub.records("sessions")), 2)

    def test_a_request_the_worker_was_stopped_in_is_errored(self) -> None:
        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            raise SystemExit(env["test.code"])  # as gunicorn's timeout does, in the request

        for code in (1, 0):
            with self.assertRaises(SystemExit):
                run(app, environ("/report", **{"test.code": code}))
        self.flushed()
        self.assertEqual(self.stub.records("errors"), [], "an exit is not an exception to report")
        self.assertEqual(sorted((s["status"], s["count"]) for s in self.stub.records("sessions")), [("errored", 1), ("ok", 1)])
        self.assertEqual([s["status"] for s in self.stub.records("spans")], ["error", "ok"])

    def test_one_exception_object_raised_in_each_request_is_reported_for_each(self) -> None:
        shared = TimeoutError("the stock service did not answer")

        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            genclass.capture_exception(shared)
            raise shared

        for _ in range(3):
            time.sleep(0.002)
            with self.assertRaises(TimeoutError):
                run(app, environ("/stock"))
        self.flushed()
        self.assertEqual(len(self.stub.records("errors")), 3)

    def test_start_response_gets_the_apps_own_arguments(self) -> None:
        import sys

        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            try:
                raise ValueError("x")
            except ValueError:
                write = start_response("500 Internal Server Error", [], sys.exc_info())
            write(b"partial")
            return [b""]

        rec, _ = run(app, environ())
        self.assertEqual(len(rec.calls[0]), 3)
        self.assertIs(rec.calls[0][2][0], ValueError)


class Signal:
    """Blinker's signal as Flask uses it: connect(receiver, weak=...) and send(sender, **kwargs)."""

    def __init__(self) -> None:
        self.receivers: List[Any] = []

    def connect(self, receiver: Any, sender: Any = None, weak: bool = True) -> Any:
        self.receivers.append(receiver)
        return receiver

    def send(self, sender: Any, **kwargs: Any) -> None:
        for r in self.receivers:
            r(sender, **kwargs)


class FlaskCaughtTest(unittest.TestCase):
    """Flask catches a view's exception and answers 500 itself; got_request_exception hands it to GenClass."""

    def setUp(self) -> None:
        self.signal = Signal()
        self.saved = sys.modules.get("flask")
        sys.modules["flask"] = types.SimpleNamespace(got_request_exception=self.signal)  # type: ignore[assignment]
        self.saved_listening = wsgi._flask_listening
        wsgi._flask_listening = False
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()
        wsgi._flask_listening = self.saved_listening
        if self.saved is None:
            sys.modules.pop("flask", None)
        else:
            sys.modules["flask"] = self.saved

    def flask_app(self, propagate: bool = False) -> Any:
        signal = self.signal

        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            try:
                if env["PATH_INFO"].startswith("/missing"):
                    # an HTTPException: Flask answers 404 and sends no signal
                    start_response("404 NOT FOUND", [])
                    return [b"Not Found"]
                {}["sku"]
            except KeyError as e:
                signal.send(object(), _async_wrapper=None, exception=e)  # Flask.handle_exception
                if propagate:
                    raise
                start_response("500 INTERNAL SERVER ERROR", [])
                return [b"Internal Server Error"]
            start_response("200 OK", [])
            return [b"ok"]

        return app

    def test_a_view_error_flask_answered_is_reported_once(self) -> None:
        rec, body = run(self.flask_app(), environ("/cart/42"))
        self.assertEqual(rec.calls[0][0], "500 INTERNAL SERVER ERROR")
        self.assertEqual(body, b"Internal Server Error", "Flask's answer is unchanged")
        run(self.flask_app(), environ("/missing/1"))
        self.assertTrue(genclass.flush(5))
        (err,) = self.stub.records("errors")
        self.assertEqual(err["type"], "KeyError")
        self.assertIs(err["handled"], False)
        self.assertEqual(err["route"], "/cart/:id")
        spans = {s["name"]: s for s in self.stub.records("spans")}
        self.assertEqual(err["spanId"], spans["GET /cart/:id"]["spanId"])
        self.assertEqual(spans["GET /cart/:id"]["attrs"]["error"], "KeyError")
        self.assertEqual(self.signal.receivers.count(wsgi._on_flask_exception), 1, "connected once")

    def test_with_propagate_exceptions_it_is_reported_once(self) -> None:
        with self.assertRaises(KeyError):
            wsgi.Middleware(self.flask_app(propagate=True))(environ("/cart/1"), Recorder())
        self.assertTrue(genclass.flush(5))
        self.assertEqual([e["type"] for e in self.stub.records("errors")], ["KeyError"])


class WsgiInertTest(unittest.TestCase):
    def test_without_a_client_the_app_is_called_directly(self) -> None:
        genclass.close()
        got: Dict[str, Any] = {}

        def app(env: Dict[str, Any], start_response: Any) -> List[bytes]:
            got["start_response"] = start_response
            start_response("200 OK", [])
            return [b"x"]

        rec = Recorder()
        result = wsgi.Middleware(app)(environ(), rec)
        self.assertIs(got["start_response"], rec)
        self.assertEqual(result, [b"x"])
        self.assertEqual(rec.calls[0][1], [])


if __name__ == "__main__":
    unittest.main()
