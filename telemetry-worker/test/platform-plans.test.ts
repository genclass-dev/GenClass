// What a write of the platform reads (src/platform/, every store): each statement that storing a batch runs finds its
// rows by key. A statement that walks everything an app has kept is fast in a test and stops the database for every
// customer once an app keeps a month of traces, so the query plans themselves are under test here. SQLite chooses the
// order of a plain JOIN; a list from the request (json_each) joined with a table needs CROSS JOIN, which it never turns.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import type { Env } from "../src/collector.js";
import { store } from "../src/platform/ingest.js";
import { backfillFromErrors } from "../src/platform/issues.js";
import { INGEST_SCHEMA, readIngest } from "../src/platform/model.js";
import { PLATFORM_STORES } from "../src/platform/stores.js";
import { d1 } from "./d1.js";

const NOW = new Date("2026-12-05T12:00:00Z");
const T = NOW.getTime();
const TOK = "gc_plansplansplansplans01";
const hex = (n: number, len: number) => n.toString(16).padStart(len, "0");

/** Tables that grow with what an app sends: a write may not walk all of one app's rows of them. */
const GROWING = ["traces", "trace_parts", "trace_links", "logs", "metric_points", "metric_series", "issues", "issue_counts", "issue_events", "perf_hist", "perf_causes", "perf_keys", "session_state", "monitor_runs"];

function spying(api: D1Like) {
  const seen = new Set<string>();
  const db: D1Like = { prepare: (sql): D1Stmt => (seen.add(sql), api.prepare(sql)), batch: (s) => api.batch(s) };
  return { db, seen };
}

/** The plan lines that read a growing table by nothing but the app's key, or read all of it. */
function walks(sql: ReturnType<typeof d1>, statement: string): string[] {
  const names = new Map<string, string>(GROWING.map((t) => [t, t]));
  for (const m of statement.matchAll(new RegExp(`\\b(${GROWING.join("|")})\\s+(?:AS\\s+)?([a-z]\\w*)`, "g"))) if (!/^(on|where|set|order|group|using|cross|join|left)$/i.test(m[2]!)) names.set(m[2]!, m[1]!);
  const plan = sql.rows(`EXPLAIN QUERY PLAN ${statement}`).map((r) => String(r.detail));
  return plan.filter((line) => {
    const m = /^(SCAN|SEARCH) (\w+)(.*)$/.exec(line);
    if (!m || !names.has(m[2]!)) return false;
    return m[1] === "SCAN" || /\(token=\?\)$/.test(m[3]!);
  });
}

const batch = (i: number) =>
  readIngest(
    {
      schema: INGEST_SCHEMA,
      source: "node",
      service: "api",
      release: `api@${i}`,
      errors: Array.from({ length: 5 }, (_, k) => ({ type: `E${k}`, message: "x", level: "error", ts: T, route: "/a", frames: [{ fn: `f${k}`, file: `/srv/${k}.js`, line: 1, app: true }], traceId: hex(k + 1, 32), spanId: hex(k + 1, 16) })),
      spans: Array.from({ length: 40 }, (_, k) => ({ traceId: hex(k + 1 + 100 * i, 32), spanId: hex(k + 1, 16), name: "GET /a/:id", kind: "server", start: T - 500, ms: 20, status: "ok", attrs: { method: "GET", route: "/a/:id", status: 200 }, link: { traceId: hex(k + 5_000, 32), spanId: hex(k + 1, 16) } })),
      logs: Array.from({ length: 20 }, (_, k) => ({ ts: T, level: "info", body: `line ${k}`, traceId: hex(k + 1, 32) })),
      metrics: Array.from({ length: 20 }, (_, k) => ({ name: `m${k}`, type: "distribution", value: k, ts: T, tags: { region: "ca" } })),
      checkins: [{ slug: "nightly", status: "ok", ts: T, config: { schedule: { type: "crontab", value: "0 3 * * *" } } }],
      sessions: Array.from({ length: 5 }, (_, k) => ({ status: "ok", count: 1, ts: T, sid: hex(k + 1 + 100 * i, 32) })),
      vitals: [{ name: "LCP", value: 1200, route: "/a", ts: T, device: "desktop", target: "img.hero" }],
    },
    T,
  )!;

describe("the platform's writes find their rows by key, however much an app has kept", () => {
  it("no statement of a batch walks an app's traces, logs, points, counts or sessions", async () => {
    const sql = d1();
    const { db, seen } = spying(sql.api);
    const env = { DB: db, BUCKET: { put: async () => undefined } } as unknown as Env;
    for (let i = 1; i <= 2; i++) {
      const b = batch(i);
      expect(b.spans.length).toBe(40);
      expect((await store({ db, bucket: env.BUCKET, token: TOK, now: NOW, env }, [b], PLATFORM_STORES)).failed).toBe(0);
    }
    expect(seen.size).toBeGreaterThan(20);
    // at most ISSUES_MAX (400) rows, counted once per new issue; the app's series, once per new series (METRIC_SERIES_MAX)
    const counts = /COUNT\(\*\)|SUM\(/;
    const bad = [...seen].flatMap((s) => walks(sql, s).map((line) => ({ line, s })));
    expect(bad.filter((b) => !(counts.test(b.s) && /^SEARCH (issues|metric_series)\b/.test(b.line))).map((b) => `${b.line} | ${b.s.replace(/\s+/g, " ").slice(0, 160)}`)).toEqual([]);
  });

  it("nor does the copy of an app's old errors, for each of them", async () => {
    const sql = d1();
    const at = "2026-12-01T00:00:00.000Z";
    const ins = sql.db.prepare("INSERT INTO errors (token, type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen) VALUES (?, ?, ?, 'x', 'error', 0, '[]', 'node', 'sentry.node', 'a@1', 'production', ?, ?)");
    for (let k = 0; k < 3; k++) ins.run(TOK, `E${k}`, `f${k} (a.js)`, at, at);
    const { db, seen } = spying(sql.api);
    expect(await backfillFromErrors(db, TOK, NOW)).toBe(3);
    const bad = [...seen].filter((s) => /json_each/.test(s)).flatMap((s) => walks(sql, s).filter((l) => !(/COUNT\(\*\) FROM issues WHERE token/.test(s) && /^SEARCH issues\b/.test(l))));
    expect(bad).toEqual([]);
  });
});
