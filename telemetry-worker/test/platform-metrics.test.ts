// Application metrics (src/platform/metrics.ts, migration 0055) against the real SQL in node:sqlite: folding per
// series and hour, the series cap at its edges and under calls at the same time, sums that add up, gauges that keep
// the last value by time, percentile accuracy, the reads, retention, and that the work per call stays bounded.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import {
  BUCKETS_PER_DOUBLING,
  forgetMetrics,
  listMetrics,
  METRIC_BUCKET_QUOTA,
  METRIC_DAYS_MAX,
  METRIC_HOURS_MAX,
  METRIC_SERIES_CAP,
  metricBucketMid,
  metricBucketOf,
  metricUsage,
  queryMetric,
  recordMetrics,
  sweepMetrics,
  tagsText,
} from "../src/platform/metrics.js";
import { addRecords, emptyBatch, LIMITS } from "../src/platform/model.js";
import type { PBatch, PMetric } from "../src/platform/model.js";
import { d1 } from "./d1.js";

const TOK = "gc_metricsAAAAAAAAAAAAAAAA";
const OTHER = "gc_metricsBBBBBBBBBBBBBBBB";
const NOW = new Date("2026-12-05T12:30:00.000Z");
const T = NOW.getTime();
const H = 3_600_000;
const D = 86_400_000;
const HOUR = Math.floor(T / H) * H; // 12:00

/** A batch as the ingest route gives it: raw points through model.ts. */
function batchOf(metrics: unknown[], now = T): PBatch {
  return addRecords(emptyBatch("node", { service: "api" }), { metrics }, now);
}
/** A batch built by hand (past LIMITS.metrics, or holding what model.ts would never make). */
const rawBatch = (metrics: unknown[]): PBatch => ({ ...emptyBatch("node"), metrics: metrics as PMetric[] });
const pt = (name: string, value: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name, type: "counter", value, ts: T, ...extra });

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

/** A seeded generator (mulberry32): the same values on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** The exact nearest-rank percentile: the value of rank ceil(p/100 × n). */
const nearestRank = (sorted: number[], p: number): number => sorted[Math.max(1, Math.ceil((p * sorted.length) / 100)) - 1]!;
const rel = (est: number, exact: number): number => (exact === 0 ? Math.abs(est) : Math.abs(est / exact - 1));
const plan = (sql: ReturnType<typeof d1>, q: string, ...p: unknown[]): string =>
  sql
    .rows(`EXPLAIN QUERY PLAN ${q}`, ...p)
    .map((r) => String(r.detail))
    .join(" | ");

// --------------------------------------------------------------------------------------------- scale

describe("metrics: the buckets' scale (metricBucketOf, metricBucketMid)", () => {
  it("bucket order is value order, over the whole range of doubles", () => {
    const values = [-Number.MAX_VALUE, -1e300, -12345.678, -1, -0.5, -1e-300, -5e-324, 0, 5e-324, 1e-300, 0.001, 0.5, 1, 1.0001, 2, 100, 1e6, 1e300, Number.MAX_VALUE];
    const buckets = values.map(metricBucketOf);
    for (let i = 1; i < buckets.length; i++) expect(buckets[i]!).toBeGreaterThan(buckets[i - 1]!);
    expect(metricBucketOf(0)).toBe(0);
    expect(metricBucketOf(-0)).toBe(0);
    expect(metricBucketOf(NaN)).toBe(0);
    expect(metricBucketOf(-7)).toBe(-metricBucketOf(7));
    expect(Number.isSafeInteger(metricBucketOf(Number.MAX_VALUE))).toBe(true);
    expect(Number.isFinite(metricBucketMid(metricBucketOf(Number.MAX_VALUE)))).toBe(true);
  });

  it("a bucket's middle is within 2^(1/16) of every value in it, so under 4.5%", () => {
    const r = rng(1);
    expect(BUCKETS_PER_DOUBLING).toBe(8);
    for (let i = 0; i < 20_000; i++) {
      const v = (r() < 0.5 ? -1 : 1) * 10 ** (r() * 40 - 20);
      expect(rel(metricBucketMid(metricBucketOf(v)), v)).toBeLessThan(2 ** (1 / 16) - 1 + 1e-12);
    }
    // values on an edge, where rounding may pick either side
    for (let k = -40; k <= 40; k++) {
      const v = 2 ** (k / 8);
      expect(rel(metricBucketMid(metricBucketOf(v)), v)).toBeLessThan(0.045);
    }
  });
});

// --------------------------------------------------------------------------------------------- write

describe("metrics: folding at ingest (recordMetrics; PROTOCOL.md 2.4)", () => {
  it("folds the points of a series in an hour into one row: count, sum, min, max and last", async () => {
    const sql = d1();
    const w = await recordMetrics(
      sql.api,
      TOK,
      batchOf([
        pt("http.requests", 3, { tags: { route: "/a", method: "GET" }, unit: "1" }),
        pt("http.requests", -2, { tags: { method: "GET", route: "/a" }, ts: T - 60_000 }),
        pt("http.requests", 10, { tags: { route: "/a", method: "GET" }, ts: T - 120_000 }),
        pt("http.requests", 1, { tags: { route: "/b", method: "GET" } }),
        pt("http.requests", 4, { tags: { route: "/a", method: "GET" }, ts: HOUR - 1 }), // 11:59:59.999
        pt("jobs", 1),
      ]),
      NOW,
    );
    expect(w).toEqual({ kept: 6, dropped: 0 });
    expect(sql.rows("SELECT name, hour, tags, type, unit, count, sum, min, max, last, last_ts FROM metric_points ORDER BY name, hour, tags")).toEqual([
      { name: "http.requests", hour: HOUR / H - 1, tags: '{"method":"GET","route":"/a"}', type: "counter", unit: "", count: 1, sum: 4, min: 4, max: 4, last: 4, last_ts: HOUR - 1 },
      { name: "http.requests", hour: HOUR / H, tags: '{"method":"GET","route":"/a"}', type: "counter", unit: "1", count: 3, sum: 11, min: -2, max: 10, last: 3, last_ts: T },
      { name: "http.requests", hour: HOUR / H, tags: '{"method":"GET","route":"/b"}', type: "counter", unit: "", count: 1, sum: 1, min: 1, max: 1, last: 1, last_ts: T },
      { name: "jobs", hour: HOUR / H, tags: "{}", type: "counter", unit: "", count: 1, sum: 1, min: 1, max: 1, last: 1, last_ts: T },
    ]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM metric_buckets")).toEqual([{ n: 0 }]);
    expect(tagsText({ b: "2", a: "1" })).toBe('{"a":"1","b":"2"}');
    expect(tagsText(undefined)).toBe("{}");
  });

  it("a gauge keeps the value of its latest point by time, not the one that arrived last", async () => {
    const sql = d1();
    const g = (value: number, ts: number) => pt("queue.depth", value, { type: "gauge", ts });
    // in one call, out of order
    await recordMetrics(sql.api, TOK, batchOf([g(5, T - 10_000), g(9, T - 1000), g(7, T - 5000)]), NOW);
    expect(sql.rows("SELECT last, last_ts, min, max, count FROM metric_points")).toEqual([{ last: 9, last_ts: T - 1000, min: 5, max: 9, count: 3 }]);
    // a later call with an earlier point does not replace it; a later point does
    await recordMetrics(sql.api, TOK, batchOf([g(1, T - 2000)]), NOW);
    expect(sql.rows("SELECT last, last_ts FROM metric_points")).toEqual([{ last: 9, last_ts: T - 1000 }]);
    await recordMetrics(sql.api, TOK, batchOf([g(2, T - 500)]), NOW);
    expect(sql.rows("SELECT last, last_ts FROM metric_points")).toEqual([{ last: 2, last_ts: T - 500 }]);
    // the same time: the later to arrive wins, in a call and across calls
    await recordMetrics(sql.api, TOK, batchOf([g(3, T - 500), g(4, T - 500)]), NOW);
    expect(sql.rows("SELECT last FROM metric_points")).toEqual([{ last: 4 }]);
    // calls at the same time in any order: the latest point wins
    const db = serial(sql.api);
    await Promise.all([30, 10, 50, 20, 40].map((s) => recordMetrics(db, TOK, batchOf([g(s, T - 400 + s)]), NOW)));
    expect(sql.rows("SELECT last, last_ts FROM metric_points")).toEqual([{ last: 50, last_ts: T - 350 }]);
    const [p] = await queryMetric(sql.api, TOK, { name: "queue.depth", now: NOW });
    expect(p).toMatchObject({ last: 50, min: 1, max: 50 });
  });

  it("a gauge's last value goes by time within a millisecond too (SDKs send fractions)", async () => {
    const sql = d1();
    const g = (value: number, ts: number) => pt("cpu", value, { type: "gauge", ts });
    // the point 0.7 ms in arrives first, the one 0.3 ms in second: across calls and in one call
    await recordMetrics(sql.api, TOK, batchOf([g(7, T - 1000 + 0.7)]), NOW);
    await recordMetrics(sql.api, TOK, batchOf([g(3, T - 1000 + 0.3)]), NOW);
    expect(sql.rows("SELECT last, last_ts FROM metric_points")).toEqual([{ last: 7, last_ts: T - 1000 + 0.7 }]);
    await recordMetrics(sql.api, TOK, batchOf([g(9, T - 500 + 0.9), g(4, T - 500 + 0.4)]), NOW);
    expect(sql.rows("SELECT last FROM metric_points")).toEqual([{ last: 9 }]);
    expect((await listMetrics(sql.api, TOK, { since: 0 }))[0]).toMatchObject({ last: 9, lastTs: T - 500 + 0.9 });
    expect((await queryMetric(sql.api, TOK, { name: "cpu", now: NOW }))[0]).toMatchObject({ last: 9 });
  });

  it("500 distinct points are one db.batch within 100 bound values per statement and under 200 statements", async () => {
    const sql = d1();
    const { db, s } = spy(sql.api);
    const points = Array.from({ length: LIMITS.metrics }, (_, i) => pt(`m${i}`, i, { type: "distribution", tags: { k: `v${i}` }, unit: "ms", ts: T - (i % 48) * H }));
    const w = await recordMetrics(db, TOK, batchOf(points), NOW);
    expect(w).toEqual({ kept: 500, dropped: 0 });
    expect(s.batches).toBe(1);
    expect(s.direct).toBe(0);
    // 11 series lists, 1 usage counter, 36 point upserts, 11 bucket quota updates and 11 bucket upserts
    expect(s.sizes[0]).toBe(70);
    expect(s.sizes[0]).toBeLessThanOrEqual(200);
    expect(s.maxParams).toBeLessThanOrEqual(100);
    expect(sql.rows("SELECT COUNT(*) AS n FROM metric_points")).toEqual([{ n: 500 }]);
    expect(sql.rows("SELECT COUNT(*) AS n, SUM(count) AS c FROM metric_buckets")).toEqual([{ n: 500, c: 500 }]);
    // points that share series and hours are folded first: 500 points of 2 series in 1 hour are 1 + 1 + 1 + 2 statements
    const one = spy(sql.api);
    await recordMetrics(one.db, OTHER, batchOf(Array.from({ length: 500 }, (_, i) => pt("lat", (i % 50) + 1, { type: "distribution", tags: { r: i % 2 ? "a" : "b" } }))), NOW);
    expect(one.s.sizes).toEqual([5]);
    expect(sql.rows("SELECT tags, count FROM metric_points WHERE token = ? ORDER BY tags", OTHER)).toEqual([
      { tags: '{"r":"a"}', count: 250 },
      { tags: '{"r":"b"}', count: 250 },
    ]);
  });

  it("points past LIMITS.metrics in one call and points that are not valid are dropped and counted", async () => {
    const sql = d1();
    expect(await recordMetrics(sql.api, TOK, rawBatch(Array.from({ length: LIMITS.metrics + 20 }, (_, i) => pt("c", i))), NOW)).toEqual({ kept: 500, dropped: 20 });
    expect(sql.rows("SELECT count, sum FROM metric_points")).toEqual([{ count: 500, sum: (499 * 500) / 2 }]);
    const { db, s } = spy(sql.api);
    const hostile = [
      null,
      "point",
      [],
      pt("", 1),
      pt("9starts.with.digit", 1),
      pt("has space", 1),
      pt("x".repeat(101), 1),
      pt("ok", NaN),
      pt("ok", Infinity),
      pt("ok", "5" as unknown as number),
      pt("ok", 1, { type: "histogram" }),
      pt("ok", 1, { ts: NaN }),
      pt("ok", 1, { ts: T + 2 * D }),
      pt("ok", 1, { ts: T - 30 * D }),
      pt("ok", 1, { tags: "env=prod" }),
      pt("ok", 1, { tags: ["a"] }),
      pt("ok", 1, { tags: { "bad key": "x" } }),
      pt("ok", 1, { tags: { k: 5 } }),
      pt("ok", 1, { tags: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, "v"])) }),
    ];
    expect(await recordMetrics(db, TOK, rawBatch(hostile), NOW)).toEqual({ kept: 0, dropped: hostile.length });
    expect(await recordMetrics(db, TOK, rawBatch([]), NOW)).toEqual({ kept: 0, dropped: 0 });
    expect(await recordMetrics(db, TOK, null as unknown as PBatch, NOW)).toEqual({ kept: 0, dropped: 0 });
    expect(await recordMetrics(db, "", batchOf([pt("a", 1)]), NOW)).toEqual({ kept: 0, dropped: 1 });
    expect(await recordMetrics(db, TOK, batchOf([pt("a", 1)]), new Date(NaN))).toEqual({ kept: 0, dropped: 1 });
    expect(s).toMatchObject({ batches: 0, direct: 0 });
    // a unit that is not one is left out; the point is kept
    expect(await recordMetrics(sql.api, TOK, rawBatch([pt("u", 1, { unit: "m s'" })]), NOW)).toEqual({ kept: 1, dropped: 0 });
    expect(sql.rows("SELECT unit FROM metric_points WHERE name = 'u'")).toEqual([{ unit: "" }]);
  });

  it("text that looks like SQL is stored as it came; sums stay finite", async () => {
    const sql = d1();
    const evil = "'); DROP TABLE metric_points; --";
    await recordMetrics(sql.api, TOK, batchOf([pt("a", 1, { tags: { q: evil, "x.y-z": '"quoted"' } })]), NOW);
    expect(sql.rows("SELECT tags FROM metric_points")).toEqual([{ tags: JSON.stringify({ q: evil, "x.y-z": '"quoted"' }) }]);
    expect((await queryMetric(sql.api, TOK, { name: "a", now: NOW, tags: { q: evil, "x.y-z": '"quoted"' } }))[0]).toMatchObject({ count: 1 });
    // the largest doubles add up to the largest finite double, in a call and across calls
    const big = Array.from({ length: 4 }, () => pt("big", Number.MAX_VALUE));
    await recordMetrics(sql.api, TOK, batchOf(big), NOW);
    await recordMetrics(sql.api, TOK, batchOf(big), NOW);
    expect(sql.rows("SELECT sum, max FROM metric_points WHERE name = 'big'")).toEqual([{ sum: Number.MAX_VALUE, max: Number.MAX_VALUE }]);
    await recordMetrics(sql.api, TOK, batchOf([pt("big", -Number.MAX_VALUE), pt("big", -Number.MAX_VALUE)]), NOW);
    const [p] = await queryMetric(sql.api, TOK, { name: "big", now: NOW });
    expect(Number.isFinite(p!.sum) && Number.isFinite(p!.avg)).toBe(true);
  });

  it("a series' hour keeps the type of its first point and the first unit given", async () => {
    const sql = d1();
    await recordMetrics(sql.api, TOK, batchOf([pt("mixed", 2, { type: "gauge" }), pt("mixed", 8, { type: "distribution", unit: "ms" }), pt("mixed", 4, { type: "counter", unit: "s" })]), NOW);
    expect(sql.rows("SELECT type, unit, count, sum, last FROM metric_points")).toEqual([{ type: "gauge", unit: "ms", count: 3, sum: 14, last: 4 }]);
    expect(sql.rows("SELECT SUM(count) AS n FROM metric_buckets")).toEqual([{ n: 1 }]);
  });
});

// --------------------------------------------------------------------------------------------- cap

describe("metrics: the daily series cap", () => {
  it("keeps up to the cap exactly; a new series past it is dropped and counted; known series go on", async () => {
    const sql = d1();
    expect(await recordMetrics(sql.api, TOK, batchOf([pt("a", 1), pt("b", 1), pt("c", 1), pt("a", 1)]), NOW, 3)).toEqual({ kept: 4, dropped: 0 });
    expect(await recordMetrics(sql.api, TOK, batchOf([pt("d", 1), pt("d", 1), pt("a", 5)]), NOW, 3)).toEqual({ kept: 1, dropped: 2 });
    expect(await metricUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", series: 3, kept: 5, dropped: 2 });
    // a series is its name and tags: the same name with other tags is another series
    expect(await recordMetrics(sql.api, TOK, batchOf([pt("a", 1, { tags: { env: "dev" } })]), NOW, 3)).toEqual({ kept: 0, dropped: 1 });
    expect(sql.rows("SELECT name, SUM(count) AS n FROM metric_points GROUP BY name ORDER BY name")).toEqual([
      { name: "a", n: 3 },
      { name: "b", n: 1 },
      { name: "c", n: 1 },
    ]);
    // another app has its own cap, and the next UTC day starts a new list (a cap of 5 holds 4 places: one is a newcomer's)
    expect(await recordMetrics(sql.api, OTHER, batchOf([pt("x", 1), pt("y", 1), pt("z", 1)]), NOW, 3)).toEqual({ kept: 3, dropped: 0 });
    const next = new Date(Date.UTC(2026, 11, 6, 0, 0, 5));
    expect(await recordMetrics(sql.api, TOK, batchOf([pt("d", 1, { ts: next.getTime() }), pt("e", 1, { ts: next.getTime() })], next.getTime()), next, 5)).toEqual({ kept: 2, dropped: 0 });
    expect(await metricUsage(sql.api, TOK, next)).toEqual({ day: "2026-12-06", series: 2, kept: 2, dropped: 0 });
  });

  /** One point of each name, arrived at `at`. */
  const send = (sql: ReturnType<typeof d1>, at: number, names: string[]) => recordMetrics(sql.api, TOK, batchOf(names.map((n) => pt(n, 1, { ts: at })), at), new Date(at));
  const many = (tag: string, n = 500): string[] => Array.from({ length: n }, (_, i) => `${tag}.${i}`);

  it("a series the app already had is kept whatever arrives first on the next days, and the list stays within the cap", async () => {
    const sql = d1();
    const midnight = Date.UTC(2026, 11, 5);
    await send(sql, midnight + 12 * H, ["orders", "checkout.ms", "refunds"]);
    for (let d = 1; d <= 20; d++) {
      const at = midnight + d * D;
      // the first second of the day: 500 names made up for it, and those of the day before once more
      await send(sql, at + 500, many(`junk${d}`));
      await send(sql, at + 600, many(`junk${d - 1}`));
      // `refunds` comes every seventh day only
      const names = d % 7 ? ["orders", "checkout.ms"] : ["orders", "checkout.ms", "refunds"];
      expect(await send(sql, at + 10 * H, names), `day ${d}`).toEqual({ kept: names.length, dropped: 0 });
      expect(Number(sql.rows("SELECT COUNT(*) AS n FROM metric_series WHERE day = ?", new Date(at).toISOString().slice(0, 10))[0]!.n)).toBeLessThanOrEqual(METRIC_SERIES_CAP);
    }
  });

  it("a tag with a value per customer leaves the app's other series alone, and room each day for a new one", async () => {
    const sql = d1();
    const noon = Date.UTC(2026, 11, 5, 12);
    await send(sql, noon, ["orders"]);
    for (let d = 0; d < 3; d++) await send(sql, noon + d * D + H, many(`login${d}`));
    expect(await send(sql, noon + 2 * D + 2 * H, ["orders"])).toEqual({ kept: 1, dropped: 0 });
    // the places are taken, by names that no longer come; a metric added now has the day's room for newcomers
    expect(await send(sql, noon + 3 * D, ["signups"])).toEqual({ kept: 1, dropped: 0 });
    expect(sql.rows("SELECT held FROM metric_series WHERE name = 'signups'")).toEqual([{ held: 0 }]);
    // seven days after the last of them their places are free again, and the new one has its own
    expect(await send(sql, noon + 10 * D, ["signups"])).toEqual({ kept: 1, dropped: 0 });
    expect(sql.rows("SELECT held FROM metric_series WHERE name = 'signups' ORDER BY day")).toEqual([{ held: 0 }, { held: 1 }]);
  });

  it("in one call, new series join in the order of their first point until the cap", async () => {
    const sql = d1();
    await recordMetrics(sql.api, TOK, batchOf([pt("s1", 1)]), NOW, 4);
    const w = await recordMetrics(sql.api, TOK, batchOf([pt("n1", 1), pt("n2", 1), pt("s1", 1), pt("n3", 1), pt("n4", 1), pt("n1", 1), pt("n5", 1)]), NOW, 4);
    expect(w).toEqual({ kept: 5, dropped: 2 });
    expect(sql.rows("SELECT name, points FROM metric_series ORDER BY name")).toEqual([
      { name: "n1", points: 2 },
      { name: "n2", points: 1 },
      { name: "n3", points: 1 },
      { name: "s1", points: 2 },
    ]);
    // a cap of 0 keeps nothing; a cap that is not a number is the default
    expect(await recordMetrics(sql.api, OTHER, batchOf([pt("a", 1)]), NOW, 0)).toEqual({ kept: 0, dropped: 1 });
    expect(await recordMetrics(sql.api, OTHER, batchOf([pt("a", 1)]), NOW, NaN)).toEqual({ kept: 1, dropped: 0 });
    expect(METRIC_SERIES_CAP).toBe(500);
  });

  it("the cap holds for a call with more new series than one statement takes", async () => {
    const sql = d1();
    const w = await recordMetrics(sql.api, TOK, batchOf(Array.from({ length: 500 }, (_, i) => pt(`m${i}`, 1))), NOW, 120);
    expect(w).toEqual({ kept: 120, dropped: 380 });
    expect(sql.rows("SELECT COUNT(*) AS n, MAX(name) AS hi FROM metric_series")).toEqual([{ n: 120, hi: "m99" }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM metric_points")).toEqual([{ n: 120 }]);
    expect(Number(sql.rows("SELECT COUNT(*) AS n FROM metric_series WHERE name IN ('m0', 'm119', 'm120')")[0]!.n)).toBe(2);
  });

  it("calls at the same time never pass the cap between them, and their answers add up", async () => {
    const sql = d1();
    const db = serial(sql.api);
    // 30 calls, each with a shared series and 2 of its own, 3 points each; a cap of 20
    const calls = Array.from({ length: 30 }, (_, c) => recordMetrics(db, TOK, batchOf([pt("shared", 1), pt(`own${c}a`, 1), pt(`own${c}b`, 1), pt("shared", 1), pt(`own${c}a`, 1), pt(`own${c}b`, 1)]), NOW, 20));
    const done = await Promise.all(calls);
    expect(sql.rows("SELECT COUNT(*) AS n FROM metric_series")).toEqual([{ n: 20 }]);
    const kept = done.reduce((a, w) => a + w.kept, 0);
    expect(done.reduce((a, w) => a + w.dropped, 0)).toBe(180 - kept);
    // every call's shared points are kept: 60; then 19 own series with 2 points each
    expect(kept).toBe(60 + 19 * 2);
    expect(Number(sql.rows("SELECT SUM(count) AS n FROM metric_points")[0]!.n)).toBe(kept);
    expect(sql.rows("SELECT COUNT(*) AS n FROM metric_points WHERE (name, tags) NOT IN (SELECT name, tags FROM metric_series)")).toEqual([{ n: 0 }]);
    expect(await metricUsage(sql.api, TOK, NOW)).toEqual({ day: "2026-12-05", series: 20, kept, dropped: 180 - kept });
  });
});

// --------------------------------------------------------------------------------------------- bucket quota

describe("metrics: the daily bucket quota (points spread over many sizes)", () => {
  /** A value in its own bucket: the k-th one up from 1 (each bucket spans 2^(1/8)). */
  const spread = (k: number): number => 2 ** ((k + 0.5) / BUCKETS_PER_DOUBLING);
  const dist = (k: number, extra: Record<string, unknown> = {}) => pt("lat", spread(k), { type: "distribution", ...extra });
  const bucketRows = (sql: ReturnType<typeof d1>, token = TOK): number => Number(sql.rows("SELECT COUNT(*) AS n FROM metric_buckets WHERE token = ?", token)[0]!.n);

  it("adds at most the quota of new bucket rows a day; buckets that exist go on adding; every point still counts", async () => {
    const sql = d1();
    expect(METRIC_BUCKET_QUOTA).toBe(200_000);
    // 1,500 points, each in a bucket of its own, in one series and one hour: without the quota, 1,500 rows
    for (let c = 0; c < 3; c++) expect(await recordMetrics(sql.api, TOK, batchOf(Array.from({ length: 500 }, (_, i) => dist(c * 500 + i))), NOW, 500, 100)).toEqual({ kept: 500, dropped: 0 });
    expect(bucketRows(sql)).toBe(100);
    expect(sql.rows("SELECT count, min, max FROM metric_points")).toEqual([{ count: 1500, min: spread(0), max: spread(1499) }]);
    expect(sql.rows("SELECT buckets FROM metric_usage")).toEqual([{ buckets: 100 }]);
    // the first 100 sizes got a bucket: their points still add, nothing new is made
    await recordMetrics(sql.api, TOK, batchOf(Array.from({ length: 200 }, (_, i) => dist(i % 100))), NOW, 500, 100);
    expect(bucketRows(sql)).toBe(100);
    expect(sql.rows("SELECT SUM(count) AS n, MIN(count) AS lo, MAX(count) AS hi FROM metric_buckets")).toEqual([{ n: 300, lo: 3, hi: 3 }]);
    // the percentiles are those of the points that have a bucket
    const [p] = await queryMetric(sql.api, TOK, { name: "lat", now: NOW });
    expect(p!.count).toBe(1700);
    expect(rel(p!.p50!, spread(49))).toBeLessThan(0.045);
    // another app and the next UTC day have their own quota
    await recordMetrics(sql.api, OTHER, batchOf([dist(1), dist(2)]), NOW, 500, 100);
    expect(bucketRows(sql, OTHER)).toBe(2);
    const next = new Date(Date.UTC(2026, 11, 6, 0, 0, 5));
    await recordMetrics(sql.api, TOK, batchOf([dist(2000, { ts: next.getTime() }), dist(2001, { ts: next.getTime() })], next.getTime()), next, 500, 100);
    expect(bucketRows(sql)).toBe(102);
  });

  it("a call with more new buckets than one statement takes stops at the quota exactly, in the order of its points", async () => {
    const sql = d1();
    const { db, s } = spy(sql.api);
    expect(await recordMetrics(db, TOK, batchOf(Array.from({ length: 500 }, (_, i) => dist(i))), NOW, 500, 120)).toEqual({ kept: 500, dropped: 0 });
    expect(s.maxParams).toBeLessThanOrEqual(100);
    expect(bucketRows(sql)).toBe(120);
    const made = sql.rows("SELECT bucket FROM metric_buckets ORDER BY bucket").map((r) => Number(r.bucket));
    expect(made).toEqual(Array.from({ length: 120 }, (_, i) => metricBucketOf(spread(i))));
    // a quota of 0 makes no bucket row and gives no percentile; a quota that is not a number is the default
    await recordMetrics(sql.api, OTHER, batchOf([dist(1), dist(2)]), NOW, 500, 0);
    expect(bucketRows(sql, OTHER)).toBe(0);
    expect(Object.keys((await queryMetric(sql.api, OTHER, { name: "lat", now: NOW }))[0]!)).not.toContain("p50");
    await recordMetrics(sql.api, OTHER, batchOf([dist(1), dist(2)]), NOW, 500, NaN);
    expect(bucketRows(sql, OTHER)).toBe(2);
  });

  it("calls at the same time never pass the bucket quota between them", async () => {
    const sql = d1();
    const db = serial(sql.api);
    // 30 calls: a bucket they all share and 20 of their own each; a quota of 250
    const calls = Array.from({ length: 30 }, (_, c) => recordMetrics(db, TOK, batchOf([dist(0), ...Array.from({ length: 20 }, (_, i) => dist(1 + c * 20 + i))]), NOW, 500, 250));
    expect((await Promise.all(calls)).every((w) => w.kept === 21 && w.dropped === 0)).toBe(true);
    expect(bucketRows(sql)).toBe(250);
    expect(sql.rows("SELECT buckets FROM metric_usage")).toEqual([{ buckets: 250 }]);
    // the shared bucket was made by the first call; every other call added to it
    expect(sql.rows("SELECT count FROM metric_buckets WHERE bucket = ?", metricBucketOf(spread(0)))).toEqual([{ count: 30 }]);
    expect(sql.rows("SELECT count FROM metric_points")).toEqual([{ count: 630 }]);
  });
});

// --------------------------------------------------------------------------------------------- concurrency

describe("metrics: calls at the same time add up", () => {
  it("counts, sums, min, max and buckets of 50 calls are what one call of all their points gives", async () => {
    const sql = d1();
    const db = serial(sql.api);
    const calls = Array.from({ length: 50 }, (_, c) =>
      recordMetrics(db, TOK, batchOf(Array.from({ length: 10 }, (_, i) => pt("latency", c * 10 + i + 1, { type: "distribution", unit: "ms", tags: { route: "/x" } }))), NOW),
    );
    expect((await Promise.all(calls)).every((w) => w.kept === 10 && w.dropped === 0)).toBe(true);
    expect(sql.rows("SELECT count, sum, min, max FROM metric_points")).toEqual([{ count: 500, sum: (500 * 501) / 2, min: 1, max: 500 }]);
    const one = d1();
    await recordMetrics(one.api, TOK, batchOf(Array.from({ length: 500 }, (_, i) => pt("latency", i + 1, { type: "distribution", unit: "ms", tags: { route: "/x" } }))), NOW);
    const buckets = (s: ReturnType<typeof d1>) => s.rows("SELECT bucket, count FROM metric_buckets ORDER BY bucket");
    expect(buckets(sql)).toEqual(buckets(one));
    expect(await queryMetric(sql.api, TOK, { name: "latency", now: NOW })).toEqual(await queryMetric(one.api, TOK, { name: "latency", now: NOW }));
  });
});

// --------------------------------------------------------------------------------------------- reads

describe("metrics: reading (queryMetric, listMetrics)", () => {
  it("percentiles of a distribution are within 4.5% of the exact nearest-rank values", async () => {
    const sql = d1();
    const r = rng(42);
    // 10,000 latencies, log-normal-like, spread over three hours, sent 500 at a time
    const values: number[] = [];
    const points = Array.from({ length: 10_000 }, (_, i) => {
      const v = Math.exp(4 + 1.2 * (r() + r() + r() - 1.5)) * (1 + r() / 1000);
      values.push(v);
      return pt("db.query", v, { type: "distribution", unit: "ms", tags: { db: "main" }, ts: T - (i % 3) * H });
    });
    for (let i = 0; i < points.length; i += 500) await recordMetrics(sql.api, TOK, batchOf(points.slice(i, i + 500)), NOW);
    const sorted = [...values].sort((a, b) => a - b);
    const [day] = await queryMetric(sql.api, TOK, { name: "db.query", step: "day", now: NOW });
    expect(day!.count).toBe(10_000);
    expect(day!.min).toBe(sorted[0]);
    expect(day!.max).toBe(sorted.at(-1));
    for (const p of [50, 75, 95] as const) expect(rel(day![`p${p}`]!, nearestRank(sorted, p))).toBeLessThan(0.045);
    // per hour, against each hour's own values
    const hours = await queryMetric(sql.api, TOK, { name: "db.query", step: "hour", since: T - 3 * H, now: NOW });
    expect(hours.map((h) => h.t)).toEqual([HOUR - 2 * H, HOUR - H, HOUR]);
    for (const [j, h] of hours.entries()) {
      const own = values.filter((_, i) => i % 3 === 2 - j).sort((a, b) => a - b);
      expect(h.count).toBe(own.length);
      for (const p of [50, 75, 95] as const) expect(rel(h[`p${p}`]!, nearestRank(own, p))).toBeLessThan(0.045);
    }
  });

  it("percentiles hold with negative values and zeros, and for a handful of points", async () => {
    const sql = d1();
    const values = [-500, -120, -3.5, -0.25, 0, 0, 0, 0.75, 2, 9, 40, 333, 1000, 25_000];
    await recordMetrics(sql.api, TOK, batchOf(values.map((v) => pt("delta", v, { type: "distribution" }))), NOW);
    const [p] = await queryMetric(sql.api, TOK, { name: "delta", now: NOW });
    for (const q of [50, 75, 95] as const) expect(rel(p![`p${q}`]!, nearestRank(values, q))).toBeLessThan(0.045);
    expect(p!.p50).toBe(0);
    expect(p!.p95!).toBeLessThanOrEqual(25_000); // never past the max
    // a single point is its own percentile
    await recordMetrics(sql.api, TOK, batchOf([pt("one", 123.456, { type: "distribution" })]), NOW);
    expect((await queryMetric(sql.api, TOK, { name: "one", now: NOW }))[0]).toMatchObject({ count: 1, p50: 123.456, p75: 123.456, p95: 123.456 });
    // counters and gauges have none
    await recordMetrics(sql.api, TOK, batchOf([pt("c", 1), pt("g", 1, { type: "gauge" })]), NOW);
    for (const name of ["c", "g"]) expect(Object.keys((await queryMetric(sql.api, TOK, { name, now: NOW }))[0]!).sort()).toEqual(["avg", "count", "last", "max", "min", "sum", "t"]);
  });

  it("adds up the series that have the tags asked for, by hour or by day, within since and until", async () => {
    const sql = d1();
    const at = (ts: number) => ({ ts });
    await recordMetrics(
      sql.api,
      TOK,
      batchOf([
        pt("orders", 1, { tags: { region: "eu", env: "prod" }, ...at(T - 1000) }),
        pt("orders", 2, { tags: { region: "us", env: "prod" }, ...at(T - 2000) }),
        pt("orders", 4, { tags: { region: "eu", env: "dev" }, ...at(T - 3000) }),
        pt("orders", 8, { tags: { region: "eu", env: "prod" }, ...at(T - 2 * H) }),
        pt("orders", 16, { ...at(T - 3 * D) }),
      ]),
      NOW,
    );
    const q = (o: Partial<Parameters<typeof queryMetric>[2]>) => queryMetric(sql.api, TOK, { name: "orders", now: NOW, ...o });
    expect(await q({})).toEqual([
      { t: HOUR - 2 * H, count: 1, sum: 8, min: 8, max: 8, avg: 8, last: 8 },
      { t: HOUR, count: 3, sum: 7, min: 1, max: 4, avg: 7 / 3, last: 1 },
    ]);
    expect(await q({ tags: { env: "prod" } })).toEqual([
      { t: HOUR - 2 * H, count: 1, sum: 8, min: 8, max: 8, avg: 8, last: 8 },
      { t: HOUR, count: 2, sum: 3, min: 1, max: 2, avg: 1.5, last: 1 },
    ]);
    expect((await q({ tags: { env: "prod", region: "us" } })).map((p) => p.sum)).toEqual([2]);
    expect(await q({ tags: { env: "staging" } })).toEqual([]);
    expect(await q({ tags: { "bad key": "x" } })).toEqual([]);
    expect(await q({ tags: "env=prod" as unknown as Record<string, string> })).toEqual([]);
    const DAY = Math.floor(T / D) * D;
    expect(await q({ step: "day" })).toEqual([
      { t: DAY - 3 * D, count: 1, sum: 16, min: 16, max: 16, avg: 16, last: 16 },
      { t: DAY, count: 4, sum: 15, min: 1, max: 8, avg: 3.75, last: 1 },
    ]);
    // the hours (or days) that since and until fall in are both included
    expect((await q({ since: HOUR - 2 * H + 1, until: HOUR - 2 * H + 2 })).map((p) => p.sum)).toEqual([8]);
    expect((await q({ since: HOUR - H, until: HOUR - 1 })).map((p) => p.sum)).toEqual([]);
    expect(await q({ since: T, until: T - 1 })).toEqual([]);
    expect(await q({ name: "nothing" })).toEqual([]);
    expect(await q({ name: "bad name!" })).toEqual([]);
    expect(await queryMetric(sql.api, TOK, { name: "orders", now: new Date(NaN) })).toEqual([]);
  });

  it("reads at most METRIC_HOURS_MAX hours or METRIC_DAYS_MAX days, the latest ones, in one round trip", async () => {
    const sql = d1();
    for (const back of [0, 20, 40]) {
      const at = T - back * D;
      await recordMetrics(sql.api, TOK, batchOf([pt("old", back, { ts: at })], at), new Date(at));
    }
    const { db, s } = spy(sql.api);
    expect((await queryMetric(db, TOK, { name: "old", since: 0, now: NOW })).map((p) => p.sum)).toEqual([20, 0]);
    expect(s).toMatchObject({ batches: 1, sizes: [2], direct: 0 });
    expect(METRIC_HOURS_MAX).toBe(744);
    expect((await queryMetric(sql.api, TOK, { name: "old", since: 0, step: "day", now: NOW })).map((p) => p.sum)).toEqual([40, 20, 0]);
    expect(METRIC_DAYS_MAX).toBe(366);
    expect((await queryMetric(sql.api, TOK, { name: "old", since: 0, until: T + 400 * D, step: "day", now: NOW })).map((p) => p.sum)).toEqual([]);
    // both statements reach one name's hours through the primary key
    expect(plan(sql, s.sql[0]!, TOK, "old", 0, 1)).toMatch(/SEARCH metric_points USING PRIMARY KEY \(token=\? AND name=\? AND hour>\? AND hour<\?\)/);
    expect(plan(sql, s.sql[1]!, TOK, "old", 0, 1)).toMatch(/SEARCH metric_buckets USING PRIMARY KEY \(token=\? AND name=\? AND hour>\? AND hour<\?\)/);
  });

  it("lists each name with its type, unit, tag keys, series and latest value", async () => {
    const sql = d1();
    await recordMetrics(
      sql.api,
      TOK,
      batchOf([
        pt("http.latency", 120, { type: "distribution", unit: "ms", tags: { route: "/a", method: "GET" }, ts: T - 1000 }),
        pt("http.latency", 80, { type: "distribution", unit: "ms", tags: { route: "/b", status: "200" }, ts: T - 500 }),
        pt("http.latency", 99, { type: "distribution", unit: "ms", tags: { route: "/b", status: "200" }, ts: T - 5 * H }),
        pt("queue.depth", 7, { type: "gauge", ts: T - 2000 }),
        pt("old.metric", 1, { ts: T - 3 * D }),
      ]),
      NOW,
    );
    await recordMetrics(sql.api, OTHER, batchOf([pt("theirs", 1)]), NOW);
    const { db, s } = spy(sql.api);
    expect(await listMetrics(db, TOK, { since: T - D })).toEqual([
      { name: "http.latency", type: "distribution", unit: "ms", tagKeys: ["method", "route", "status"], series: 2, last: 80, lastTs: T - 500 },
      { name: "queue.depth", type: "gauge", unit: "", tagKeys: [], series: 1, last: 7, lastTs: T - 2000 },
    ]);
    expect(s).toMatchObject({ direct: 1, batches: 0 });
    expect((await listMetrics(sql.api, TOK, { since: 0 })).map((m) => m.name)).toEqual(["http.latency", "old.metric", "queue.depth"]);
    expect(await listMetrics(sql.api, TOK, { since: T + D })).toEqual([]);
    expect(await listMetrics(sql.api, "", { since: 0 })).toEqual([]);
    expect((await listMetrics(sql.api, TOK, null as unknown as { since: number })).length).toBe(3);
    expect(plan(sql, s.sql[0]!, TOK, 0)).toMatch(/metric_points USING (COVERING )?INDEX metric_points_by_hour \(token=\? AND hour>\?\)/);
  });
});

// --------------------------------------------------------------------------------------------- retention

describe("metrics: retention (sweepMetrics, forgetMetrics)", () => {
  /** Points that arrived `daysAgo` days before NOW, with that time. */
  async function arrived(sql: ReturnType<typeof d1>, token: string, daysAgo: number, names: number, type = "distribution"): Promise<void> {
    const at = T - daysAgo * D;
    await recordMetrics(sql.api, token, batchOf(Array.from({ length: names }, (_, i) => pt(`m${i}`, i + 1, { type, ts: at })), at), new Date(at));
  }

  it("deletes the hours more than keepDays back with their buckets, and old series lists and counters", async () => {
    const sql = d1();
    await arrived(sql, TOK, 40, 3);
    await arrived(sql, TOK, 31, 3);
    await arrived(sql, TOK, 5, 3);
    await arrived(sql, TOK, 0, 3);
    await arrived(sql, OTHER, 35, 2);
    expect(await sweepMetrics(sql.api, NOW)).toEqual({ more: false });
    const left = (table: string) => sql.rows(`SELECT token, COUNT(*) AS n FROM ${table} GROUP BY token`);
    expect(left("metric_points")).toEqual([{ token: TOK, n: 6 }]);
    expect(left("metric_buckets")).toEqual([{ token: TOK, n: 6 }]);
    expect(sql.rows("SELECT token, day FROM metric_series GROUP BY token, day ORDER BY day")).toEqual([
      { token: TOK, day: "2026-11-30" },
      { token: TOK, day: "2026-12-05" },
    ]);
    // a usage row stays a day longer than the lists (a point may be minutes ahead of the day it arrived)
    expect(sql.rows("SELECT token, day FROM metric_usage ORDER BY day")).toEqual([
      { token: TOK, day: "2026-11-04" },
      { token: TOK, day: "2026-11-30" },
      { token: TOK, day: "2026-12-05" },
    ]);
    expect(await sweepMetrics(sql.api, NOW, 0)).toEqual({ more: false });
    expect(await sweepMetrics(sql.api, NOW, NaN)).toEqual({ more: false });
    expect(await sweepMetrics(sql.api, new Date(NaN))).toEqual({ more: false });
    expect(left("metric_points")).toEqual([{ token: TOK, n: 6 }]);
    await sweepMetrics(sql.api, NOW, 1);
    expect(left("metric_points")).toEqual([{ token: TOK, n: 3 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM metric_buckets WHERE (token, name, hour, tags) NOT IN (SELECT token, name, hour, tags FROM metric_points)")).toEqual([{ n: 0 }]);
  });

  it("deletes at most `max` point rows per call with their buckets, and says when more are left", async () => {
    const sql = d1();
    for (const back of [50, 49, 48]) await arrived(sql, TOK, back, 100);
    await arrived(sql, OTHER, 45, 60);
    await arrived(sql, OTHER, 0, 5);
    const { db, s } = spy(sql.api);
    const rounds: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      const { more } = await sweepMetrics(db, NOW, 30, 100);
      rounds.push(more);
      // no bucket is ever left without its point row
      expect(sql.rows("SELECT COUNT(*) AS n FROM metric_buckets WHERE (token, name, hour, tags) NOT IN (SELECT token, name, hour, tags FROM metric_points)")).toEqual([{ n: 0 }]);
      if (!more) break;
    }
    expect(rounds).toEqual([true, true, true, false]);
    expect(s.sizes).toEqual([5, 5, 5, 5]);
    expect(s.direct).toBe(0);
    expect(sql.rows("SELECT token, COUNT(*) AS n FROM metric_points GROUP BY token")).toEqual([{ token: OTHER, n: 5 }]);
    expect(sql.rows("SELECT token, day FROM metric_usage")).toEqual([{ token: OTHER, day: "2026-12-05" }]);
    // old rows are found per app through the hour index, in its order: no sort
    const old = plan(sql, s.sql[1]!, 1, 100);
    expect(old).toMatch(/metric_points USING COVERING INDEX metric_points_by_hour \(token=\? AND hour<\?\)/);
    expect(old).toMatch(/metric_points USING PRIMARY KEY \(token=\? AND name=\? AND hour=\? AND tags=\?\)/);
    expect(old).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
    expect(plan(sql, s.sql[0]!, 1, 100, 500)).toMatch(/SEARCH b USING PRIMARY KEY \(token=\? AND name=\? AND hour=\? AND tags=\?\)/);
    expect(plan(sql, s.sql[0]!, 1, 100, 500)).toMatch(/metric_buckets USING PRIMARY KEY \(token=\? AND name=\? AND hour=\? AND tags=\? AND bucket=\?\)/);
  });

  it("deletes a bounded number of buckets per call too, and a point row only with the last of its own", async () => {
    const sql = d1();
    const at = T - 40 * D;
    // 2 series with 300 sizes each: 2 point rows, 600 buckets
    for (const name of ["a", "b"]) await recordMetrics(sql.api, TOK, batchOf(Array.from({ length: 300 }, (_, i) => pt(name, 2 ** ((i - 0.5) / 8), { type: "distribution", ts: at })), at), new Date(at));
    const left = () => [sql.rows("SELECT COUNT(*) AS n FROM metric_points")[0]!.n, sql.rows("SELECT COUNT(*) AS n FROM metric_buckets")[0]!.n];
    expect(left()).toEqual([2, 600]);
    const seen: unknown[] = [];
    for (let i = 0; i < 10; i++) {
      const { more } = await sweepMetrics(sql.api, NOW, 30, 50);
      seen.push([...left(), more]);
      if (!more) break;
    }
    expect(seen).toEqual([
      [2, 350, true],
      [1, 100, true],
      [0, 0, false],
    ]);
  });

  it("forgetMetrics deletes one app's rows, nothing of another's", async () => {
    const sql = d1();
    await arrived(sql, TOK, 0, 4);
    await arrived(sql, TOK, 3, 4);
    await arrived(sql, OTHER, 0, 2);
    const { db, s } = spy(sql.api);
    await forgetMetrics(db, TOK);
    expect(s.sizes).toEqual([4]);
    for (const table of ["metric_points", "metric_buckets", "metric_series", "metric_usage"]) expect(sql.rows(`SELECT DISTINCT token FROM ${table}`)).toEqual([{ token: OTHER }]);
    expect(await listMetrics(sql.api, TOK, { since: 0 })).toEqual([]);
  });
});
