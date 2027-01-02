# The logging handler and genclass.log: log lines with the trace and span open where they were logged, records with
# exc_info as errors, and a handler that never raises or prints.

from __future__ import annotations

import contextlib
import io
import logging
import os
import subprocess
import sys
import unittest

from collector_stub import KEY, SRC, Stub, closed_port, make_client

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
        # the app's own handler: with none, Python prints a warning on stderr itself (OwnLogsTest)
        self.own = logging.NullHandler()
        self.logger.addHandler(self.own)

    def tearDown(self) -> None:
        self.logger.removeHandler(self.handler)
        self.logger.removeHandler(self.own)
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


OWN_LOGS_SCRIPT = """
import logging, sys
import genclass
how, key, endpoint = sys.argv[1:4]
log = logging.getLogger("shop.orders")
if how.startswith("with"):
    genclass.init(key=key or None, endpoint=endpoint)
    handler = genclass.logging_handler(logging.ERROR if "error" in how else logging.WARNING)
if how == "with":
    logging.getLogger().addHandler(handler)
elif how == "with twice at error":
    logging.getLogger().addHandler(handler)
    log.addHandler(genclass.logging_handler())
if "null" in how:
    log.addHandler(logging.NullHandler())
    if how.startswith("with"):
        logging.getLogger().addHandler(handler)
if "basic" in how:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if how.startswith("with"):
        logging.getLogger().addHandler(handler)
log.info("server started")
log.warning("stock low for %d items", 3)
try:
    raise ValueError("card declined")
except ValueError:
    log.exception("payment failed for order 12")
genclass.close(0.1)
"""


class OwnLogsTest(unittest.TestCase):
    """The app's own log output is the same with and without the handler."""

    def output(self, how: str, key: str = KEY) -> str:
        env = {k: v for k, v in os.environ.items() if not k.startswith("GENCLASS_")}
        env["PYTHONPATH"] = SRC
        done = subprocess.run([sys.executable, "-W", "error", "-c", OWN_LOGS_SCRIPT, how, key, "http://127.0.0.1:%d" % closed_port()], env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout + done.stderr

    def test_an_app_that_configures_no_logging_still_prints_its_warnings(self) -> None:
        plain = self.output("without")
        self.assertIn("payment failed for order 12", plain)
        self.assertIn("stock low for 3 items", plain)
        for key in (KEY, ""):
            self.assertEqual(self.output("with", key), plain, "key %r" % key)
        self.assertEqual(self.output("with twice at error"), plain, "printed once, also below the handler's own level")

    def test_an_app_with_handlers_prints_what_it_did(self) -> None:
        for own in ("basic", "null"):
            plain = self.output("without, " + own)
            self.assertEqual("payment failed" in plain, own == "basic")
            for key in (KEY, ""):
                self.assertEqual(self.output("with, " + own, key), plain, own)

    def test_the_level_it_was_given_is_the_level_it_reports_from(self) -> None:
        stub = Stub()
        client = make_client(stub)
        logger = logging.getLogger("shop.levels")
        logger.propagate = False
        logger.setLevel(logging.DEBUG)
        logger.addHandler(logging.NullHandler())
        handler = genclass.logging_handler("ERROR")
        logger.addHandler(handler)
        try:
            logger.warning("not sent")
            logger.error("sent")
            handler.setLevel(logging.INFO)
            logger.debug("not sent either")
            logger.info("sent too")
            self.assertTrue(genclass.flush(5))
        finally:
            logger.handlers.clear()
            client.close(2)
            stub.close()
        self.assertEqual([l["body"] for l in stub.records("logs")], ["sent", "sent too"])


if __name__ == "__main__":
    unittest.main()
