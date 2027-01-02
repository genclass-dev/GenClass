// Logs (PROTOCOL.md 2.3): logger with the active trace, and console.warn / console.error when asked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { init, logger, withSpan, type GenClassClient } from "../src/index.js";
import { KEY, settle, startCollector, type Collector } from "./helpers.js";

interface SentLog {
  ts: number;
  level: string;
  body: string;
  attrs?: Record<string, unknown>;
  traceId?: string;
  spanId?: string;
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
});
afterEach(async () => {
  await client?.close();
  client = null;
});

const start = (extra: Record<string, unknown> = {}) => (client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, tracesSampleRate: 1, checks: false, ...extra }));
const logs = () => collector.all<SentLog>("logs");

describe("PROTOCOL 2.3 logs", () => {
  it("each level, with short attributes and the active trace and span ids", async () => {
    start();
    logger.info("server started", { port: 8080, tls: false, name: "x".repeat(500), nested: { a: 1 }, "bad key": 1, n: NaN });
    let ids = { traceId: "", spanId: "" };
    withSpan("job", (s) => {
      ids = { traceId: s.traceId, spanId: s.spanId };
      logger.warn("slow upstream");
      logger.error(new TypeError("parse failed"));
      logger.debug("detail");
    });
    await settle(client!, () => logs().length === 4);
    const [a, b, c, d] = logs();
    expect(a).toMatchObject({ level: "info", body: "server started", attrs: { port: 8080, tls: false } });
    expect((a!.attrs!.name as string).length).toBe(200);
    expect(Object.keys(a!.attrs!).sort()).toEqual(["name", "port", "tls"]);
    expect(a!.traceId).toBeUndefined();
    expect(b).toMatchObject({ level: "warning", body: "slow upstream", ...ids });
    expect(c).toMatchObject({ level: "error", body: "TypeError: parse failed", ...ids });
    expect(d).toMatchObject({ level: "debug", body: "detail" });
  });

  it("keeps at most 16 attributes and cuts the body to 1000 characters", async () => {
    start();
    const attrs: Record<string, number> = {};
    for (let i = 0; i < 30; i++) attrs[`k${i}`] = i;
    logger.info("y".repeat(5000), attrs);
    await settle(client!, () => logs().length === 1);
    expect(logs()[0]!.body).toHaveLength(1000);
    expect(Object.keys(logs()[0]!.attrs!)).toHaveLength(16);
  });

  it("console is not touched unless captureConsole is on", () => {
    const before = { warn: console.warn, error: console.error, log: console.log };
    start();
    expect(console.warn).toBe(before.warn);
    expect(console.error).toBe(before.error);
  });

  it("captureConsole: warn and error become logs, the original runs first, close puts the originals back", async () => {
    const calls: unknown[][] = [];
    const saved = { warn: console.warn, error: console.error, log: console.log };
    const origError = (...a: unknown[]) => {
      calls.push(a);
      if (a[0] === "explode") throw new Error("stream closed");
    };
    const origWarn = (...a: unknown[]) => calls.push(a);
    console.error = origError;
    console.warn = origWarn;
    try {
      start({ captureConsole: true });
      expect(console.error).not.toBe(origError);
      expect(console.log).toBe(saved.log);
      let inspected = 0;
      const obj = {
        [Symbol.for("nodejs.util.inspect.custom")]: () => {
          inspected++;
          return "custom";
        },
      };
      console.error("payment %s failed", "p_123", obj, new RangeError("too big"));
      console.warn("disk at", 91, "%");
      expect(() => console.error("explode")).toThrow("stream closed");
      expect(calls).toEqual([["payment %s failed", "p_123", obj, expect.any(RangeError)], ["disk at", 91, "%"], ["explode"]]);
      expect(inspected).toBe(0);
      await settle(client!, () => logs().length === 2);
      expect(logs()).toMatchObject([
        { level: "error", body: "payment p_123 failed [Object] RangeError: too big" },
        { level: "warning", body: "disk at 91 %" },
      ]);
      await client!.close();
      expect(console.error).toBe(origError);
      expect(console.warn).toBe(origWarn);
    } finally {
      console.error = saved.error;
      console.warn = saved.warn;
    }
  });
});
