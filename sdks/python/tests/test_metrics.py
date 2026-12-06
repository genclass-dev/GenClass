# Metrics: counters with the same name, unit and tags summed per send, gauges keep the last value, distributions sent
# point by point, and what the collector would not keep left out here.

from __future__ import annotations

import unittest

from collector_stub import Stub, make_client

import genclass


class MetricsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub, flush_seconds=60)

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def points(self) -> list:
        self.assertTrue(genclass.flush(5))
        return self.stub.records("metrics")

    def test_counters_are_summed_per_name_unit_and_tags(self) -> None:
        for _ in range(5):
            genclass.count("orders.placed", tags={"plan": "pro"})
        genclass.count("orders.placed", 2.5, tags={"plan": "free"})
        genclass.count("orders.placed", tags={"plan": "pro"}, unit="order")
        points = self.points()
        got = sorted((p["value"], p.get("tags", {}).get("plan"), p.get("unit")) for p in points if p["type"] == "counter")
        self.assertEqual(got, [(1.0, "pro", "order"), (2.5, "free", None), (5.0, "pro", None)])
        genclass.count("orders.placed", tags={"plan": "pro"})
        self.assertTrue(genclass.flush(5))
        self.assertEqual(self.stub.requests[-1]["body"]["metrics"][0]["value"], 1.0, "a new sum after each send")

    def test_gauges_and_distributions(self) -> None:
        genclass.gauge("queue.depth", 10)
        genclass.gauge("queue.depth", 4)
        genclass.distribution("checkout.ms", 120, unit="millisecond")
        genclass.distribution("checkout.ms", 80, unit="millisecond")
        points = self.points()
        gauges = [p for p in points if p["type"] == "gauge"]
        dists = [p for p in points if p["type"] == "distribution"]
        self.assertEqual([g["value"] for g in gauges], [4.0])
        self.assertEqual(sorted(d["value"] for d in dists), [80.0, 120.0])
        self.assertEqual(dists[0]["unit"], "millisecond")

    def test_what_is_not_kept_is_left_out(self) -> None:
        self.assertFalse(genclass.count("bad name!"))
        self.assertFalse(genclass.count("x", float("nan")))
        self.assertFalse(genclass.gauge("x", float("inf")))
        self.assertFalse(genclass.distribution("x", "12"))  # type: ignore[arg-type]
        self.assertFalse(genclass.count("x", True))  # type: ignore[arg-type]
        self.assertTrue(genclass.count("tagged", tags={"t%d" % i: i for i in range(12)}, unit="bad unit!"))
        (point,) = self.points()
        self.assertEqual(len(point["tags"]), 8)
        self.assertEqual(point["tags"]["t3"], "3")
        self.assertNotIn("unit", point)


if __name__ == "__main__":
    unittest.main()
