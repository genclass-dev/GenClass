# Check-ins: check_in and the monitor decorator (sync and async): in_progress, then ok or error with the duration and
# the same id; the exception goes on up.

from __future__ import annotations

import asyncio
import unittest

from collector_stub import FakeClock, Stub, make_client

import genclass


class CheckInTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.clock = FakeClock()
        self.client = make_client(self.stub, clock=self.clock)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def sent(self) -> list:
        self.assertTrue(genclass.flush(5))
        return self.stub.records("checkins")

    def test_check_in_ties_a_start_to_its_end(self) -> None:
        run = genclass.check_in("Nightly Export", "in_progress", config={"schedule": "0 3 * * *", "margin_min": 5, "max_runtime_min": 30, "timezone": "Europe/Paris"})
        self.assertIsInstance(run, str)
        assert run is not None
        self.assertEqual(len(run), 32)
        self.assertEqual(genclass.check_in("Nightly Export", "ok", id=run, ms=1234.4), run)
        self.assertIsNone(genclass.check_in("nightly-export", "running"))
        self.assertIsNone(genclass.check_in("  !!  ", "ok"))
        start, end = self.sent()
        self.assertEqual(start["slug"], "nightly-export")
        self.assertEqual(start["status"], "in_progress")
        self.assertEqual(start["config"], {"schedule": {"type": "crontab", "value": "0 3 * * *"}, "marginMin": 5, "maxRuntimeMin": 30, "timezone": "Europe/Paris"})
        self.assertEqual((end["status"], end["id"], end["ms"]), ("ok", run, 1234))
        self.assertNotIn("config", end)

    def test_monitor_sync(self) -> None:
        @genclass.monitor("billing-sync", schedule=(15, "minutes"), margin_min=2)
        def sync(fail: bool) -> str:
            self.clock.advance(2.5)
            if fail:
                raise ConnectionError("upstream down")
            return "done"

        self.assertEqual(sync.__name__, "sync")
        self.assertEqual(sync(False), "done")
        with self.assertRaises(ConnectionError):
            sync(True)
        a_start, a_end, b_start, b_end = self.sent()
        self.assertEqual(a_start["config"], {"schedule": {"type": "interval", "value": 15, "unit": "minute"}, "marginMin": 2})
        self.assertEqual((a_end["status"], a_end["ms"]), ("ok", 2500))
        self.assertEqual(a_end["id"], a_start["id"])
        self.assertEqual((b_end["status"], b_end["ms"]), ("error", 2500))
        self.assertEqual(b_end["id"], b_start["id"])
        self.assertNotEqual(a_start["id"], b_start["id"])

    def test_monitor_async(self) -> None:
        @genclass.monitor("cleanup", schedule="@hourly")
        async def cleanup() -> int:
            await asyncio.sleep(0)
            self.clock.advance(0.25)
            return 7

        self.assertEqual(asyncio.run(cleanup()), 7)
        start, end = self.sent()
        self.assertEqual(start["config"], {"schedule": {"type": "crontab", "value": "@hourly"}})
        self.assertEqual((end["status"], end["ms"]), ("ok", 250))

    def test_a_clean_exit_is_ok(self) -> None:
        @genclass.monitor("job")
        def job(code: object) -> None:
            raise SystemExit(code)

        for code in (0, 2):
            with self.assertRaises(SystemExit):
                job(code)
        statuses = [c["status"] for c in self.sent()]
        self.assertEqual(statuses, ["in_progress", "ok", "in_progress", "error"])

    def test_without_a_client_the_job_runs_alone(self) -> None:
        self.client.close(1)

        @genclass.monitor("job")
        def job() -> int:
            return 1

        self.assertEqual(job(), 1)
        self.assertIsNone(genclass.check_in("job", "ok"))


if __name__ == "__main__":
    unittest.main()
