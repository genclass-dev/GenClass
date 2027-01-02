// The measured checks (README "Checks"): each with a case that reports and one that does not, on an injected clock,
// then end to end on a real server with short thresholds.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Checks, DEFAULT_CHECKS, type CheckConfig, type CheckReport, type CheckedRequest } from "../src/checks.js";
import { init, setRoute, type GenClassClient } from "../src/index.js";
import { KEY, serve, settle, startCollector, testClock, type Collector } from "./helpers.js";

const cfg = (): CheckConfig => JSON.parse(JSON.stringify(DEFAULT_CHECKS));

function setup(c = cfg()) {
  const clock = testClock();
  const reports: CheckReport[] = [];
  const checks = new Checks(c, clock.now, (r) => reports.push(r));
  return { clock, reports, checks };
}

function req(clock: { now: () => number }, over: Partial<CheckedRequest> = {}, sent = false): CheckedRequest {
  return { method: "POST", path: "/orders", start: clock.now(), route: () => "/orders", headersSent: () => sent, ...over };
}
const key = (over: Partial<{ contentLength: string; client: string; idempotencyKey: boolean }> = {}) => ({ contentLength: "52", client: "10.0.0.5|", idempotencyKey: false, ...over });

describe("EventLoopBlocked: a delay of 200 ms or more, once a minute per route", () => {
  it("reports a 250 ms delay with the route in the fingerprint", () => {
    const { checks, reports, clock } = setup();
    checks.loopDelay(250, "/report");
    checks.loopDelay(900, "/report");
    checks.loopDelay(300, undefined);
    expect(reports).toEqual([
      { type: "EventLoopBlocked", message: "The event loop was blocked for 250 ms (threshold 200 ms) while /report was being handled", fingerprint: ["check", "event-loop-blocked", "/report"], route: "/report" },
      { type: "EventLoopBlocked", message: "The event loop was blocked for 300 ms (threshold 200 ms)", fingerprint: ["check", "event-loop-blocked", "(none)"] },
    ]);
    clock.advance(60_000);
    checks.loopDelay(250, "/report");
    expect(reports).toHaveLength(3);
  });

  it("does not report 199 ms, or anything when it is off", () => {
    const { checks, reports } = setup();
    checks.loopDelay(199, "/x");
    expect(reports).toHaveLength(0);
    const off = cfg();
    off.EventLoopBlocked.on = false;
    const o = setup(off);
    o.checks.loopDelay(5000, "/x");
    expect(o.reports).toHaveLength(0);
  });
});

describe("DuplicateRequest: the server's side of a double submit", () => {
  it("reports a second POST with the same path, length and client while the first is in flight, within 2 s", () => {
    const { checks, reports, clock } = setup();
    const a = req(clock);
    checks.requestStart(a, key());
    clock.advance(140);
    const b = req(clock, { route: () => "/orders/:id" });
    checks.requestStart(b, key());
    expect(b.repeatOf).toEqual({ gapMs: 140 });
    checks.requestEnd(a);
    expect(reports).toHaveLength(0);
    checks.requestEnd(b);
    expect(reports).toEqual([
      {
        type: "DuplicateRequest",
        message: "Two POST /orders/:id requests with the same path, body length and client, and no Idempotency-Key header, arrived 140 ms apart; the second came while the first was in flight",
        fingerprint: ["check", "duplicate-request", "POST /orders/:id"],
        route: "/orders/:id",
      },
    ]);
    // once a minute per route
    const same = { route: () => "/orders/:id" };
    const c = req(clock, same);
    checks.requestStart(c, key());
    const d = req(clock, same);
    checks.requestStart(d, key());
    checks.requestEnd(d);
    expect(reports).toHaveLength(1);
    clock.advance(60_000);
    const e = req(clock, same);
    checks.requestStart(e, key());
    checks.requestEnd(e);
    expect(e.repeatOf).toBeUndefined();
    const f = req(clock, same);
    const g = req(clock, same);
    checks.requestStart(f, key());
    checks.requestStart(g, key());
    checks.requestEnd(g);
    expect(reports).toHaveLength(2);
  });

  it("does not report: after the first ended, past 2 s, another length or client, an Idempotency-Key, a GET", () => {
    const { checks, reports, clock } = setup();
    const a = req(clock);
    checks.requestStart(a, key());
    checks.requestEnd(a);
    const b = req(clock);
    checks.requestStart(b, key());
    expect(b.repeatOf).toBeUndefined();
    clock.advance(2001);
    const c = req(clock);
    checks.requestStart(c, key());
    expect(c.repeatOf).toBeUndefined();
    for (const k of [key({ contentLength: "53" }), key({ client: "10.0.0.6|" }), key({ idempotencyKey: true })]) {
      const r = req(clock);
      checks.requestStart(r, k);
      expect(r.repeatOf).toBeUndefined();
    }
    const g1 = req(clock, { method: "GET" });
    const g2 = req(clock, { method: "GET" });
    checks.requestStart(g1, key());
    checks.requestStart(g2, key());
    expect(g2.repeatOf).toBeUndefined();
    for (const r of [b, c]) checks.requestEnd(r);
    expect(reports).toHaveLength(0);
  });

  it("the first request's Idempotency-Key also clears the second", () => {
    const { checks, clock } = setup();
    checks.requestStart(req(clock), key({ idempotencyKey: true }));
    const b = req(clock);
    checks.requestStart(b, key());
    expect(b.repeatOf).toBeUndefined();
  });
});

describe("RequestStalled: no response after 30 s, once per request", () => {
  it("reports a request with no response headers after 30 s, once", () => {
    const { checks, reports, clock } = setup();
    const r = req(clock, { method: "GET", path: "/export", route: () => "/export" });
    checks.sweep([r]);
    clock.advance(29_999);
    checks.sweep([r]);
    expect(reports).toHaveLength(0);
    clock.advance(1);
    checks.sweep([r]);
    clock.advance(5000);
    checks.sweep([r]);
    expect(reports).toEqual([{ type: "RequestStalled", message: "No response to GET /export after 30000 ms (threshold 30000 ms)", fingerprint: ["check", "request-stalled", "GET /export"], route: "/export" }]);
  });

  it("does not report a request whose headers were sent (a stream, server-sent events)", () => {
    const { checks, reports, clock } = setup();
    const r = req(clock, {}, true);
    clock.advance(60_000);
    checks.sweep([r]);
    expect(reports).toHaveLength(0);
  });
});

describe("HeapGrowing: the heap's low point rising 10% or more in each of 6 consecutive 5-minute windows", () => {
  const MB = 1024 * 1024;
  const feed = (h: ReturnType<typeof setup>, lows: number[]) => {
    for (const low of lows) {
      for (let i = 0; i < 30; i++) {
        h.checks.heap((low + (i % 5)) * MB);
        h.clock.advance(10_000);
      }
    }
    h.checks.heap(999 * MB);
  };

  it("reports a low point that rises by 10% or more six windows in a row, at most once an hour", () => {
    const h = setup();
    feed(h, [50, 56, 62, 69, 76, 84]);
    expect(h.reports).toEqual([{ type: "HeapGrowing", message: "The lowest heap use rose by 10% or more in each of 6 consecutive 5-minute windows, from 50.0 MB to 84.0 MB", fingerprint: ["check", "heap-growing"] }]);
    feed(h, [93, 103]);
    expect(h.reports).toHaveLength(1);
  });

  it("does not report when one window rises less than 10%, or a sawtooth that returns to its low", () => {
    const h = setup();
    feed(h, [50, 56, 62, 66, 76, 84]);
    expect(h.reports).toHaveLength(0);
    const s = setup();
    feed(s, [50, 50, 50, 50, 50, 50, 50]);
    expect(s.reports).toHaveLength(0);
  });
});

describe("the checks on a running server", () => {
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
  const errors = () => collector.all<{ type: string; level: string; message: string; fingerprint: string[]; route?: string; traceId?: string }>("errors");

  it("EventLoopBlocked names the route of the handler that blocked; RequestStalled reports a request with no answer", async () => {
    client = init(
      { key: KEY, endpoint: collector.url, flushMs: 60_000, checks: { EventLoopBlocked: { thresholdMs: 100 }, RequestStalled: { afterMs: 300 }, HeapGrowing: false, DuplicateRequest: false } },
      { tickMs: 50 },
    );
    const app = await serve((req, res) => {
      if (req.url === "/block") {
        setRoute("/block");
        const end = Date.now() + 250;
        while (Date.now() < end) {
          /* a synchronous loop, as a heavy handler would */
        }
        res.end();
      }
      if (req.url === "/hang") setTimeout(() => res.end(), 700);
      if (req.url === "/quick") res.end();
    });
    try {
      await fetch(`${app.url}/quick`).then((r) => r.text());
      await new Promise((r) => setTimeout(r, 120));
      await fetch(`${app.url}/block`).then((r) => r.text());
      // a reading names the request whose code ran last before it (README "Checks"), so one comes before /hang
      await settle(client, () => errors().some((e) => e.type === "EventLoopBlocked"));
      await fetch(`${app.url}/hang`).then((r) => r.text());
      await settle(client, () => errors().some((e) => e.type === "EventLoopBlocked") && errors().some((e) => e.type === "RequestStalled"));
      const loop = errors().find((e) => e.type === "EventLoopBlocked")!;
      expect(loop).toMatchObject({ level: "warning", fingerprint: ["check", "event-loop-blocked", "/block"], route: "/block" });
      expect(Number(/blocked for (\d+) ms/.exec(loop.message)![1])).toBeGreaterThanOrEqual(200);
      const stall = errors().find((e) => e.type === "RequestStalled")!;
      expect(stall).toMatchObject({ level: "warning", fingerprint: ["check", "request-stalled", "GET /hang"], route: "/hang", traceId: expect.stringMatching(/^[0-9a-f]{32}$/) });
      expect(errors().filter((e) => e.type === "RequestStalled")).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("EventLoopBlocked reads the delay past the histogram's own 20 ms timer, and resets it only after a report", async () => {
    // monitorEventLoopDelay records the time between runs of its own timer, so an idle loop reads about 20 ms: a
    // reading of 215 ms is a 195 ms block. A reset also drops the interval running at that moment, so the SDK resets
    // only after a reading it reports, never every tick.
    const h = { max: 0, resets: 0, enabled: false, resolution: 0, reset() { this.resets++; this.max = 0; }, enable() { this.enabled = true; }, disable() { this.enabled = false; } };
    client = init(
      { key: KEY, endpoint: collector.url, flushMs: 60_000, checks: { EventLoopBlocked: { thresholdMs: 200 }, HeapGrowing: false, RequestStalled: false, DuplicateRequest: false } },
      { tickMs: 10, loopHistogram: (ms) => ((h.resolution = ms), h) },
    );
    expect(h).toMatchObject({ enabled: true, resolution: 20 });
    h.max = 215e6;
    await new Promise((r) => setTimeout(r, 80));
    expect(h.resets).toBe(0);
    await client.flush();
    expect(errors().filter((e) => e.type === "EventLoopBlocked")).toHaveLength(0);
    h.max = 260e6;
    await settle(client, () => errors().some((e) => e.type === "EventLoopBlocked"));
    expect(h.resets).toBe(1);
    expect(errors().find((e) => e.type === "EventLoopBlocked")!.message).toBe("The event loop was blocked for 240 ms (threshold 200 ms)");
    await client.close();
    expect(h.enabled).toBe(false);
  });

  it("EventLoopBlocked names the route when the SDK's tick runs before the histogram's own timer after the block", async () => {
    // both timers come due during the block; the tick (10 ms) runs first, the histogram records (25 ms) after it
    const h = { max: 0, reset() { this.max = 0; }, enable() {}, disable() {} };
    client = init(
      { key: KEY, endpoint: collector.url, flushMs: 60_000, checks: { EventLoopBlocked: { thresholdMs: 200 }, HeapGrowing: false, RequestStalled: false, DuplicateRequest: false } },
      { tickMs: 10, loopHistogram: () => h },
    );
    const app = await serve((_req, res) => {
      setRoute("/block");
      setTimeout(() => (h.max = 260e6), 25);
      const end = Date.now() + 60;
      while (Date.now() < end) {
        /* a synchronous loop */
      }
      res.end();
    });
    try {
      await fetch(`${app.url}/block`).then((r) => r.text());
      await settle(client, () => errors().some((e) => e.type === "EventLoopBlocked"));
      expect(errors().map((e) => e.route)).toEqual(["/block"]);
    } finally {
      await app.close();
    }
  });

  it("DuplicateRequest: two identical POSTs at once are reported, two in a row are not", async () => {
    client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, checks: { EventLoopBlocked: false, HeapGrowing: false, RequestStalled: false } });
    const app = await serve((req, res) => {
      setRoute("/api/orders");
      req.resume();
      req.on("end", () => setTimeout(() => res.end("{}"), 80));
    });
    try {
      const post = () => fetch(`${app.url}/api/orders`, { method: "POST", body: '{"cart":1}', headers: { "content-type": "application/json" } }).then((r) => r.text());
      await post();
      await post();
      await client.flush();
      expect(errors()).toHaveLength(0);
      await Promise.all([post(), post()]);
      await settle(client, () => errors().length === 1);
      expect(errors()[0]).toMatchObject({ type: "DuplicateRequest", level: "warning", fingerprint: ["check", "duplicate-request", "POST /api/orders"], route: "/api/orders" });
    } finally {
      await app.close();
    }
  });
});
