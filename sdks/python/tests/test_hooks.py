# Hooks are chained, never replaced: the previous sys.excepthook, threading.excepthook and asyncio handler still run.
# An uncaught exception in a real process prints the same traceback and exits with the same code as plain Python, and
# the collector still gets it.

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from typing import Any, List

from collector_stub import KEY, SRC, Stub, closed_port, make_client

import genclass

SCRIPT = '''
import os, sys
sys.path.insert(0, os.environ["GENCLASS_TEST_SRC"])
if os.environ.get("GENCLASS_TEST_ON"):
    import genclass
    genclass.init()

def checkout(order):
    total = order["total"]
    return total / order["count"]

checkout({"total": 10, "count": 0})
'''


class ExcepthookTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.calls: List[Any] = []
        self.saved_sys = sys.excepthook
        self.saved_thread = threading.excepthook

        def previous(*args: Any) -> None:
            self.calls.append(("sys", args))

        def previous_thread(args: Any) -> None:
            self.calls.append(("thread", args))

        self.previous = previous
        self.previous_thread = previous_thread
        sys.excepthook = previous
        threading.excepthook = previous_thread
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        sys.excepthook = self.saved_sys
        threading.excepthook = self.saved_thread
        self.stub.close()

    def test_sys_excepthook_reports_then_calls_the_previous_hook(self) -> None:
        self.assertIsNot(sys.excepthook, self.previous)
        try:
            raise ValueError("uncaught")
        except ValueError:
            info = sys.exc_info()
        sys.excepthook(*info)
        self.assertEqual(self.calls, [("sys", info)])
        (err,) = self.stub.wait_for("errors")
        self.assertEqual(err["type"], "ValueError")
        self.assertIs(err["handled"], False)

    def test_keyboard_interrupt_is_passed_on_but_not_reported(self) -> None:
        try:
            raise KeyboardInterrupt()
        except KeyboardInterrupt:
            info = sys.exc_info()
        sys.excepthook(*info)
        self.assertEqual(len(self.calls), 1)
        genclass.flush(2)
        self.assertEqual(self.stub.records("errors"), [])

    def test_threading_excepthook_reports_then_calls_the_previous_hook(self) -> None:
        def work() -> None:
            raise RuntimeError("in a thread")

        t = threading.Thread(target=work)
        t.start()
        t.join()
        self.assertEqual([c[0] for c in self.calls], ["thread"])
        self.assertIsInstance(self.calls[0][1].exc_value, RuntimeError)
        (err,) = self.stub.wait_for("errors")
        self.assertEqual(err["type"], "RuntimeError")
        self.assertIs(err["handled"], False)
        self.assertEqual(err["frames"][-1]["fn"], "ExcepthookTest.test_threading_excepthook_reports_then_calls_the_previous_hook.<locals>.work" if sys.version_info >= (3, 11) else "work")

    def test_close_puts_the_previous_hooks_back(self) -> None:
        self.client.close(1)
        self.assertIs(sys.excepthook, self.previous)
        self.assertIs(threading.excepthook, self.previous_thread)

    def test_a_hook_installed_after_ours_stays_on_close(self) -> None:
        ours = sys.excepthook

        def later(*args: Any) -> None:
            ours(*args)

        sys.excepthook = later
        self.client.close(1)
        self.assertIs(sys.excepthook, later)
        try:
            raise ValueError("after close")
        except ValueError:
            info = sys.exc_info()
        sys.excepthook(*info)
        self.assertEqual(self.calls, [("sys", info)], "ours only passes the call on once closed")

    def test_a_failing_previous_hook_still_raises_as_before(self) -> None:
        def broken(*args: Any) -> None:
            raise RuntimeError("the app's hook failed")

        self.client.close(1)
        sys.excepthook = broken
        client = make_client(self.stub)
        try:
            try:
                raise ValueError("x")
            except ValueError:
                info = sys.exc_info()
            with self.assertRaises(RuntimeError):
                sys.excepthook(*info)
        finally:
            client.close(1)
        self.assertEqual(self.stub.records("errors")[-1]["type"], "ValueError")


class ExitWaitTest(unittest.TestCase):
    """The exit wait is spent only when the process ends, and an earlier hook call does not use up the atexit wait."""

    def setUp(self) -> None:
        self.saved_sys = sys.excepthook
        self.calls: List[Any] = []
        sys.excepthook = lambda *args: self.calls.append(args)

    def tearDown(self) -> None:
        genclass.close(1)
        sys.excepthook = self.saved_sys

    def uncaught(self) -> Any:
        try:
            raise ValueError("uncaught")
        except ValueError:
            return sys.exc_info()

    def moved_clock(self) -> Any:
        """A client clock the test moves, which the module's own `time.monotonic` follows too (whichever it reads)."""
        import types
        from unittest import mock

        from collector_stub import FakeClock

        from genclass import _client

        clock = FakeClock()
        fake_time = types.SimpleNamespace(monotonic=clock.monotonic, time=clock.time)
        return clock, mock.patch.object(_client, "time", fake_time, create=True)

    def test_a_later_exit_gets_a_wait_of_its_own(self) -> None:
        stub = Stub(delay=0.3)
        clock, patched = self.moved_clock()
        try:
            with patched:
                client = make_client(stub, clock=clock, flush_seconds=60)
                genclass.log("info", "before")
                self.assertTrue(client.flush_at_exit(), "the first wait sends what is held")
                # the process went on for a minute (the hook was called by the REPL, a GUI toolkit, another thread...)
                clock.advance(60)
                genclass.log("info", "last words")
                self.assertTrue(client.flush_at_exit(), "the exit a minute later still waits for what is held")
            self.assertEqual([l["body"] for l in stub.records("logs")], ["before", "last words"])
        finally:
            stub.close()

    def test_waits_that_follow_each_other_share_two_seconds(self) -> None:
        stub = Stub(delay=3.0)
        clock, patched = self.moved_clock()
        try:
            with patched:
                client = make_client(stub, clock=clock, flush_seconds=60)
                client.flush_at_exit()  # the hook's wait starts the budget
                clock.advance(1.6)  # it took 1.6 s
                genclass.log("info", "held")
                start = time.monotonic()
                self.assertFalse(client.flush_at_exit(), "the collector does not answer in what is left")
                self.assertLess(time.monotonic() - start, 0.9, "the atexit wait gets what is left of the 2 s, not 2 s more")
        finally:
            genclass.close(0.1)
            stub.close()

    def test_the_hook_does_not_wait_when_the_process_goes_on(self) -> None:
        stub = Stub(delay=1.0)
        try:
            make_client(stub)
            # another thread calling the hook does not end the process
            took: List[float] = []

            def call() -> None:
                start = time.monotonic()
                sys.excepthook(*self.uncaught())
                took.append(time.monotonic() - start)

            t = threading.Thread(target=call)
            t.start()
            t.join(5)
            # nor does the interactive interpreter
            sys.ps1 = ">>> "  # type: ignore[attr-defined]
            try:
                start = time.monotonic()
                sys.excepthook(*self.uncaught())
                took.append(time.monotonic() - start)
            finally:
                del sys.ps1  # type: ignore[attr-defined]
            self.assertEqual(len(self.calls), 2, "the previous hook ran each time")
            self.assertTrue(all(t < 0.5 for t in took), took)
            # the main thread of a program that is not interactive waits for its error to be sent
            start = time.monotonic()
            sys.excepthook(*self.uncaught())
            self.assertGreater(time.monotonic() - start, 0.5)
            self.assertEqual(len(stub.wait_for("errors", 3)), 3, "every error was queued")
        finally:
            genclass.close(0.1)
            stub.close()


class AsyncioHandlerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def test_the_previous_handler_still_runs(self) -> None:
        seen: List[Any] = []

        async def main() -> None:
            loop = asyncio.get_running_loop()
            loop.set_exception_handler(lambda lp, ctx: seen.append(ctx["message"]))
            self.assertTrue(genclass.install_asyncio())
            self.assertTrue(genclass.install_asyncio(), "a second call keeps one handler")
            loop.call_exception_handler({"message": "task failed", "exception": ValueError("in a task")})
            self.client.close(2)
            self.assertEqual(loop.get_exception_handler().__name__, "<lambda>")

        asyncio.run(main())
        self.assertEqual(seen, ["task failed"])
        errors = self.stub.records("errors")
        self.assertEqual([e["type"] for e in errors], ["ValueError"])
        self.assertIs(errors[0]["handled"], False)

    def test_without_a_previous_handler_the_default_one_runs(self) -> None:
        async def main() -> None:
            self.assertTrue(genclass.install_asyncio())
            with self.assertLogs("asyncio", level="ERROR") as logs:
                asyncio.get_running_loop().call_exception_handler({"message": "task failed", "exception": KeyError("k")})
            self.assertIn("task failed", logs.output[0])

        asyncio.run(main())
        self.assertEqual(self.stub.wait_for("errors")[0]["type"], "KeyError")

    def test_no_running_loop(self) -> None:
        self.assertFalse(genclass.install_asyncio())


class UncaughtInAProcessTest(unittest.TestCase):
    """The real interpreter: an uncaught exception with GenClass prints and exits exactly as without it."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "job.py")
        with open(self.path, "w") as f:
            f.write(SCRIPT)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_script(self, on: bool, endpoint: str) -> "subprocess.CompletedProcess[str]":
        env = dict(os.environ)
        for name in ("GENCLASS_KEY", "GENCLASS_ENDPOINT", "GENCLASS_TEST_ON", "PYTHONWARNINGS"):
            env.pop(name, None)
        env["GENCLASS_TEST_SRC"] = SRC
        env["PYTHON_COLORS"] = "0"
        if on:
            env["GENCLASS_TEST_ON"] = "1"
            env["GENCLASS_KEY"] = KEY
            env["GENCLASS_ENDPOINT"] = endpoint
        return subprocess.run([sys.executable, self.path], cwd=self.tmp.name, env=env, capture_output=True, text=True, timeout=30)

    def test_same_traceback_and_exit_code_and_the_error_is_sent(self) -> None:
        stub = Stub()
        try:
            plain = self.run_script(False, stub.url)
            start = time.monotonic()
            with_sdk = self.run_script(True, stub.url)
            took = time.monotonic() - start
            self.assertEqual(plain.returncode, 1)
            self.assertEqual(with_sdk.returncode, plain.returncode)
            self.assertEqual(with_sdk.stderr, plain.stderr)
            self.assertIn("ZeroDivisionError: division by zero", plain.stderr)
            self.assertEqual(with_sdk.stdout, "")
            self.assertLess(took, 10)
            (err,) = stub.wait_for("errors")
            self.assertEqual(err["type"], "ZeroDivisionError")
            self.assertEqual(err["message"], "division by zero")
            self.assertIs(err["handled"], False)
            self.assertEqual([(f["fn"], f["file"]) for f in err["frames"]], [("<module>", "job.py"), ("checkout", "job.py")])
            self.assertEqual(stub.requests[0]["body"]["source"], "python")
        finally:
            stub.close()

    def test_a_collector_that_never_answers_delays_the_exit_by_two_seconds_at_most(self) -> None:
        stub = Stub(delay=20.0)
        try:
            start = time.monotonic()
            plain = self.run_script(False, stub.url)
            plain_took = time.monotonic() - start
            start = time.monotonic()
            with_sdk = self.run_script(True, stub.url)
            took = time.monotonic() - start
            self.assertEqual(with_sdk.returncode, plain.returncode)
            self.assertEqual(with_sdk.stderr, plain.stderr)
            # the hook and the atexit flush share one wait of 2 s
            self.assertLess(took, plain_took + 3.0)
            self.assertGreater(took, 1.5)
        finally:
            stub.close()

    def test_a_collector_that_is_down_changes_nothing(self) -> None:
        endpoint = "http://127.0.0.1:%d" % closed_port()
        plain = self.run_script(False, endpoint)
        start = time.monotonic()
        with_sdk = self.run_script(True, endpoint)
        self.assertLess(time.monotonic() - start, 8)
        self.assertEqual(with_sdk.returncode, plain.returncode)
        self.assertEqual(with_sdk.stderr, plain.stderr)


if __name__ == "__main__":
    unittest.main()
