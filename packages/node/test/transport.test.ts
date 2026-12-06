// The queue and the transport against a stand-in collector (PROTOCOL.md sections 1 and 3).

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Queue } from "../src/queue.js";
import { INGEST_SCHEMA, LIMITS, type Head, type LogRecord } from "../src/records.js";
import { BREAK_MS, JSON_MAX, Sender, Transport, retryAfterMs } from "../src/transport.js";
import { KEY, startCollector, testClock, type Collector } from "./helpers.js";

const head: Head = { schema: INGEST_SCHEMA, source: "node", sdk: "genclass-node/test", service: "svc", release: "r1", environment: "test", platform: "node" };

let collector: Collector;
beforeAll(async () => {
  collector = await startCollector();
});
afterAll(async () => {
  await collector.close();
});
beforeEach(async () => {
  await collector.reset();
});

function make(clock = testClock()) {
  const q = new Queue();
  const debug: string[] = [];
  const t = new Transport({ url: `${collector.url}/v1/ingest`, key: KEY, now: clock.now, timeoutMs: 2000, debug: (m) => debug.push(m), quiet: (fn) => fn() });
  const s = new Sender(q, head, t, clock.now);
  return { q, t, s, clock, debug };
}

const log = (i: number, body = `line ${i}`): LogRecord => ({ ts: 1, level: "info", body });
/** The collector's limits (telemetry-worker/src/platform/ingest.ts MAX_BODY, MAX_DECODED; PROTOCOL.md section 1). */
const COLLECTOR_BODY_MAX = 1024 * 1024;
const COLLECTOR_DECODED_MAX = 4 * 1024 * 1024;

describe("PROTOCOL 1: request limits, gzip, one request in flight", () => {
  it("splits what is held into requests within the per-request limits, and delivers all of it", async () => {
    const { q, s } = make();
    for (let i = 0; i < 1200; i++) q.add("logs", log(i));
    for (let i = 0; i < 45; i++) q.add("errors", { type: "Error", message: `e${i}`, level: "error", handled: true, frames: [], ts: 1 });
    for (let i = 0; i < 30; i++) q.add("checkins", { slug: `job-${i}`, status: "ok", ts: 1 });
    for (let i = 0; i < 700; i++) q.metric("counter", `m.${i}`, 1, undefined, undefined, 1);
    q.session("ok", 7);
    expect(await s.drain()).toBe(true);
    for (const r of collector.received) {
      expect(r.path).toBe("/v1/ingest");
      expect(r.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(r.headers["content-type"]).toBe("application/json");
      expect(r.body).toMatchObject({ schema: "genclass-ingest/1", source: "node", sdk: "genclass-node/test", service: "svc", release: "r1", environment: "test", platform: "node" });
      expect(r.body.token).toBeUndefined();
      for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) expect(((r.body[k] as unknown[]) ?? []).length).toBeLessThanOrEqual(LIMITS[k]);
    }
    expect(collector.all("logs")).toHaveLength(1200);
    expect(collector.all("errors")).toHaveLength(45);
    expect(collector.all("checkins")).toHaveLength(30);
    expect(collector.all("metrics")).toHaveLength(700);
    expect(collector.all("sessions")).toEqual([{ status: "ok", count: 7, ts: expect.any(Number) }]);
    expect(collector.received.length).toBe(3);
  });

  it("gzips a body over 1 KiB and sends a small one as it is", async () => {
    const { q, s } = make();
    q.add("logs", log(1));
    await s.drain();
    expect(collector.received[0]!.gzip).toBe(false);
    for (let i = 0; i < 100; i++) q.add("logs", log(i, "x".repeat(50)));
    await s.drain();
    const big = collector.received[1]!;
    expect(big.gzip).toBe(true);
    expect(big.headers["content-encoding"]).toBe("gzip");
    expect(big.rawLength).toBeLessThan(big.text.length);
    expect((big.body.logs as unknown[]).length).toBe(100);
  });

  it("never has more than one request in flight", async () => {
    const { q, s } = make();
    await collector.plan([{ status: 202, delayMs: 120 }, { status: 202, delayMs: 120 }, { status: 202, delayMs: 120 }]);
    for (let i = 0; i < 1400; i++) q.add("logs", log(i));
    const runs = [s.flush(), s.flush(), s.sendRaw(JSON.stringify({ ...head, logs: [log(-1)] })), s.flush()];
    await Promise.all(runs);
    await s.drain();
    expect(collector.received.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...collector.received.map((r) => r.maxActive))).toBe(1);
  });

  it("halves a body whose JSON is too long and sends the rest after it", async () => {
    const { q, s } = make();
    for (let i = 0; i < 500; i++) q.add("logs", log(i, "y".repeat(6000)));
    await s.drain();
    const sizes = collector.received.map((r) => Buffer.byteLength(r.text));
    expect(sizes.length).toBeGreaterThan(1);
    for (const r of collector.received) {
      expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(JSON_MAX);
      expect(r.rawLength).toBeLessThanOrEqual(COLLECTOR_BODY_MAX);
    }
    // no needless splitting: every request but the last carries at least half of what one may
    for (const n of sizes.slice(0, -1)) expect(n).toBeGreaterThan(JSON_MAX / 2);
    expect(collector.all("logs")).toHaveLength(500);
  });

  it("text that does not compress and text outside ASCII stay within the collector's limits (1 MiB sent, 4 MiB decoded)", async () => {
    const { q, s } = make();
    // 400 lines of 4,200 random CJK characters each: 1.7 million characters, 5 MB as UTF-8, about 2.5 MB gzipped
    let seed = 7;
    const cjk = (n: number): string => {
      let out = "";
      for (let i = 0; i < n; i++) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        out += String.fromCharCode(0x4e00 + (seed % 20_000));
      }
      return out;
    };
    for (let i = 0; i < 400; i++) q.add("logs", log(i, cjk(4200)));
    expect(await s.drain()).toBe(true);
    for (const r of collector.received) {
      expect(r.rawLength).toBeLessThanOrEqual(COLLECTOR_BODY_MAX);
      expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(COLLECTOR_DECODED_MAX);
    }
    expect(collector.all("logs")).toHaveLength(400);
  });

  it("the body sent at the end of the process carries the crash first and one crashed session", () => {
    const { q, s } = make();
    q.add("errors", { type: "Error", message: "earlier", level: "error", handled: true, frames: [], ts: 1 });
    q.session("ok", 3);
    const json = s.last({ type: "Error", message: "boom", level: "fatal", handled: false, frames: [], ts: 2 }, true)!;
    const b = JSON.parse(json);
    expect(b.errors.map((e: { message: string }) => e.message)).toEqual(["boom", "earlier"]);
    expect(b.sessions).toEqual(expect.arrayContaining([{ status: "ok", count: 3, ts: expect.any(Number) }, { status: "crashed", count: 1, ts: expect.any(Number) }]));
    expect(s.last(null, false)).toBeNull();
  });
});

describe("PROTOCOL 3: back-off, one retry, the breaker", () => {
  it("429 drops what is held and waits for retry-after", async () => {
    const { q, t, s, clock } = make();
    await collector.plan([{ status: 429, headers: { "retry-after": "30" } }]);
    for (let i = 0; i < 10; i++) q.add("logs", log(i));
    await s.drain();
    expect(collector.received.length).toBe(1);
    expect(q.size()).toBe(0);
    expect(s.pending()).toBe(false);
    expect(t.pausedUntil).toBe(clock.now() + 30_000);
    q.add("logs", log(99));
    await s.flush();
    expect(collector.received.length).toBe(1);
    clock.advance(30_000);
    await s.flush();
    expect(collector.received.length).toBe(2);
    expect(collector.received[1]!.body.logs).toEqual([log(99)]);
  });

  it("429 without retry-after waits 60 s", async () => {
    const { q, t, s, clock } = make();
    await collector.plan([{ status: 429 }]);
    q.add("logs", log(1));
    await s.flush();
    expect(t.pausedUntil).toBe(clock.now() + 60_000);
  });

  it("503 waits for retry-after, then retries the same body once, and never a second time", async () => {
    const { q, s, clock } = make();
    await collector.plan([{ status: 503, headers: { "retry-after": "5" } }, { status: 202 }]);
    q.add("logs", log(1));
    await s.flush();
    expect(s.pending()).toBe(true);
    await s.flush();
    expect(collector.received.length).toBe(1);
    clock.advance(5000);
    await s.flush();
    expect(collector.received.length).toBe(2);
    expect(collector.received[1]!.text).toBe(collector.received[0]!.text);
    expect(s.pending()).toBe(false);

    await collector.plan([{ status: 503 }, { status: 503 }]);
    q.add("logs", log(2));
    await s.flush();
    clock.advance(10_000);
    await s.flush();
    clock.advance(10_000);
    await s.flush();
    expect(collector.received.length).toBe(4);
    expect(s.pending()).toBe(false);
  });

  it("a network error retries once after a second", async () => {
    const { q, s, clock } = make();
    await collector.plan([{ destroy: true }]);
    q.add("logs", log(1));
    await s.flush();
    expect(s.pending()).toBe(true);
    clock.advance(1000);
    await s.flush();
    expect(collector.received.length).toBe(2);
    expect(collector.received[1]!.status).toBe(202);
    expect(s.pending()).toBe(false);
  });

  it("stops after 3 failures in a row until the cool-down ends; a success starts over", async () => {
    const { q, t, s, clock, debug } = make();
    await collector.plan([{ status: 500 }, { status: 500 }, { status: 500 }]);
    q.add("logs", log(1));
    await s.flush();
    clock.advance(1000);
    await s.flush();
    q.add("logs", log(2));
    clock.advance(1000);
    await s.flush();
    expect(collector.received.length).toBe(3);
    expect(t.failures).toBe(3);
    expect(t.accepting()).toBe(false);
    expect(t.ready()).toBe(false);
    expect(q.size()).toBe(0);
    expect(debug.some((d) => d.includes("sending stops"))).toBe(true);
    clock.advance(BREAK_MS);
    expect(t.accepting()).toBe(true);
    q.add("logs", log(3));
    await s.flush();
    expect(collector.received.length).toBe(4);
    expect(t.failures).toBe(0);
  });

  it("a refused key (403) drops what is held and waits an hour; a 400 drops one batch", async () => {
    const { q, t, s, clock } = make();
    await collector.plan([{ status: 403 }]);
    q.add("logs", log(1));
    await s.flush();
    expect(t.pausedUntil).toBe(clock.now() + 3_600_000);
    expect(q.size()).toBe(0);

    const m = make();
    await collector.reset();
    await collector.plan([{ status: 400 }]);
    for (let i = 0; i < 600; i++) m.q.add("logs", log(i));
    await m.s.drain();
    expect(collector.received.length).toBe(2);
    expect((collector.received[1]!.body.logs as unknown[]).length).toBe(100);
  });

  it("reads retry-after as seconds or a date, at most an hour", () => {
    const now = Date.parse("2026-12-05T10:00:00Z");
    expect(retryAfterMs("120", now)).toBe(120_000);
    expect(retryAfterMs("Sat, 05 Dec 2026 10:00:30 GMT", now)).toBe(30_000);
    expect(retryAfterMs("999999", now)).toBe(3_600_000);
    expect(retryAfterMs("soon", now)).toBeUndefined();
    expect(retryAfterMs(null, now)).toBeUndefined();
  });
});
