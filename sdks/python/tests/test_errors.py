# Errors: what capture_exception reports (type, message with causes, frames in the protocol's order, files relative to
# the working directory, site-packages or the standard library), and what it never reports (local variables, source
# lines).

from __future__ import annotations

import json
import os
import unittest

from collector_stub import Stub, make_client

import genclass
from genclass._frames import Paths

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SECRET = "hunter2-very-secret-value"


class LibraryError(Exception):
    pass


def raise_inner(n: int) -> None:
    password = SECRET  # a local variable that must never leave the process
    if n > 0:
        raise ValueError("bad value %d" % n)
    del password


def call_outer() -> None:
    raise_inner(3)


class ErrorsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub, cwd=ROOT)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def sent(self) -> list:
        self.assertTrue(genclass.flush(5))
        return self.stub.records("errors")

    def test_frames_are_in_the_protocols_order_and_relative(self) -> None:
        try:
            call_outer()
        except ValueError:
            self.assertTrue(genclass.capture_exception())
        (err,) = self.sent()
        self.assertEqual(err["type"], "ValueError")
        self.assertEqual(err["message"], "bad value 3")
        self.assertEqual(err["level"], "error")
        self.assertIs(err["handled"], True)
        self.assertIs(err["first"], True)
        # the caller first, the frame that raised last (Python 3.11 and later name a method with its class)
        fns = [f["fn"].split(".")[-1] for f in err["frames"]]
        self.assertEqual(fns, ["test_frames_are_in_the_protocols_order_and_relative", "call_outer", "raise_inner"])
        for f in err["frames"]:
            self.assertEqual(f["file"], "tests/test_errors.py")
            self.assertIs(f["app"], True)
            self.assertIsInstance(f["line"], int)
        self.assertEqual(err["frames"][-1]["line"], raise_inner.__code__.co_firstlineno + 3)

    def test_library_frames_are_not_the_apps(self) -> None:
        try:
            json.loads("{not json")
        except ValueError:
            genclass.capture_exception()
        (err,) = self.sent()
        self.assertEqual(err["type"], "json.decoder.JSONDecodeError")
        files = [(f.get("file"), f.get("app")) for f in err["frames"]]
        self.assertEqual(files[0], ("tests/test_errors.py", True))
        self.assertIn(("json/decoder.py", None), files)
        self.assertIn(("json/__init__.py", None), files)

    def test_never_local_variables_or_source_lines(self) -> None:
        try:
            call_outer()
        except ValueError:
            genclass.capture_exception()
        self.sent()
        raw = json.dumps([r["body"] for r in self.stub.requests])
        self.assertNotIn(SECRET, raw)
        self.assertNotIn("password", raw)
        self.assertNotIn("raise ValueError", raw)
        self.assertNotIn(ROOT, raw, "no absolute path of this machine")
        for f in self.stub.records("errors")[0]["frames"]:
            self.assertLessEqual(set(f), {"fn", "file", "line", "app"})

    def test_causes_are_named_in_the_message(self) -> None:
        try:
            try:
                {}["missing"]
            except KeyError as e:
                raise LibraryError("could not load the order") from e
        except LibraryError:
            genclass.capture_exception()
        try:
            try:
                raise OSError("disk")
            except OSError:
                raise RuntimeError("while saving")
        except RuntimeError:
            genclass.capture_exception()
        first, second = self.sent()
        self.assertEqual(first["type"], "LibraryError" if LibraryError.__module__ == "__main__" else "test_errors.LibraryError")
        self.assertEqual(first["message"], "could not load the order (caused by KeyError)")
        self.assertEqual(second["message"], "while saving (while handling OSError)")

    def test_a_long_message_keeps_its_causes(self) -> None:
        try:
            try:
                raise KeyError("k")
            except KeyError as e:
                raise ValueError("x" * 1000) from e
        except ValueError:
            genclass.capture_exception()
        (err,) = self.sent()
        self.assertLessEqual(len(err["message"]), 300)
        self.assertTrue(err["message"].endswith("(caused by KeyError)"))

    def test_options_and_the_same_exception_once(self) -> None:
        try:
            raise ValueError("once")
        except ValueError as e:
            self.assertTrue(genclass.capture_exception(e, handled=False, level="warning", route="/orders/123?x=1", fingerprint=["billing", "retry"]))
            self.assertFalse(genclass.capture_exception(e), "an exception is reported once")
        (err,) = self.sent()
        self.assertIs(err["handled"], False)
        self.assertEqual(err["level"], "warning")
        self.assertEqual(err["route"], "/orders/:id")
        self.assertEqual(err["fingerprint"], ["billing", "retry"])

    def test_fingerprint_and_route_are_cut_as_the_collector_cuts_them(self) -> None:
        from genclass import wsgi

        genclass.capture_exception(ValueError("x"), fingerprint=["export", "/home/alice/jobs/nightly.py", "https://api.example.com/v1?key=1", "   "])

        def app(environ: dict, start_response: object) -> list:
            genclass.set_route("/users/bob@example.com/orders/{id}?x=1")
            raise KeyError("k")

        with self.assertRaises(KeyError):
            wsgi.Middleware(app)({"REQUEST_METHOD": "GET", "PATH_INFO": "/users/x"}, lambda *a: None)
        first, second = self.sent()
        self.assertEqual(first["fingerprint"], ["export", "~/jobs/nightly.py", "<url>"])
        self.assertEqual(second["route"], "/users/:id/orders/{id}")
        self.assertEqual([s["name"] for s in self.stub.records("spans")], ["GET /users/:id/orders/{id}"])
        raw = json.dumps([r["body"] for r in self.stub.requests])
        self.assertNotIn("alice", raw)
        self.assertNotIn("bob@", raw)

    def test_first_marks_the_first_of_a_kind(self) -> None:
        for _ in range(2):
            try:
                raise_inner(1)
            except ValueError:
                genclass.capture_exception()
        a, b = self.sent()
        self.assertIs(a.get("first"), True)
        self.assertNotIn("first", b)

    def test_an_exception_never_raised_gets_the_callers_stack(self) -> None:
        genclass.capture_exception(ValueError("made, not raised"))
        (err,) = self.sent()
        self.assertEqual(err["frames"][-1]["fn"].split(".")[-1], "test_an_exception_never_raised_gets_the_callers_stack")

    def test_nothing_outside_an_except_block(self) -> None:
        self.assertFalse(genclass.capture_exception())

    def test_error_inside_a_span_carries_its_trace_and_sends_it(self) -> None:
        with genclass.span("work") as s:
            try:
                raise ValueError("in a span")
            except ValueError:
                genclass.capture_exception()
        (err,) = self.sent()
        self.assertEqual(err["traceId"], s.trace_id)
        self.assertEqual(err["spanId"], s.span_id)
        self.assertEqual([x["spanId"] for x in self.stub.records("spans")], [s.span_id])


class PathsTest(unittest.TestCase):
    def test_files_as_they_are_reported(self) -> None:
        paths = Paths("/srv/app")
        self.assertEqual(paths.file("/srv/app/shop/views.py"), ("shop/views.py", True))
        self.assertEqual(paths.file("/home/alice/.venv/lib/python3.12/site-packages/requests/api.py"), ("requests/api.py", False))
        self.assertEqual(paths.file("/usr/lib/python3/dist-packages/yaml/loader.py"), ("yaml/loader.py", False))
        self.assertEqual(paths.file(os.path.join(os.path.dirname(os.__file__), "json", "decoder.py")), ("json/decoder.py", False))
        self.assertEqual(paths.file("<stdin>"), ("<stdin>", True))
        self.assertEqual(paths.file("<frozen importlib._bootstrap>")[1], False)
        file, app = paths.file("/home/alice/elsewhere/deep/tool.py")
        self.assertTrue(app)
        self.assertNotIn("alice", file)


if __name__ == "__main__":
    unittest.main()
