// The platform's scheduled retention (src/platform/lifecycle.ts, src/index.ts scheduled): the sweeps that delete a
// capped number of rows per call keep up with what apps may write (they run every hour as well as daily), and the
// daily group runs every task to its end even when one of them fails (PRIVACY.md "Errors, traces, logs and
// monitoring"; AGENTS.md rule 15).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/collector.js";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import worker from "../src/index.js";
import { KEEP_DAYS, platformMinute, platformRetention, platformSweeps, SWEEP_ROUNDS, type SweepMax } from "../src/platform/lifecycle.js";
import { recordLogs } from "../src/platform/logs.js";
import { recordMetrics } from "../src/platform/metrics.js";
import { INGEST_SCHEMA, LIMITS, readIngest } from "../src/platform/model.js";
import { recordCheckIns, type MonitorChange } from "../src/platform/monitors.js";
import { recordSessions } from "../src/platform/releases.js";
import { recordSpans, TRACES_PER_REQUEST } from "../src/platform/traces.js";
import { REPORT_CRON } from "../src/report.js";
import { setup } from "./account-helpers.js";

const T = Date.parse("2026-12-06T00:07:00Z");
const HOUR = 3_600_000;
const DAY = 86_400_000;
const TOK = "gc_lifecycleapp000000000";
const DAILY = "17 3 * * *";

afterEach(() => {
  vi.useRealTimers();
});

// --------------------------------------------------------------------------------------------- helpers

const hex = (n: number, len: number) => (n + 1).toString(16).padStart(len, "a");

/** `n` log lines, `n` traces and `n` metric point rows of one app, received at `at` with that time. */
async function received(db: D1Like, at: number, n: number, tag: string): Promise<void> {
  const ingest = (body: Record<string, unknown>) => readIngest({ schema: INGEST_SCHEMA, source: "node", service: "api", ...body }, at)!;
  for (let i = 0; i < n; i += LIMITS.logs) {
    const k = Math.min(LIMITS.logs, n - i);
    await recordLogs(db, TOK, ingest({ logs: Array.from({ length: k }, (_, j) => ({ body: `${tag} line ${i + j}`, ts: at - j })) }), new Date(at));
  }
  const base = Math.floor(at / HOUR) % 100_000;
  for (let i = 0; i < n; i += TRACES_PER_REQUEST) {
    const k = Math.min(TRACES_PER_REQUEST, n - i);
    const spans = Array.from({ length: k }, (_, j) => ({ traceId: hex(base * 10_000 + i + j, 32), spanId: hex(i + j, 16), name: "work", start: at - 1000, ms: 5 }));
    await recordSpans(db, TOK, ingest({ spans }), new Date(at));
  }
  for (let i = 0; i < n; i += LIMITS.metrics) {
    const k = Math.min(LIMITS.metrics, n - i);
    await recordMetrics(db, TOK, ingest({ metrics: Array.from({ length: k }, (_, j) => ({ name: `${tag}.m${i + j}`, type: "counter", value: 1, ts: at })) }), new Date(at));
  }
}

/** How many rows of each store are past their retention at `now`, and how many are left in all. */
function counts(rows: (sql: string, ...p: unknown[]) => Record<string, unknown>[], now: number) {
  const n = (sql: string, ...p: unknown[]) => Number(rows(sql, ...p)[0]!.n);
  return {
    old: {
      logs: n("SELECT COUNT(*) AS n FROM logs WHERE ts < ?", now - KEEP_DAYS.logs * DAY),
      traces: n("SELECT COUNT(*) AS n FROM traces WHERE started < ?", now - KEEP_DAYS.traces * DAY),
      metrics: n("SELECT COUNT(*) AS n FROM metric_points WHERE hour < ?", Math.floor((now - KEEP_DAYS.metrics * DAY) / HOUR)),
    },
    all: { logs: n("SELECT COUNT(*) AS n FROM logs"), traces: n("SELECT COUNT(*) AS n FROM traces"), metrics: n("SELECT COUNT(*) AS n FROM metric_points") },
  };
}

/**
 * The database with some batches held back (`slow`, by their statements' SQL) and some failing at once (`fail`), as a
 * D1 that is slow or down for part of the work.
 */
function flaky(api: D1Like, o: { fail: RegExp; slow: RegExp; ms: number }): D1Like {
  const sqlOf = new WeakMap<D1Stmt, string>();
  const wrap = (s: D1Stmt, sql: string): D1Stmt => {
    const w: D1Stmt = { bind: (...v: unknown[]) => wrap(s.bind(...v), sql), first: () => s.first(), all: () => s.all(), run: () => s.run() } as D1Stmt;
    sqlOf.set(w, sql);
    return w;
  };
  return {
    prepare: (sql) => wrap(api.prepare(sql), sql),
    async batch(stmts) {
      const sqls = stmts.map((s) => sqlOf.get(s) ?? "");
      if (sqls.some((q) => o.fail.test(q))) throw new Error("D1 is down");
      if (sqls.some((q) => o.slow.test(q))) await new Promise((r) => setTimeout(r, o.ms));
      return api.batch(stmts);
    },
  };
}

/** Runs one cron trigger at `at` (Date faked) and settles everything it started. */
async function cron(env: Env, expr: string, at: number): Promise<PromiseSettledResult<unknown>[]> {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  const waits: Promise<unknown>[] = [];
  await worker.scheduled({ cron: expr }, env, { waitUntil: (p: Promise<unknown>) => void waits.push(p) });
  const out = await Promise.allSettled(waits);
  vi.useRealTimers();
  return out;
}

// --------------------------------------------------------------------------------------------- the capped sweeps

describe("platform retention: the capped sweeps run every hour as well as daily (lifecycle.ts platformSweeps)", () => {
  it("deletes in a day more than one daily run can: after the daily run and the hourly ones, no row is past its retention", async () => {
    const { sql, r2 } = setup();
    const db = sql.api;
    // one call deletes at most this many: a daily run alone deletes SWEEP_ROUNDS times as many of each
    const max: SweepMax = { traces: 2, logs: 3, metrics: 2 };
    const OLD = 120;
    expect(OLD).toBeGreaterThan(SWEEP_ROUNDS * Math.max(max.traces!, max.logs!, max.metrics!));
    await received(db, T - 40 * DAY, OLD, "old");
    await received(db, T - HOUR, 5, "new");
    expect(counts(sql.rows, T).old).toEqual({ logs: OLD, traces: OLD, metrics: OLD });

    // the daily run alone leaves most of them: it calls each sweep at most SWEEP_ROUNDS times
    await platformRetention(db, r2, new Date(T + 3 * HOUR + 10 * 60_000), max);
    expect(counts(sql.rows, T).old).toEqual({ logs: OLD - SWEEP_ROUNDS * max.logs!, traces: OLD - SWEEP_ROUNDS * max.traces!, metrics: OLD - SWEEP_ROUNDS * max.metrics! });
    // with the hourly runs of the same day (at 7 minutes past each hour), none is left
    for (let h = 0; h < 24; h++) await platformSweeps(db, r2, new Date(T + h * HOUR), max);
    expect(counts(sql.rows, T + DAY).old).toEqual({ logs: 0, traces: 0, metrics: 0 });
    // what is within its retention stays
    expect(counts(sql.rows, T).all).toEqual({ logs: 5, traces: 5, metrics: 5 });
  });

  it("the hourly trigger (REPORT_CRON) runs them, and the daily trigger still does", async () => {
    const { env, sql } = setup();
    const db = env.DB!;
    await received(db, T - 40 * DAY, 7, "old");
    await received(db, T - HOUR, 3, "new");
    await cron(env, REPORT_CRON, T);
    expect(counts(sql.rows, T).old).toEqual({ logs: 0, traces: 0, metrics: 0 });
    expect(counts(sql.rows, T).all).toEqual({ logs: 3, traces: 3, metrics: 3 });
    await received(db, T - 41 * DAY, 4, "older");
    await cron(env, DAILY, T + 3 * HOUR);
    expect(counts(sql.rows, T + 3 * HOUR).old).toEqual({ logs: 0, traces: 0, metrics: 0 });
    expect(counts(sql.rows, T).all).toEqual({ logs: 3, traces: 3, metrics: 3 });
  });
});

describe("platform retention: session ids go in capped rounds, and the minute run is noted (lifecycle.ts)", () => {
  const sessions = (at: number, n: number, tag: string) =>
    readIngest({ schema: INGEST_SCHEMA, source: "browser", release: "web@1", sessions: Array.from({ length: n }, (_, i) => ({ status: "ok", sid: `${tag}${String(i).padStart(28, "0")}`, ts: at })) }, at)!;

  it("old session ids are deleted in several capped calls; new ones and the counts stay", async () => {
    const { sql, r2 } = setup();
    await recordSessions(sql.api, TOK, sessions(T - 10 * DAY, 30, "01d0"), new Date(T - 10 * DAY));
    await recordSessions(sql.api, TOK, sessions(T, 4, "ea50"), new Date(T));
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 34 }]);
    await platformSweeps(sql.api, r2, new Date(T), { sessions: 4 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 4 }]);
    expect(sql.rows("SELECT SUM(count) AS n FROM release_sessions")).toEqual([{ n: 34 }]);
  });

  it("after GenClass was away no job is told as missed; one that is late while it runs is", async () => {
    const { sql } = setup();
    const MIN = 60_000;
    const at = Date.parse("2026-12-06T10:00:00Z");
    const checkin = (ts: number) => readIngest({ schema: INGEST_SCHEMA, source: "node", checkins: [{ slug: "every-5", status: "ok", ts, config: { schedule: { type: "interval", value: 5, unit: "minute" }, marginMin: 1 } }] }, ts)!;
    const told: MonitorChange[] = [];
    const minute = (t: number) => platformMinute(sql.api, new Date(t), async (c) => void told.push(...c));
    await recordCheckIns(sql.api, TOK, checkin(at), new Date(at));
    await minute(at);
    // nothing of GenClass runs from 10:00 to 10:20, so the check-ins of 10:05 to 10:20 could not be stored
    await minute(at + 20 * MIN);
    expect(told).toEqual([]);
    // it runs again every minute, and the job really stops
    for (let m = 21; m <= 32; m++) await minute(at + m * MIN);
    // its runs of 10:25 and 10:30, each a minute late; the second is one more of the same (alerts.ts tells the first)
    expect(told.map((c) => [c.slug, c.change, c.was])).toEqual([["every-5", "missed", "ok"], ["every-5", "missed", "missed"]]);
  });
});

describe("platform retention: what an app that is gone left behind (lifecycle.ts forgetOrphans)", () => {
  it("is deleted even when only its days of use, already past their own time, still name it", async () => {
    const { sql, r2 } = setup();
    // written 5 days ago for an app that no longer exists: its use is older than what sweepUsage keeps
    const at = T - 5 * DAY;
    await recordLogs(sql.api, TOK, readIngest({ schema: INGEST_SCHEMA, source: "node", logs: [{ body: "left", ts: at }] }, at)!, new Date(at));
    sql.db.prepare("INSERT INTO platform_usage (token, day, writes) VALUES (?, ?, 1)").run(TOK, new Date(at).toISOString().slice(0, 10));
    await platformRetention(sql.api, r2, new Date(T));
    expect(sql.rows("SELECT COUNT(*) AS n FROM logs")).toEqual([{ n: 0 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM platform_usage")).toEqual([{ n: 0 }]);
  });
});

// --------------------------------------------------------------------------------------------- the daily group

describe("the daily trigger (index.ts scheduled): one failing task cuts no other short", () => {
  it("a plan retention that fails: the platform's sweeps and the alerts' retention still run to their end, and the run fails afterwards", async () => {
    const { env, sql } = setup();
    await received(sql.api, T - 40 * DAY, 6, "old");
    sql.db
      .prepare("INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?, 'issue.new', 'a', 'sent', ?, 0)")
      .run(TOK, new Date(T - 3 * DAY).toISOString());
    // planRetention's first batch fails at once (it still runs its other steps, then rethrows); the log sweep's and the
    // alerts' retention batches take a while, so they are still running when it rejects
    const DB = flaky(env.DB!, { fail: /^DELETE FROM daily WHERE day < \?/, slow: /\bFROM logs\b|\bplatform_alerts\b/, ms: 40 });
    const out = await cron({ ...env, DB }, DAILY, T + 3 * HOUR);
    expect(out.map((r) => r.status)).toEqual(["rejected"]);
    expect((out[0] as PromiseRejectedResult).reason).toMatchObject({ message: "D1 is down" });
    expect(counts(sql.rows, T).old).toEqual({ logs: 0, traces: 0, metrics: 0 });
    expect(sql.rows("SELECT subject FROM platform_alerts")).toEqual([]);
  });
});

describe("the platform's imports", () => {
  it("report.ts loaded first: report-email.ts finds its exports (auth.ts reaches lifecycle.ts, which imports no email code)", async () => {
    vi.resetModules();
    const { alertReport } = await import("../src/report.js");
    const { renderReport } = await import("../src/report-email.js");
    const account = { id: "acc", email: "ada@example.com", email_verified: 1, created: "2026-12-01T00:00:00.000Z", report_every: "daily", report_alerts: 1, report_next: null, report_sent: null };
    const item = { p: 0 as const, rule: "platform:issue.new", appId: "app", app: "Acme shop", title: "New error: TypeError", detail: "First seen.", pages: [], prompt: null, link: { label: "Open the dashboard", href: "https://genclass.dev/account" }, section: "problems" as const };
    const r = await alertReport({} as Env, account as never, [item], new Date(T));
    // a report's subject reads the measured apps (report.ts measuredApps); an alert's does not
    expect(renderReport({ ...r!, kind: "report" }).subject).toBeTruthy();
    expect(renderReport(r!).subject).toContain("New error: TypeError");
  });
});
