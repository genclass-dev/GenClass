# instrument_http against a local server: client spans, traceparent for allowed hosts only, the app's own header kept,
# errors passed on unchanged, the SDK's own requests never traced, and the originals put back on close.

from __future__ import annotations

import http.client
import re
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List

from collector_stub import Stub, closed_port, make_client

import genclass
from genclass._hosts import host_matcher, is_private_host
from genclass._http import target_host


class Target:
    """The app's upstream: records the traceparent header of each request."""

    def __init__(self) -> None:
        self.seen: List[Dict[str, Any]] = []
        target = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                target.seen.append({"path": self.path, "traceparent": self.headers.get_all("traceparent")})
                status = 503 if self.path.startswith("/fail") else 200
                self.send_response(status)
                self.send_header("content-length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class Proxy:
    """A proxy on 127.0.0.1 (a private name): answers CONNECT and requests for absolute addresses itself, recording
    the address and the traceparent header each request carried."""

    def __init__(self) -> None:
        self.seen: List[Dict[str, Any]] = []
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_CONNECT(self) -> None:  # noqa: N802
                self.send_response(200)
                self.end_headers()
                # the tunnel stays open, as a proxy's does (before 3.12 http.client sends CONNECT as HTTP/1.0)
                self.close_connection = False

            def do_GET(self) -> None:  # noqa: N802
                proxy.seen.append({"path": self.path, "host": self.headers.get("host"), "traceparent": self.headers.get_all("traceparent")})
                self.send_response(200)
                self.send_header("content-length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


ORIGINALS = {name: getattr(http.client.HTTPConnection, name) for name in ("putrequest", "putheader", "endheaders", "getresponse")}


class HttpTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.target = Target()

    def tearDown(self) -> None:
        genclass.close(2)
        self.target.close()
        self.stub.close()

    def test_client_spans_and_traceparent(self) -> None:
        make_client(self.stub)
        self.assertTrue(genclass.instrument_http())
        with genclass.span("job") as job:
            with urllib.request.urlopen(self.target.url + "/orders/12345?secret=1") as r:
                self.assertEqual(r.read(), b"ok")
        self.assertTrue(genclass.flush(5))
        spans = {s["name"]: s for s in self.stub.records("spans")}
        client_span = spans["GET /orders/:id"]
        self.assertEqual(client_span["kind"], "client")
        self.assertEqual(client_span["op"], "http")
        self.assertEqual(client_span["parentId"], job.span_id)
        self.assertEqual(client_span["attrs"], {"method": "GET", "route": "/orders/:id", "host": "127.0.0.1", "status": 200})
        (seen,) = self.target.seen
        self.assertEqual(seen["traceparent"], ["00-%s-%s-01" % (job.trace_id, client_span["spanId"])])
        self.assertNotIn("POST /v1/ingest", spans, "the SDK's own requests are not traced")

    def test_a_server_error_marks_the_span(self) -> None:
        make_client(self.stub)
        genclass.instrument_http()
        with genclass.span("job"):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(self.target.url + "/fail")
            caught.exception.close()
        self.assertTrue(genclass.flush(5))
        spans = {s["name"]: s for s in self.stub.records("spans")}
        self.assertEqual(spans["GET /fail"]["status"], "error")
        self.assertEqual(spans["GET /fail"]["attrs"]["status"], 503)

    def test_a_refused_connection_is_passed_on_unchanged(self) -> None:
        make_client(self.stub)
        genclass.instrument_http()
        port = closed_port()
        with genclass.span("job"):
            with self.assertRaises(urllib.error.URLError) as caught:
                urllib.request.urlopen("http://127.0.0.1:%d/x" % port, timeout=2)
        self.assertIsInstance(caught.exception.reason, ConnectionRefusedError)
        self.assertTrue(genclass.flush(5))
        spans = {s["name"]: s for s in self.stub.records("spans")}
        self.assertEqual(spans["GET /x"]["status"], "error")
        self.assertEqual(spans["GET /x"]["attrs"]["error"], "ConnectionRefusedError")

    def test_hosts_outside_propagate_to_get_no_header(self) -> None:
        make_client(self.stub, propagate_to=["api.example.com"])
        genclass.instrument_http()
        with genclass.span("job"):
            urllib.request.urlopen(self.target.url + "/a").close()
        self.assertTrue(genclass.flush(5))
        self.assertEqual(self.target.seen[0]["traceparent"], None)
        self.assertIn("GET /a", [s["name"] for s in self.stub.records("spans")])

    def test_the_apps_own_traceparent_is_kept(self) -> None:
        make_client(self.stub)
        genclass.instrument_http()
        mine = "00-%s-%s-01" % ("1" * 32, "2" * 16)
        headers = {"traceparent": mine}
        with genclass.span("job"):
            urllib.request.urlopen(urllib.request.Request(self.target.url + "/b", headers=headers)).close()
            conn = http.client.HTTPConnection("127.0.0.1", self.target.server.server_address[1])
            plain_headers = {"x-app": "1"}
            conn.request("GET", "/c", headers=plain_headers)
            conn.getresponse().read()
            conn.close()
        self.assertEqual(self.target.seen[0]["traceparent"], [mine])
        self.assertEqual(len(self.target.seen[1]["traceparent"]), 1)
        self.assertTrue(re.match(r"^00-[0-9a-f]{32}-[0-9a-f]{16}-01$", self.target.seen[1]["traceparent"][0]))
        self.assertEqual(plain_headers, {"x-app": "1"}, "the app's dict is not changed")

    def test_outside_a_trace_nothing_is_added(self) -> None:
        make_client(self.stub)
        genclass.instrument_http()
        urllib.request.urlopen(self.target.url + "/d").close()
        self.assertTrue(genclass.flush(5))
        self.assertIsNone(self.target.seen[0]["traceparent"])
        self.assertEqual(self.stub.records("spans"), [])

    def test_close_puts_the_originals_back(self) -> None:
        make_client(self.stub)
        genclass.instrument_http()
        self.assertIsNot(http.client.HTTPConnection.putrequest, ORIGINALS["putrequest"])
        genclass.close(1)
        for name, original in ORIGINALS.items():
            self.assertIs(getattr(http.client.HTTPConnection, name), original)
        urllib.request.urlopen(self.target.url + "/e").close()
        self.assertIsNone(self.target.seen[0]["traceparent"])

    def test_through_a_proxy_the_request_is_judged_by_its_own_host(self) -> None:
        """A private proxy in front of a public host: the trace id must not reach the public host."""
        proxy = Proxy()
        try:
            make_client(self.stub)
            genclass.instrument_http()
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": "http://127.0.0.1:%d" % proxy.port}))
            with genclass.span("job"):
                opener.open("http://api.example.com/v1/charges").read()
                tunnel = http.client.HTTPConnection("127.0.0.1", proxy.port)
                tunnel.set_tunnel("api.example.com", 443)
                tunnel.request("GET", "/v1/refunds")
                tunnel.getresponse().read()
                tunnel.close()
            self.assertTrue(genclass.flush(5))
            self.assertEqual([(s["path"], s["traceparent"]) for s in proxy.seen], [("http://api.example.com/v1/charges", None), ("/v1/refunds", None)])
            spans = {s["name"]: s for s in self.stub.records("spans")}
            self.assertEqual(spans["GET /v1/charges"]["attrs"]["host"], "api.example.com")
            self.assertEqual(spans["GET /v1/refunds"]["attrs"]["host"], "api.example.com")
        finally:
            proxy.close()

    def test_through_a_proxy_a_listed_host_gets_the_header(self) -> None:
        proxy = Proxy()
        try:
            make_client(self.stub, propagate_to=["api.example.com"])
            genclass.instrument_http()
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": "http://127.0.0.1:%d" % proxy.port}))
            with genclass.span("job"):
                opener.open("http://api.example.com/v1/charges").read()
                opener.open("http://other.example.com/v1/charges").read()
            self.assertEqual(len(proxy.seen[0]["traceparent"] or []), 1)
            self.assertIsNone(proxy.seen[1]["traceparent"])
        finally:
            proxy.close()

    def test_inert_client_patches_nothing(self) -> None:
        genclass.init(key=None, enabled=False)
        self.assertFalse(genclass.instrument_http())
        self.assertIs(http.client.HTTPConnection.putrequest, ORIGINALS["putrequest"])


class HostsTest(unittest.TestCase):
    def test_private_names_by_default(self) -> None:
        for host in ("localhost", "LOCALHOST:8080", "app.localhost", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10",
                     "[::1]:443", "fd12:3456::1", "redis", "orders-api", "db.internal", "printer.local", "users.default.svc"):
            self.assertTrue(is_private_host(host), host)
        for host in ("example.com", "api.stripe.com", "8.8.8.8", "172.32.0.1", "192.169.0.1", "2001:db8::1", "", "internal.example.com"):
            self.assertFalse(is_private_host(host), host)

    def test_rules(self) -> None:
        match = host_matcher(["api.example.com", "*.corp.example", "private", re.compile(r"^svc-\d+$")])
        self.assertTrue(match("api.example.com:443"))
        self.assertTrue(match("a.corp.example"))
        self.assertFalse(match("corp.example"))
        self.assertTrue(match("10.0.0.1"))
        self.assertTrue(match("svc-12"))
        self.assertFalse(match("example.com"))
        self.assertFalse(host_matcher([])("localhost"))
        self.assertTrue(host_matcher(None)("localhost"))

    def test_the_host_a_request_is_for(self) -> None:
        direct = http.client.HTTPConnection("10.0.0.7", 8080)
        self.assertEqual(target_host(direct, "/orders?x=1"), "10.0.0.7")
        self.assertEqual(target_host(direct, "/r?next=http://evil.example/x"), "10.0.0.7")
        self.assertEqual(target_host(direct, "http://user:pw@API.example.com:8443/v1?x=1"), "api.example.com")
        self.assertEqual(target_host(direct, "https://[2001:db8::1]:443/x"), "2001:db8::1")
        tunnel = http.client.HTTPConnection("10.0.0.7", 3128)
        tunnel.set_tunnel("api.example.com", 443)
        self.assertEqual(target_host(tunnel, "/v1/x"), "api.example.com")


if __name__ == "__main__":
    unittest.main()
