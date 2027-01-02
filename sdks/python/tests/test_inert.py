# Without a key the SDK is inert (no thread, no hook, no patch, nothing sent); the options come from the environment;
# and a collector that is down costs the app nothing: no exception, no output, bounded waits.

from __future__ import annotations

import asyncio
import contextlib
import http.client
import io
import json
import logging
import os
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import unittest
from typing import Any, Dict, List
from unittest import mock

from collector_stub import HERE, KEY, SRC, Stub, closed_port

import genclass
from genclass import asgi, wsgi


def sender_threads() -> List[threading.Thread]:
    return [t for t in threading.enumerate() if t.name == "genclass-sender"]


def exercise_everything() -> List[Any]:
    """Every public function once, with a request through both middlewares; returns what they returned."""
    out: List[Any] = []
    try:
        raise ValueError("x")
    except ValueError:
        out.append(genclass.capture_exception())
    out.append(genclass.capture_exception(RuntimeError("y"), handled=False, level="fatal", route="/a/1", fingerprint=["f"]))
    out.append(genclass.log("error", "line", a=1))
    out.append(genclass.count("c"))
    out.append(genclass.gauge("g", 1))
    out.append(genclass.distribution("d", 1))
    out.append(genclass.check_in("job", "in_progress"))
    out.append(genclass.instrument_http())
    conn = genclass.instrument_dbapi(sqlite3.connect(":memory:"), "sqlite")
    with genclass.span("s", rows=1) as s:
        s.set_attr("cache", "hit")
        conn.execute("SELECT 1").fetchall()
        genclass.set_route("/x/{id}")
    conn.close()

    @genclass.monitor("m")
    def job() -> int:
        return 1

    out.append(job())
    out.append(genclass.install_asyncio())
    logger = logging.getLogger("inert-test")
    logger.propagate = False
    logger.addHandler(logging.NullHandler())  # the app's own: with none, Python prints the record on stderr itself
    handler = genclass.logging_handler()
    logger.addHandler(handler)
    try:
        try:
            raise KeyError("k")
        except KeyError:
            logger.exception("logged")
    finally:
        logger.removeHandler(handler)

    def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
        start_response("200 OK", [])
        return [b"ok"]

    out.append(wsgi.Middleware(app)({"REQUEST_METHOD": "POST", "PATH_INFO": "/o", "CONTENT_LENGTH": "3"}, lambda *a: None))

    async def aapp(scope: Any, receive: Any, send: Any) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def send(message: Any) -> None:
        pass

    async def receive() -> Any:
        return {"type": "http.request"}

    asyncio.run(asgi.Middleware(aapp)({"type": "http", "method": "GET", "path": "/", "headers": []}, receive, send))
    out.append(genclass.flush(1))
    return out


class InertTest(unittest.TestCase):
    def setUp(self) -> None:
        genclass.close()
        self.saved_hook = sys.excepthook
        self.saved_putrequest = http.client.HTTPConnection.putrequest

    def tearDown(self) -> None:
        genclass.close()

    def test_no_key_means_nothing_runs(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("GENCLASS_KEY", None)
            before = len(sender_threads())
            client = genclass.init()
            self.assertFalse(client.active)
            self.assertEqual(client.inert_reason, "no key (GENCLASS_KEY)")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                results = exercise_everything()
            self.assertEqual(err.getvalue(), "")
            self.assertEqual(results, [False, False, False, False, False, False, None, False, 1, False, [b"ok"], True])
            self.assertEqual(len(sender_threads()), before)
            self.assertIs(sys.excepthook, self.saved_hook)
            self.assertIs(http.client.HTTPConnection.putrequest, self.saved_putrequest)
            self.assertIs(genclass.get_client(), client)

    def test_other_reasons_to_be_inert(self) -> None:
        self.assertEqual(genclass.init(key=KEY, enabled=False).inert_reason, "enabled=False")
        self.assertIn("not a GenClass project key", genclass.init(key="https://abc@o1.ingest.sentry.io/1").inert_reason or "")
        self.assertIn("http or https", genclass.init(key=KEY, endpoint="ftp://example.com").inert_reason or "")

    def test_options_from_the_environment(self) -> None:
        stub = Stub()
        try:
            env = {
                "GENCLASS_KEY": KEY,
                "GENCLASS_ENDPOINT": stub.url + "/",
                "GENCLASS_SERVICE": "billing-worker",
                "GENCLASS_RELEASE": "billing@2.4.1",
                "GENCLASS_ENVIRONMENT": "staging",
            }
            with mock.patch.dict(os.environ, env):
                client = genclass.init()
            self.assertTrue(client.active)
            self.assertEqual(client.endpoint, stub.url + "/v1/ingest")
            genclass.log("info", "hello")
            self.assertTrue(genclass.flush(5))
            body = stub.requests[0]["body"]
            self.assertEqual(
                {k: body[k] for k in ("schema", "source", "sdk", "service", "release", "environment", "platform")},
                {
                    "schema": "genclass-ingest/1",
                    "source": "python",
                    "sdk": genclass.SDK,
                    "service": "billing-worker",
                    "release": "billing@2.4.1",
                    "environment": "staging",
                    "platform": "python",
                },
            )
            explicit = genclass.init(key=KEY, endpoint=stub.url + "/v1/ingest", service="api")
            self.assertEqual(explicit.endpoint, stub.url + "/v1/ingest")
            self.assertEqual(explicit.service, "api")
            self.assertFalse(client.active, "a second init closes the first client")
        finally:
            genclass.close()
            stub.close()

    def test_what_was_not_given_is_left_out(self) -> None:
        stub = Stub()
        try:
            with mock.patch.dict(os.environ, {}, clear=False):
                for name in ("GENCLASS_SERVICE", "GENCLASS_RELEASE", "GENCLASS_ENVIRONMENT"):
                    os.environ.pop(name, None)
                client = genclass.init(key=KEY, endpoint=stub.url)
            # never the text "None", which the dashboard would list as a release
            self.assertEqual((client.service, client.release, client.environment), (None, None, None))
            genclass.log("info", "hello")
            self.assertTrue(genclass.flush(5))
            body = stub.requests[0]["body"]
            self.assertEqual([k for k in ("service", "release", "environment") if k in body], [])
        finally:
            genclass.close()
            stub.close()

    def test_the_default_endpoint(self) -> None:
        with mock.patch.dict(os.environ, {"GENCLASS_KEY": KEY}):
            os.environ.pop("GENCLASS_ENDPOINT", None)
            client = genclass.Client()
        # genclass.dev sends only /api/* (and a few page paths) to the collector (telemetry-worker/wrangler.toml
        # routes): https://genclass.dev/v1/ingest would never reach it.
        self.assertEqual(genclass._client.DEFAULT_ENDPOINT, "https://genclass.dev/api")
        self.assertEqual(client.endpoint, "https://genclass.dev/api/v1/ingest")

    def test_an_endpoint_the_app_sets_is_used_as_given(self) -> None:
        cases = [
            ("https://genclass.dev", "https://genclass.dev/v1/ingest"),
            ("https://collector.example.com/", "https://collector.example.com/v1/ingest"),
            ("https://genclass.dev/api", "https://genclass.dev/api/v1/ingest"),
            ("https://genclass.dev/api/v1/ingest", "https://genclass.dev/api/v1/ingest"),
        ]
        for given, url in cases:
            by_option = genclass.Client(key=KEY, endpoint=given, sender_thread=False)
            self.assertEqual(by_option.endpoint, url, given)
            with mock.patch.dict(os.environ, {"GENCLASS_KEY": KEY, "GENCLASS_ENDPOINT": given}):
                by_env = genclass.Client(sender_thread=False)
            self.assertEqual(by_env.endpoint, url, given)


class CollectorDownTest(unittest.TestCase):
    def tearDown(self) -> None:
        genclass.close()

    def test_never_raises_and_never_prints(self) -> None:
        err = io.StringIO()
        out = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(out):
            client = genclass.init(key=KEY, endpoint="http://127.0.0.1:%d" % closed_port(), traces_sample_rate=1.0, flush_seconds=0.05)
            self.assertTrue(client.active)
            start = time.monotonic()
            for _ in range(3):
                results = exercise_everything()
            took = time.monotonic() - start
            closing = time.monotonic()
            genclass.close(1)
            closed_in = time.monotonic() - closing
        self.assertEqual(err.getvalue(), "")
        self.assertEqual(out.getvalue(), "")
        self.assertLess(took, 10)
        self.assertLess(closed_in, 2)
        self.assertEqual(results[-1], False, "the last flush reports that records were not sent")
        self.assertGreater(sum(client.transport.dropped.values()), 0)
        self.assertLessEqual(client.transport.requests, 4, "three failures in a row stop the sender")

    def test_a_collector_that_never_answers_never_blocks_a_request(self) -> None:
        stub = Stub(delay=5)
        try:
            genclass.init(key=KEY, endpoint=stub.url, traces_sample_rate=1.0, flush_seconds=0.05)

            def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
                start_response("200 OK", [])
                return [b"ok"]

            mw = wsgi.Middleware(app)
            mw({"REQUEST_METHOD": "GET", "PATH_INFO": "/"}, lambda *a: None)
            time.sleep(0.2)  # the sender is now waiting on the collector
            start = time.monotonic()
            for _ in range(200):
                mw({"REQUEST_METHOD": "GET", "PATH_INFO": "/"}, lambda *a: None)
                genclass.capture_exception(ValueError("x"))
            self.assertLess(time.monotonic() - start, 1.0)
            start = time.monotonic()
            self.assertFalse(genclass.flush(0.3))
            self.assertLess(time.monotonic() - start, 1.0)
        finally:
            genclass.close(0.2)
            stub.close()



C_FORK_SCRIPT = """
import ctypes, json, os, sys, threading, time
from collector_stub import KEY, Stub
import genclass, genclass.wsgi
state = sys.argv[1]
stub = Stub()
client = genclass.init(key=KEY, endpoint=stub.url, traces_sample_rate=1.0, flush_seconds=0.2)
if state != "nothing recorded":
    genclass.log("warning", "while the app loads")
    assert genclass.flush(5)
def app(environ, start_response):
    start_response("200 OK", [])
    return [b"x"]
served = genclass.wsgi.Middleware(app)
held = threading.Event()
if state == "the locks held":
    # as the sender thread may hold them at the moment of the fork
    def hold():
        with client.transport._cond, client.tracer._lock, client.checks._lock, client._lock:
            held.set()
            time.sleep(1)
    threading.Thread(target=hold, daemon=True).start()
    held.wait(5)
pid = ctypes.PyDLL(None).fork()
if pid == 0:
    for _ in range(5):
        served({"REQUEST_METHOD": "GET", "PATH_INFO": "/w"}, lambda *a: None)
    genclass.log("warning", "in the worker")
    genclass.flush(5)
    os._exit(0)
deadline = time.monotonic() + 8
while time.monotonic() < deadline and os.waitpid(pid, os.WNOHANG) == (0, 0):
    time.sleep(0.02)
genclass.flush(5)
logs = [l["body"] for l in stub.records("logs")]
print(json.dumps({"sessions": sum(s["count"] for s in stub.records("sessions")), "worker logs": logs.count("in the worker"), "master logs": logs.count("while the app loads")}))
sys.stdout.flush()
try:
    os.kill(pid, 9)
except OSError:
    pass
os._exit(0)
"""

SCOPE_FORK_SCRIPT = """
import json, os, threading, time
from collector_stub import KEY, closed_port
import genclass
from genclass import _trace
genclass.init(key=KEY, endpoint="http://127.0.0.1:%d" % closed_port())
held = threading.Event()
def hold():
    with _trace._SCOPES_LOCK:
        held.set()
        time.sleep(1)
threading.Thread(target=hold, daemon=True).start()
held.wait(5)
pid = os.fork()
if pid == 0:
    with genclass.span("in the child"):
        pass
    os._exit(0)
print(json.dumps({"code": os.waitpid(pid, 0)[1]}))
"""

HUNG_CHILD_SCRIPT = """
import json, multiprocessing, socket, sys, time
import genclass
from collector_stub import KEY
# takes connections and never answers
silent = socket.socket()
silent.bind(("127.0.0.1", 0))
silent.listen(16)
genclass.init(key=KEY, endpoint="http://127.0.0.1:%d" % silent.getsockname()[1])
def job():
    genclass.capture_exception(ValueError("job"))
    sys.excepthook(ValueError, ValueError("told by hand"), None)
p = multiprocessing.get_context("fork").Process(target=job)
at = time.monotonic()
p.start()
p.join()
print(json.dumps({"code": p.exitcode, "seconds": time.monotonic() - at}), flush=True)
"""

# written to a file: spawn and forkserver read the main module again in the child
CHILDREN_SCRIPT = """
import json, os, runpy, sys, tempfile
source = '''
import json, multiprocessing, sys
import genclass
from collector_stub import KEY, Stub
def job(i, url):
    genclass.init(key=KEY, endpoint=url) if genclass.get_client() is None else None
    genclass.capture_exception(ValueError("job %d" % i))
if __name__ == "__main__":
    multiprocessing.set_start_method(sys.argv[1])
    stub = Stub()
    if sys.argv[1] == "fork":
        genclass.init(key=KEY, endpoint=stub.url)
    children = [multiprocessing.Process(target=job, args=(i, stub.url)) for i in range(3)]
    for p in children:
        p.start()
    for p in children:
        p.join()
    stub.wait_for("errors", 3, 2)
    print(json.dumps({"errors": sorted(e["message"] for e in stub.records("errors")), "codes": [p.exitcode for p in children]}))
'''
folder = tempfile.mkdtemp()
path = os.path.join(folder, "jobs.py")
with open(path, "w") as f:
    f.write(source)
sys.stdout.flush()
import subprocess
try:
    sys.exit(subprocess.run([sys.executable, "-W", "ignore", path, sys.argv[1]]).returncode)
finally:
    os.remove(path)
    os.rmdir(folder)
"""


@unittest.skipUnless(hasattr(os, "fork"), "no fork on this platform")
class ForkTest(unittest.TestCase):
    def test_a_forked_child_sends_its_own_records(self) -> None:
        import warnings

        stub = Stub()
        try:
            genclass.init(key=KEY, endpoint=stub.url, flush_seconds=0.05)
            genclass.log("info", "parent")
            self.assertTrue(genclass.flush(5))
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", DeprecationWarning)
                pid = os.fork()
            if pid == 0:  # pragma: no cover - the child
                code = 1
                try:
                    genclass.log("info", "child")
                    code = 0 if genclass.flush(5) else 2
                finally:
                    os._exit(code)
            _, status = os.waitpid(pid, 0)
            self.assertEqual(os.WEXITSTATUS(status), 0)
            self.assertEqual(sorted(l["body"] for l in stub.records("logs")), ["child", "parent"])
        finally:
            genclass.close(1)
            stub.close()

    def run_script(self, script: str, *args: str) -> Dict[str, Any]:
        env = {k: v for k, v in os.environ.items() if not k.startswith("GENCLASS_")}
        env["PYTHONPATH"] = os.pathsep.join([SRC, HERE])
        # -W ignore: a fork with threads running warns on 3.12 and later
        proc = subprocess.Popen([sys.executable, "-W", "ignore", "-c", script, *args], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=60)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail("a forked child never ended")
        self.assertEqual(proc.returncode, 0, err)
        return json.loads(out.strip().splitlines()[-1])

    def test_a_fork_python_does_not_know_of(self) -> None:
        # uWSGI forks its workers in C, without Python's at-fork handlers, after the app was loaded in the master
        for state in ("nothing recorded", "one line sent", "the locks held"):
            out = self.run_script(C_FORK_SCRIPT, state)
            self.assertEqual(out["sessions"], 5, state)
            self.assertEqual(out["worker logs"], 1, state)
            self.assertEqual(out["master logs"], 0 if state == "nothing recorded" else 1, state + ": the master's line is sent once")

    def test_a_child_forked_while_a_span_is_entered_can_enter_spans(self) -> None:
        self.assertEqual(self.run_script(SCOPE_FORK_SCRIPT), {"code": 0})

    def test_what_a_multiprocessing_child_recorded_last_is_sent(self) -> None:
        import multiprocessing

        for method in multiprocessing.get_all_start_methods():
            out = self.run_script(CHILDREN_SCRIPT, method)
            self.assertEqual(out["errors"], ["job 0", "job 1", "job 2"], method)
            self.assertEqual(out["codes"], [0, 0, 0], method)

    @unittest.skipUnless(hasattr(os, "fork"), "needs fork")
    def test_a_multiprocessing_child_waits_a_second_at_most_for_a_collector_that_hangs(self) -> None:
        out = self.run_script(HUNG_CHILD_SCRIPT)
        self.assertEqual(out["code"], 0)
        self.assertGreater(out["seconds"], 0.5)
        self.assertLess(out["seconds"], 1.8)



if __name__ == "__main__":
    unittest.main()
