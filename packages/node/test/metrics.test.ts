// Metrics (PROTOCOL.md 2.4): counters summed per send, gauges' last value, every distribution value.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { init, metrics, type GenClassClient } from "../src/index.js";
import { KEY, settle, startCollector, type Collector } from "./helpers.js";

interface SentMetric {
  name: string;
  type: string;
  value: number;
  unit?: string;
  tags?: Record<string, string>;
  ts: number;
}

let collector: Collector;
let client: GenClassClient | null = null;
beforeAll(async () => {
  collector = await startCollector();
});
afterAll(async () => {
  await collector.close();
});
beforeEach(async () => {
  await collector.reset();
  client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, checks: false });
});
afterEach(async () => {
  await client?.close();
  client = null;
});

const sent = () => collector.all<SentMetric>("metrics");

describe("PROTOCOL 2.4 metrics", () => {
  it("sums counters with the same name, unit and tags per send; tag order does not matter", async () => {
    metrics.count("orders.created", 1, { tags: { plan: "pro", region: "eu" } });
    metrics.count("orders.created", 1, { tags: { region: "eu", plan: "pro" } });
    metrics.count("orders.created");
    metrics.count("orders.created", 2, { tags: { plan: "free" } });
    metrics.count("orders.created", 5, { tags: { plan: "free" }, unit: "order" });
    await settle(client!, () => sent().length === 4);
    const by = (tags: unknown, unit?: string) => sent().find((m) => JSON.stringify(m.tags) === JSON.stringify(tags) && m.unit === unit)!;
    expect(by({ plan: "pro", region: "eu" }).value).toBe(2);
    expect(by(undefined).value).toBe(1);
    expect(by({ plan: "free" }).value).toBe(2);
    expect(by({ plan: "free" }, "order").value).toBe(5);
    expect(sent().every((m) => m.type === "counter")).toBe(true);

    await collector.reset();
    metrics.count("orders.created", 1, { tags: { plan: "pro", region: "eu" } });
    await settle(client!, () => sent().length === 1);
    expect(sent()[0]!.value).toBe(1);
  });

  it("a gauge sends its last value, a distribution every value", async () => {
    metrics.gauge("queue.depth", 10);
    metrics.gauge("queue.depth", 4);
    metrics.distribution("checkout.ms", 120, { unit: "millisecond" });
    metrics.distribution("checkout.ms", 80, { unit: "millisecond" });
    await settle(client!, () => sent().length === 3);
    expect(sent().filter((m) => m.type === "gauge")).toEqual([expect.objectContaining({ name: "queue.depth", value: 4 })]);
    expect(sent().filter((m) => m.type === "distribution").map((m) => m.value)).toEqual([120, 80]);
  });

  it("drops a name or value that is not valid, cleans units and tags", async () => {
    metrics.count("has space", 1);
    metrics.count("ok.name", Number.NaN);
    metrics.gauge("ok.name", Infinity);
    metrics.count(42 as unknown as string, 1);
    const tags: Record<string, string | number | boolean> = { n: 3, b: true, "bad key": "x" };
    for (let i = 0; i < 12; i++) tags[`t${i}`] = "v".repeat(100);
    metrics.count("good", 1, { unit: "not a unit!", tags });
    await settle(client!, () => sent().length === 1);
    const m = sent()[0]!;
    expect(m.name).toBe("good");
    expect(m.unit).toBeUndefined();
    expect(Object.keys(m.tags!)).toHaveLength(8);
    expect(m.tags).toMatchObject({ n: "3", b: "true" });
    expect(m.tags!.t0).toHaveLength(60);
  });
});
