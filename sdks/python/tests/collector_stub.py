# A stand-in collector on 127.0.0.1 (port 0) for the tests: it records every request it gets (headers, the decoded
# JSON body, its size and encoding) and answers with the statuses a test scripts, 202 by default.

from __future__ import annotations

import gzip
import json
import os
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from genclass._util import Clock  # noqa: E402

KEY = "gc_" + "A1b2C3d4E5f6G7h8I9j0K1"


class Stub:
    """A collector that records what it receives."""

    def __init__(self, answers: Optional[List[Tuple[int, Dict[str, str]]]] = None, delay: float = 0.0) -> None:
        self.requests: List[Dict[str, Any]] = []
        self.answers = list(answers or [])
        self.delay = delay
        self._cond = threading.Condition()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length)
                data = gzip.decompress(raw) if self.headers.get("content-encoding") == "gzip" else raw
                try:
                    body = json.loads(data.decode("utf-8"))
                except Exception:
                    body = None
                if stub.delay:
                    time.sleep(stub.delay)
                with stub._cond:
                    status, headers = stub.answers.pop(0) if stub.answers else (202, {})
                    stub.requests.append(
                        {"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body, "raw": raw, "size": len(raw), "status": status}
                    )
                    stub._cond.notify_all()
                payload = b'{"ok":true}' if status < 300 else b""
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        self.url = "http://127.0.0.1:%d" % self.port
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        self.thread.start()

    def wait(self, n: int, timeout: float = 5.0) -> bool:
        """Waits until at least n requests arrived."""
        deadline = time.monotonic() + timeout
        with self._cond:
            while len(self.requests) < n:
                left = deadline - time.monotonic()
                if left <= 0:
                    return False
                self._cond.wait(left)
            return True

    def wait_for(self, kind: str, n: int = 1, timeout: float = 5.0) -> List[Dict[str, Any]]:
        """Waits until at least n records of a kind arrived; returns them all."""
        deadline = time.monotonic() + timeout
        with self._cond:
            while True:
                found = self.records(kind)
                if len(found) >= n:
                    return found
                left = deadline - time.monotonic()
                if left <= 0:
                    return found
                self._cond.wait(left)

    def records(self, kind: str) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for r in list(self.requests):
            body = r["body"] or {}
            out.extend(body.get(kind) or [])
        return out

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def closed_port() -> int:
    """A port on 127.0.0.1 nothing listens on."""
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class FakeClock(Clock):
    """A clock the test moves by hand."""

    def __init__(self, wall: float = 1_765_000_000.0, mono: float = 1000.0) -> None:
        self.wall = wall
        self.mono = mono

    def time(self) -> float:
        return self.wall

    def monotonic(self) -> float:
        return self.mono

    def advance(self, seconds: float) -> None:
        self.wall += seconds
        self.mono += seconds


def make_client(stub: Optional[Stub] = None, **options: Any) -> Any:
    """A client that sends to the stub and is installed; the caller closes it."""
    from genclass import Client

    options.setdefault("traces_sample_rate", 1.0)
    options.setdefault("flush_seconds", 0.05)
    endpoint = options.pop("endpoint", stub.url if stub is not None else "http://127.0.0.1:%d" % closed_port())
    return Client(key=options.pop("key", KEY), endpoint=endpoint, **options).install()
