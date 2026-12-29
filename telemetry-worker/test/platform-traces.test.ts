// The trace store and the trace view (src/platform/traces.ts, migration 0053): parts that add up in any order and
// from any service, the limits of a trace and of a request, the hourly keep rule (the same decision for one trace id
// in every request and service), linked traces both ways, each measured check with a case that finds it and one that
// does not, a 1,000-span trace within time bounds, hostile input, the list's filters, retention and round trips.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { emptyBatch, INGEST_SCHEMA, readIngest } from "../src/platform/model.js";
import type { PBatch, PSpan } from "../src/platform/model.js";
import {
  analyse,
  CHECKS,
  FLAG_CUT,
  FLAG_LINKED,
  FLAG_SLOW,
  forgetTraces,
  getTrace,
  keepShare,
  keepsNew,
  LINKED_TRACES,
  LIST_DEFAULT,
  LIST_MAX,
  listTraces,
  PART_BYTES,
  PARTS_MAX,
  recordSpans,
  RESERVE_SPANS,
  SPANS_MAX,
  SWEEP_MAX,
  sweepTraces,
  TRACE_BUDGET,
  traceHash,
  TRACES_PER_REQUEST,
  traceUsage,
} from "../src/platform/traces.js";
import type { Holds, TraceFinding } from "../src/platform/traces.js";
import { d1 } from "./d1.js";

const TOK = "gc_tracetracetracetrace01";
const OTHER = "gc_tracetracetracetrace02";
const NOW = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
const HOUR = NOW.toISOString().slice(0, 13);
const DAY = 86_400_000;
const T0 = NOW.getTime() - 60_000;

const hex = (n: number, len: number): string => n.toString(16).padStart(len, "0");
/** A valid trace id (32 hex) and span id (16 hex) from a number. */
const tid = (n: number): string => `a${hex(n, 31)}`;
let nextSpan = 1;
const sid = (): string => `b${hex(nextSpan++, 15)}`;

/** A span with defaults; what is given wins. */
function S(traceId: string, o: Partial<PSpan> = {}): PSpan {
  return { traceId, spanId: sid(), name: "work", kind: "internal", start: T0, ms: 10, status: "ok", ...o };
}

function batch(spans: PSpan[], head: { service?: string; release?: string; environment?: string } = {}): PBatch {
  const b = emptyBatch("node", head);
  b.spans = spans;
  return b;
}

const of = (f: TraceFinding[], kind: TraceFinding["kind"]): TraceFinding[] => f.filter((x) => x.kind === kind);

/** A D1Like that counts round trips (a batch, or one statement on its own), statements per batch and bound values. */
function counting(api: D1Like) {
  const log = { trips: 0, batches: [] as number[], maxParams: 0, maxSql: 0 };
  let inBatch = false;
  const wrap = (s: D1Stmt): D1Stmt => ({
    bind: (...v: unknown[]) => {
      log.maxParams = Math.max(log.maxParams, v.length);
      return wrap(s.bind(...v));
    },
    first: (async () => {
      if (!inBatch) log.trips++;
      return s.first();
    }) as D1Stmt["first"],
    all: (async () => {
      if (!inBatch) log.trips++;
      return s.all();
    }) as D1Stmt["all"],
    run: async () => {
      if (!inBatch) log.trips++;
      return s.run();
    },
  });
  const db: D1Like = {
    prepare: (sql) => {
      log.maxSql = Math.max(log.maxSql, new TextEncoder().encode(sql).length);
      return wrap(api.prepare(sql));
    },
    async batch(stmts) {
      log.trips++;
      log.batches.push(stmts.length);
      inBatch = true;
      try {
        return await api.batch(stmts);
      } finally {
        inBatch = false;
      }
    },
  };
  return { db, log };
}

/** What the keep rule keeps of a request's new traces: the share as the request began, the budget in order. */
function expectedKept(groups: { id: string; holds: Holds }[], used: number, budget: number, minute: number): string[] {
  const order = (["error", "slow", null] as const).flatMap((h) => groups.filter((g) => g.holds === h)).slice(0, TRACES_PER_REQUEST);
  const out: string[] = [];
  let ahead = 0;
  for (const g of order) {
    // the share is that of the request's beginning, the room is used up in order
    if (g.holds === null && !keepsNew(g.id, used, budget, null, minute)) continue;
    if (keepsNew("", used + ahead, budget, g.holds ?? "slow", minute)) out.push(g.id);
    ahead++;
  }
  return out.sort();
}

const stored = (sql: ReturnType<typeof d1>, token = TOK): string[] => sql.rows("SELECT trace_id FROM traces WHERE token = ? ORDER BY trace_id", token).map((r) => String(r.trace_id));
const setUsed = (sql: ReturnType<typeof d1>, used: number, hour = HOUR): void => {
  sql.db.prepare("INSERT INTO trace_hours (token, hour, kept, dropped) VALUES (?, ?, ?, 0)").run(TOK, hour, used);
};

// --------------------------------------------------------------------------------------------- storage

/** One trace over two services: the browser's page load and request, and the server that answered it. */
function checkout(id: string) {
  const root = S(id, { name: "pageload /checkout", kind: "browser", op: "pageload", start: T0, ms: 2000, attrs: { route: "/checkout" } });
  const fetch = S(id, { parentId: root.spanId, name: "POST /api/pay", kind: "client", op: "http", start: T0 + 100, ms: 1500, attrs: { method: "POST", route: "/api/pay" } });
  const server = S(id, { parentId: fetch.spanId, name: "POST /api/pay", kind: "server", op: "http", start: T0 + 150, ms: 1300, attrs: { method: "POST", route: "/api/pay", status: 500 } });
  const db = S(id, { parentId: server.spanId, name: "UPDATE orders SET paid = ? WHERE id = ?", kind: "client", op: "db", start: T0 + 200, ms: 1100, status: "error", attrs: { db: "postgresql", "db.query": "UPDATE orders SET paid = ? WHERE id = ?" } });
  return { root, fetch, server, db, web: [root, fetch], api: [server, db] };
}

const ROW = "SELECT trace_id, started, ended, ms, name, kind, op, root_ms, root_rank, route, services, spans, errors, parts, dropped, flags FROM traces WHERE token = ? AND trace_id = ?";

describe("traces: storage (migration 0053)", () => {
  it("costs one batch, one row per trace and one part per trace and request, never a row per span", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const a = tid(1);
    const b = tid(2);
    const spans = [S(a, { name: "GET /a", kind: "server", ms: 50 }), ...Array.from({ length: 30 }, () => S(a)), S(b, { name: "GET /b", kind: "server", ms: 20 }), S(b)];
    const out = await recordSpans(db, TOK, batch(spans, { service: "api" }), NOW);
    expect(out).toEqual({ traces: 2, spans: 33, dropped: 0 });
    expect(log.trips).toBe(1);
    expect(log.batches).toEqual([2 + 2 + 0]);
    expect(log.maxParams).toBeLessThanOrEqual(100);
    expect(sql.rows("SELECT COUNT(*) AS n FROM traces")[0]!.n).toBe(2);
    expect(sql.rows("SELECT trace_id, part, n, service FROM trace_parts ORDER BY trace_id")).toEqual([
      { trace_id: a, part: 1, n: 31, service: "api" },
      { trace_id: b, part: 1, n: 2, service: "api" },
    ]);
    const row = sql.rows(ROW, TOK, a)[0]!;
    expect(row).toMatchObject({ name: "GET /a", kind: "server", spans: 31, errors: 0, parts: 1, root_rank: 2, services: '["api"]' });
    expect(sql.rows("SELECT kept, dropped FROM trace_hours WHERE token = ? AND hour = ?", TOK, HOUR)).toEqual([{ kept: 2, dropped: 0 }]);
  });

  it("adds up parts from two services in either order to the same row", async () => {
    const one = d1();
    const two = d1();
    const id = tid(10);
    const x = checkout(id);
    // the server's part first, then the browser's
    await recordSpans(one.api, TOK, batch(x.api, { service: "api", release: "api@1.4.2", environment: "production" }), NOW);
    const early = one.rows(ROW, TOK, id)[0]!;
    expect(early).toMatchObject({ name: "POST /api/pay", kind: "server", root_rank: 1, route: "/api/pay", spans: 2, errors: 1 });
    await recordSpans(one.api, TOK, batch(x.web, { service: "web" }), new Date(NOW.getTime() + 1000));
    // the browser's part first, then the server's
    await recordSpans(two.api, TOK, batch(x.web, { service: "web" }), NOW);
    await recordSpans(two.api, TOK, batch(x.api, { service: "api", release: "api@1.4.2", environment: "production" }), new Date(NOW.getTime() + 1000));
    const a = one.rows(ROW, TOK, id)[0]!;
    const b = two.rows(ROW, TOK, id)[0]!;
    expect(a).toEqual(b);
    expect(a).toMatchObject({ started: T0, ended: T0 + 2000, ms: 2000, name: "pageload /checkout", kind: "browser", op: "pageload", root_ms: 2000, root_rank: 2, route: "/checkout", services: '["api","web"]', spans: 4, errors: 1, parts: 2, dropped: 0 });
    expect(Number(a.flags) & FLAG_SLOW).toBe(FLAG_SLOW);

    const view = (await getTrace(one.api, TOK, id))!;
    expect(view.spans.map((s) => [s.name, s.depth])).toEqual([
      ["pageload /checkout", 0],
      ["POST /api/pay", 1],
      ["POST /api/pay", 2],
      ["UPDATE orders SET paid = ? WHERE id = ?", 3],
    ]);
    expect(view.spans.map((s) => s.offset)).toEqual([0, 100, 150, 200]);
    expect(view.spans.map((s) => s.self)).toEqual([500, 200, 200, 1100]);
    expect(view.spans[2]!.under).toBe(x.fetch.spanId);
    expect(view.services).toEqual([
      { name: "api", spans: 2, errors: 1, ms: 1300, release: "api@1.4.2", environment: "production" },
      { name: "web", spans: 2, errors: 0, ms: 700 },
    ]);
    expect(view.totals).toEqual({ spans: 4, errors: 1, traces: 1, orphans: 0, dropped: 0 });
    expect(view.started).toBe(T0);
    expect(view.ms).toBe(2000);
    expect(view.summary.services).toEqual(["api", "web"]);
  });

  it("takes the root from a span with no parent, before a part's local root; of two such roots the earlier", async () => {
    const sql = d1();
    const id = tid(11);
    const local = S(id, { parentId: "c000000000000001", name: "worker job", start: T0 + 50, ms: 100 });
    const late = S(id, { name: "late root", start: T0 + 10, ms: 300 });
    const early = S(id, { name: "early root", start: T0, ms: 400 });
    await recordSpans(sql.api, TOK, batch([local]), NOW);
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ name: "worker job", root_rank: 1 });
    await recordSpans(sql.api, TOK, batch([late]), NOW);
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ name: "late root", root_rank: 2 });
    await recordSpans(sql.api, TOK, batch([early]), NOW);
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ name: "early root", root_ms: 400, root_rank: 2, started: T0, ended: T0 + 400 });
    // a later root of the same rank does not replace an earlier one
    await recordSpans(sql.api, TOK, batch([S(id, { name: "later root", start: T0 + 5, ms: 10 })]), NOW);
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ name: "early root", spans: 4, parts: 4 });
  });

  it("keeps the newest copy of a span sent twice, once", async () => {
    const sql = d1();
    const id = tid(12);
    const root = S(id, { name: "GET /x", kind: "server", ms: 100 });
    await recordSpans(sql.api, TOK, batch([root]), NOW);
    await recordSpans(sql.api, TOK, batch([{ ...root, name: "GET /x again" }]), NOW);
    const view = (await getTrace(sql.api, TOK, id))!;
    expect(view.spans.map((s) => s.name)).toEqual(["GET /x again"]);
    expect(view.summary.parts).toBe(2);
  });
});

// --------------------------------------------------------------------------------------------- limits

describe("traces: limits of a trace and of a request", () => {
  it("stores at most SPANS_MAX spans of a trace and counts the rest on its row", async () => {
    const sql = d1();
    const id = tid(20);
    const root = S(id, { name: "root", ms: 10_000 });
    const kids = (n: number) => Array.from({ length: n }, () => S(id, { parentId: root.spanId }));
    expect((await recordSpans(sql.api, TOK, batch([root, ...kids(399)]), NOW)).spans).toBe(400);
    expect((await recordSpans(sql.api, TOK, batch(kids(400)), NOW)).spans).toBe(400);
    // 175 of these 400 fit (the last RESERVE_SPANS wait for a part with a root): the first 175, the failed span among them
    const third = kids(400);
    third[399] = { ...third[399]!, status: "error", name: "failed child" };
    const out = await recordSpans(sql.api, TOK, batch(third), NOW);
    expect(out).toEqual({ traces: 1, spans: 175, dropped: 225 });
    const part = sql.rows("SELECT n, spans FROM trace_parts WHERE trace_id = ? AND part = 3", id)[0]!;
    expect(part.n).toBe(175);
    const list = JSON.parse(String(part.spans)) as { n: string; e?: number }[];
    expect(list).toHaveLength(175);
    expect(list[0]).toMatchObject({ n: "failed child", e: 1 });
    // full for it: nothing more is stored, no part is added, all is counted; a root's part takes the last of them
    expect(await recordSpans(sql.api, TOK, batch(kids(50)), NOW)).toEqual({ traces: 0, spans: 0, dropped: 50 });
    expect(await recordSpans(sql.api, TOK, batch([S(id, { name: "late root", start: T0 + 1 }), ...kids(29)]), NOW)).toEqual({ traces: 1, spans: RESERVE_SPANS, dropped: 5 });
    expect(await recordSpans(sql.api, TOK, batch([S(id, { name: "later root" })]), NOW)).toEqual({ traces: 0, spans: 0, dropped: 1 });
    const row = sql.rows(ROW, TOK, id)[0]!;
    expect(row).toMatchObject({ name: "root", spans: SPANS_MAX, errors: 1, parts: 4, dropped: 281 });
    expect(Number(row.flags) & FLAG_CUT).toBe(FLAG_CUT);
    expect(sql.rows("SELECT SUM(n) AS n, COUNT(*) AS c FROM trace_parts WHERE trace_id = ?", id)[0]).toEqual({ n: SPANS_MAX, c: 4 });
    expect((await getTrace(sql.api, TOK, id))!.spans).toHaveLength(SPANS_MAX);
  });

  it("stores at most PARTS_MAX parts of a trace", async () => {
    const sql = d1();
    const id = tid(21);
    for (let i = 0; i < PARTS_MAX + 6; i++) await recordSpans(sql.api, TOK, batch([S(id, { start: T0 + i })]), NOW);
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ spans: PARTS_MAX, parts: PARTS_MAX, dropped: 6 });
    const parts = sql.rows("SELECT part FROM trace_parts WHERE trace_id = ? ORDER BY part", id).map((r) => r.part);
    expect(parts).toEqual(Array.from({ length: PARTS_MAX }, (_, i) => i + 1));
  });

  it("cuts a part at PART_BYTES of JSON, counted in bytes, keeping failed spans and the root first", async () => {
    const sql = d1();
    const id = tid(22);
    const query = `SELECT ${"ü".repeat(150)} FROM t WHERE a = ? AND b = ?`.slice(0, 300);
    const spans: PSpan[] = Array.from({ length: 500 }, (_, i) => S(id, { parentId: "c000000000000001", name: `ünïcode span ${i} ${"é".repeat(90)}`, op: "db", start: T0 + i, attrs: { db: "postgresql", "db.query": query, "db.name": "main", rows: 12 } }));
    spans[250] = S(id, { name: "the root", start: T0 - 1, ms: 900 });
    spans[499] = { ...spans[499]!, status: "error", name: "the failure" };
    const out = await recordSpans(sql.api, TOK, batch(spans), NOW);
    expect(out.spans).toBeLessThan(500);
    expect(out.spans + out.dropped).toBe(500);
    const part = sql.rows("SELECT n, length(CAST(spans AS BLOB)) AS bytes, spans FROM trace_parts WHERE trace_id = ?", id)[0]!;
    expect(Number(part.bytes)).toBeLessThanOrEqual(PART_BYTES);
    expect(Number(part.bytes)).toBeGreaterThan(PART_BYTES * 0.9);
    const names = (JSON.parse(String(part.spans)) as { n: string }[]).map((s) => s.n);
    expect(names.slice(0, 2)).toEqual(["the failure", "the root"]);
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ name: "the root", errors: 1, dropped: out.dropped, spans: out.spans });
  });

  it("writes at most TRACES_PER_REQUEST traces of a request, those with an error or a slow root first", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const plain = Array.from({ length: 50 }, (_, i) => S(tid(100 + i), { name: `plain ${i}` }));
    const failed = Array.from({ length: 5 }, (_, i) => S(tid(200 + i), { name: `failed ${i}`, status: "error" }));
    const slow = Array.from({ length: 5 }, (_, i) => S(tid(300 + i), { name: `slow ${i}`, ms: 1500 }));
    const out = await recordSpans(db, TOK, batch([...plain, ...failed, ...slow]), NOW);
    expect(out).toEqual({ traces: TRACES_PER_REQUEST, spans: TRACES_PER_REQUEST, dropped: 10 });
    const ids = stored(sql);
    for (const s of [...failed, ...slow]) expect(ids).toContain(s.traceId);
    expect(ids.filter((t) => plain.some((p) => p.traceId === t))).toHaveLength(40);
    expect(log.batches).toEqual([2 + TRACES_PER_REQUEST]);
    expect(sql.rows("SELECT kept, dropped FROM trace_hours")).toEqual([{ kept: 50, dropped: 10 }]);
  });

  it("keeps the statements of a request bounded whatever it holds", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const spans: PSpan[] = [];
    for (let t = 0; t < 400; t++) {
      const target = tid(5000 + t);
      spans.push(S(tid(1000 + t), { kind: "client", link: { traceId: target, spanId: "d000000000000001" } }));
    }
    await recordSpans(db, TOK, batch(spans), NOW);
    expect(log.trips).toBe(1);
    expect(log.batches[0]).toBeLessThanOrEqual(TRACES_PER_REQUEST + 3);
    expect(log.maxParams).toBeLessThanOrEqual(100);
    // D1 refuses a statement over 100 KB of text; bound values are not counted in it
    await getTrace(db, TOK, tid(1000));
    await listTraces(db, TOK, { route: "/a", minMs: 1, service: "api", errorsOnly: true });
    await sweepTraces(db, NOW, 90);
    await forgetTraces(db, OTHER);
    expect(log.maxSql).toBeLessThan(20_000);
    expect(sql.rows("SELECT COUNT(*) AS n FROM trace_links")[0]!.n).toBe(TRACES_PER_REQUEST);
    expect(Number(sql.rows("SELECT flags FROM traces LIMIT 1")[0]!.flags) & FLAG_LINKED).toBe(FLAG_LINKED);
  });
});

// --------------------------------------------------------------------------------------------- the keep rule

describe("traces: the hourly keep rule", () => {
  it("keeps every ordinary trace below half the budget, then a share that shrinks by a fifth every twentieth, to 70%", () => {
    const b = 3000;
    expect([0, 1499, 1500, 1649, 1650, 1949, 1950, 2099, 2100, 2999, 3000, 5000].map((u) => keepShare(u, b))).toEqual([1, 1, 0.8, 0.8, 0.6, 0.4, 0.2, 0.2, 0, 0, 0, 0]);
    expect(keepShare(0)).toBe(1);
    expect(keepShare(TRACE_BUDGET / 2)).toBe(0.8);
    // a budget that is not a number falls back to the default
    expect(keepShare(1500, Number.NaN)).toBe(0.8);
    expect(keepShare(1, 0)).toBe(1);
  });

  it("decides by a hash of the trace id alone, spread evenly", () => {
    const ids = Array.from({ length: 20_000 }, (_, i) => tid(i + 1));
    expect(traceHash(ids[7]!)).toBe(traceHash(ids[7]!));
    const kept = ids.filter((id) => keepsNew(id, 1800, 3000, null, 0)).length / ids.length; // 60%: share 0.4
    expect(kept).toBeGreaterThan(0.38);
    expect(kept).toBeLessThan(0.42);
    // a slow root is kept until 80% of the budget is used, and then nothing but an error is
    const all = (used: number, holds: Holds, minute: number) => [ids.every((id) => keepsNew(id, used, 3000, holds, minute)), ids.some((id) => keepsNew(id, used, 3000, holds, minute))];
    expect(all(2399, "slow", 0)).toEqual([true, true]);
    expect(all(2400, "slow", 59)).toEqual([false, false]);
    expect(all(2400, null, 59)).toEqual([false, false]);
    // the rest opens by the minute, for errors: 10 a minute of 3,000 an hour
    expect(all(2409, "error", 0)).toEqual([true, true]);
    expect(all(2410, "error", 0)).toEqual([false, false]);
    expect(all(2410, "error", 1)).toEqual([true, true]);
    expect(all(2999, "error", 59)).toEqual([true, true]);
    expect(all(3000, "error", 59)).toEqual([false, false]);
  });

  it("applies the same rule in SQL as keepsNew, at every level of the budget and at the start and end of the hour", async () => {
    const budget = 200;
    for (const minute of [0, 59])
      for (const used of [0, 99, 100, 110, 125, 135, 139, 140, 155, 159, 160, 170, 195, 199, 200]) {
        const sql = d1();
        if (used) setUsed(sql, used);
        const groups = [
          ...Array.from({ length: 34 }, (_, i) => ({ id: tid(10_000 + used * 100 + i), holds: null as Holds })),
          ...Array.from({ length: 6 }, (_, i) => ({ id: tid(80_000 + used * 100 + i), holds: "slow" as Holds })),
          ...Array.from({ length: 6 }, (_, i) => ({ id: tid(90_000 + used * 100 + i), holds: "error" as Holds })),
        ];
        const spans = groups.map((g) => S(g.id, g.holds === "error" ? { status: "error" } : g.holds === "slow" ? { ms: 1500 } : {}));
        const out = await recordSpans(sql.api, TOK, batch(spans), new Date(NOW.getTime() + minute * 60_000), budget);
        const want = expectedKept(groups, used, budget, minute);
        expect(stored(sql), `used ${used} at minute ${minute}`).toEqual(want);
        expect(out.traces).toBe(want.length);
        const hour = sql.rows("SELECT kept, dropped FROM trace_hours WHERE hour = ?", HOUR)[0] ?? { kept: 0, dropped: 0 };
        expect(hour).toEqual({ kept: used + want.length, dropped: groups.length - want.length });
        expect(used + want.length).toBeLessThanOrEqual(Math.max(used, budget));
      }
  });

  it("gives the same decision for one trace id in every request and every service", async () => {
    const budget = 1000;
    const used = 560; // share 0.6; 20 more new traces stay below 600, where it would turn 0.4
    const ids = Array.from({ length: 20 }, (_, i) => tid(40_000 + i));
    const want = ids.filter((id) => keepsNew(id, used, budget, null, 0)).sort();
    expect(want.length).toBeGreaterThan(5);
    expect(want.length).toBeLessThan(20);
    // all in one request from the browser
    const one = d1();
    setUsed(one, used);
    await recordSpans(one.api, TOK, batch(ids.map((id) => S(id))), NOW, budget);
    // one request per trace from the server, other span ids
    const two = d1();
    two.db.prepare("INSERT INTO trace_hours (token, hour, kept, dropped) VALUES (?, ?, ?, 0)").run(TOK, HOUR, used);
    for (const id of ids) await recordSpans(two.api, TOK, batch([S(id, { kind: "server" })], { service: "api" }), NOW, budget);
    expect(stored(one)).toEqual(want);
    expect(stored(two)).toEqual(want);
    // a refused trace's later part from another service is refused too; a kept trace's part is added at any share
    one.db.prepare("UPDATE trace_hours SET kept = 690 WHERE token = ?").run(TOK); // share 0.2
    const refused = ids.find((id) => !want.includes(id))!;
    const kept = want.find((id) => traceHash(id) >= 200_000) ?? want[0]!;
    await recordSpans(one.api, TOK, batch([S(refused), S(kept)], { service: "worker" }), NOW, budget);
    expect(stored(one)).toEqual(want);
    expect(one.rows("SELECT parts, services FROM traces WHERE trace_id = ?", kept)[0]).toEqual({ parts: 2, services: '["worker"]' });
  });

  it("refuses every new trace once the budget is reached, still adds to kept ones, and starts again the next hour", async () => {
    const sql = d1();
    const budget = 10;
    // the last minute of the hour: all of the budget is open to traces with an error
    const last = new Date(NOW.getTime() + 59 * 60_000);
    const first = Array.from({ length: 10 }, (_, i) => tid(60_000 + i));
    await recordSpans(sql.api, TOK, batch(first.map((id) => S(id, { status: "error" }))), last, budget);
    expect(stored(sql)).toHaveLength(10);
    const failing = tid(60_100);
    expect(await recordSpans(sql.api, TOK, batch([S(failing, { status: "error" }), S(first[0]!)]), last, budget)).toMatchObject({ traces: 1, spans: 1, dropped: 1 });
    expect(stored(sql)).not.toContain(failing);
    expect(await traceUsage(sql.api, TOK, last, budget)).toEqual({ hour: HOUR, kept: 10, dropped: 1, budget: 10, share: 0 });
    const next = new Date(NOW.getTime() + 3_600_000);
    expect((await recordSpans(sql.api, TOK, batch([S(failing, { status: "error", start: next.getTime() - 1000 })]), next, budget)).traces).toBe(1);
    expect(await traceUsage(sql.api, TOK, next, budget)).toMatchObject({ kept: 1, dropped: 0, share: 1 });
  });

  it("counts only the new traces that pass ahead of a trace against the budget", async () => {
    const sql = d1();
    const budget = 100;
    const last = new Date(NOW.getTime() + 59 * 60_000);
    const old = Array.from({ length: 5 }, (_, i) => tid(70_000 + i));
    await recordSpans(sql.api, TOK, batch(old.map((id) => S(id, { status: "error" }))), last, budget);
    sql.db.prepare("UPDATE trace_hours SET kept = ? WHERE token = ?").run(budget - 3, TOK);
    // five kept traces come first in the request, then three new ones: all three fit
    const fresh = Array.from({ length: 4 }, (_, i) => tid(70_100 + i));
    await recordSpans(sql.api, TOK, batch([...old.map((id) => S(id, { status: "error" })), ...fresh.map((id) => S(id, { status: "error" }))]), last, budget);
    const ids = stored(sql);
    expect(fresh.filter((id) => ids.includes(id))).toEqual(fresh.slice(0, 3));
    expect(sql.rows("SELECT kept, dropped FROM trace_hours")).toEqual([{ kept: budget, dropped: 1 }]);
  });
});

// --------------------------------------------------------------------------------------------- linked traces

/** A browser trace whose request span links to the server trace that answered it (PROTOCOL.md section 5). */
function linkedPair(browserId: string, serverId: string, o: { requestMs?: number; serverMs?: number; skew?: number; kind?: PSpan["kind"] } = {}) {
  const server = S(serverId, { name: "GET /api/items", kind: "server", op: "http", start: T0 + 150 + (o.skew ?? 0), ms: o.serverMs ?? 1000, attrs: { method: "GET", route: "/api/items" } });
  const query = S(serverId, { parentId: server.spanId, name: "SELECT * FROM items", op: "db", start: server.start + 10, ms: 100, attrs: { db: "postgresql", "db.query": "SELECT * FROM items" } });
  const page = S(browserId, { name: "pageload /items", kind: "browser", op: "pageload", start: T0, ms: 3000, attrs: { route: "/items" } });
  const request = S(browserId, { parentId: page.spanId, name: "GET /api/items", kind: o.kind ?? "client", op: "http", start: T0 + 100, ms: o.requestMs ?? 1200, attrs: { method: "GET", route: "/api/items" }, link: { traceId: serverId, spanId: server.spanId } });
  return { server, query, page, request, browser: [page, request], api: [server, query] };
}

describe("traces: linked traces, followed both ways", () => {
  it("shows the server trace under the browser's request from either side", async () => {
    const sql = d1();
    const B = tid(500);
    const Sv = tid(501);
    const p = linkedPair(B, Sv);
    await recordSpans(sql.api, TOK, batch(p.browser, { service: "web" }), NOW);
    await recordSpans(sql.api, TOK, batch(p.api, { service: "api" }), NOW);
    expect(sql.rows("SELECT from_trace, to_trace FROM trace_links")).toEqual([{ from_trace: B, to_trace: Sv }]);
    for (const [asked, other] of [
      [Sv, B],
      [B, Sv],
    ] as const) {
      const v = (await getTrace(sql.api, TOK, asked))!;
      expect(v.traceId).toBe(asked);
      expect(v.linked).toEqual([other]);
      expect(v.totals.traces).toBe(2);
      expect(v.spans.map((s) => [s.spanId, s.depth, s.under])).toEqual([
        [p.page.spanId, 0, undefined],
        [p.request.spanId, 1, p.page.spanId],
        [p.server.spanId, 2, p.request.spanId],
        [p.query.spanId, 3, p.server.spanId],
      ]);
      expect(v.started).toBe(T0);
      expect(v.summary.traceId).toBe(asked);
    }
    expect((await listTraces(sql.api, TOK)).find((t) => t.traceId === B)!.linked).toBe(true);
    // the request's own time is what the server's span does not cover: the network
    const v = (await getTrace(sql.api, TOK, B))!;
    expect(v.spans[1]!.self).toBe(200);
    expect(of(v.findings, "slow-server")).toHaveLength(1);
  });

  it("adds at most LINKED_TRACES other traces", async () => {
    const sql = d1();
    const Sv = tid(600);
    const server = S(Sv, { name: "GET /api/hot", kind: "server", start: T0 + 100, ms: 50 });
    await recordSpans(sql.api, TOK, batch([server], { service: "api" }), NOW);
    const browsers = Array.from({ length: 5 }, (_, i) => tid(610 + i));
    for (const b of browsers) {
      const page = S(b, { name: "pageload", kind: "browser", op: "pageload", ms: 500 });
      await recordSpans(sql.api, TOK, batch([page, S(b, { parentId: page.spanId, kind: "client", op: "http", start: T0 + 50, ms: 200, link: { traceId: Sv, spanId: server.spanId } })]), NOW);
    }
    const v = (await getTrace(sql.api, TOK, Sv))!;
    expect(v.linked).toHaveLength(LINKED_TRACES);
    expect(v.totals.traces).toBe(1 + LINKED_TRACES);
    // the server span hangs under one request only; the others' requests keep their place
    expect(v.spans.filter((s) => s.spanId === server.spanId)).toHaveLength(1);
    expect((await getTrace(sql.api, TOK, browsers[4]!))!.linked).toEqual([Sv]);
  });

  it("puts a server span reported on another clock inside the request it answers, without changing its start", async () => {
    const sql = d1();
    const p = linkedPair(tid(700), tid(701), { skew: 5000, serverMs: 600 });
    await recordSpans(sql.api, TOK, batch([...p.browser, ...p.api]), NOW);
    const v = (await getTrace(sql.api, TOK, tid(700)))!;
    const req = v.spans.find((s) => s.spanId === p.request.spanId)!;
    const srv = v.spans.find((s) => s.spanId === p.server.spanId)!;
    const q = v.spans.find((s) => s.spanId === p.query.spanId)!;
    expect(srv.start).toBe(p.server.start);
    expect(srv.offset).toBeGreaterThanOrEqual(req.offset);
    expect(srv.offset + srv.ms).toBeLessThanOrEqual(req.offset + req.ms);
    expect(srv.offset).toBe(req.offset + 300);
    expect(q.offset - srv.offset).toBe(10);
    expect(v.ms).toBe(3000);
  });

  it("never follows a link to another app's trace", async () => {
    const sql = d1();
    const p = linkedPair(tid(800), tid(801));
    await recordSpans(sql.api, TOK, batch(p.browser), NOW);
    await recordSpans(sql.api, OTHER, batch(p.api), NOW);
    const mine = (await getTrace(sql.api, TOK, tid(800)))!;
    expect(mine.linked).toEqual([]);
    expect(mine.spans).toHaveLength(2);
    expect(await getTrace(sql.api, TOK, tid(801))).toBeNull();
    const theirs = (await getTrace(sql.api, OTHER, tid(801)))!;
    expect(theirs.linked).toEqual([]);
    expect(theirs.spans).toHaveLength(2);
  });

  it("cuts loops of parents and of links: the view is always a tree", async () => {
    const sql = d1();
    const X = tid(900);
    const Y = tid(901);
    const a = "e000000000000001";
    const b = "e000000000000002";
    // a and b name each other as parent; c names itself
    const spans: PSpan[] = [S(X, { spanId: a, parentId: b, name: "a" }), S(X, { spanId: b, parentId: a, name: "b" }), S(X, { spanId: "e000000000000003", parentId: "e000000000000003", name: "c" })];
    // x1 links to Y's root, y1 links back to X's root
    const x0 = S(X, { name: "x0", ms: 100 });
    const y0 = S(Y, { name: "y0", ms: 100 });
    spans.push(x0, S(X, { parentId: x0.spanId, name: "x1", kind: "client", link: { traceId: Y, spanId: y0.spanId } }));
    const ys = [y0, S(Y, { parentId: y0.spanId, name: "y1", kind: "client", link: { traceId: X, spanId: x0.spanId } })];
    await recordSpans(sql.api, TOK, batch(spans), NOW);
    await recordSpans(sql.api, TOK, batch(ys), NOW);
    const v = (await getTrace(sql.api, TOK, X))!;
    expect(v.spans.map((s) => s.name).sort()).toEqual(["a", "b", "c", "x0", "x1", "y0", "y1"]);
    const byId = new Map(v.spans.map((s) => [s.spanId, s]));
    for (const s of v.spans) {
      // walking up always ends at a root, within as many steps as there are spans
      let cur = s;
      let steps = 0;
      while (cur.under && steps <= v.spans.length) {
        cur = byId.get(cur.under)!;
        steps++;
      }
      expect(steps).toBeLessThanOrEqual(v.spans.length);
      expect(cur.depth).toBe(0);
    }
    expect(v.spans.find((s) => s.name === "c")).toMatchObject({ orphan: true, depth: 0 });
    expect(v.totals.orphans).toBe(1);
  });
});

// --------------------------------------------------------------------------------------------- measured checks

const P = tid(1_000);
/** A server root with children laid out by [start offset, ms, extra]. */
function tree(rootMs: number, kids: [number, number, Partial<PSpan>?][]): PSpan[] {
  const root = S(P, { name: "GET /api/orders", kind: "server", op: "http", start: T0, ms: rootMs, attrs: { method: "GET", route: "/api/orders" } });
  return [root, ...kids.map(([at, ms, extra]) => S(P, { parentId: root.spanId, start: T0 + at, ms, ...extra }))];
}
const DB = (q: string): Partial<PSpan> => ({ name: q, kind: "client", op: "db", attrs: { db: "postgresql", "db.query": q } });
const HTTP = (route: string): Partial<PSpan> => ({ name: `GET ${route}`, kind: "client", op: "http", attrs: { method: "GET", route } });

describe("traces: measured checks (analyse)", () => {
  it("bottleneck: the span with the most own time, at 30% of the root and 100 ms or more", () => {
    const spans = tree(1000, [
      [50, 600],
      [700, 100],
    ]);
    const f = of(analyse(spans), "bottleneck");
    expect(f).toEqual([{ type: "check", kind: "bottleneck", title: "work takes 60% of the time", detail: expect.stringContaining("600 ms of its own"), spanIds: [spans[1]!.spanId], ms: 600, share: 0.6 }]);
    // ten spans of 10% each: none is a bottleneck
    expect(of(analyse(tree(1000, Array.from({ length: 10 }, (_, i) => [i * 100, 100] as [number, number]))), "bottleneck")).toEqual([]);
    // over 30% but under 100 ms
    expect(of(analyse(tree(150, [[0, 80], [80, 70]])), "bottleneck")).toEqual([]);
    // one span alone is not a bottleneck of anything
    expect(analyse([S(P, { ms: 5000 })])).toEqual([]);
  });

  it("repeated-query: 5 or more database spans of one statement shape under one parent", () => {
    const q = "SELECT * FROM items WHERE order_id = ?";
    const spans = tree(500, Array.from({ length: 6 }, (_, i) => [10 + i * 30, 20, DB(q)] as [number, number, Partial<PSpan>]));
    const f = of(analyse(spans), "repeated-query");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ type: "check", title: "The same query runs 6 times", ms: 120, share: 0.24 });
    expect(f[0]!.detail).toContain(q);
    expect(f[0]!.spanIds).toEqual(spans.slice(1).map((s) => s.spanId));
    // four are not enough
    expect(of(analyse(spans.slice(0, 5)), "repeated-query")).toEqual([]);
    // five of different shapes
    expect(of(analyse(tree(500, Array.from({ length: 5 }, (_, i) => [i * 30, 20, DB(`SELECT * FROM t${i}`)] as [number, number, Partial<PSpan>]))), "repeated-query")).toEqual([]);
    // five of one shape under two parents
    const split = tree(500, [[0, 200], [250, 200]]);
    for (let i = 0; i < 5; i++) split.push(S(P, { parentId: split[1 + (i % 2)]!.spanId, start: T0 + i * 10, ms: 5, ...DB(q) }));
    expect(of(analyse(split), "repeated-query")).toEqual([]);
  });

  it("slow-query: a database span of 500 ms or more", () => {
    const f = of(analyse(tree(1000, [[10, 600, DB("SELECT * FROM big")]])), "slow-query");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ title: "A query took 600 ms", ms: 600, share: 0.6 });
    expect(of(analyse(tree(1000, [[10, 499, DB("SELECT * FROM big")]])), "slow-query")).toEqual([]);
    // a slow span that is not a database's
    expect(of(analyse(tree(1000, [[10, 900, { name: "render" }]])), "slow-query")).toEqual([]);
    // a Sentry-style op counts as a database span
    expect(of(analyse(tree(1000, [[10, 700, { name: "SELECT 1", op: "db.sql.query" }]])), "slow-query")).toHaveLength(1);
  });

  it("sequential-requests: 3 or more requests of 100 ms or more under one parent, none overlapping", () => {
    const spans = tree(1000, [
      [0, 150, HTTP("/a")],
      [150, 200, HTTP("/b")],
      [360, 150, HTTP("/c")],
    ]);
    const f = of(analyse(spans), "sequential-requests");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ title: "3 requests run one after another", ms: 300, share: 0.3, spanIds: spans.slice(1).map((s) => s.spanId) });
    expect(f[0]!.detail).toContain("Started together they would take 200 ms, 300 ms less");
    // overlapping
    expect(of(analyse(tree(1000, [[0, 150, HTTP("/a")], [100, 150, HTTP("/b")], [200, 150, HTTP("/c")]])), "sequential-requests")).toEqual([]);
    // one is under 100 ms
    expect(of(analyse(tree(1000, [[0, 150, HTTP("/a")], [150, 90, HTTP("/b")], [240, 150, HTTP("/c")]])), "sequential-requests")).toEqual([]);
    // two only
    expect(of(analyse(tree(1000, [[0, 150, HTTP("/a")], [150, 150, HTTP("/b")]])), "sequential-requests")).toEqual([]);
    // database spans are not requests
    expect(of(analyse(tree(1000, [[0, 150, DB("a")], [150, 150, DB("b")], [300, 150, DB("c")]])), "sequential-requests")).toEqual([]);
    // the browser's own request spans count
    const browser = tree(1000, [0, 1, 2].map((i) => [i * 200, 150, { ...HTTP(`/b${i}`), kind: "browser" as const }] as [number, number, Partial<PSpan>]));
    expect(of(analyse(browser), "sequential-requests")).toHaveLength(1);
  });

  it("failed-span: where the trace broke, the deepest failed span first, then the failed spans above it", () => {
    const root = S(P, { name: "POST /api/pay", kind: "server", ms: 900, status: "error" });
    const mid = S(P, { parentId: root.spanId, name: "charge", ms: 800, status: "error" });
    const leaf = S(P, { parentId: mid.spanId, name: "POST /v1/charges", kind: "client", ms: 700, status: "error", attrs: { error: "TimeoutError", status: 504 } });
    const fine = S(P, { parentId: root.spanId, name: "log", ms: 5 });
    const f = of(analyse([root, mid, leaf, fine]), "failed-span");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ type: "check", title: "POST /v1/charges failed", spanIds: [leaf.spanId, mid.spanId, root.spanId], ms: 700 });
    expect(f[0]!.detail).toBe("POST /v1/charges ended with an error (TimeoutError, status 504) after 700 ms. 2 spans above it failed with it, up to POST /api/pay.");
    // two places it broke: the deeper one comes first when they took as long
    const other = S(P, { parentId: root.spanId, name: "audit", ms: 700, status: "error" });
    const two = of(analyse([root, mid, leaf, other]), "failed-span");
    expect(two.map((x) => x.spanIds[0])).toEqual([leaf.spanId, other.spanId]);
    expect(of(analyse([{ ...root, status: "ok" }, { ...mid, status: "ok" }, { ...leaf, status: "ok" }]), "failed-span")).toEqual([]);
  });

  it("slow-server and slow-network: a browser request and the server span it links", () => {
    const pair = (requestMs: number, serverMs: number, kind: PSpan["kind"] = "client") => {
      const p = linkedPair(tid(1_100), tid(1_101), { requestMs, serverMs, kind });
      return analyse([...p.browser, ...p.api]);
    };
    const server = of(pair(1000, 850), "slow-server");
    expect(server).toHaveLength(1);
    expect(server[0]).toMatchObject({ title: "The server takes most of GET /api/items", ms: 850 });
    expect(server[0]!.share).toBeCloseTo(850 / 3000, 3);
    expect(of(pair(1000, 850, "browser"), "slow-server")).toHaveLength(1);
    // half and half: neither
    expect([...of(pair(1000, 500), "slow-server"), ...of(pair(1000, 500), "slow-network")]).toEqual([]);
    // fast: no finding however the time is split
    expect(of(pair(200, 190), "slow-server")).toEqual([]);
    const network = of(pair(1000, 200), "slow-network");
    expect(network).toHaveLength(1);
    expect(network[0]).toMatchObject({ title: "Most of GET /api/items is spent outside the server", ms: 800 });
    expect(of(pair(350, 50), "slow-network")).toHaveLength(1);
    expect(of(pair(340, 50), "slow-network")).toEqual([]);
    // the same pair in one trace (a propagated header): the server span is the request's child
    const root = S(P, { name: "pageload", kind: "browser", op: "pageload", ms: 2000 });
    const req = S(P, { parentId: root.spanId, ...HTTP("/x"), start: T0 + 10, ms: 1000 });
    const srv = S(P, { parentId: req.spanId, name: "GET /x", kind: "server", start: T0 + 20, ms: 950 });
    expect(of(analyse([root, req, srv]), "slow-server")).toHaveLength(1);
    // a page load is not a request: its server child gives no pair
    const page = S(P, { name: "pageload", kind: "browser", op: "pageload", ms: 1000 });
    expect([...of(analyse([page, S(P, { parentId: page.spanId, kind: "server", ms: 950 })]), "slow-server"), ...of(analyse([page, S(P, { parentId: page.spanId, kind: "server", ms: 50 })]), "slow-network")]).toEqual([]);
  });

  it("sorts findings by the time lost or saved, labels each as a check, and bounds their number", () => {
    const q = "SELECT * FROM lines WHERE id = ?";
    const spans = tree(3000, [
      [0, 150, HTTP("/a")],
      [150, 150, HTTP("/b")],
      [300, 150, HTTP("/c")],
      [500, 700, DB("SELECT * FROM report")],
      ...Array.from({ length: 6 }, (_, i) => [1300 + i * 20, 15, DB(q)] as [number, number, Partial<PSpan>]),
      [1500, 1400, { name: "render", status: "error" as const }],
    ]);
    const f = analyse(spans);
    // render is both where the trace broke and the bottleneck, 1,400 ms each: a tie keeps the failure first
    expect(f.map((x) => [x.kind, x.ms])).toEqual([
      ["failed-span", 1400],
      ["bottleneck", 1400],
      ["slow-query", 700],
      ["sequential-requests", 300],
      ["repeated-query", 90],
    ]);
    expect(f.map((x) => x.ms)).toEqual([...f.map((x) => x.ms)].sort((a, b) => b - a));
    for (const x of f) {
      expect(x.type).toBe("check");
      expect(x.share).toBeGreaterThanOrEqual(0);
      expect(x.share).toBeLessThanOrEqual(1);
    }
    // many places it broke: at most CHECKS.perKind of a kind, CHECKS.max in all
    const many = tree(1000, Array.from({ length: 50 }, (_, i) => [i, 1, { status: "error" as const }] as [number, number, Partial<PSpan>]));
    expect(of(analyse(many), "failed-span")).toHaveLength(CHECKS.perKind);
    expect(analyse(many).length).toBeLessThanOrEqual(CHECKS.max);
  });

  it("findings come with the view, on the spans of the asked trace and those linked to it", async () => {
    const sql = d1();
    const p = linkedPair(tid(1_200), tid(1_201), { requestMs: 1000, serverMs: 950 });
    const reps = Array.from({ length: 5 }, (_, i) => S(tid(1_201), { parentId: p.server.spanId, start: p.server.start + 200 + i * 15, ms: 12, ...DB("SELECT * FROM a WHERE id = ?") }));
    await recordSpans(sql.api, TOK, batch(p.browser), NOW);
    await recordSpans(sql.api, TOK, batch([...p.api, ...reps]), NOW);
    const v = (await getTrace(sql.api, TOK, tid(1_201)))!;
    expect(v.findings.map((x) => x.kind).sort()).toEqual(["bottleneck", "bottleneck", "repeated-query", "slow-server"]);
    expect(v.findings).toEqual(analyse(v.spans));
  });
});

// --------------------------------------------------------------------------------------------- size and time

describe("traces: a 1,000-span trace within time bounds", () => {
  it("stores, reads and checks a trace of SPANS_MAX spans quickly, in bounded round trips", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const id = tid(2_000);
    const root = S(id, { name: "GET /api/report", kind: "server", op: "http", start: T0, ms: 6000, attrs: { method: "GET", route: "/api/report" } });
    const kids = Array.from({ length: SPANS_MAX - 1 }, (_, i) =>
      S(id, { parentId: root.spanId, start: T0 + i * 5, ms: 4, ...(i % 3 ? DB("SELECT * FROM rows WHERE id = ?") : { name: `render ${i % 7}` }) }),
    );
    const all = [root, ...kids];
    const t1 = performance.now();
    // the root ends last, so its part comes last
    await recordSpans(db, TOK, batch(all.slice(500), { service: "api" }), NOW);
    await recordSpans(db, TOK, batch(all.slice(0, 500), { service: "api" }), NOW);
    const t2 = performance.now();
    const v = (await getTrace(db, TOK, id))!;
    const t3 = performance.now();
    expect(v.spans).toHaveLength(SPANS_MAX);
    expect(v.spans[0]!.spanId).toBe(root.spanId);
    expect(v.spans.slice(1).every((s) => s.depth === 1)).toBe(true);
    const rep = of(v.findings, "repeated-query");
    expect(rep).toHaveLength(1);
    expect(rep[0]!.title).toBe("The same query runs 666 times");
    expect(rep[0]!.spanIds).toHaveLength(CHECKS.spanIds);
    expect(log.trips).toBe(2 + 1);
    expect(t2 - t1).toBeLessThan(2000);
    expect(t3 - t2).toBeLessThan(1000);
    const t4 = performance.now();
    analyse(v.spans);
    expect(performance.now() - t4).toBeLessThan(250);
  });

  it("stays bounded on hostile shapes: a chain 4,000 deep, all failed, and 4,000 siblings", () => {
    const deep: PSpan[] = [];
    for (let i = 0; i < 4000; i++) deep.push(S(P, { parentId: i ? deep[i - 1]!.spanId : undefined, start: T0 + i, ms: 4000 - i, status: "error" }));
    let t = performance.now();
    const f = analyse(deep);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(of(f, "failed-span")).toHaveLength(1);
    expect(of(f, "failed-span")[0]!.spanIds).toHaveLength(CHECKS.spanIds);
    const wide = tree(10_000, Array.from({ length: 4000 }, (_, i) => [i, 200, i % 2 ? HTTP("/same") : DB("SELECT 1")] as [number, number, Partial<PSpan>]));
    t = performance.now();
    const g = analyse(wide);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(g.length).toBeLessThanOrEqual(CHECKS.max);
  });
});

// --------------------------------------------------------------------------------------------- hostile input

describe("traces: hostile input", () => {
  it("stores what model.ts kept of a hostile body, and nothing else", async () => {
    const sql = d1();
    const id = tid(3_000);
    const body = {
      schema: INGEST_SCHEMA,
      service: "api'); DROP TABLE traces; --",
      spans: [
        { traceId: id.toUpperCase(), spanId: "F000000000000001", name: "x".repeat(50_000), start: T0, ms: 100, attrs: { password: "hunter2", "db.statement": "SELECT * FROM users WHERE email = 'a@b.c'", nested: { a: 1 } } },
        { traceId: id, spanId: "f000000000000002", parentId: "f000000000000002", name: "self parent", start: Number.NaN, ms: -5 },
        { traceId: "0".repeat(32), spanId: "f000000000000003", name: "zero trace" },
        { traceId: id, spanId: "not-hex", name: "bad span id" },
        { traceId: id, spanId: "f000000000000004", name: "link to itself", link: { traceId: id, spanId: "f000000000000004" } },
        "not an object",
        null,
      ],
    };
    const b = readIngest(body, NOW.getTime())!;
    const out = await recordSpans(sql.api, TOK, b, NOW);
    expect(out).toEqual({ traces: 1, spans: 3, dropped: 0 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM traces")[0]!.n).toBe(1);
    const part = String(sql.rows("SELECT spans FROM trace_parts")[0]!.spans);
    expect(part).not.toContain("hunter2");
    expect(part).not.toContain("a@b.c");
    expect(part).not.toContain("nested");
    const v = (await getTrace(sql.api, TOK, id.toUpperCase()))!;
    expect(v.spans).toHaveLength(3);
    expect(v.spans.every((s) => s.name.length <= 120)).toBe(true);
    expect(v.services.map((s) => s.name)).toEqual([b.service]);
  });

  it("drops spans that did not come through the cleaners' rules, and never throws on a broken batch", async () => {
    const sql = d1();
    const bad = [null, 5, { traceId: "zz", spanId: "x" }, { traceId: tid(1), spanId: "0".repeat(16), name: "zero span" }] as unknown as PSpan[];
    expect(await recordSpans(sql.api, TOK, batch(bad), NOW)).toEqual({ traces: 0, spans: 0, dropped: 4 });
    expect(await recordSpans(sql.api, TOK, { ...batch([]), spans: "nope" as unknown as PSpan[] }, NOW)).toEqual({ traces: 0, spans: 0, dropped: 0 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM traces")[0]!.n).toBe(0);
  });

  it("reads around parts that are not what traces.ts wrote", async () => {
    const sql = d1();
    const id = tid(3_100);
    await recordSpans(sql.api, TOK, batch([S(id, { name: "real" })]), NOW);
    const add = sql.db.prepare("INSERT INTO trace_parts (token, trace_id, part, n, at, spans) VALUES (?, ?, ?, 1, 0, ?)");
    add.run(TOK, id, 2, "not json");
    add.run(TOK, id, 3, '{"i":"x"}');
    add.run(TOK, id, 4, '[5, null, {"i": 7}, {"i": "c000000000000009", "n": "kept", "s": 1, "d": 2, "k": "nonsense", "a": "x", "l": [1]}]');
    const v = (await getTrace(sql.api, TOK, id))!;
    expect(v.spans.map((s) => [s.name, s.kind]).sort()).toEqual([
      ["kept", "internal"],
      ["real", "internal"],
    ]);
  });

  it("answers null for an id that is not a trace id, or another app's trace", async () => {
    const sql = d1();
    await recordSpans(sql.api, TOK, batch([S(tid(3_200))]), NOW);
    expect(await getTrace(sql.api, TOK, "' OR 1=1 --")).toBeNull();
    expect(await getTrace(sql.api, TOK, "0".repeat(32))).toBeNull();
    expect(await getTrace(sql.api, OTHER, tid(3_200))).toBeNull();
  });

  it("analyse never throws on what is not a span", () => {
    const junk = [null, 1, "s", [], { spanId: 5 }, { spanId: "a", traceId: "t", start: Infinity }, { spanId: "b", traceId: "t", start: 0, ms: Number.NaN, attrs: "x", link: "y", name: 7, parentId: {} }] as unknown as PSpan[];
    expect(analyse(junk)).toEqual([]);
    expect(analyse("nope" as unknown as PSpan[])).toEqual([]);
    expect(analyse([])).toEqual([]);
  });
});

// --------------------------------------------------------------------------------------------- the list

describe("traces: the list", () => {
  it("lists newest first, with each filter, and at most LIST_MAX", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const mk = (n: number, o: Partial<PSpan>, service = "api") => recordSpans(db, TOK, batch([S(tid(n), { kind: "server", ...o })], { service }), NOW);
    await mk(1, { name: "GET /a", start: T0 - 5000, ms: 50, attrs: { route: "/api/items/:id" } });
    await mk(2, { name: "GET /b", start: T0 - 4000, ms: 1500, attrs: { route: "/api/report" } });
    await mk(3, { name: "GET /c", start: T0 - 3000, ms: 80, status: "error", attrs: { route: "/api/items/:id" } }, "worker");
    await mk(4, { name: "GET /d", start: T0 - 2000, ms: 300 });
    await recordSpans(db, OTHER, batch([S(tid(5), { start: T0 })]), NOW);
    const ids = (q = {}) => listTraces(db, TOK, q).then((l) => l.map((t) => t.traceId));
    log.trips = 0;
    expect(await ids()).toEqual([tid(4), tid(3), tid(2), tid(1)]);
    expect(log.trips).toBe(1);
    expect(await ids({ since: new Date(T0 - 3500) })).toEqual([tid(4), tid(3)]);
    expect(await ids({ route: "https://shop.example/api/items/123?x=1" })).toEqual([tid(3), tid(1)]);
    expect(await ids({ minMs: 100 })).toEqual([tid(4), tid(2)]);
    expect(await ids({ errorsOnly: true })).toEqual([tid(3)]);
    expect(await ids({ service: "worker" })).toEqual([tid(3)]);
    expect(await ids({ service: "api", minMs: 1000 })).toEqual([tid(2)]);
    expect(await ids({ limit: 2 })).toEqual([tid(4), tid(3)]);
    const two = (await listTraces(db, TOK))[2]!;
    expect(two).toEqual({ traceId: tid(2), started: T0 - 4000, ms: 1500, name: "GET /b", kind: "server", op: null, rootMs: 1500, route: "/api/report", services: ["api"], spans: 1, errors: 0, dropped: 0, parts: 1, slow: true, cut: false, linked: false, received: NOW.getTime() });
  });

  it("caps the limit", async () => {
    const sql = d1();
    for (let r = 0; r < 3; r++) await recordSpans(sql.api, TOK, batch(Array.from({ length: 50 }, (_, i) => S(tid(10_000 + r * 50 + i), { start: T0 - i }))), NOW);
    expect(await listTraces(sql.api, TOK, { limit: 10_000 })).toHaveLength(LIST_MAX);
    expect(await listTraces(sql.api, TOK)).toHaveLength(LIST_DEFAULT);
    expect(await listTraces(sql.api, TOK, { limit: -3 })).toHaveLength(1);
  });
});

// --------------------------------------------------------------------------------------------- retention

describe("traces: retention", () => {
  it("sweeps traces older than the kept days with their parts, links and hours, in bounded calls", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const old = new Date(NOW.getTime() - 100 * DAY);
    const p = linkedPair(tid(4_000), tid(4_001));
    const shift = (s: PSpan): PSpan => ({ ...s, start: s.start - 100 * DAY });
    await recordSpans(db, TOK, batch(p.browser.map(shift)), old);
    await recordSpans(db, TOK, batch(p.api.map(shift)), old);
    await recordSpans(db, TOK, batch([S(tid(4_002))]), NOW);
    await recordSpans(db, OTHER, batch([S(tid(4_003), { start: old.getTime() })]), old);
    log.trips = 0;
    expect(await sweepTraces(db, NOW, 90, 2)).toEqual({ traces: 2, more: true });
    expect(log.trips).toBe(1);
    expect(await sweepTraces(db, NOW, 90, 2)).toEqual({ traces: 1, more: false });
    expect(await sweepTraces(db, NOW, 90)).toEqual({ traces: 0, more: false });
    expect(stored(sql)).toEqual([tid(4_002)]);
    expect(stored(sql, OTHER)).toEqual([]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM trace_parts")[0]!.n).toBe(1);
    expect(sql.rows("SELECT COUNT(*) AS n FROM trace_links")[0]!.n).toBe(0);
    expect(sql.rows("SELECT token, hour FROM trace_hours")).toEqual([{ token: TOK, hour: HOUR }]);
    // nothing to do with no kept days
    expect(await sweepTraces(db, NOW, 0)).toEqual({ traces: 0, more: false });
  });

  it("keeps a trace received late until the hour it was received in is old too", async () => {
    const sql = d1();
    const received = new Date(NOW.getTime() - 89 * DAY);
    // its spans started 7 days before it was received (the most model.ts lets through)
    await recordSpans(sql.api, TOK, batch([S(tid(4_100), { start: received.getTime() - 7 * DAY })]), received);
    expect((await sweepTraces(sql.api, NOW, 90)).traces).toBe(0);
    expect((await sweepTraces(sql.api, new Date(NOW.getTime() + 2 * DAY), 90)).traces).toBe(1);
  });

  it("forgets everything of one app and nothing of another", async () => {
    const sql = d1();
    const p = linkedPair(tid(4_200), tid(4_201));
    await recordSpans(sql.api, TOK, batch([...p.browser, ...p.api]), NOW);
    await recordSpans(sql.api, OTHER, batch([...p.browser, ...p.api]), NOW);
    await forgetTraces(sql.api, TOK);
    for (const t of ["traces", "trace_parts", "trace_links", "trace_hours"]) {
      expect(sql.rows(`SELECT COUNT(*) AS n FROM ${t} WHERE token = ?`, TOK)[0]!.n).toBe(0);
      expect(Number(sql.rows(`SELECT COUNT(*) AS n FROM ${t} WHERE token = ?`, OTHER)[0]!.n)).toBeGreaterThan(0);
    }
    expect((await getTrace(sql.api, OTHER, tid(4_200)))!.linked).toEqual([tid(4_201)]);
  });
});

// --------------------------------------------------------------------------------------------- review: defects found and fixed

describe("traces: review fixes", () => {
  it("keys spans by trace and id: two linked traces that reuse span ids keep every span and the right tree", async () => {
    const sql = d1();
    const B = tid(5_000);
    const Sv = tid(5_001);
    // two SDKs that count their span ids from 1
    const page = S(B, { spanId: "0000000000000001", name: "pageload /items", kind: "browser", op: "pageload", start: T0, ms: 3000 });
    const req = S(B, { spanId: "0000000000000002", parentId: page.spanId, ...HTTP("/api/items"), start: T0 + 100, ms: 1000, link: { traceId: Sv, spanId: "0000000000000001" } });
    const other = S(B, { spanId: "0000000000000004", name: "render", start: T0 + 1200, ms: 20 });
    const srv = S(Sv, { spanId: "0000000000000001", name: "GET /api/items", kind: "server", start: T0 + 120, ms: 900 });
    const q = S(Sv, { spanId: "0000000000000002", parentId: srv.spanId, ...DB("SELECT * FROM items"), start: T0 + 150, ms: 50 });
    // its parent id is a span of the browser's trace only: it is an orphan of its own trace, not the browser span's child
    const stray = S(Sv, { spanId: "0000000000000003", parentId: other.spanId, name: "stray", start: T0 + 130, ms: 5 });
    await recordSpans(sql.api, TOK, batch([page, req, other], { service: "web" }), NOW);
    await recordSpans(sql.api, TOK, batch([srv, q, stray], { service: "api" }), NOW);
    for (const [asked, linked] of [
      [B, Sv],
      [Sv, B],
    ] as const) {
      const v = (await getTrace(sql.api, TOK, asked))!;
      expect(v.linked).toEqual([linked]);
      expect(v.spans.map((s) => [s.traceId, s.spanId, s.depth, s.under, s.underTrace, s.orphan])).toEqual([
        [B, page.spanId, 0, undefined, undefined, undefined],
        [B, req.spanId, 1, page.spanId, undefined, undefined],
        [Sv, srv.spanId, 2, req.spanId, B, undefined],
        [Sv, q.spanId, 3, srv.spanId, undefined, undefined],
        [Sv, stray.spanId, 0, undefined, undefined, true],
        [B, other.spanId, 0, undefined, undefined, undefined],
      ]);
      expect(v.totals).toEqual({ spans: 6, errors: 0, traces: 2, orphans: 1, dropped: 0 });
      expect(of(v.findings, "slow-server")).toHaveLength(1);
    }
    expect(of(analyse([page, req, srv, q]), "slow-server")).toHaveLength(1);
  });

  it("counts the spans of a kept trace past TRACES_PER_REQUEST on its row, and only refused new traces in the hour", async () => {
    const sql = d1();
    const { db, log } = counting(sql.api);
    const old = tid(5_100);
    await recordSpans(db, TOK, batch([S(old, { name: "root" })]), NOW);
    const fresh = Array.from({ length: TRACES_PER_REQUEST }, (_, i) => S(tid(5_200 + i), { status: "error" }));
    const newcomer = tid(5_300);
    log.batches.length = 0;
    // the failed traces come first; the kept trace and a new one are past the request's limit
    const out = await recordSpans(db, TOK, batch([S(old), ...fresh, S(old), S(newcomer), S(old)]), NOW);
    expect(out).toEqual({ traces: TRACES_PER_REQUEST, spans: TRACES_PER_REQUEST, dropped: 4 });
    expect(log.batches).toEqual([2 + TRACES_PER_REQUEST]);
    const row = sql.rows("SELECT spans, parts, dropped, flags, seen FROM traces WHERE trace_id = ?", old)[0]!;
    expect(row).toMatchObject({ spans: 1, parts: 1, dropped: 3, seen: 2 });
    expect(Number(row.flags) & FLAG_CUT).toBe(FLAG_CUT);
    expect(sql.rows("SELECT COUNT(*) AS n FROM trace_parts WHERE trace_id = ?", old)[0]!.n).toBe(1);
    expect(stored(sql)).not.toContain(newcomer);
    // one kept before, fifty now; the new trace past the limit is the only new one not kept
    expect(sql.rows("SELECT kept, dropped FROM trace_hours")).toEqual([{ kept: 1 + TRACES_PER_REQUEST, dropped: 1 }]);
    // with the budget used up a trace past the limit still counts on its row and is never created
    const full = await recordSpans(db, TOK, batch([...fresh, S(old), S(tid(5_301))]), NOW, 1);
    expect(full).toEqual({ traces: TRACES_PER_REQUEST, spans: TRACES_PER_REQUEST, dropped: 2 });
    expect(sql.rows("SELECT dropped FROM traces WHERE trace_id = ?", old)[0]!.dropped).toBe(4);
    expect(stored(sql)).not.toContain(tid(5_301));
  });

  it("counts a part cut at SPANS_MAX whole toward the row's time and root, and its errors exactly", async () => {
    const sql = d1();
    const id = tid(5_400);
    const local = S(id, { parentId: "c000000000000001", name: "local root", ms: 100 });
    await recordSpans(sql.api, TOK, batch([local, ...Array.from({ length: SPANS_MAX - 3 }, () => S(id, { parentId: local.spanId }))]), NOW);
    const root = S(id, { name: "real root", start: T0 - 50_000, ms: 200_000 });
    const failing = Array.from({ length: 5 }, () => S(id, { parentId: root.spanId, status: "error" as const }));
    expect(await recordSpans(sql.api, TOK, batch([...failing, root]), NOW)).toEqual({ traces: 1, spans: 2, dropped: 4 });
    expect(sql.rows(ROW, TOK, id)[0]).toMatchObject({ name: "real root", root_rank: 2, started: T0 - 50_000, ended: T0 + 150_000, spans: SPANS_MAX, errors: 2, dropped: 4 });
  });

  it("takes the list's window as Dates or as epoch ms, like the other stores", async () => {
    const sql = d1();
    for (const [n, at] of [
      [1, T0 - 5000],
      [2, T0 - 3000],
      [3, T0 - 1000],
    ] as const) await recordSpans(sql.api, TOK, batch([S(tid(5_600 + n), { kind: "server", start: at })]), NOW);
    const ids = (q: Parameters<typeof listTraces>[2]) => listTraces(sql.api, TOK, q).then((l) => l.map((t) => t.traceId));
    expect(await ids({ since: T0 - 3500 })).toEqual([tid(5_603), tid(5_602)]);
    expect(await ids({ since: T0 - 3500, before: T0 - 2000 })).toEqual([tid(5_602)]);
    expect(await ids({ since: new Date(T0 - 3500), before: new Date(T0 - 2000) })).toEqual([tid(5_602)]);
    expect(await ids({ since: Number.NaN, before: new Date(Number.NaN) })).toHaveLength(3);
  });

  it("records every link of a batch, so each linked trace finds the trace that links to it", async () => {
    const sql = d1();
    const B = tid(5_700);
    const page = S(B, { name: "pageload", kind: "browser", op: "pageload", ms: 60_000 });
    const targets = Array.from({ length: 300 }, (_, i) => tid(6_000 + i));
    const reqs = targets.map((t, i) => S(B, { parentId: page.spanId, ...HTTP(`/api/${i}`), start: T0 + i, ms: 5, link: { traceId: t, spanId: "d000000000000001" } }));
    await recordSpans(sql.api, TOK, batch([page, ...reqs]), NOW);
    expect(sql.rows("SELECT COUNT(*) AS n FROM trace_links WHERE from_trace = ?", B)[0]!.n).toBe(300);
    const last = targets[299]!;
    await recordSpans(sql.api, TOK, batch([S(last, { spanId: "d000000000000001", name: "GET /api/299", kind: "server" })]), NOW);
    expect((await getTrace(sql.api, TOK, last))!.linked).toEqual([B]);
  });

  it("never deletes more than SWEEP_MAX traces in one sweep, whatever max it is given", async () => {
    const sql = d1();
    const limits: unknown[] = [];
    const spy: D1Like = {
      prepare: (q) => {
        const st = sql.api.prepare(q);
        return { ...st, bind: (...v: unknown[]) => (v.length === 3 && limits.push(v[2]), st.bind(...v)) };
      },
      batch: (s) => sql.api.batch(s),
    };
    await sweepTraces(spy, NOW, 90, 1e9);
    expect(limits).toEqual([SWEEP_MAX, SWEEP_MAX, SWEEP_MAX, SWEEP_MAX]);
  });
});
