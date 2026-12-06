# The logging handler and genclass.log: log lines with the trace and span open where they were logged, records with
# exc_info as errors, and a handler that never raises or prints.

from __future__ import annotations

import contextlib
import io
import logging
import unittest

from collector_stub import Stub, make_client

import genclass


class LoggingTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)
        self.logger = logging.getLogger("shop.orders")
        self.logger.propagate = False
        self.logger.setLevel(logging.DEBUG)
        self.handler = genclass.logging_handler()
        self.logger.addHandler(self.handler)

    def tearDown(self) -> None:
        self.logger.removeHandler(self.handler)
        self.client.close(2)
        self.stub.close()

    def test_records_at_the_level_become_log_lines(self) -> None:
        self.logger.info("not sent")
        with genclass.span("checkout") as s:
            self.logger.warning("stock low for %s items", 3, extra={"customer_email": "a@example.com"})
        self.logger.error("payment failed")
        self.assertTrue(genclass.flush(5))
        logs = self.stub.records("logs")
        self.assertEqual([l["body"] for l in logs], ["stock low for 3 items", "payment failed"])
        warn, err = logs
        self.assertEqual(warn["level"], "warning")
        self.assertEqual(err["level"], "error")
        self.assertEqual(warn["attrs"], {"logger": "shop.orders"})
        self.assertEqual((warn["traceId"], warn["spanId"]), (s.trace_id, s.span_id))
        self.assertNotIn("traceId", err)
        self.assertNotIn("a@example.com", str(self.stub.requests[0]["body"]))
        self.assertIsInstance(warn["ts"], int)

    def test_exc_info_also_makes_an_error(self) -> None:
        try:
            {}["sku"]
        except KeyError:
            self.logger.exception("could not price the cart")
        self.assertTrue(genclass.flush(5))
        (log,) = self.stub.records("logs")
        (err,) = self.stub.records("errors")
        self.assertEqual(log["body"], "could not price the cart")
        self.assertEqual(err["type"], "KeyError")
        self.assertEqual(err["level"], "error")
        self.assertIs(err["handled"], True)
        self.assertEqual(err["frames"][-1]["fn"].split(".")[-1], "test_exc_info_also_makes_an_error")

    def test_a_bad_record_never_raises_or_prints(self) -> None:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.logger.warning("%d items", "not a number")
            self.logger.warning(object())
        self.assertEqual(err.getvalue(), "")
        self.assertTrue(genclass.flush(5))
        bodies = [l["body"] for l in self.stub.records("logs")]
        self.assertEqual(bodies[0], "%d items")
        self.assertTrue(bodies[1].startswith("<object object at"))

    def test_genclass_log(self) -> None:
        self.assertTrue(genclass.log("warn", "queue is long", depth=812, region="eu", ok=False, nested={"a": 1}))
        self.assertFalse(genclass.log("info", "   "))
        self.assertTrue(genclass.flush(5))
        (log,) = self.stub.records("logs")
        self.assertEqual(log["level"], "warning")
        self.assertEqual(log["attrs"], {"depth": 812, "region": "eu", "ok": False, "nested": "{'a': 1}"})

    def test_the_handler_does_nothing_without_a_client(self) -> None:
        self.client.close(1)
        self.logger.error("after close")
        self.assertEqual(self.stub.records("logs"), [])


if __name__ == "__main__":
    unittest.main()
