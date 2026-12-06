# Text the app wrote is cut down before it is queued, as the collector cuts it again (sentry.ts scrub): checked on
# messages, log lines and attributes, metric tags, span names and statements, with bounded time on long input.

from __future__ import annotations

import json
import time
import unittest

from collector_stub import Stub, make_client

import genclass
from genclass._scrub import scrub, scrub_name


class ScrubTest(unittest.TestCase):
    def test_patterns(self) -> None:
        cases = {
            "card declined for user bob@example.com": "card declined for user <email>",
            "GET https://api.stripe.com/v1/charges?key=sk_live_123 failed": "GET <url> failed",
            "could not reach api.internal.example.com/v2/users/7": "could not reach <url>",
            "bad token=abc123def and password: hunter2, ok": "bad token=[redacted] and password: [redacted], ok",
            "No such file: '/Users/alice/projects/app/config.yaml'": "No such file: '~/projects/app/config.yaml'",
            "C:\\Users\\Carol Smith\\AppData\\Local\\app.log not found": "~\\AppData\\Local\\app.log not found",
            "requests failed with url: /v1/chat?key=abc&user=me": "requests failed with url: /v1/chat?<query>",
            "react@18.2.0 is fine, and chart.js/auto too": "react@18.2.0 is fine, and chart.js/auto too",
            "/users/123 not found": "/users/123 not found",
        }
        for given, kept in cases.items():
            self.assertEqual(scrub(given), kept, given)
        self.assertEqual(scrub_name("app@2.1.0.dev"), "app@2.1.0.dev")
        self.assertEqual(scrub_name("/home/bob/app/main.py"), "~/app/main.py")
        self.assertEqual(scrub(None), "None")

    def test_bounded_time(self) -> None:
        for s in ("a" * 5000, "a." * 2500, "token=" * 900, ("abc" * 20 + "@") * 80, "/home/" * 900, "?a=" * 1600):
            start = time.perf_counter()
            scrub(s)
            scrub_name(s)
            self.assertLess(time.perf_counter() - start, 0.25, s[:20])


class ScrubbedRecordsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def test_nothing_that_matches_leaves_the_process(self) -> None:
        try:
            raise ValueError("card declined for bob@example.com via https://pay.example.com/x?token=abc")
        except ValueError:
            genclass.capture_exception()
        genclass.log("error", "login failed for carol@example.com", note="password=hunter2", user="dave@example.com")
        genclass.count("signups", tags={"from": "https://ads.example.com/c?id=9"})
        with genclass.span("export for erin@example.com", fn="/Users/frank/x.py"):
            pass
        self.assertTrue(genclass.flush(5))
        raw = json.dumps([r["body"] for r in self.stub.requests])
        for secret in ("bob@", "carol@", "dave@", "erin@", "hunter2", "pay.example.com", "ads.example.com", "frank"):
            self.assertNotIn(secret, raw)
        (err,) = self.stub.records("errors")
        self.assertEqual(err["message"], "card declined for <email> via <url>")
        (log,) = self.stub.records("logs")
        self.assertEqual(log["attrs"], {"note": "password=[redacted]", "user": "<email>"})
        (span,) = self.stub.records("spans")
        self.assertEqual(span["name"], "export for <email>")
        self.assertEqual(span["attrs"], {"fn": "~/x.py"})


if __name__ == "__main__":
    unittest.main()
