// Structured logs (src/platform/logs.ts, migration 0054) against the real SQL in node:sqlite: what a line keeps, the
// daily quota at its edges and under calls at the same time, the cursor walking every line once, LIKE escaping, the
// filters, the hourly counts, retention, and that the work per call stays bounded whatever arrives.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import {
  forgetLogs,
  searchText,
  LINES_PER_INSERT,
  LOG_COUNT_HOURS_MAX,
  LOG_LIST_MAX,
  LOG_QUOTA,
  LOG_SCAN,
  logCounts,
  logUsage,
  queryLogs,
  recordLogs,
  SEQ_DAY,
  sweepLogs,
} from "../src/platform/logs.js";
import type { LogLine } from "../src/platform/logs.js";
import { addRecords, emptyBatch, LEVELS, LIMITS } from "../src/platform/model.js";
import type { PBatch, PLog } from "../src/platform/model.js";
import { d1 } from "./d1.js";

const TOK = "gc_logsAAAAAAAAAAAAAAAAAAAA";
const OTHER = "gc_logsBBBBBBBBBBBBBBBBBBBB";
const NOW = new Date("2026-12-05T12:00:00.000Z");
const T = NOW.getTime();
const H = 3_600_000;
const D = 86_400_000;
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

/** A batch as the ingest route gives it: raw lines through model.ts. */
function batchOf(logs: unknown[], head: Record<string, unknown> = {}, now = T): PBatch {
  return addRecords(emptyBatch("node", { service: "api", release: "api@1.4.2", environment: "production", ...head }), { logs }, now);
}
/** A batch built by hand (past LIMITS.logs, or holding what model.ts would never make). */
function rawBatch(logs: unknown[]): PBatch {
  return { ...emptyBatch("node", { service: "api" }), logs: logs as PLog[] };
}
const lines = (n: number, f: (i: number) => Record<string, unknown> = () => ({})): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({ body: `line ${i}`, level: "info", ts: T - 1000, ...f(i) }));

/** D1 runs one batch at a time; this gives the stand-in the same order for calls made at once. */
function serial(api: D1Like): D1Like {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    prepare: (sql) => api.prepare(sql),
    batch: (stmts) => {
      const run = tail.then(() => api.batch(stmts));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

/** Counts round trips: batches with their sizes, statements run alone, the most bound values in one statement. */
function spy(api: D1Like) {
  const s = { batches: 0, sizes: [] as number[], direct: 0, maxParams: 0, sql: [] as string[] };
  const inner = new WeakMap<object, D1Stmt>();
  const wrap = (st: D1Stmt): D1Stmt => {
    const w = {
      bind: (...v: unknown[]) => {
        s.maxParams = Math.max(s.maxParams, v.length);
        return wrap(st.bind(...v));
      },
      first: () => {
        s.direct++;
        return st.first();
      },
      all: () => {
        s.direct++;
        return st.all();
      },
      run: () => {
        s.direct++;
        return st.run();
      },
    } as unknown as D1Stmt;
    inner.set(w, st);
    return w;
  };
  const db: D1Like = {
    prepare: (q) => {
      s.sql.push(q);
      return wrap(api.prepare(q));
    },
    batch: (stmts) => {
      s.batches++;
      s.sizes.push(stmts.length);
      return api.batch(stmts.map((x) => inner.get(x) ?? x));
    },
  };
  return { db, s };
}

/** A deterministic shuffle (mulberry32), so a failing order can be run again. */
function shuffled<T>(list: T[], seed: number): T[] {
  let a = seed >>> 0;
  const rnd = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Every page of a query, following `next`; fails when a read does not move on. */
async function walk(db: D1Like, q: Parameters<typeof queryLogs>[2], max = 10_000): Promise<{ lines: LogLine[]; pages: number; short: number }> {
  const all: LogLine[] = [];
  let before: string | undefined;
  let pages = 0;
  let short = 0;
  for (;;) {
    const page = await queryLogs(db, TOK, { ...q, before });
    pages++;
    all.push(...page.lines);
    if (!page.next) break;
    if (page.lines.length < (q?.limit ?? 100)) short++;
    expect(page.next).not.toBe(before);
    before = page.next;
    if (pages > max) throw new Error("the cursor does not move on");
  }
  return { lines: all, pages, short };
}
const key = (l: { ts: number; seq: number }): string => `${l.ts}:${l.seq}`;
const plan = (sql: ReturnType<typeof d1>, q: string, ...p: unknown[]): string =>
  sql
    .rows(`EXPLAIN QUERY PLAN ${q}`, ...p)
    .map((r) => String(r.detail))
    .join(" | ");

// --------------------------------------------------------------------------------------------- write

describe("logs: storing lines (recordLogs; PROTOCOL.md 2.3)", () => {
  it("stores what model.ts kept of a line, with the batch's service, release and environment", async () => {
    const sql = d1();
    const w = await recordLogs(
      sql.api,
      TOK,
      batchOf([
        { body: "payment failed for order 42", level: "error", ts: T - 2000, attrs: { order: 42, retry: true, region: "eu" }, traceId: TRACE.toUpperCase(), spanId: SPAN },
        { body: "  started  ", level: "warn", ts: T - 1000.7 },
      ]),
      NOW,
    );
    expect(w).toEqual({ kept: 2, dropped: 0 });
    const day = Math.floor(T / D);
    expect(sql.rows("SELECT * FROM logs ORDER BY ts")).toEqual([
      { token: TOK, ts: T - 2000, seq: day * SEQ_DAY, level: "error", body: "payment failed for order 42", attrs: '{"order":42,"retry":true,"region":"eu"}', trace_id: TRACE, span_id: SPAN, service: "api", release: "api@1.4.2", environment: "production" },
      { token: TOK, ts: T - 1001, seq: day * SEQ_DAY + 1, level: "warning", body: "started", attrs: null, trace_id: null, span_id: null, service: "api", release: "api@1.4.2", environment: "production" },
    ]);
    const page = await queryLogs(sql.api, TOK);
    expect(page.next).toBeNull();
    expect(page.lines[1]).toEqual({ ts: T - 2000, seq: day * SEQ_DAY, level: "error", body: "payment failed for order 42", attrs: { order: 42, retry: true, region: "eu" }, traceId: TRACE, spanId: SPAN, service: "api", release: "api@1.4.2", environment: "production" });
    expect(page.lines[0]).toEqual({ ts: T - 1001, seq: day * SEQ_DAY + 1, level: "warning", body: "started", service: "api", release: "api@1.4.2", environment: "production" });
  });

  it("a call is one db.batch of multi-row inserts, each within 100 bound values: 500 lines take 23 statements", async () => {
    const sql = d1();
    const { db, s } = spy(sql.api);
    const w = await recordLogs(db, TOK, batchOf(lines(500, (i) => ({ attrs: { i }, traceId: TRACE, spanId: SPAN }))), NOW);
    expect(w).toEqual({ kept: 500, dropped: 0 });
    expect(LINES_PER_INSERT).toBe(23);
    expect(s).toMatchObject({ batches: 1, sizes: [1 + Math.ceil(500 / LINES_PER_INSERT)], direct: 0 });
    expect(s.sizes[0]).toBe(23);
    expect(s.maxParams).toBeLessThanOrEqual(100);
    expect(sql.rows("SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs FROM logs")).toEqual([{ n: 500, seqs: 500 }]);
    // one line: the quota and one insert
    const one = spy(sql.api);
    await recordLogs(one.db, TOK, batchOf(lines(1)), NOW);
    expect(one.s).toMatchObject({ batches: 1, sizes: [2], direct: 0 });
  });

  it("lines past LIMITS.logs in one call are not looked at and are counted as dropped", async () => {
    const sql = d1();
    const { db, s } = spy(sql.api);
    const w = await recordLogs(db, TOK, rawBatch(lines(LIMITS.logs + 100, (i) => ({ body: `l${i}`, level: "debug", ts: T }))), NOW);
    expect(w).toEqual({ kept: 500, dropped: 100 });
    expect(s.sizes).toEqual([23]);
    expect(sql.rows("SELECT MIN(body) AS lo, COUNT(*) AS n FROM logs")).toEqual([{ lo: "l0", n: 500 }]);
    expect(sql.rows("SELECT body FROM logs WHERE body = 'l500'")).toEqual([]);
  });

  it("nothing valid makes no round trip; what is not a line is counted and never stored", async () => {
    const sql = d1();
    const { db, s } = spy(sql.api);
    expect(await recordLogs(db, TOK, rawBatch([]), NOW)).toEqual({ kept: 0, dropped: 0 });
    expect(await recordLogs(db, TOK, { ...emptyBatch("node"), logs: "not a list" } as unknown as PBatch, NOW)).toEqual({ kept: 0, dropped: 0 });
    expect(await recordLogs(db, TOK, null as unknown as PBatch, NOW)).toEqual({ kept: 0, dropped: 0 });
    const hostile = [
      null,
      7,
      "a line",
      [],
      { body: "", level: "info", ts: T },
      { body: "no level", ts: T },
      { body: "bad level", level: "loud", ts: T },
      { body: "nan", level: "info", ts: NaN },
      { body: "infinite", level: "info", ts: Infinity },
      { body: "far future", level: "info", ts: T + 2 * D },
      { body: "far past", level: "info", ts: T - 30 * D },
      { body: { toString: () => "x" }, level: "info", ts: T },
    ];
    expect(await recordLogs(db, TOK, rawBatch(hostile), NOW)).toEqual({ kept: 0, dropped: hostile.length });
    expect(await recordLogs(db, "", batchOf(lines(3)), NOW)).toEqual({ kept: 0, dropped: 3 });
    expect(await recordLogs(db, TOK, batchOf(lines(3)), new Date(NaN))).toEqual({ kept: 0, dropped: 3 });
    expect(s.batches).toBe(0);
    expect(s.direct).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM logs")).toEqual([{ n: 0 }]);
    // a valid line among them is stored; a service that is not text is left out
    const mixed = { ...rawBatch([null, { body: "ok", level: "info", ts: T }, { body: "", level: "info", ts: T }]), service: { evil: true } as unknown as string };
    expect(await recordLogs(sql.api, TOK, mixed, NOW)).toEqual({ kept: 1, dropped: 2 });
    expect(sql.rows("SELECT body, service FROM logs")).toEqual([{ body: "ok", service: null }]);
  });

  it("text that looks like SQL is stored as it came", async () => {
    const sql = d1();
    const body = "x'); DROP TABLE logs; -- \\ % _ \u00e9\u{1f600}";
    await recordLogs(sql.api, TOK, rawBatch([{ body, level: "info", ts: T, attrs: { q: "' OR 1=1 --" } }]), NOW);
    expect(sql.rows("SELECT body, attrs FROM logs")).toEqual([{ body, attrs: '{"q":"\' OR 1=1 --"}' }]);
    expect((await queryLogs(sql.api, TOK, { search: "DROP TABLE" })).lines.map((l) => l.body)).toEqual([body]);
  });
});

// --------------------------------------------------------------------------------------------- quota

describe("logs: the daily quota per app", () => {
  it("keeps lines up to the quota exactly, then drops and counts each further line", async () => {
    const sql = d1();
    expect(await recordLogs(sql.api, TOK, batchOf(lines(10)), NOW, 10)).toEqual({ kept: 10, dropped: 0 });
    expect(await logUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", used: 10, dropped: 0 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(1)), NOW, 10)).toEqual({ kept: 0, dropped: 1 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(5)), NOW, 10)).toEqual({ kept: 0, dropped: 5 });
    expect(await logUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", used: 10, dropped: 6 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM logs")).toEqual([{ n: 10 }]);
    // another app has its own quota
    expect(await recordLogs(sql.api, OTHER, batchOf(lines(10)), NOW, 10)).toEqual({ kept: 10, dropped: 0 });
    // the next UTC day starts again
    const tomorrow = new Date(Date.UTC(2026, 11, 6, 0, 0, 1));
    expect(await recordLogs(sql.api, TOK, batchOf(lines(12, () => ({ ts: tomorrow.getTime() })), {}, tomorrow.getTime()), tomorrow, 10)).toEqual({ kept: 10, dropped: 2 });
    expect(await logUsage(sql.api, TOK, tomorrow)).toEqual({ day: "2026-12-06", used: 10, dropped: 2 });
  });

  it("a call that crosses the quota keeps its first lines up to it", async () => {
    const sql = d1();
    expect(await recordLogs(sql.api, TOK, batchOf(lines(7, (i) => ({ body: `a${i}` }))), NOW, 10)).toEqual({ kept: 7, dropped: 0 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(4, (i) => ({ body: `b${i}` }))), NOW, 10)).toEqual({ kept: 3, dropped: 1 });
    expect(sql.rows("SELECT body FROM logs WHERE body LIKE 'b%' ORDER BY seq").map((r) => r.body)).toEqual(["b0", "b1", "b2"]);
    // a quota lower than what is used gives nothing (never less than 0) and counts the lines
    expect(await recordLogs(sql.api, TOK, batchOf(lines(2)), NOW, 5)).toEqual({ kept: 0, dropped: 2 });
    expect(await logUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", used: 10, dropped: 3 });
    // a higher quota later gives the difference
    expect(await recordLogs(sql.api, TOK, batchOf(lines(5)), NOW, 12)).toEqual({ kept: 2, dropped: 3 });
  });

  it("past the quota fatal and error lines are still kept, up to a tenth of it more", async () => {
    const sql = d1();
    expect(await recordLogs(sql.api, TOK, batchOf(lines(120, () => ({ level: "debug" }))), NOW, 100)).toEqual({ kept: 100, dropped: 20 });
    expect(await recordLogs(sql.api, TOK, batchOf([...lines(3, () => ({ level: "warning" })), { body: "payments are down", level: "fatal", ts: T }]), NOW, 100)).toEqual({ kept: 1, dropped: 3 });
    expect((await queryLogs(sql.api, TOK, { minLevel: "error" })).lines.map((l) => l.body)).toEqual(["payments are down"]);
    // a flood of errors is bounded as well
    expect(await recordLogs(sql.api, TOK, batchOf(lines(50, () => ({ level: "error" }))), NOW, 100)).toEqual({ kept: 9, dropped: 41 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(1, () => ({ level: "fatal" }))), NOW, 100)).toEqual({ kept: 0, dropped: 1 });
    expect(await logUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", used: 110, dropped: 65 });
    expect(sql.rows("SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs FROM logs")).toEqual([{ n: 110, seqs: 110 }]);
  });

  it("a call that crosses the quota keeps its error lines first; the lines keep the order they were sent in", async () => {
    const sql = d1();
    // one millisecond, an error at every tenth place: 60 lines, 6 of them errors, and room for 50
    const mixed = lines(60, (i) => ({ body: `m${i}`, level: i % 10 === 9 ? "error" : "info", ts: T }));
    expect(await recordLogs(sql.api, TOK, batchOf(lines(50)), NOW, 100)).toEqual({ kept: 50, dropped: 0 });
    expect(await recordLogs(sql.api, TOK, batchOf(mixed), NOW, 100)).toEqual({ kept: 50, dropped: 10 });
    const got = sql.rows("SELECT body, seq FROM logs WHERE body LIKE 'm%' ORDER BY seq");
    // the 6 errors and the first 44 others
    const want = mixed.filter((l, i) => l.level === "error" || i - Math.floor(i / 10) < 44).map((l) => l.body);
    expect(got.map((r) => r.body)).toEqual(want);
    expect(got.map((r) => Number(r.seq) % SEQ_DAY)).toEqual(Array.from({ length: 50 }, (_, i) => 50 + i));
    // the slots after it are free: a later line loses to none of them
    expect(await recordLogs(sql.api, TOK, batchOf(lines(5, () => ({ level: "error", ts: T }))), NOW, 100)).toEqual({ kept: 5, dropped: 0 });
    expect(sql.rows("SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs FROM logs")).toEqual([{ n: 105, seqs: 105 }]);
  });

  it("a quota of 0 keeps nothing and counts everything; a quota that is not a number is the default", async () => {
    const sql = d1();
    expect(await recordLogs(sql.api, TOK, batchOf(lines(4)), NOW, 0)).toEqual({ kept: 0, dropped: 4 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(4)), NOW, -50)).toEqual({ kept: 0, dropped: 4 });
    expect(await logUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", used: 0, dropped: 8 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(4)), NOW, NaN)).toEqual({ kept: 4, dropped: 0 });
    expect(await recordLogs(sql.api, TOK, batchOf(lines(4)), NOW, "9" as unknown as number)).toEqual({ kept: 4, dropped: 0 });
    expect(LOG_QUOTA).toBe(200_000);
  });

  it("calls at the same time never keep more than the quota between them, and every kept line has its own seq", async () => {
    const sql = d1();
    const db = serial(sql.api);
    const calls = Array.from({ length: 40 }, (_, c) => recordLogs(db, TOK, batchOf(lines(30, (i) => ({ body: `c${c} l${i}` }))), NOW, 1000));
    const done = await Promise.all(calls);
    expect(done.reduce((a, w) => a + w.kept, 0)).toBe(1000);
    expect(done.reduce((a, w) => a + w.dropped, 0)).toBe(200);
    expect(done.every((w) => w.kept + w.dropped === 30)).toBe(true);
    expect(sql.rows("SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs FROM logs")).toEqual([{ n: 1000, seqs: 1000 }]);
    expect(await logUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", used: 1000, dropped: 200 });
    // each call's answer matches what it stored
    for (let c = 0; c < 40; c++) expect(Number(sql.rows("SELECT COUNT(*) AS n FROM logs WHERE body LIKE ?", `c${c} %`)[0]!.n)).toBe(done[c]!.kept);
    // below the quota every line of every call is kept
    const all = await Promise.all(Array.from({ length: 20 }, () => recordLogs(db, OTHER, batchOf(lines(50)), NOW)));
    expect(all.every((w) => w.kept === 50)).toBe(true);
    expect(sql.rows("SELECT COUNT(*) AS n FROM logs WHERE token = ?", OTHER)).toEqual([{ n: 1000 }]);
  });
});

// --------------------------------------------------------------------------------------------- reads

describe("logs: reading newest first with a cursor (queryLogs)", () => {
  it("the cursor walks every line exactly once, in order, also through many lines of one millisecond", async () => {
    const sql = d1();
    // 1,234 lines, 7 to a millisecond, sent in a shuffled order over several calls
    const all = shuffled(
      Array.from({ length: 1234 }, (_, i) => ({ body: `n${i}`, level: LEVELS[i % 6], ts: T - Math.floor(i / 7) * 1000 })),
      7,
    );
    for (let i = 0; i < all.length; i += 300) await recordLogs(sql.api, TOK, batchOf(all.slice(i, i + 300)), NOW);
    for (const limit of [1, 7, 100, 500]) {
      const { lines: got, pages } = await walk(sql.api, { limit });
      expect(got.length).toBe(1234);
      expect(new Set(got.map(key)).size).toBe(1234);
      expect(new Set(got.map((l) => l.body)).size).toBe(1234);
      for (let i = 1; i < got.length; i++) {
        const a = got[i - 1]!;
        const b = got[i]!;
        expect(a.ts > b.ts || (a.ts === b.ts && a.seq > b.seq)).toBe(true);
      }
      expect(pages).toBe(Math.ceil(1234 / limit));
    }
    // the same order as the table's
    const ordered = sql.rows("SELECT ts, seq FROM logs ORDER BY ts DESC, seq DESC").map((r) => `${r.ts}:${r.seq}`);
    expect((await walk(sql.api, { limit: 333 })).lines.map(key)).toEqual(ordered);
  });

  it("a filtered walk over more lines than one read looks at still finds every match once", async () => {
    const sql = d1();
    // 25,000 lines, newest first n0, n1, ...; every 4,999th is an error: n0, n4999, ..., n24995
    for (let c = 0; c < 50; c++) await recordLogs(sql.api, TOK, batchOf(lines(500, (i) => ({ body: `n${c * 500 + i}`, level: (c * 500 + i) % 4999 === 0 ? "error" : "debug", ts: T - (c * 500 + i) * 10 }))), NOW);
    const expected = sql.rows("SELECT ts, seq FROM logs WHERE level = 'error' ORDER BY ts DESC, seq DESC").map((r) => `${r.ts}:${r.seq}`);
    expect(expected.length).toBe(6);
    const { db, s } = spy(sql.api);
    const { lines: got, pages, short } = await walk(db, { minLevel: "error", limit: 5 });
    expect(got.map(key)).toEqual(expected);
    // a read looks at no more than LOG_SCAN lines: n0..n9999 (3 errors, a full window: a short page with a cursor),
    // then n10000..n19999 (2), then the last 5,000 (1, no cursor)
    expect(LOG_SCAN).toBe(10_000);
    expect({ pages, short }).toEqual({ pages: 3, short: 2 });
    expect(s).toMatchObject({ direct: 3, batches: 0 });
    // a search walks the same way
    const found = await walk(sql.api, { search: "n2499", limit: 3 });
    expect(found.lines.map((l) => l.body).sort()).toEqual(["n2499", ...Array.from({ length: 10 }, (_, i) => `n2499${i}`)].sort());
  });

  it("escapes %, _ and \\ in a search: they match only themselves", async () => {
    const sql = d1();
    const bodies = ["100% done", "1000 done", "a_b", "axb", "C:\\temp\\x", "C:temp", "50%_off", "percent", "tab\\t here"];
    await recordLogs(sql.api, TOK, batchOf(bodies.map((body) => ({ body, level: "info", ts: T - 1000 }))), NOW);
    const find = async (search: string): Promise<string[]> => (await queryLogs(sql.api, TOK, { search })).lines.map((l) => l.body).sort();
    expect(await find("%")).toEqual(["100% done", "50%_off"]);
    expect(await find("_")).toEqual(["50%_off", "a_b"]);
    expect(await find("\\")).toEqual(["C:\\temp\\x", "tab\\t here"]);
    expect(await find("0%")).toEqual(["100% done", "50%_off"]);
    expect(await find("%_")).toEqual(["50%_off"]);
    expect(await find("\\t")).toEqual(["C:\\temp\\x", "tab\\t here"]);
    expect(await find("p\\x")).toEqual(["C:\\temp\\x"]);
    expect(await find("A_B")).toEqual(["a_b"]); // ASCII letters in either case
    expect(await find("done")).toEqual(["100% done", "1000 done"]);
    expect(await find("' OR 1=1 --")).toEqual([]);
    // the first 80 characters are used
    const long = `${"x".repeat(80)}y`;
    await recordLogs(sql.api, TOK, batchOf([{ body: long, level: "info", ts: T - 500 }]), NOW);
    expect(await find(`${"x".repeat(80)}zzzz`)).toEqual([long]);
    expect(searchText("\u{1f600}".repeat(100))).toBe("\u{1f600}".repeat(80));
  });

  it("finds a whole sentence: D1 refuses a LIKE pattern over 50 bytes, so no search is one", async () => {
    const sql = d1();
    const body = "payment for order o_8842 was declined by the bank: insufficient funds, retry later";
    await recordLogs(sql.api, TOK, batchOf([{ body, level: "error", ts: T - 1000 }]), NOW);
    const asked: string[] = [];
    const db = { ...sql.api, prepare: (q: string) => (asked.push(q), sql.api.prepare(q)) };
    expect((await queryLogs(db, TOK, { search: "ORDER o_8842 was declined by the bank: insufficient funds" })).lines.map((l) => l.body)).toEqual([body]);
    expect(asked.join("\n")).not.toMatch(/\bLIKE\b/);
  });

  it("filters by level, service, trace and time, together", async () => {
    const sql = d1();
    await recordLogs(sql.api, TOK, batchOf(LEVELS.map((level, i) => ({ body: `api ${level}`, level, ts: T - 10_000 + i, traceId: i % 2 ? TRACE : undefined, spanId: SPAN }))), NOW);
    await recordLogs(sql.api, TOK, batchOf(LEVELS.map((level, i) => ({ body: `worker ${level}`, level, ts: T - 5000 + i })), { service: "worker" }), NOW);
    const bodies = async (q: Parameters<typeof queryLogs>[2]): Promise<string[]> => (await queryLogs(sql.api, TOK, q)).lines.map((l) => l.body);
    expect(await bodies({ minLevel: "warning" })).toEqual(["worker warning", "worker error", "worker fatal", "api warning", "api error", "api fatal"]);
    expect(await bodies({ minLevel: "warn", service: "api" })).toEqual(["api warning", "api error", "api fatal"]);
    expect(await bodies({ minLevel: "fatal" })).toEqual(["worker fatal", "api fatal"]);
    expect((await bodies({ minLevel: "trace" })).length).toBe(12);
    expect((await bodies({ minLevel: "loud" })).length).toBe(12);
    expect(await bodies({ service: "worker", minLevel: "error" })).toEqual(["worker error", "worker fatal"]);
    expect(await bodies({ service: "nobody" })).toEqual([]);
    expect(await bodies({ traceId: TRACE })).toEqual(["api trace", "api info", "api error"]);
    expect(await bodies({ traceId: TRACE.toUpperCase(), minLevel: "warning" })).toEqual(["api error"]);
    expect(await bodies({ traceId: "not-a-trace" })).toEqual([]);
    expect(await bodies({ traceId: "0".repeat(31) })).toEqual([]);
    // since and until are both included
    expect(await bodies({ since: T - 5000, until: T - 4998 })).toEqual(["worker warning", "worker error", "worker fatal"]);
    expect(await bodies({ since: T - 4000 })).toEqual([]);
    expect(await bodies({ since: T, until: T - 1 })).toEqual([]);
    // lines have whole milliseconds: a fraction never lets in a line before since or after until
    expect(await bodies({ since: T - 4999.5, until: T - 4998 })).toEqual(["worker warning", "worker error"]);
    expect(await bodies({ since: T - 5000.5, until: T - 5000 + 0.5 })).toEqual(["worker fatal"]);
    expect(await bodies({ since: T - 4999.5, until: T - 4999.4 })).toEqual([]);
  });

  it("reads the time order and the trace index without sorting, one statement per page", async () => {
    const sql = d1();
    await recordLogs(sql.api, TOK, batchOf(lines(50, (i) => ({ traceId: i % 5 ? undefined : TRACE }))), NOW);
    const { db, s } = spy(sql.api);
    await queryLogs(db, TOK, { limit: 10 });
    await queryLogs(db, TOK, { traceId: TRACE, before: `${T}:0` });
    await queryLogs(db, TOK, { traceId: TRACE, search: "line", minLevel: "info" });
    expect(s.direct).toBe(3);
    expect(s.batches).toBe(0);
    const [timeOrder, trace, filtered] = s.sql;
    expect(plan(sql, timeOrder!, TOK, 0, 8.64e15)).toMatch(/SEARCH logs USING PRIMARY KEY \(token=\? AND ts>\? AND ts<\?\)/);
    expect(plan(sql, timeOrder!, TOK, 0, 8.64e15)).not.toMatch(/TEMP B-TREE/);
    expect(plan(sql, trace!, TOK, 0, T, 0, TRACE)).toMatch(/USING INDEX logs_by_trace \(token=\? AND trace_id=\?/);
    expect(plan(sql, trace!, TOK, 0, T, 0, TRACE)).not.toMatch(/TEMP B-TREE/);
    expect(plan(sql, filtered!, TOK, 0, 8.64e15, TRACE, "%line%")).toMatch(/USING INDEX logs_by_trace/);
  });

  it("a page after a cursor starts at the cursor in the index: no line of an earlier page is read again", async () => {
    const sql = d1();
    await recordLogs(sql.api, TOK, batchOf(lines(50, (i) => ({ traceId: TRACE, ts: T - Math.floor(i / 5) * 1000 }))), NOW);
    const first = await queryLogs(sql.api, TOK, { limit: 20 });
    const { db, s } = spy(sql.api);
    for (const q of [{}, { traceId: TRACE }, { search: "line" }, { until: T + 5 }]) {
      const page = await queryLogs(db, TOK, { ...q, before: first.next!, limit: 20 });
      expect(page.lines.length).toBe(20);
      const p = plan(sql, s.sql.at(-1)!);
      expect(p).toMatch(/\(ts,seq\)<\(\?,\?\)\)/);
      expect(p).not.toMatch(/ts<\?/);
      expect(p).not.toMatch(/TEMP B-TREE FOR ORDER BY.*SEARCH logs/);
    }
    // a cursor later than `until` leaves nothing out: the page starts at `until`
    expect((await queryLogs(sql.api, TOK, { until: T - 3000, before: first.next!, limit: 50 })).lines.length).toBe(30);
    expect((await queryLogs(sql.api, TOK, { until: T - 8000, before: first.next!, limit: 50 })).lines.length).toBe(10);
  });

  it("a hostile query reads nothing it should not and never throws", async () => {
    const sql = d1();
    await recordLogs(sql.api, TOK, batchOf(lines(30)), NOW);
    await recordLogs(sql.api, OTHER, batchOf(lines(5)), NOW);
    expect((await queryLogs(sql.api, TOK, { limit: NaN })).lines.length).toBe(30);
    expect((await queryLogs(sql.api, TOK, { limit: -3 })).lines.length).toBe(1);
    expect((await queryLogs(sql.api, TOK, { limit: 1e12 })).lines.length).toBe(30);
    expect(LOG_LIST_MAX).toBe(500);
    for (const before of ["x", "1:2:3", "-1:5", "1e3:1", "99999999999999999:1", "1:99999999999999999", "' OR 1=1 --"]) {
      expect(await queryLogs(sql.api, TOK, { before })).toEqual({ lines: [], next: null });
    }
    expect((await queryLogs(sql.api, TOK, { before: "" })).lines.length).toBe(30);
    expect(await queryLogs(sql.api, TOK, { before: "1:1" })).toEqual({ lines: [], next: null });
    expect((await queryLogs(sql.api, TOK, null as unknown as undefined)).lines.length).toBe(30);
    expect((await queryLogs(sql.api, TOK, { service: "' OR '1'='1" })).lines).toEqual([]);
    expect((await queryLogs(sql.api, TOK, { search: "%' OR 1=1 --", minLevel: 5 as unknown as string })).lines).toEqual([]);
    expect((await queryLogs(sql.api, TOK, { since: "yesterday" as unknown as number, until: Infinity })).lines.length).toBe(30);
    expect(await queryLogs(sql.api, "", {})).toEqual({ lines: [], next: null });
    expect((await queryLogs(sql.api, OTHER, {})).lines.length).toBe(5);
  });
});

// --------------------------------------------------------------------------------------------- counts

describe("logs: lines per level per hour (logCounts)", () => {
  it("counts each hour that the range touches, every hour listed", async () => {
    const sql = d1();
    const hour = Math.floor(T / H) * H; // 12:00
    await recordLogs(
      sql.api,
      TOK,
      batchOf([
        { body: "a", level: "error", ts: hour - 2 * H }, // 10:00 exactly
        { body: "b", level: "error", ts: hour - 2 * H + 59 * 60_000 },
        { body: "c", level: "info", ts: hour - H - 1 }, // 10:59:59.999
        { body: "d", level: "warn", ts: hour - 1 }, // 11:59:59.999
        { body: "e", level: "fatal", ts: hour }, // 12:00
        { body: "f", level: "debug", ts: hour - 5 * H },
      ]),
      NOW,
    );
    await recordLogs(sql.api, OTHER, batchOf([{ body: "x", level: "error", ts: hour - 2 * H }]), NOW);
    const z = { fatal: 0, error: 0, warning: 0, info: 0, debug: 0, trace: 0 };
    const { db, s } = spy(sql.api);
    expect(await logCounts(db, TOK, { since: hour - 2 * H + 30 * 60_000, until: hour + 1 })).toEqual([
      { t: hour - 2 * H, ...z, error: 2, info: 1 },
      { t: hour - H, ...z, warning: 1 },
      { t: hour, ...z, fatal: 1 },
    ]);
    expect(s).toMatchObject({ direct: 1, batches: 0 });
    // until is not included: a range ending at 12:00 stops at 11:00's hour
    expect((await logCounts(sql.api, TOK, { since: hour - 2 * H, until: hour })).map((h) => h.t)).toEqual([hour - 2 * H, hour - H]);
    expect(await logCounts(sql.api, TOK, { since: hour - 4 * H, until: hour - 3 * H })).toEqual([{ t: hour - 4 * H, ...z }]);
  });

  it("covers at most the latest LOG_COUNT_HOURS_MAX hours; a range that is not one gives nothing", async () => {
    const sql = d1();
    await recordLogs(sql.api, TOK, batchOf([{ body: "a", level: "info", ts: T }]), NOW);
    const all = await logCounts(sql.api, TOK, { since: 0, until: T + 1 });
    expect(all.length).toBe(LOG_COUNT_HOURS_MAX);
    expect(all.at(-1)).toMatchObject({ t: Math.floor(T / H) * H, info: 1 });
    expect(await logCounts(sql.api, TOK, { since: T, until: T })).toEqual([]);
    expect(await logCounts(sql.api, TOK, { since: NaN, until: T })).toEqual([]);
    expect(await logCounts(sql.api, TOK, null as unknown as { since: number; until: number })).toEqual([]);
    expect(await logCounts(sql.api, "", { since: 0, until: T })).toEqual([]);
  });
});

// --------------------------------------------------------------------------------------------- retention

describe("logs: retention (sweepLogs, forgetLogs)", () => {
  /** Lines that arrived `daysAgo` days before NOW, with that time. */
  async function arrived(sql: ReturnType<typeof d1>, token: string, daysAgo: number, n: number): Promise<void> {
    const at = T - daysAgo * D;
    await recordLogs(sql.api, token, batchOf(lines(n, (i) => ({ body: `${daysAgo}d ${i}`, ts: at - i })), {}, at), new Date(at));
  }

  it("deletes lines more than keepDays back, and a day's quota row once no line of that age is left", async () => {
    const sql = d1();
    await arrived(sql, TOK, 10, 5);
    await arrived(sql, TOK, 8, 5);
    await arrived(sql, TOK, 3, 5);
    await arrived(sql, TOK, 0, 5);
    await arrived(sql, OTHER, 9, 4);
    expect(await sweepLogs(sql.api, NOW, 7)).toEqual({ more: false });
    expect(sql.rows("SELECT token, COUNT(*) AS n, MIN(ts) AS lo FROM logs GROUP BY token")).toEqual([{ token: TOK, n: 10, lo: T - 3 * D - 4 }]);
    // quota rows: day -10 and -9 go; day -8 stays a day longer than its lines (a line may be minutes ahead of its day)
    expect(sql.rows("SELECT token, day FROM log_quota ORDER BY token, day")).toEqual([
      { token: TOK, day: "2026-11-27" },
      { token: TOK, day: "2026-12-02" },
      { token: TOK, day: "2026-12-05" },
    ]);
    // the default is 7 days; keepDays that is not a number of at least 1 sweeps nothing
    expect(await sweepLogs(sql.api, NOW, 0)).toEqual({ more: false });
    expect(await sweepLogs(sql.api, NOW, NaN)).toEqual({ more: false });
    expect(await sweepLogs(sql.api, new Date(NaN))).toEqual({ more: false });
    expect(sql.rows("SELECT COUNT(*) AS n FROM logs")).toEqual([{ n: 10 }]);
    await sweepLogs(sql.api, new Date(T + 2 * D));
    expect(sql.rows("SELECT COUNT(*) AS n FROM log_quota")).toEqual([{ n: 2 }]);
    await sweepLogs(sql.api, new Date(T + 5 * D), 1);
    expect(sql.rows("SELECT COUNT(*) AS n FROM logs")).toEqual([{ n: 0 }]);
  });

  it("deletes at most `max` lines per call, says when more are left, and keeps the app listed until they are gone", async () => {
    const sql = d1();
    await arrived(sql, TOK, 20, 200);
    await arrived(sql, OTHER, 20, 150);
    await arrived(sql, OTHER, 0, 3);
    const { db, s } = spy(sql.api);
    const rounds: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      const { more } = await sweepLogs(db, NOW, 7, 100);
      rounds.push(more);
      if (!more) break;
    }
    expect(rounds).toEqual([true, true, true, false]);
    expect(s.sizes).toEqual([3, 3, 3, 3]);
    expect(s.direct).toBe(0);
    expect(sql.rows("SELECT token, COUNT(*) AS n FROM logs GROUP BY token")).toEqual([{ token: OTHER, n: 3 }]);
    expect(sql.rows("SELECT token, day FROM log_quota")).toEqual([{ token: OTHER, day: "2026-12-05" }]);
    // each statement reaches the old lines of each app through the primary key
    expect(plan(sql, s.sql[0]!, T, 100)).toMatch(/SEARCH logs USING PRIMARY KEY \(token=\? AND ts<\?\)/);
  });

  it("forgetLogs deletes one app's lines and counters, nothing of another's", async () => {
    const sql = d1();
    await arrived(sql, TOK, 0, 20);
    await arrived(sql, TOK, 2, 20);
    await arrived(sql, OTHER, 0, 7);
    const { db, s } = spy(sql.api);
    await forgetLogs(db, TOK);
    expect(s.sizes).toEqual([2]);
    expect(sql.rows("SELECT token, COUNT(*) AS n FROM logs GROUP BY token")).toEqual([{ token: OTHER, n: 7 }]);
    expect(sql.rows("SELECT token FROM log_quota")).toEqual([{ token: OTHER }]);
    expect(await queryLogs(sql.api, TOK)).toEqual({ lines: [], next: null });
  });
});
