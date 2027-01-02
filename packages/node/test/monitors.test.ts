// Check-ins of scheduled jobs (PROTOCOL.md 2.5) and release health sessions (2.6).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { captureException, checkIn, close, init, withMonitor, type GenClassClient } from "../src/index.js";
import { KEY, serve, settle, startCollector, type Collector } from "./helpers.js";

interface SentCheckIn {
  slug: string;
  status: string;
  id?: string;
  ms?: number;
  ts: number;
  config?: Record<string, unknown>;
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

const checkins = () => collector.all<SentCheckIn>("checkins");

describe("PROTOCOL 2.5 check-ins", () => {
  it("checkIn makes an id for in_progress, which the end passes back; slugs and config are cleaned", async () => {
    const id = checkIn("Nightly Billing Run!", "in_progress", { config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5, maxRuntimeMin: 30, timezone: "Europe/Paris" } });
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(checkIn("nightly-billing-run", "ok", { id, ms: 1234.6 })).toBe(id);
    expect(checkIn("x", "ok")).toBe("");
    checkIn("", "ok");
    checkIn("bad-status", "done" as never);
    await settle(client!, () => checkins().length === 3);
    expect(checkins()[0]).toEqual({ slug: "nightly-billing-run", status: "in_progress", id, ts: expect.any(Number), config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5, maxRuntimeMin: 30, timezone: "Europe/Paris" } });
    expect(checkins()[1]).toEqual({ slug: "nightly-billing-run", status: "ok", id, ms: 1235, ts: expect.any(Number) });
    expect(checkins()[2]).toMatchObject({ slug: "x", status: "ok" });
  });

  it("withMonitor: in_progress, then ok with the duration; returns what the job returns", async () => {
    const out = withMonitor("cleanup", () => 7, { schedule: { type: "interval", value: 15, unit: "minute" } });
    expect(out).toBe(7);
    const v = await withMonitor("sync", async () => {
      await new Promise((r) => setTimeout(r, 30));
      return "done";
    });
    expect(v).toBe("done");
    await settle(client!, () => checkins().length === 4);
    const [a, b, c, d] = checkins();
    expect(a).toMatchObject({ slug: "cleanup", status: "in_progress", config: { schedule: { type: "interval", value: 15, unit: "minute" } } });
    expect(b).toMatchObject({ slug: "cleanup", status: "ok", id: a!.id });
    expect(c).toMatchObject({ slug: "sync", status: "in_progress" });
    expect(d).toMatchObject({ slug: "sync", status: "ok", id: c!.id });
    expect(d!.ms).toBeGreaterThanOrEqual(25);
  });

  it("withMonitor: error with the duration, and the job's own error reaches the app", async () => {
    const boom = new Error("export failed");
    expect(() =>
      withMonitor("export", () => {
        throw boom;
      }),
    ).toThrow(boom);
    await expect(withMonitor("import", () => Promise.reject(boom))).rejects.toBe(boom);
    await settle(client!, () => checkins().length === 4);
    expect(checkins().map((c) => [c.slug, c.status])).toEqual([
      ["export", "in_progress"],
      ["export", "error"],
      ["import", "in_progress"],
      ["import", "error"],
    ]);
  });

  it("withMonitor: a promise with fields of its own still gives its real outcome, never an early ok", async () => {
    const boom = new Error("upload failed");
    await expect(withMonitor("upload", () => Object.assign(new Promise((_, no) => setTimeout(() => no(boom), 5)), { cancel: () => undefined }))).rejects.toBe(boom);
    await settle(client!, () => checkins().length === 2);
    expect(checkins().map((c) => c.status)).toEqual(["in_progress", "error"]);
  });

  it("without a client the job still runs and its result comes back", async () => {
    await close();
    expect(withMonitor("x", () => 3)).toBe(3);
    expect(checkIn("x", "ok", { id: "abc" })).toBe("abc");
  });
});

describe("PROTOCOL 2.6 sessions: each inbound request, summed per send", () => {
  it("ok, errored by a 5xx, errored by an error captured in its context", async () => {
    const app = await serve((req, res) => {
      if (req.url === "/500") res.statusCode = 500;
      if (req.url === "/caught") captureException(new Error("handled but counted"));
      if (req.url === "/warn") captureException(new Error("just a warning"), { level: "warning" });
      res.end();
    });
    try {
      for (const p of ["/a", "/b", "/500", "/caught", "/warn"]) await fetch(`${app.url}${p}`).then((r) => r.text());
      await settle(client!, () => collector.all("sessions").length === 2);
      const sessions = collector.all<{ status: string; count: number }>("sessions");
      expect(sessions.find((s) => s.status === "ok")!.count).toBe(3);
      expect(sessions.find((s) => s.status === "errored")!.count).toBe(2);
      expect(collector.received.filter((r) => r.body.sessions)).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
