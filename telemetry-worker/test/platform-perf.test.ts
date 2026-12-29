// Page speed and route latency (src/platform/perf.ts, migration 0057): the scales and their error, histograms that
// add up, causes, ratings, trends, regressions between releases, the limits of a write and of a read, the per-app cap
// for a day, text that is not well-formed, and retention.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { emptyBatch, INGEST_SCHEMA, LIMITS, readIngest } from "../src/platform/model.js";
import type { PBatch, PSpan, PVital } from "../src/platform/model.js";
import {
  bucketBounds,
  bucketCount,
  bucketOf,
  CAUSE_ROWS_MAX,
  forgetPerf,
  HIST_ROWS_MAX,
  isRegression,
  KEYS_MAX,
  MIN_SAMPLES,
  NEW_RELEASES_PER_DAY,
  OLDER,
  pageSpeed,
  quantile,
  rate,
  recordTimings,
  recordVitals,
  regressions,
  REGRESSION_KEYS_MAX,
  REGRESSION_MIN_SAMPLES,
  REGRESSIONS_MAX,
  RELEASE_NAMES_MAX,
  RELEASES_MAX,
  ROUTES_MAX,
  scaleOf,
  SLOW_MAX,
  slowRoutes,
  sweepPerf,
  THRESHOLDS,
  TRACE_LOOKUPS_MAX,
} from "../src/platform/perf.js";
import { recordSpans } from "../src/platform/traces.js";
import type { HistBucket } from "../src/platform/perf.js";
import { d1 } from "./d1.js";

const TOK = "gc_perfperfperfperfperf01";
const OTHER = "gc_perfperfperfperfperf02";
const NOW = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
const DAY = 86_400_000;
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY);

// --------------------------------------------------------------------------------------------- helpers

/** A seeded generator (mulberry32): the same numbers on every run. */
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
/** Skewed values: log-normal around `median`, a long tail to the right. */
function skewed(n: number, median: number, sigma: number, seed: number): number[] {
  const r = rng(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const z = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    out.push(Math.round(median * Math.exp(sigma * z) * 10) / 10);
  }
  return out;
}
/** The exact q-quantile: the sample of rank ceil(q × n). */
const exact = (values: number[], q: number): number => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(q * values.length) - 1)]!;
const histOf = (values: number[], scale: "log" | "cls" = "log"): HistBucket[] => values.map((v) => ({ bucket: bucketOf(v, scale), count: 1 }));

const vital = (name: PVital["name"], value: number, extra: Partial<PVital> = {}): PVital => ({ name, value, route: "/checkout", ts: NOW.getTime(), ...extra });
let spanSeq = 0;
const span = (kind: PSpan["kind"], ms: number, extra: Partial<PSpan> = {}): PSpan => {
  const id = (++spanSeq).toString(16).padStart(16, "0");
  return { traceId: id.padStart(32, "a"), spanId: id, name: "span", kind, start: NOW.getTime(), ms, status: "ok", ...extra };
};
const server = (method: string, route: string, ms: number, extra: Partial<PSpan> = {}): PSpan => span("server", ms, { name: `${method} ${route}`, op: "http", attrs: { method, route }, ...extra });
const request = (method: string, route: string, ms: number, extra: Partial<PSpan> = {}): PSpan => span("client", ms, { name: `${method} ${route}`, op: "http", attrs: { method, route }, ...extra });

function batchOf(o: { vitals?: PVital[]; spans?: PSpan[]; release?: string; source?: PBatch["source"]; service?: string; platform?: string } = {}): PBatch {
  const b = emptyBatch(o.source ?? "browser", { release: o.release, service: o.service, platform: o.platform });
  b.vitals = o.vitals ?? [];
  b.spans = o.spans ?? [];
  return b;
}

/** Records measurements the way requests bring them: at most LIMITS.vitals per batch. */
async function loadVitals(db: D1Like, vitals: PVital[], o: { now?: Date; release?: string; token?: string } = {}): Promise<void> {
  for (let i = 0; i < vitals.length; i += LIMITS.vitals) {
    const w = await recordVitals(db, o.token ?? TOK, batchOf({ vitals: vitals.slice(i, i + LIMITS.vitals), release: o.release }), o.now ?? NOW);
    expect(w.dropped).toBe(0);
  }
}
/** Records spans in batches small enough that no cell is past a call's limit. */
async function loadSpans(db: D1Like, spans: PSpan[], o: { now?: Date; release?: string; source?: PBatch["source"]; service?: string } = {}): Promise<void> {
  for (let i = 0; i < spans.length; i += HIST_ROWS_MAX) {
    const w = await recordTimings(db, TOK, batchOf({ spans: spans.slice(i, i + HIST_ROWS_MAX), release: o.release, source: o.source ?? "node", service: o.service }), o.now ?? NOW);
    expect(w.dropped).toBe(0);
  }
}
const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

/** The stand-in with every call counted: round trips, statements per batch, bound values per statement. */
function counted(api: D1Like) {
  const seen = { trips: 0, batches: [] as number[], binds: [] as number[] };
  const inner = new WeakMap<object, D1Stmt>();
  const wrap = (s: D1Stmt): D1Stmt => {
    const w: D1Stmt = {
      bind: (...v: unknown[]) => {
        seen.binds.push(v.length);
        return wrap(s.bind(...v));
      },
      first: async <T>() => (seen.trips++, s.first<T>()),
      all: async <T>() => (seen.trips++, s.all<T>()),
      run: async () => (seen.trips++, s.run()),
    };
    inner.set(w, s);
    return w;
  };
  const db: D1Like = {
    prepare: (sql) => wrap(api.prepare(sql)),
    batch: async (stmts) => {
      seen.trips++;
      seen.batches.push(stmts.length);
      return api.batch(stmts.map((s) => inner.get(s)!));
    },
  };
  return { db, seen };
}
/** D1 runs a batch as one serialized transaction: batches that start at the same time run one after the other. */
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
const sum = (sql: ReturnType<typeof d1>, where = "1 = 1", ...p: unknown[]): number => Number(sql.rows(`SELECT COALESCE(SUM(count), 0) AS n FROM perf_hist WHERE ${where}`, ...p)[0]!.n);

// --------------------------------------------------------------------------------------------- scales

describe("perf scales: buckets and their error", () => {
  it("keeps the logarithmic scale's base under 10%, with every Web Vitals threshold as an edge", () => {
    expect(bucketCount("log")).toBe(1 + 217 + 7); // exactly 0, 2^(k/8) for k = 0..216, the seven millisecond thresholds
    expect(bucketCount("cls")).toBe(1001);
    let widest = 0;
    for (let b = 2; b < bucketCount("log"); b++) {
      const { lo, hi } = bucketBounds(b);
      expect(hi).toBeGreaterThan(lo);
      widest = Math.max(widest, hi / lo - 1);
    }
    expect(widest).toBeLessThan(0.091);
    expect(widest).toBeGreaterThan(0.089); // the base is 2^(1/8)
    expect(bucketBounds(1)).toEqual({ lo: 0, hi: 1 });
    expect(bucketBounds(bucketCount("log") - 1).hi).toBe(2 ** 27);
    for (const [name, t] of Object.entries(THRESHOLDS)) {
      const scale = name === "CLS" ? "cls" : "log";
      for (const edge of t) {
        const b = bucketOf(edge, scale);
        expect(bucketBounds(b, scale).hi, `${name} ${edge}`).toBe(edge);
        expect(bucketOf(edge + (scale === "cls" ? 0.0001 : 0.1), scale), `${name} above ${edge}`).toBe(b + 1);
      }
    }
  });

  it("puts every value in the bucket whose bounds hold it", () => {
    const r = rng(7);
    let last = 0;
    for (const v of many(4000, () => Math.exp(r() * 18.5) - 0.9).sort((a, b) => a - b)) {
      const b = bucketOf(v);
      const { lo, hi } = bucketBounds(b);
      if (v > 0) {
        expect(v).toBeGreaterThan(lo);
        expect(v).toBeLessThanOrEqual(hi);
      } else expect(b).toBe(0);
      expect(b).toBeGreaterThanOrEqual(last);
      last = b;
    }
    for (const v of many(2000, (i) => i / 4000)) {
      const { lo, hi } = bucketBounds(bucketOf(v, "cls"), "cls");
      if (v > 0) {
        expect(v).toBeGreaterThan(lo - 1e-12);
        expect(v).toBeLessThanOrEqual(hi + 1e-12);
        expect(hi - lo).toBeCloseTo(0.005, 10);
      }
    }
  });

  it("has a bucket for 0, for what is not a value and for what is past the scale", () => {
    for (const v of [0, -5, Number.NaN, -Infinity]) {
      expect(bucketOf(v)).toBe(0);
      expect(bucketOf(v, "cls")).toBe(0);
    }
    expect(bucketBounds(0)).toEqual({ lo: 0, hi: 0 });
    expect(bucketOf(0.0004)).toBe(1);
    expect(bucketOf(1)).toBe(1);
    expect(bucketOf(1.001)).toBe(2);
    expect(bucketOf(1e15)).toBe(bucketCount("log") - 1);
    expect(bucketOf(Infinity)).toBe(bucketCount("log") - 1);
    expect(bucketOf(250, "cls")).toBe(1000);
    expect(bucketOf(0.0001, "cls")).toBe(1);
    expect(bucketOf(0.005, "cls")).toBe(1);
    expect(bucketOf(0.0051, "cls")).toBe(2);
    expect(bucketBounds(-3)).toEqual({ lo: 0, hi: 0 });
    expect(bucketBounds(1e9).hi).toBe(2 ** 27);
    expect(bucketBounds(Number.NaN, "cls")).toEqual({ lo: 0, hi: 0 });
    expect(scaleOf("vital", "/a\tCLS\tmobile")).toBe("cls");
    expect(scaleOf("vital", "/a\tLCP\t")).toBe("log");
    expect(scaleOf("server", "api\tGET /CLS")).toBe("log");
  });
});

describe("perf quantile: accuracy against exact values", () => {
  it("is within the scale's error on skewed data, at every percentile a page shows", () => {
    for (const [seed, median, sigma] of [
      [1, 1200, 0.9],
      [2, 180, 1.4],
      [3, 40, 0.5],
      [4, 9000, 2.0],
    ] as const) {
      const values = skewed(5000, median, sigma, seed);
      const hist = histOf(values);
      for (const q of [0.5, 0.75, 0.9, 0.95, 0.99]) {
        const want = exact(values, q);
        const got = quantile(hist, q)!;
        expect(Math.abs(got - want) / want, `seed ${seed} q ${q}: ${got} against ${want}`).toBeLessThan(0.091);
        // the estimate lies in the bucket of the exact value
        expect(bucketOf(got)).toBeGreaterThanOrEqual(bucketOf(want) - 1);
        expect(bucketOf(got)).toBeLessThanOrEqual(bucketOf(want));
      }
    }
  });

  it("is close on spread data: under 2% at the p75 of 5,000 skewed samples", () => {
    const values = skewed(5000, 1200, 0.9, 11);
    const want = exact(values, 0.75);
    expect(Math.abs(quantile(histOf(values), 0.75)! - want) / want).toBeLessThan(0.02);
  });

  it("stays within the error in the worst case: every sample on one edge of a bucket", () => {
    for (const b of [30, 77, 120, 181]) {
      const { lo, hi } = bucketBounds(b);
      for (const v of [lo + 0.001, hi]) {
        const got = quantile(histOf(many(200, () => v)), 0.75)!;
        expect(Math.abs(got - v) / v).toBeLessThan(0.091);
      }
    }
    // two far clusters: the percentile is in the bucket of the cluster that holds its rank, never between them
    const two = [...many(74, () => 20), ...many(26, () => 30_000)];
    const low = bucketBounds(bucketOf(20));
    const high = bucketBounds(bucketOf(30_000));
    expect(quantile(histOf(two), 0.74)!).toBeGreaterThan(low.lo);
    expect(quantile(histOf(two), 0.74)!).toBeLessThanOrEqual(low.hi);
    expect(quantile(histOf(two), 0.75)!).toBeGreaterThan(high.lo);
    expect(quantile(histOf(two), 0.75)!).toBeLessThanOrEqual(high.hi);
    expect(high.lo).toBeGreaterThan(27_000);
  });

  it("is within 0.005 for CLS", () => {
    const r = rng(5);
    const values = many(3000, () => Math.round(Math.min(2, -0.06 * Math.log(1 - r())) * 10_000) / 10_000);
    for (const q of [0.5, 0.75, 0.95]) expect(Math.abs(quantile(histOf(values, "cls"), q, "cls")! - exact(values, q))).toBeLessThan(0.005);
    expect(quantile(histOf(many(50, () => 0), "cls"), 0.75, "cls")).toBe(0);
  });

  it("is pure: any order, repeated buckets, and no answer for what is not a histogram", () => {
    const values = skewed(500, 300, 1, 9);
    const hist = histOf(values);
    const merged = [...new Map(hist.map((h) => [h.bucket, { bucket: h.bucket, count: hist.filter((x) => x.bucket === h.bucket).length }])).values()];
    const frozen = JSON.stringify(merged);
    expect(quantile([...merged].reverse(), 0.75)).toBe(quantile(hist, 0.75));
    expect(JSON.stringify(merged)).toBe(frozen);
    expect(quantile([], 0.75)).toBeNull();
    expect(quantile([{ bucket: 4, count: 0 }], 0.75)).toBeNull();
    expect(quantile(hist, Number.NaN)).toBeNull();
    expect(quantile(null as never, 0.5)).toBeNull();
    expect(quantile([{ bucket: Number.NaN, count: 5 }, { bucket: 50, count: -1 }, { bucket: 60, count: 2 }], 0.5)).toBeGreaterThan(0);
    expect(quantile(hist, 7)).toBe(quantile(hist, 1));
    expect(quantile(hist, -1)).toBe(quantile(hist, 0));
    expect(quantile(hist, 1)!).toBeLessThanOrEqual(bucketBounds(Math.max(...hist.map((h) => h.bucket))).hi);
  });
});

// --------------------------------------------------------------------------------------------- writes

describe("perf writes: histograms that add up", () => {
  it("counts a measurement once for all releases and once for its release, by route, name and device", async () => {
    const sql = d1();
    const w = await recordVitals(sql.api, TOK, batchOf({ release: "web@1.0.0", vitals: [vital("LCP", 2100, { device: "mobile" }), vital("LCP", 2100, { device: "mobile" }), vital("LCP", 2100), vital("CLS", 0.12, { route: "/" })] }), NOW);
    expect(w).toEqual({ samples: 4, dropped: 0, causesDropped: 0 });
    expect(sql.rows("SELECT scope, release, day, key, bucket, count, errors FROM perf_hist ORDER BY release, key")).toEqual([
      { scope: "vital", release: "", day: "2026-12-05", key: "/\tCLS\t", bucket: bucketOf(0.12, "cls"), count: 1, errors: 0 },
      { scope: "vital", release: "", day: "2026-12-05", key: "/checkout\tLCP\t", bucket: bucketOf(2100), count: 1, errors: 0 },
      { scope: "vital", release: "", day: "2026-12-05", key: "/checkout\tLCP\tmobile", bucket: bucketOf(2100), count: 2, errors: 0 },
      { scope: "vital", release: "web@1.0.0", day: "2026-12-05", key: "/\tCLS\t", bucket: bucketOf(0.12, "cls"), count: 1, errors: 0 },
      { scope: "vital", release: "web@1.0.0", day: "2026-12-05", key: "/checkout\tLCP\t", bucket: bucketOf(2100), count: 1, errors: 0 },
      { scope: "vital", release: "web@1.0.0", day: "2026-12-05", key: "/checkout\tLCP\tmobile", bucket: bucketOf(2100), count: 2, errors: 0 },
    ]);
    expect(sql.rows("SELECT release, first_seen, last_seen FROM perf_releases")).toEqual([{ release: "web@1.0.0", first_seen: NOW.toISOString(), last_seen: NOW.toISOString() }]);
    // a later sample moves last_seen only; an earlier one moves nothing
    await recordVitals(sql.api, TOK, batchOf({ release: "web@1.0.0", vitals: [vital("LCP", 900)] }), new Date(NOW.getTime() + 5000));
    await recordVitals(sql.api, TOK, batchOf({ release: "web@1.0.0", vitals: [vital("LCP", 900)] }), new Date(NOW.getTime() - 5000));
    expect(sql.rows("SELECT first_seen, last_seen FROM perf_releases")).toEqual([{ first_seen: NOW.toISOString(), last_seen: new Date(NOW.getTime() + 5000).toISOString() }]);
  });

  it("adds up when many requests write the same buckets at the same time", async () => {
    const sql = d1();
    const db = serial(sql.api);
    const values = skewed(40, 1500, 0.6, 21);
    const writes = many(50, (i) => recordVitals(db, TOK, batchOf({ release: i % 2 ? "web@2" : "web@1", vitals: values.map((v) => vital("LCP", v, { device: "desktop", target: "img.hero", parts: { ttfb: 100, renderDelay: 300 } })) }), NOW));
    const timed = many(50, (i) => recordTimings(db, TOK, batchOf({ source: "node", service: "api", release: i % 2 ? "api@2" : "api@1", spans: values.map((v, j) => server("GET", "/orders/:id", v, { status: j % 4 ? "ok" : "error" })) }), NOW));
    const done = await Promise.all([...writes, ...timed]);
    expect(done.every((w) => w.samples === 40 && w.dropped === 0)).toBe(true);
    expect(sum(sql, "scope = 'vital' AND release = ''")).toBe(2000);
    expect(sum(sql, "scope = 'vital' AND release = 'web@1'")).toBe(1000);
    expect(sum(sql, "scope = 'vital' AND release = 'web@2'")).toBe(1000);
    expect(sum(sql, "scope = 'server' AND release = ''")).toBe(2000);
    expect(sum(sql, "scope = 'server' AND release = 'api@2'")).toBe(1000);
    expect(Number(sql.rows("SELECT SUM(errors) AS e FROM perf_hist WHERE scope = 'server' AND release = ''")[0]!.e)).toBe(500);
    // every bucket holds 50 times what one request brought
    const one = new Map<number, number>();
    for (const v of values) one.set(bucketOf(v), (one.get(bucketOf(v)) ?? 0) + 1);
    for (const r of sql.rows("SELECT bucket, count FROM perf_hist WHERE scope = 'vital' AND release = ''")) expect(r.count).toBe(50 * one.get(Number(r.bucket))!);
    expect(sql.rows("SELECT kind, cause, count, total FROM perf_causes ORDER BY kind, cause")).toEqual([
      { kind: "part", cause: "renderDelay", count: 2000, total: 600_000 },
      { kind: "part", cause: "ttfb", count: 2000, total: 200_000 },
      { kind: "target", cause: "img.hero", count: 2000, total: expect.closeTo(50 * values.reduce((a, b) => a + b, 0), 3) },
    ]);
    const p = await pageSpeed(sql.api, TOK, { days: 1, now: NOW });
    expect(p.routes[0]!.vitals[0]).toMatchObject({ name: "LCP", samples: 2000 });
    expect(p.routes[0]!.vitals[0]!.p75).toBe(Math.round(quantile(histOf(values), 0.75)! * 10) / 10);
  });

  it("writes nothing and makes no round trip for a batch with nothing to count", async () => {
    const { db, seen } = counted(d1().api);
    expect(await recordVitals(db, TOK, batchOf(), NOW)).toEqual({ samples: 0, dropped: 0, causesDropped: 0 });
    expect(await recordTimings(db, TOK, batchOf({ spans: [span("internal", 5), span("client", 9, { op: "db" })] }), NOW)).toEqual({ samples: 0, dropped: 0, causesDropped: 0 });
    expect(await recordVitals(db, TOK, null as never, NOW)).toEqual({ samples: 0, dropped: 0, causesDropped: 0 });
    expect(await recordTimings(db, TOK, {} as never, NOW)).toEqual({ samples: 0, dropped: 0, causesDropped: 0 });
    expect(seen.trips).toBe(0);
  });
});

describe("perf writes: limits", () => {
  it("writes a cell for every span of a full batch, in at most 4 statements", async () => {
    const sql = d1();
    const { db, seen } = counted(sql.api);
    const spans = many(LIMITS.spans, (i) => server("GET", `/r${i % 100}`, 10 * 1.2 ** Math.floor(i / 100), { service: "api" }));
    const w = await recordTimings(db, TOK, batchOf({ source: "node", release: "api@1", spans }), NOW);
    expect(seen.trips).toBe(1);
    expect(seen.batches).toEqual([4]); // the release's name, the day's list, what is on it, and the cells
    expect(Math.max(...seen.binds)).toBeLessThanOrEqual(100);
    expect(HIST_ROWS_MAX).toBe(LIMITS.spans);
    expect(w).toEqual({ samples: LIMITS.spans, dropped: 0, causesDropped: 0 });
    for (const release of ["", "api@1"]) {
      expect(sql.rows("SELECT COUNT(*) AS n FROM perf_hist WHERE release = ?", release)[0]!.n).toBe(HIST_ROWS_MAX);
      expect(sum(sql, "release = ?", release)).toBe(LIMITS.spans);
    }
  });

  it("writes at most 40 cause rows and 7 statements for a full batch of measurements", async () => {
    const sql = d1();
    const { db, seen } = counted(sql.api);
    const vitals = many(LIMITS.vitals, (i) =>
      vital("INP", 100 + i * 37, {
        route: `/p${i}`,
        target: `button#b${i}`,
        file: `assets/f${i}.js`,
        parts: { inputDelay: 10, processing: 200, presentation: 30 },
        scripts: [
          { file: `assets/a${i}.js`, fn: "onClick", ms: 150 },
          { file: `assets/b${i}.js`, ms: 40 },
          { fn: `render${i}`, ms: 9 },
        ],
      }),
    );
    const w = await recordVitals(db, TOK, batchOf({ release: "web@1", vitals }), NOW);
    expect(seen.trips).toBe(1);
    expect(seen.batches).toEqual([7]); // the release's name, the day's list, what is on it, the cells, three cause upserts
    expect(Math.max(...seen.binds)).toBeLessThanOrEqual(100);
    expect(w.samples).toBe(LIMITS.vitals);
    expect(w.dropped).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_causes")[0]!.n).toBe(CAUSE_ROWS_MAX);
    expect(w.causesDropped).toBe(LIMITS.vitals * 8 - CAUSE_ROWS_MAX);
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_hist")[0]!.n).toBe(2 * LIMITS.vitals);
  });

  it("looks at no more records than a batch may hold, whatever it was handed", async () => {
    const sql = d1();
    const { db, seen } = counted(sql.api);
    const huge = batchOf({ vitals: many(10_000, (i) => vital("LCP", 1000 + i, { route: `/x${i}` })) });
    expect(await recordVitals(db, TOK, huge, NOW)).toEqual({ samples: LIMITS.vitals, dropped: 10_000 - LIMITS.vitals, causesDropped: 0 });
    const spans = batchOf({ source: "node", spans: many(20_000, (i) => server("GET", `/y${i}`, 5)) });
    const w = await recordTimings(db, TOK, spans, NOW);
    expect(w).toEqual({ samples: HIST_ROWS_MAX, dropped: 20_000 - HIST_ROWS_MAX, causesDropped: 0 });
    expect(seen.batches).toEqual([3, 3]); // the day's list, what is on it, and the cells
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_hist")[0]!.n).toBe(LIMITS.vitals + HIST_ROWS_MAX);
  });
});

describe("perf writes: hostile input", () => {
  it("keeps what the cleaners made of a hostile request, and never more than its limits", async () => {
    const sql = d1();
    const body = {
      schema: INGEST_SCHEMA,
      source: "browser",
      release: "v1'); DROP TABLE perf_hist; --",
      vitals: [
        { name: "LCP", value: 1800, route: "/a\tb\nc?token=secret#x", target: "img\t.hero[alt='a secret text']", file: "https://cdn.example.com/a/hero.jpg?sig=abc", parts: { __proto__: 5, constructor: 7, renderDelay: 900, "bad key": 3 } },
        { name: "LCP", value: Number.NaN, route: "/nan" },
        { name: "LCP", value: -1, route: "/negative" },
        { name: "LCP", value: 1e300, route: "/huge" },
        { name: "NOPE", value: 5, route: "/unknown" },
        { name: "CLS", value: 99, route: `/${"long-".repeat(2000)}` },
        { name: "INP", value: 300, route: "/users/jo@example.com/4821", scripts: [{ file: "x".repeat(5000), fn: "f\tn", ms: 1e9 }, { ms: 5 }, "nope", null] },
        "not a record",
        null,
      ],
      spans: [
        { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", name: "GET /orders/991\t?x=1", kind: "client", op: "http", ms: 12, attrs: { method: "get", route: "/orders/991?card=4111111111111111" } },
        { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203332", name: "x", kind: "client", op: "http", ms: Number.POSITIVE_INFINITY, attrs: { method: "POST", route: "/pay" } },
      ],
    };
    const batch = readIngest(body, NOW.getTime())!;
    const w = await recordVitals(sql.api, TOK, batch, NOW);
    const t = await recordTimings(sql.api, TOK, batch, NOW);
    expect(w.samples).toBe(batch.vitals.length);
    expect(t.samples).toBe(2);
    // the tables are still there, and the release is a name like any other
    expect(sql.rows("SELECT release FROM perf_releases")).toEqual([{ release: batch.release }]);
    const keys = sql.rows("SELECT DISTINCT scope, key FROM perf_hist WHERE release = '' ORDER BY scope, key");
    for (const k of keys) {
      const key = String(k.key);
      expect(key.split("\t").length, key).toBe(k.scope === "vital" ? 3 : 1);
      expect(key).not.toMatch(/secret|4111|jo@example|\n/);
    }
    expect(keys.map((k) => k.key)).toContain("GET /orders/:id");
    expect(keys.map((k) => k.key)).toContain("/users/:id/:id\tINP\t");
    const causes = sql.rows("SELECT name, kind, cause FROM perf_causes ORDER BY name, kind, cause");
    expect(causes.filter((c) => c.kind === "part")).toEqual([{ name: "LCP", kind: "part", cause: "constructor" }, { name: "LCP", kind: "part", cause: "renderDelay" }]);
    for (const c of causes) expect(String(c.cause)).not.toMatch(/secret|sig=|cdn\.example/);
    // a read of it does not throw either
    expect((await pageSpeed(sql.api, TOK, { days: 7, now: NOW })).routes).toEqual([]);
    expect((await slowRoutes(sql.api, TOK, { days: 7, scope: "browser", now: NOW })).routes.map((r) => r.route).sort()).toEqual(["GET /orders/:id", "POST /pay"]);
  });

  it("does not throw on records a cleaner would never make", async () => {
    const sql = d1();
    const odd = batchOf({
      release: OLDER,
      vitals: [
        { name: "LCP", value: 1200, route: "/a\tb", ts: 0, device: "watch" as never, target: 7 as never, parts: "x" as never, scripts: "y" as never },
        { name: "LCP", value: "12" as never, route: "/a", ts: 0 },
        { name: "LCP", value: 5, route: "" as never, ts: 0 },
        { name: "LCP", value: 5, route: 9 as never, ts: 0 },
        undefined as never,
        { name: "INP", value: 250, route: "/a", ts: 0, parts: { inputDelay: Number.NaN, processing: -4, presentation: 20 }, scripts: [null as never, { fn: "f", ms: Number.NaN }, { fn: "g", ms: 12 }, { fn: "h", ms: 30 }, { ms: 4 }] }, // the first 3 are looked at, as model.ts keeps them
      ],
      spans: [
        null as never,
        { kind: "server", ms: 5 } as never,
        span("server", Number.NaN, { attrs: { method: "GET", route: "/n" } }),
        span("server", 3, { name: "GET /t\tx", attrs: undefined }), // not a method and a path alone: not a route
        span("server", 4, { name: "GET /u", attrs: { route: "/u\tv", method: "GET" } }),
        span("server", 6, { name: "GET /w", service: "a\tb", attrs: undefined }),
      ],
      source: "node",
    });
    const w = await recordVitals(sql.api, TOK, odd, NOW);
    expect(w).toEqual({ samples: 2, dropped: 4, causesDropped: 0 });
    expect(await recordTimings(sql.api, TOK, odd, NOW)).toEqual({ samples: 2, dropped: 1, causesDropped: 0 });
    // a tab inside a part becomes a space, so a key always has its parts
    expect(sql.rows("SELECT key FROM perf_hist WHERE scope = 'server' ORDER BY key")).toEqual([{ key: "\tGET /u v" }, { key: "a b\tGET /w" }]);
    expect(sql.rows("SELECT key FROM perf_hist WHERE scope = 'vital' ORDER BY key")).toEqual([{ key: "/a\tINP\t" }, { key: "/a b\tLCP\t" }]);
    expect(sql.rows("SELECT kind, cause, total FROM perf_causes ORDER BY kind, cause")).toEqual([
      { kind: "part", cause: "presentation", total: 20 },
      { kind: "script", cause: "\tg", total: 12 },
    ]);
    // a release named like the fold is not kept by name
    expect(sql.rows("SELECT * FROM perf_releases")).toEqual([]);
    expect(sql.rows("SELECT DISTINCT release FROM perf_hist")).toEqual([{ release: "" }]);
  });
});

// --------------------------------------------------------------------------------------------- page speed

describe("perf pageSpeed: p75, ratings, trends", () => {
  it("rates by the standard thresholds, a value on a threshold getting the better rating", () => {
    const want: [string, number, string | null][] = [
      ["LCP", 2500, "good"],
      ["LCP", 2500.1, "needs-improvement"],
      ["LCP", 4000, "needs-improvement"],
      ["LCP", 4000.1, "poor"],
      ["INP", 200, "good"],
      ["INP", 200.1, "needs-improvement"],
      ["INP", 500, "needs-improvement"],
      ["INP", 500.1, "poor"],
      ["CLS", 0.1, "good"],
      ["CLS", 0.1001, "needs-improvement"],
      ["CLS", 0.25, "needs-improvement"],
      ["CLS", 0.2501, "poor"],
      ["FCP", 1800, "good"],
      ["FCP", 1800.1, "needs-improvement"],
      ["FCP", 3000, "needs-improvement"],
      ["FCP", 3000.1, "poor"],
      ["TTFB", 800, "good"],
      ["TTFB", 800.1, "needs-improvement"],
      ["TTFB", 1800, "needs-improvement"],
      ["TTFB", 1800.1, "poor"],
      ["LCP", 0, "good"],
      ["FREEZE", 9000, null],
      ["MEM", 300, null],
      ["constructor", 1, null],
      ["LCP", Number.NaN, null],
    ];
    for (const [name, value, rating] of want) expect(rate(name, value), `${name} ${value}`).toBe(rating);
  });

  it("gives a stored p75 the rating of the exact p75, on both sides of every threshold", async () => {
    const cases: [PVital["name"], number, string][] = [
      ["LCP", 2500, "good"],
      ["LCP", 2500.1, "needs-improvement"],
      ["LCP", 4000, "needs-improvement"],
      ["LCP", 4000.1, "poor"],
      ["INP", 200, "good"],
      ["INP", 200.1, "needs-improvement"],
      ["INP", 500, "needs-improvement"],
      ["INP", 500.1, "poor"],
      ["CLS", 0.1, "good"],
      ["CLS", 0.1001, "needs-improvement"],
      ["CLS", 0.25, "needs-improvement"],
      ["CLS", 0.2501, "poor"],
      ["FCP", 1800, "good"],
      ["FCP", 1800.1, "needs-improvement"],
      ["FCP", 3000, "needs-improvement"],
      ["FCP", 3000.1, "poor"],
      ["TTFB", 800, "good"],
      ["TTFB", 800.1, "needs-improvement"],
      ["TTFB", 1800, "needs-improvement"],
      ["TTFB", 1800.1, "poor"],
    ];
    const sql = d1();
    // 31 of 40 at the value and 9 far above: the exact p75 is the value
    for (const [i, [name, value]] of cases.entries()) await loadVitals(sql.api, [...many(31, () => vital(name, value, { route: `/case${i}` })), ...many(9, () => vital(name, name === "CLS" ? 3 : 60_000, { route: `/case${i}` }))]);
    const p = await pageSpeed(sql.api, TOK, { days: 1, now: NOW });
    expect(p.routes).toHaveLength(cases.length);
    for (const [i, [name, value, rating]] of cases.entries()) {
      const v = p.routes.find((r) => r.route === `/case${i}`)!.vitals[0]!;
      expect(v, `${name} ${value}`).toMatchObject({ name, rating, samples: 40 });
      expect(Math.abs(v.p75 - value) / value, `${name} ${value}: ${v.p75}`).toBeLessThan(name === "CLS" ? 0.051 : 0.091);
    }
    // 30 of 40 at the value: the 30th sample is still the value; 29 of 40: the p75 is among the far ones
    const edge = d1();
    await loadVitals(edge.api, [...many(30, () => vital("LCP", 2500, { route: "/thirty" })), ...many(10, () => vital("LCP", 9000, { route: "/thirty" }))]);
    await loadVitals(edge.api, [...many(29, () => vital("LCP", 2500, { route: "/twentynine" })), ...many(11, () => vital("LCP", 9000, { route: "/twentynine" }))]);
    const e = await pageSpeed(edge.api, TOK, { days: 1, now: NOW });
    expect(e.routes.find((r) => r.route === "/thirty")!.vitals[0]!.rating).toBe("good");
    expect(e.routes.find((r) => r.route === "/twentynine")!.vitals[0]!.rating).toBe("poor");
  });

  it("matches the exact p75 of skewed samples within the scale's error, devices together", async () => {
    const sql = d1();
    const lcp = skewed(3000, 2200, 0.8, 31);
    const inp = skewed(3000, 140, 1.1, 32);
    const r = rng(33);
    const cls = many(3000, () => Math.round(Math.min(3, -0.08 * Math.log(1 - r())) * 10_000) / 10_000);
    const device = (i: number): PVital["device"] => (["mobile", "desktop", "tablet", undefined] as const)[i % 4];
    await loadVitals(sql.api, lcp.map((v, i) => vital("LCP", v, { device: device(i) })));
    await loadVitals(sql.api, inp.map((v, i) => vital("INP", v, { device: device(i) })));
    await loadVitals(sql.api, cls.map((v, i) => vital("CLS", v, { device: device(i) })));
    const { db, seen } = counted(sql.api);
    const p = await pageSpeed(db, TOK, { days: 7, now: NOW });
    expect(seen.trips).toBe(2);
    expect(p).toMatchObject({ days: 7, from: "2026-11-29", to: "2026-12-05" });
    const [route] = p.routes;
    expect(route).toMatchObject({ route: "/checkout", samples: 3000 });
    const by = Object.fromEntries(route!.vitals.map((v) => [v.name, v]));
    expect(route!.vitals.map((v) => v.name)).toEqual(["LCP", "INP", "CLS"]);
    expect(Math.abs(by.LCP!.p75 - exact(lcp, 0.75)) / exact(lcp, 0.75)).toBeLessThan(0.091);
    expect(Math.abs(by.INP!.p75 - exact(inp, 0.75)) / exact(inp, 0.75)).toBeLessThan(0.091);
    expect(Math.abs(by.CLS!.p75 - exact(cls, 0.75))).toBeLessThan(0.005);
    // the database's pick of the bucket and quantile() agree to the last digit shown
    expect(by.LCP!.p75).toBe(Math.round(quantile(histOf(lcp), 0.75)! * 10) / 10);
    expect(by.INP!.p75).toBe(Math.round(quantile(histOf(inp), 0.75)! * 10) / 10);
    expect(by.CLS!.p75).toBe(Math.round(quantile(histOf(cls, "cls"), 0.75, "cls")! * 10_000) / 10_000);
    expect(by.LCP).toMatchObject({ unit: "ms", rating: rate("LCP", exact(lcp, 0.75)), samples: 3000, trend: null, causes: [], parts: [], dominant: null });
    expect(by.CLS).toMatchObject({ unit: "score", rating: rate("CLS", exact(cls, 0.75)) });
    expect(p.device).toBeNull();
    // one device: only its samples ("" for those whose device was not known)
    for (const [d, rem] of [["mobile", 0], ["desktop", 1], ["tablet", 2], ["", 3]] as const) {
      const mine = lcp.filter((_, i) => i % 4 === rem);
      const one = await pageSpeed(sql.api, TOK, { days: 7, device: d, now: NOW });
      expect(one.device).toBe(d);
      const v = one.routes[0]!.vitals.find((x) => x.name === "LCP")!;
      expect(v.samples, d).toBe(750);
      expect(v.p75, d).toBe(Math.round(quantile(histOf(mine), 0.75)! * 10) / 10);
      expect(Math.abs(v.p75 - exact(mine, 0.75)) / exact(mine, 0.75)).toBeLessThan(0.091);
    }
    // a device that is not one is every device
    expect((await pageSpeed(sql.api, TOK, { days: 7, device: "watch" as never, now: NOW })).routes[0]!.samples).toBe(3000);
    expect((await pageSpeed(sql.api, TOK, { days: 7, device: "mobile", route: "/checkout", now: NOW })).routes[0]!.samples).toBe(750);
  });

  it("lists a route's measurement from 20 samples on, and only then", async () => {
    const sql = d1();
    await loadVitals(sql.api, many(MIN_SAMPLES - 1, () => vital("LCP", 1500, { route: "/few" })));
    await loadVitals(sql.api, many(MIN_SAMPLES, () => vital("LCP", 1500, { route: "/enough" })));
    await loadVitals(sql.api, many(MIN_SAMPLES - 1, () => vital("FCP", 900, { route: "/enough" })));
    await loadVitals(sql.api, many(25, (i) => vital("MEM", 80 + i, { route: "/enough" })));
    const p = await pageSpeed(sql.api, TOK, { days: 1, now: NOW });
    expect(p.routes.map((r) => r.route)).toEqual(["/enough"]);
    expect(p.routes[0]!.vitals.map((v) => [v.name, v.samples, v.rating, v.unit])).toEqual([
      ["LCP", 20, "good", "ms"],
      ["MEM", 25, null, "MB"],
    ]);
    await loadVitals(sql.api, [vital("LCP", 1500, { route: "/few" })]);
    expect((await pageSpeed(sql.api, TOK, { days: 1, now: NOW })).routes.map((r) => r.route).sort()).toEqual(["/enough", "/few"]);
  });

  it("reports the trend against the period before: worse, better, same, or none without enough samples", async () => {
    const sql = d1();
    const fill = async (route: string, before: number | null, now: number, name: PVital["name"] = "LCP") => {
      if (before !== null) await loadVitals(sql.api, many(30, () => vital(name, before, { route })), { now: ago(9) });
      await loadVitals(sql.api, many(30, () => vital(name, now, { route })), { now: ago(1) });
    };
    await fill("/worse", 1000, 2000);
    await fill("/better", 3000, 1500);
    await fill("/same", 1000, 1020); // the same bucket: (939, 1024]
    await fill("/new", null, 1000);
    await fill("/cls", 0, 0.2, "CLS");
    await fill("/still", 0, 0, "CLS");
    // spread samples of one distribution in both periods: the estimates are close, so the trend is "same"
    await loadVitals(sql.api, skewed(3000, 1000, 0.5, 51).map((v) => vital("LCP", v, { route: "/spread" })), { now: ago(9) });
    await loadVitals(sql.api, skewed(3000, 1000, 0.5, 52).map((v) => vital("LCP", v, { route: "/spread" })), { now: ago(1) });
    await loadVitals(sql.api, many(MIN_SAMPLES - 1, () => vital("LCP", 500, { route: "/thin" })), { now: ago(9) });
    await loadVitals(sql.api, many(30, () => vital("LCP", 5000, { route: "/thin" })), { now: ago(1) });
    // samples older than the period before do not count for it
    await loadVitals(sql.api, many(30, () => vital("LCP", 9000, { route: "/new" })), { now: ago(15) });
    const p = await pageSpeed(sql.api, TOK, { days: 7, now: NOW });
    const trend = (route: string) => p.routes.find((r) => r.route === route)!.vitals[0]!.trend;
    const est = (v: number, scale: "log" | "cls" = "log") => quantile(histOf([v], scale), 0.75, scale)!;
    expect(trend("/worse")).toEqual({ previous: Math.round(est(1000) * 10) / 10, changePct: Math.round(((est(2000) - est(1000)) / est(1000)) * 1000) / 10, direction: "worse" });
    expect(trend("/worse")!.changePct).toBeGreaterThan(80);
    expect(trend("/better")).toMatchObject({ direction: "better" });
    expect(trend("/better")!.changePct).toBeLessThan(-40);
    expect(trend("/same")).toMatchObject({ direction: "same" });
    expect(Math.abs(trend("/same")!.changePct!)).toBeLessThan(5);
    expect(trend("/spread")).toMatchObject({ direction: "same" });
    expect(Math.abs(trend("/spread")!.changePct!)).toBeLessThan(5);
    expect(trend("/new")).toBeNull();
    expect(trend("/thin")).toBeNull();
    expect(trend("/cls")).toEqual({ previous: 0, changePct: null, direction: "worse" });
    expect(trend("/still")).toEqual({ previous: 0, changePct: null, direction: "same" });
  });

  it("reads one route when asked, and at most 50 routes, the busiest first", async () => {
    const sql = d1();
    for (let i = 0; i < ROUTES_MAX + 10; i++) await loadVitals(sql.api, many(MIN_SAMPLES + i, () => vital("LCP", 1000 + i, { route: `/r${i}`, target: `h1.t${i}` })));
    // listed when asked for, too few samples to be among the 50 busiest, and a route that starts with "/r1"
    await loadVitals(sql.api, many(MIN_SAMPLES, () => vital("LCP", 700, { route: "/r1/sub" })));
    const { db, seen } = counted(sql.api);
    const p = await pageSpeed(db, TOK, { days: 1, now: NOW });
    expect(seen.trips).toBe(2);
    expect(p.routes).toHaveLength(ROUTES_MAX);
    expect(p.routes[0]).toMatchObject({ route: `/r${ROUTES_MAX + 9}`, samples: MIN_SAMPLES + ROUTES_MAX + 9 });
    expect(p.routes.map((r) => r.samples)).toEqual([...p.routes.map((r) => r.samples)].sort((a, b) => b - a));
    expect(p.routes.every((r) => r.vitals[0]!.causes.length === 1 && r.vitals[0]!.causes[0]!.share === 1)).toBe(true);
    const one = await pageSpeed(sql.api, TOK, { days: 1, route: "/r1", now: NOW });
    expect(one.routes.map((r) => r.route)).toEqual(["/r1"]);
    expect(one.routes[0]!.vitals[0]).toMatchObject({ samples: MIN_SAMPLES + 1, causes: [{ kind: "target", cause: "h1.t1", count: MIN_SAMPLES + 1, share: 1 }] });
    expect((await pageSpeed(sql.api, TOK, { days: 1, route: "/r1/sub", now: NOW })).routes.map((r) => [r.route, r.samples])).toEqual([["/r1/sub", MIN_SAMPLES]]);
    expect((await pageSpeed(sql.api, TOK, { days: 1, route: "/r", now: NOW })).routes).toEqual([]);
    expect((await pageSpeed(sql.api, TOK, { days: 1, route: "/nowhere", now: NOW })).routes).toEqual([]);
    expect((await pageSpeed(sql.api, TOK, { days: 1, route: "/r1' OR 1=1 --", now: NOW })).routes).toEqual([]);
    // another app's rows are never read
    expect((await pageSpeed(sql.api, OTHER, { days: 1, now: NOW })).routes).toEqual([]);
    // a period that is not a number of days is read as 7 days; a huge one as the longest
    expect((await pageSpeed(sql.api, TOK, { days: Number.NaN, now: NOW })).days).toBe(7);
    expect((await pageSpeed(sql.api, TOK, { days: 1e9, now: NOW })).days).toBe(366);
    expect((await pageSpeed(sql.api, TOK, { days: -3, now: NOW })).days).toBe(1);
  });
});

describe("perf pageSpeed: causes and the part that dominates", () => {
  it("names the three causes seen most with their share, and the dominant part of the time", async () => {
    const sql = d1();
    const parts = { ttfb: 400, loadDelay: 100, loadTime: 500, renderDelay: 1600 };
    await loadVitals(sql.api, [
      ...many(62, () => vital("LCP", 2600, { target: "img.hero", file: "assets/hero.jpg", parts })),
      ...many(30, () => vital("LCP", 1800, { target: "h1.title", parts: { ttfb: 400, loadDelay: 0, loadTime: 0, renderDelay: 1400 } })),
      ...many(5, () => vital("LCP", 900, { target: "p.note" })),
      ...many(3, () => vital("LCP", 950)),
      ...many(40, (i) => vital("INP", 320, { target: i < 30 ? "button#buy" : "a.nav", parts: { inputDelay: 20, processing: 250, presentation: 50 }, scripts: [{ file: "assets/app.js", fn: "onBuy", ms: 210 }, ...(i < 10 ? [{ file: "assets/vendor.js", ms: 35 }] : [])] })),
    ]);
    const p = await pageSpeed(sql.api, TOK, { days: 1, now: NOW });
    const [lcp, inp] = p.routes[0]!.vitals;
    expect(lcp).toMatchObject({ name: "LCP", samples: 100 });
    expect(lcp!.causes).toEqual([
      { kind: "target", cause: "img.hero", count: 62, share: 0.62, avg: 2600 },
      { kind: "file", cause: "assets/hero.jpg", count: 62, share: 0.62, avg: 2600 },
      { kind: "target", cause: "h1.title", count: 30, share: 0.3, avg: 1800 },
    ]);
    // renderDelay: (62 × 1600 + 30 × 1400) of (62 × 2600 + 30 × 1800) ms
    const whole = 62 * 2600 + 30 * 1800;
    expect(lcp!.dominant).toEqual({ part: "renderDelay", share: Math.round(((62 * 1600 + 30 * 1400) / whole) * 1000) / 1000 });
    expect(lcp!.dominant!.share).toBe(0.656); // 141,200 of 215,200 ms
    expect(lcp!.parts.map((x) => x.part)).toEqual(["renderDelay", "ttfb", "loadTime", "loadDelay"]);
    expect(lcp!.parts[0]).toEqual({ part: "renderDelay", ms: Math.round(((62 * 1600 + 30 * 1400) / 92) * 10) / 10, share: lcp!.dominant!.share });
    expect(lcp!.parts.reduce((a, x) => a + x.share, 0)).toBeCloseTo(1, 2);
    expect(inp).toMatchObject({ name: "INP", samples: 40, rating: "needs-improvement", dominant: { part: "processing", share: 0.781 } });
    expect(inp!.causes).toEqual([
      { kind: "script", cause: "onBuy (assets/app.js)", file: "assets/app.js", fn: "onBuy", count: 40, share: 1, avg: 210 },
      { kind: "target", cause: "button#buy", count: 30, share: 0.75, avg: 320 },
      { kind: "script", cause: "assets/vendor.js", file: "assets/vendor.js", count: 10, share: 0.25, avg: 35 },
    ]);
    expect(inp!.parts).toEqual([
      { part: "processing", ms: 250, share: 0.781 },
      { part: "presentation", ms: 50, share: 0.156 },
      { part: "inputDelay", ms: 20, share: 0.063 },
    ]);
  });

  it("keeps causes per device: one device's causes, with their share of that device's measurements", async () => {
    const sql = d1();
    await loadVitals(sql.api, [
      ...many(30, () => vital("LCP", 3500, { device: "mobile", target: "img.hero", parts: { ttfb: 500, renderDelay: 3000 } })),
      ...many(10, () => vital("LCP", 3500, { device: "mobile", target: "h1" })),
      ...many(40, () => vital("LCP", 1200, { device: "desktop", target: "h1", parts: { ttfb: 900, renderDelay: 300 } })),
    ]);
    const all = (await pageSpeed(sql.api, TOK, { days: 1, now: NOW })).routes[0]!.vitals[0]!;
    expect(all.samples).toBe(80);
    expect(all.causes).toEqual([
      { kind: "target", cause: "h1", count: 50, share: 0.625, avg: (10 * 3500 + 40 * 1200) / 50 },
      { kind: "target", cause: "img.hero", count: 30, share: 0.375, avg: 3500 },
    ]);
    expect(all.dominant).toEqual({ part: "renderDelay", share: Math.round(((30 * 3000 + 40 * 300) / (30 * 3500 + 40 * 1200)) * 1000) / 1000 });
    const mobile = (await pageSpeed(sql.api, TOK, { days: 1, device: "mobile", now: NOW })).routes[0]!.vitals[0]!;
    expect(mobile).toMatchObject({ samples: 40, rating: "needs-improvement", dominant: { part: "renderDelay", share: 0.857 } });
    expect(mobile.causes).toEqual([
      { kind: "target", cause: "img.hero", count: 30, share: 0.75, avg: 3500 },
      { kind: "target", cause: "h1", count: 10, share: 0.25, avg: 3500 },
    ]);
    const desktop = (await pageSpeed(sql.api, TOK, { days: 1, device: "desktop", now: NOW })).routes[0]!.vitals[0]!;
    expect(desktop).toMatchObject({ samples: 40, rating: "good", causes: [{ kind: "target", cause: "h1", count: 40, share: 1, avg: 1200 }], dominant: { part: "ttfb", share: 0.75 } });
    expect((await pageSpeed(sql.api, TOK, { days: 1, device: "tablet", now: NOW })).routes).toEqual([]);
    expect(sql.rows("SELECT device, cause, count FROM perf_causes WHERE kind = 'target' ORDER BY device, cause")).toEqual([
      { device: "desktop", cause: "h1", count: 40 },
      { device: "mobile", cause: "h1", count: 10 },
      { device: "mobile", cause: "img.hero", count: 30 },
    ]);
  });

  it("counts causes per route and day, and reads only the period's", async () => {
    const sql = d1();
    await loadVitals(sql.api, many(30, () => vital("LCP", 3000, { target: "img.old", parts: { ttfb: 2500, renderDelay: 500 } })), { now: ago(10) });
    await loadVitals(sql.api, many(30, () => vital("LCP", 2000, { target: "img.new", parts: { ttfb: 500, renderDelay: 1500 } })), { now: ago(2) });
    await loadVitals(sql.api, many(30, () => vital("LCP", 2000, { route: "/other", target: "h2.x" })), { now: ago(2) });
    expect(sql.rows("SELECT route, day, kind, cause, count FROM perf_causes WHERE kind = 'target' ORDER BY day, route")).toEqual([
      { route: "/checkout", day: "2026-11-25", kind: "target", cause: "img.old", count: 30 },
      { route: "/checkout", day: "2026-12-03", kind: "target", cause: "img.new", count: 30 },
      { route: "/other", day: "2026-12-03", kind: "target", cause: "h2.x", count: 30 },
    ]);
    const p = await pageSpeed(sql.api, TOK, { days: 7, now: NOW });
    const v = p.routes.find((r) => r.route === "/checkout")!.vitals[0]!;
    expect(v.causes).toEqual([{ kind: "target", cause: "img.new", count: 30, share: 1, avg: 2000 }]);
    expect(v.dominant).toEqual({ part: "renderDelay", share: 0.75 });
    expect(v.trend).toMatchObject({ direction: "better" });
    expect(p.routes.find((r) => r.route === "/other")!.vitals[0]!.causes).toEqual([{ kind: "target", cause: "h2.x", count: 30, share: 1, avg: 2000 }]);
  });
});

// --------------------------------------------------------------------------------------------- route latency

describe("perf recordTimings and slowRoutes", () => {
  it("counts server routes by service and the browser's requests, each with its failures", async () => {
    const sql = d1();
    const node = batchOf({
      source: "node",
      service: "api",
      spans: [
        server("GET", "/orders/:id", 120),
        server("GET", "/orders/:id", 130, { status: "error" }),
        server("GET", "/orders/:id", 125, { attrs: { method: "GET", route: "/orders/:id", status: 503 } }),
        server("GET", "/orders/:id", 125, { attrs: { method: "GET", route: "/orders/:id", status: 404 } }),
        server("POST", "/orders", 300, { service: "checkout" }),
        span("server", 80, { name: "GET /health/8841", op: "http.server" }), // named by method and route: ids out
        span("server", 80, { name: "GET /only-route", attrs: { route: "/only-route" } }),
        span("server", 50, { name: "process order" }), // no route
        request("GET", "/upstream", 40), // a server's own outgoing request is not a browser request
        span("internal", 5, { name: "GET /internal" }),
        span("consumer", 9, { attrs: { route: "/queue" } }),
      ],
    });
    expect(await recordTimings(sql.api, TOK, node, NOW)).toEqual({ samples: 7, dropped: 0, causesDropped: 0 });
    const web = batchOf({
      source: "browser",
      spans: [
        request("GET", "/api/cart", 90),
        request("GET", "/api/cart", 95, { status: "error" }),
        span("client", 70, { name: "POST /api/pay/771" }),
        span("client", 15, { name: "query", op: "db", attrs: { route: "/x" } }), // not an HTTP request
        span("browser", 900, { name: "pageload", op: "pageload", attrs: { route: "/checkout" } }),
      ],
    });
    expect(await recordTimings(sql.api, TOK, web, NOW)).toEqual({ samples: 3, dropped: 0, causesDropped: 0 });
    // a Sentry or OpenTelemetry batch that says its platform is the browser counts the same way
    expect((await recordTimings(sql.api, TOK, batchOf({ source: "otlp", platform: "browser", spans: [request("GET", "/api/cart", 91)] }), NOW)).samples).toBe(1);
    expect((await recordTimings(sql.api, TOK, batchOf({ source: "otlp", platform: "node", spans: [request("GET", "/api/cart", 91)] }), NOW)).samples).toBe(0);
    expect(sql.rows("SELECT scope, key, SUM(count) AS n, SUM(errors) AS e FROM perf_hist GROUP BY scope, key ORDER BY scope, key")).toEqual([
      { scope: "browser", key: "GET /api/cart", n: 3, e: 1 },
      { scope: "browser", key: "POST /api/pay/:id", n: 1, e: 0 },
      { scope: "server", key: "api\t/only-route", n: 1, e: 0 },
      { scope: "server", key: "api\tGET /health/:id", n: 1, e: 0 },
      { scope: "server", key: "api\tGET /orders/:id", n: 4, e: 2 },
      { scope: "server", key: "checkout\tPOST /orders", n: 1, e: 0 },
    ]);
    const s = await slowRoutes(sql.api, TOK, { days: 1, scope: "server", now: NOW });
    expect(s).toMatchObject({ scope: "server", days: 1, from: "2026-12-05", to: "2026-12-05" });
    // the slowest p75 first; the same p75 and count are in the order of their key
    expect(s.routes.map((r) => [r.service, r.route, r.count, r.errorRate])).toEqual([
      ["checkout", "POST /orders", 1, 0],
      ["api", "GET /orders/:id", 4, 0.5],
      ["api", "/only-route", 1, 0],
      ["api", "GET /health/:id", 1, 0],
    ]);
    const b = await slowRoutes(sql.api, TOK, { days: 1, scope: "browser", now: NOW });
    expect(b.routes.map((r) => [r.key, r.service, r.route, r.count, r.errorRate])).toEqual([
      ["GET /api/cart", null, "GET /api/cart", 3, 0.3333],
      ["POST /api/pay/:id", null, "POST /api/pay/:id", 1, 0],
    ]);
    // a service without a name: the key still has its tab, the answer says null
    await recordTimings(sql.api, OTHER, batchOf({ source: "node", spans: [server("GET", "/", 10)] }), NOW);
    expect((await slowRoutes(sql.api, OTHER, { days: 1, scope: "server", now: NOW })).routes).toMatchObject([{ key: "\tGET /", service: null, route: "GET /", count: 1 }]);
  });

  it("knows a browser's request from a Sentry or OpenTelemetry browser SDK, and a span of kind browser", async () => {
    const sql = d1();
    const one = async (b: PBatch) => (await recordTimings(sql.api, TOK, b, NOW)).samples;
    expect(await one(batchOf({ source: "sentry", platform: "javascript", spans: [request("GET", "/api/a", 50, { op: "http.client" })] }))).toBe(1);
    expect(await one(batchOf({ source: "otlp", platform: "webjs", spans: [span("client", 50, { name: "GET /api/b" })] }))).toBe(1);
    expect(await one(batchOf({ source: "node", spans: [span("browser", 50, { name: "fetch", op: "http.client", attrs: { method: "POST", route: "/api/c" } })] }))).toBe(1);
    // not a request: a page load, a resource without a route, a server SDK's own call
    expect(await one(batchOf({ source: "node", spans: [span("browser", 900, { name: "pageload", op: "pageload", attrs: { route: "/" } }), span("browser", 30, { name: "img", op: "resource.img" })] }))).toBe(0);
    expect(await one(batchOf({ source: "sentry", platform: "node", spans: [request("GET", "/api/d", 50, { op: "http.client" })] }))).toBe(0);
    expect(await one(batchOf({ source: "sentry", platform: "javascript", spans: [span("client", 50, { name: "query", op: "db.query", attrs: { route: "/x" } })] }))).toBe(0);
    expect(sql.rows("SELECT scope, key FROM perf_hist ORDER BY key")).toEqual([
      { scope: "browser", key: "GET /api/a" },
      { scope: "browser", key: "GET /api/b" },
      { scope: "browser", key: "POST /api/c" },
    ]);
  });

  it("gives p50, p75 and p95 within the scale's error of the exact ones, and the change against the period before", async () => {
    const sql = d1();
    const now = skewed(4000, 180, 1.2, 41);
    const before = skewed(2000, 120, 1.2, 42);
    await loadSpans(sql.api, now.map((ms, i) => server("GET", "/search", ms, { status: i % 10 ? "ok" : "error" })), { service: "api", now: ago(1) });
    await loadSpans(sql.api, before.map((ms) => server("GET", "/search", ms)), { service: "api", now: ago(8) });
    await loadSpans(sql.api, many(15, () => server("GET", "/rare", 40)), { service: "api", now: ago(1) });
    await loadSpans(sql.api, many(40, () => server("GET", "/rare", 20)), { service: "api", now: ago(8) });
    await loadSpans(sql.api, many(30, () => server("GET", "/fresh", 5)), { service: "api", now: ago(1) });
    const { db, seen } = counted(sql.api);
    const s = await slowRoutes(db, TOK, { days: 7, scope: "server", now: NOW });
    expect(seen.trips).toBe(1);
    expect(s.routes.map((r) => r.route)).toEqual(["GET /search", "GET /rare", "GET /fresh"]); // the slowest p75 first
    const [search, rare, fresh] = s.routes;
    for (const [q, got] of [[0.5, search!.p50], [0.75, search!.p75], [0.95, search!.p95]] as const) {
      expect(Math.abs(got - exact(now, q)) / exact(now, q), `q ${q}`).toBeLessThan(0.091);
      expect(got).toBe(Math.round(quantile(histOf(now), q)! * 10) / 10);
    }
    expect(search).toMatchObject({ count: 4000, errorRate: 0.1, service: "api" });
    const prev = quantile(histOf(before), 0.75)!;
    expect(search!.previous).toEqual({ p75: Math.round(prev * 10) / 10, count: 2000 });
    expect(search!.changePct).toBe(Math.round(((quantile(histOf(now), 0.75)! - prev) / prev) * 1000) / 10);
    expect(search!.changePct!).toBeGreaterThan(20);
    // under 20 samples in a period: the numbers, but no change
    expect(rare).toMatchObject({ count: 15, previous: { count: 40 }, changePct: null });
    expect(fresh).toMatchObject({ count: 30, previous: null, changePct: null, errorRate: 0 });
    expect(fresh!.p50).toBeLessThanOrEqual(5);
    expect(fresh!.p95).toBeGreaterThan(4.5);
  });

  it("finds the row of every percentile for every number of samples, as quantile() does", async () => {
    const sql = d1();
    // route /n<k> has k requests, each in its own bucket, so every rank falls on an edge between two rows somewhere
    for (let k = 1; k <= 60; k++) await loadSpans(sql.api, many(k, (j) => server("GET", `/n${k}`, 2 ** (j / 8 + 1))), { service: "api" });
    const s = await slowRoutes(sql.api, TOK, { days: 1, scope: "server", now: NOW });
    expect(s.routes).toHaveLength(60);
    for (const r of s.routes) {
      const k = Number(r.route.slice(6));
      const values = many(k, (j) => 2 ** (j / 8 + 1));
      for (const [q, got] of [[0.5, r.p50], [0.75, r.p75], [0.95, r.p95]] as const) {
        expect(got, `${r.route} q ${q}`).toBe(Math.round(quantile(histOf(values), q)! * 10) / 10);
        expect(got).toBeGreaterThan(0);
        // within the bucket's 9.1%, and the 0.05 ms of showing a value to 0.1 ms
        expect(Math.abs(got - exact(values, q))).toBeLessThan(0.091 * exact(values, q) + 0.05);
      }
    }
  });

  it("returns at most 100 keys: the ones with the most requests", async () => {
    const sql = d1();
    for (let i = 0; i < SLOW_MAX + 20; i += 20) {
      await loadSpans(sql.api, many(20, (j) => server("GET", `/r${i + j}`, 10 + i + j)), { service: "api" });
      await loadSpans(sql.api, many(20, (j) => server("GET", `/r${i + j}`, 10 + i + j)).slice(0, i >= 20 ? 20 : 0), { service: "api" });
    }
    const s = await slowRoutes(sql.api, TOK, { days: 1, scope: "server", now: NOW });
    expect(s.routes).toHaveLength(SLOW_MAX);
    expect(s.routes.every((r) => r.count === 2)).toBe(true); // /r0../r19 have one request each and are left out
    expect(s.routes.map((r) => r.p75)).toEqual([...s.routes.map((r) => r.p75)].sort((a, b) => b - a));
    expect((await slowRoutes(sql.api, TOK, { days: 1, scope: "browser", now: NOW })).routes).toEqual([]);
    expect((await slowRoutes(sql.api, TOK, { days: 1, scope: "nope" as never, now: NOW })).scope).toBe("server");
  });
});

// --------------------------------------------------------------------------------------------- releases and regressions

describe("perf regressions: thresholds", () => {
  it("is a regression at 20% and the step, and not below either", () => {
    // 20% exactly, with the step
    expect(isRegression(500, 600)).toBe(true);
    expect(isRegression(1000, 1200)).toBe(true);
    expect(isRegression(1000, 1199.9)).toBe(false);
    expect(isRegression(5000, 5999)).toBe(false);
    expect(isRegression(5000, 6000)).toBe(true);
    // the step of 100 ms exactly, with the share
    expect(isRegression(100, 200)).toBe(true);
    expect(isRegression(100, 199.9)).toBe(false);
    expect(isRegression(400, 480)).toBe(false); // 20%, but 80 ms
    expect(isRegression(400, 500)).toBe(true);
    expect(isRegression(0, 100)).toBe(true);
    expect(isRegression(0, 99)).toBe(false);
    // CLS: 0.05 and 20%
    expect(isRegression(0.1, 0.15, "cls")).toBe(true);
    expect(isRegression(0.1, 0.149, "cls")).toBe(false);
    expect(isRegression(0.3, 0.35, "cls")).toBe(false); // 0.05, but 16.7%
    expect(isRegression(0.3, 0.36, "cls")).toBe(true);
    expect(isRegression(0, 0.05, "cls")).toBe(true);
    expect(isRegression(0, 0.0499, "cls")).toBe(false);
    expect(isRegression(0.02, 0.06, "cls")).toBe(false); // three times as much, but 0.04
    // never for a number that got better, stayed, or is not a number
    expect(isRegression(600, 500)).toBe(false);
    expect(isRegression(600, 600)).toBe(false);
    expect(isRegression(Number.NaN, 600)).toBe(false);
    expect(isRegression(600, Infinity)).toBe(false);
    expect(isRegression(-5, 600)).toBe(false);
  });

  it("compares the newest release with the one before it, on both sides of each threshold", async () => {
    const sql = d1();
    const p75 = (v: number, scale: "log" | "cls" = "log") => quantile(histOf([v], scale), 0.75, scale)!;
    const cases: { route: string; name: PVital["name"]; before: number; after: number; hit: boolean }[] = [
      { route: "/slower", name: "LCP", before: 1000, after: 1400, hit: true }, // 40% and 400 ms
      { route: "/a-little", name: "LCP", before: 1000, after: 1090, hit: false }, // the next bucket: under 20%
      { route: "/small", name: "INP", before: 60, after: 130, hit: false }, // twice as slow, but 70 ms
      { route: "/small-hit", name: "INP", before: 60, after: 200, hit: true },
      { route: "/big", name: "TTFB", before: 3000, after: 3400, hit: false }, // 400 ms, but 13%
      { route: "/faster", name: "FCP", before: 2000, after: 900, hit: false },
      { route: "/shift", name: "CLS", before: 0.1, after: 0.2, hit: true },
      { route: "/shift-small", name: "CLS", before: 0.1, after: 0.13, hit: false }, // 30%, but 0.03
      { route: "/shift-big", name: "CLS", before: 0.5, after: 0.56, hit: false }, // 0.06, but 12%
      { route: "/shift-zero", name: "CLS", before: 0, after: 0.08, hit: true },
      { route: "/memory", name: "MEM", before: 100, after: 900, hit: false }, // megabytes have no step: never compared
      { route: "/freeze", name: "FREEZE", before: 300, after: 800, hit: true },
    ];
    for (const c of cases) {
      await loadVitals(sql.api, many(REGRESSION_MIN_SAMPLES, () => vital(c.name, c.before, { route: c.route, device: "mobile" })), { release: "web@1", now: ago(6) });
      await loadVitals(sql.api, many(REGRESSION_MIN_SAMPLES, () => vital(c.name, c.after, { route: c.route, device: "mobile" })), { release: "web@2", now: ago(1) });
    }
    const { db, seen } = counted(sql.api);
    const found = await regressions(db, TOK, { now: NOW });
    expect(seen.trips).toBe(1);
    expect(found.map((r) => r.route).sort()).toEqual(cases.filter((c) => c.hit).map((c) => c.route).sort());
    for (const c of cases) {
      const scale = c.name === "CLS" ? "cls" : "log";
      // every sample of a side is one value, so the answer is isRegression on the two estimates
      if (c.name !== "MEM") expect(isRegression(p75(c.before, scale), p75(c.after, scale), scale), c.route).toBe(c.hit);
    }
    const slower = found.find((r) => r.route === "/slower")!;
    expect(slower).toEqual({
      kind: "check",
      scope: "vital",
      key: "/slower\tLCP\tmobile",
      name: "LCP",
      route: "/slower",
      device: "mobile",
      release: "web@2",
      previous: "web@1",
      before: Math.round(p75(1000) * 10) / 10,
      after: Math.round(p75(1400) * 10) / 10,
      changePct: Math.round(((p75(1400) - p75(1000)) / p75(1000)) * 1000) / 10,
      samples: REGRESSION_MIN_SAMPLES,
    });
    expect(found.find((r) => r.route === "/shift-zero")).toMatchObject({ before: 0, changePct: null, release: "web@2" });
    // the largest change first (one from 0 before the rest)
    expect(found[0]!.route).toBe("/shift-zero");
    const pcts = found.slice(1).map((r) => r.changePct!);
    expect(pcts).toEqual([...pcts].sort((a, b) => b - a));
    // the same rows, the same answer
    expect(await regressions(sql.api, TOK, { now: NOW })).toEqual(found);
  });

  it("needs REGRESSION_MIN_SAMPLES samples of both releases on the key", async () => {
    for (const [older, newer, hit] of [
      [REGRESSION_MIN_SAMPLES, REGRESSION_MIN_SAMPLES, true],
      [REGRESSION_MIN_SAMPLES - 1, REGRESSION_MIN_SAMPLES, false],
      [REGRESSION_MIN_SAMPLES, REGRESSION_MIN_SAMPLES - 1, false],
    ] as const) {
      const sql = d1();
      await loadSpans(sql.api, many(older, () => server("GET", "/orders/:id", 100)), { service: "api", release: "api@1", now: ago(3) });
      await loadSpans(sql.api, many(newer, () => server("GET", "/orders/:id", 400)), { service: "api", release: "api@2", now: ago(1) });
      const found = await regressions(sql.api, TOK, { now: NOW });
      expect(found.length, `${older} and ${newer}`).toBe(hit ? 1 : 0);
      if (hit) expect(found[0]).toMatchObject({ kind: "check", scope: "server", key: "api\tGET /orders/:id", release: "api@2", previous: "api@1", samples: REGRESSION_MIN_SAMPLES });
      if (hit) expect(found[0]).not.toHaveProperty("name");
    }
  });

  it("takes the release before it that has enough samples on the same key, per key", async () => {
    const sql = d1();
    // v1 slow enough to compare, v2 only a few samples, v3 the newest: v3 is compared with v1
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/cart", 100)), { source: "browser", release: "web@1", now: ago(9) });
    await loadSpans(sql.api, many(10, () => request("GET", "/api/cart", 5000)), { source: "browser", release: "web@2", now: ago(5) });
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/cart", 300)), { source: "browser", release: "web@3", now: ago(1) });
    // another key has samples of v1 and v2 only: there v2 is the newest
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/old", 100)), { source: "browser", release: "web@1", now: ago(9) });
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/old", 900)), { source: "browser", release: "web@2", now: ago(5) });
    // a key that only the newest release has is not compared, nor is one that did not change
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/new", 900)), { source: "browser", release: "web@3", now: ago(1) });
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/same", 200)), { source: "browser", release: "web@1", now: ago(9) });
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => request("GET", "/api/same", 200)), { source: "browser", release: "web@3", now: ago(1) });
    const found = await regressions(sql.api, TOK, { now: NOW });
    expect(found.map((r) => [r.scope, r.key, r.release, r.previous])).toEqual([
      ["browser", "GET /api/old", "web@2", "web@1"],
      ["browser", "GET /api/cart", "web@3", "web@1"],
    ]);
    // samples outside the days asked for do not count
    expect(await regressions(sql.api, TOK, { now: NOW, days: 4 })).toEqual([]);
    expect((await regressions(sql.api, TOK, { now: NOW, days: 6 })).map((r) => r.key)).toEqual([]);
    expect((await regressions(sql.api, TOK, { now: NOW, days: 10 })).length).toBe(2);
    expect(await regressions(sql.api, OTHER, { now: NOW })).toEqual([]);
  });

  it("compares at most 1,000 keys, those with the most samples, in one round trip", async () => {
    const sql = d1();
    const ins = sql.db.prepare("INSERT INTO perf_hist (token, scope, release, day, key, bucket, count, errors) VALUES (?, 'server', ?, ?, ?, ?, ?, 0)");
    sql.db.prepare("INSERT INTO perf_releases (token, release, first_seen, last_seen) VALUES (?, 'v1', ?, ?), (?, 'v2', ?, ?)").run(TOK, ago(5).toISOString(), ago(5).toISOString(), TOK, ago(1).toISOString(), ago(1).toISOString());
    const put = (key: string, n: number, after: number) => {
      ins.run(TOK, "v1", "2026-11-30", key, bucketOf(100), n);
      ins.run(TOK, "v2", "2026-12-04", key, bucketOf(after), n);
    };
    // the largest change of all, on the key with the fewest samples
    put("api\tGET /slim", REGRESSION_MIN_SAMPLES, 900);
    for (let k = 0; k < REGRESSION_KEYS_MAX; k++) put(`api\tGET /k${k}`, REGRESSION_MIN_SAMPLES + 1, 400);
    const { db, seen } = counted(sql.api);
    const found = await regressions(db, TOK, { now: NOW });
    expect(seen.trips).toBe(1);
    expect(found).toHaveLength(REGRESSIONS_MAX);
    expect(found.some((r) => r.key === "api\tGET /slim")).toBe(false);
    // with one key fewer it is compared, and its change is the largest
    sql.db.prepare("DELETE FROM perf_hist WHERE key = ?").run("api\tGET /k0");
    expect((await regressions(sql.api, TOK, { now: NOW }))[0]).toMatchObject({ key: "api\tGET /slim", release: "v2", previous: "v1", samples: REGRESSION_MIN_SAMPLES });
  });

  it("orders releases by their first sample, not by their name or their latest sample", async () => {
    const sql = d1();
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => server("GET", "/a", 100)), { release: "zeta", now: ago(8) });
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => server("GET", "/a", 400)), { release: "alpha", now: ago(4) });
    // a late client of the earlier release keeps sending: it does not become the newest
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => server("GET", "/a", 100)), { release: "zeta", now: ago(1) });
    const found = await regressions(sql.api, TOK, { now: NOW });
    expect(found.map((r) => [r.release, r.previous])).toEqual([["alpha", "zeta"]]);
  });
});

describe("perf releases: the 20 newest by name, the rest folded", () => {
  it("counts a sample of a release past the 20 newest under (older), and the sweep moves its rows there", async () => {
    const sql = d1();
    for (let i = 0; i <= RELEASES_MAX; i++) await loadSpans(sql.api, many(3, () => server("GET", "/a", 100)), { release: `r${String(i).padStart(2, "0")}`, now: new Date(NOW.getTime() - (30 - i) * 60_000) });
    // 21 names are known; r00 is no longer one of the 20 newest, its rows are still under its name
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n).toBe(RELEASES_MAX + 1);
    expect(sum(sql, "release = 'r00'")).toBe(3);
    expect(sum(sql, "release = ?", OLDER)).toBe(0);
    // a late sample of r00 counts under (older); one of r01 under its own name
    await loadSpans(sql.api, many(2, () => server("GET", "/a", 100)), { release: "r00" });
    await loadSpans(sql.api, many(2, () => server("GET", "/a", 100)), { release: "r01" });
    expect(sum(sql, "release = 'r00'")).toBe(3);
    expect(sum(sql, "release = ?", OLDER)).toBe(2);
    expect(sum(sql, "release = 'r01'")).toBe(5);
    expect(sum(sql, "release = ''")).toBe(3 * (RELEASES_MAX + 1) + 4);
    expect(sql.rows("SELECT first_seen FROM perf_releases WHERE release = 'r00'")[0]!.first_seen).toBe(new Date(NOW.getTime() - 30 * 60_000).toISOString());

    await sweepPerf(sql.api, NOW, 90);
    expect(sum(sql, "release = 'r00'")).toBe(0);
    expect(sum(sql, "release = ?", OLDER)).toBe(5); // 3 moved and added to the 2
    expect(sum(sql, "release = 'r01'")).toBe(5);
    expect(sum(sql, "release = ''")).toBe(3 * (RELEASES_MAX + 1) + 4);
    expect(sql.rows("SELECT COUNT(DISTINCT release) AS n FROM perf_hist WHERE release NOT IN ('', ?)", OLDER)[0]!.n).toBe(RELEASES_MAX);
    // the name is kept, so r00 stays old
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n).toBe(RELEASES_MAX + 1);
    await sweepPerf(sql.api, NOW, 90); // a second sweep changes nothing
    expect(sum(sql, "release = ?", OLDER)).toBe(5);
    // (older) is never one side of a comparison
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => server("GET", "/b", 100)), { release: "r00" });
    await loadSpans(sql.api, many(REGRESSION_MIN_SAMPLES, () => server("GET", "/b", 900)), { release: "r20" });
    expect(await regressions(sql.api, TOK, { now: NOW })).toEqual([]);
  });

  it("keeps each app's releases apart", async () => {
    const sql = d1();
    for (let i = 0; i < RELEASES_MAX; i++) await recordTimings(sql.api, OTHER, batchOf({ source: "node", release: `other${i}`, spans: [server("GET", "/a", 100)] }), ago(1));
    await recordTimings(sql.api, TOK, batchOf({ source: "node", release: "mine", spans: [server("GET", "/a", 100)] }), ago(2));
    expect(sum(sql, "token = ? AND release = 'mine'", TOK)).toBe(1); // older than all of the other app's, still by name
    await sweepPerf(sql.api, NOW, 90);
    expect(sum(sql, "token = ? AND release = 'mine'", TOK)).toBe(1);
    expect(sum(sql, "release = ?", OLDER)).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------- retention

describe("perf retention: sweepPerf and forgetPerf", () => {
  it("deletes days past the kept ones, and release names not seen since", async () => {
    const sql = d1();
    for (const days of [0, 89, 90, 91, 200]) {
      await loadVitals(sql.api, [vital("LCP", 1000, { target: "h1", parts: { ttfb: 100 } })], { now: ago(days), release: `rel${days}` });
      await loadSpans(sql.api, [server("GET", "/a", 50)], { now: ago(days) });
    }
    const days = (table: string) => sql.rows(`SELECT DISTINCT day FROM ${table} ORDER BY day`).map((r) => r.day);
    expect(days("perf_hist")).toHaveLength(5);
    const { db, seen } = counted(sql.api);
    expect(await sweepPerf(db, NOW, 90)).toEqual({ more: false });
    expect(seen.trips).toBe(2); // the releases to fold, then the deletes and the moves
    expect(seen.batches).toEqual([8]);
    // the day 90 days back is kept, as the collector's other daily counters are
    expect(days("perf_hist")).toEqual(["2026-09-06", "2026-09-07", "2026-12-05"]);
    expect(days("perf_causes")).toEqual(["2026-09-06", "2026-09-07", "2026-12-05"]);
    expect(sql.rows("SELECT release FROM perf_releases ORDER BY release")).toEqual([{ release: "rel0" }, { release: "rel89" }, { release: "rel90" }]);
    await sweepPerf(sql.api, NOW, 1);
    expect(days("perf_hist")).toEqual(["2026-12-05"]);
    expect(sql.rows("SELECT release FROM perf_releases")).toEqual([{ release: "rel0" }]);
  });

  it("folds the rows of a release whose name it deletes in the same sweep", async () => {
    const sql = d1();
    // last seen 2.4 hours before the cutoff, on the cutoff's day: the day is kept, the name is not
    await loadSpans(sql.api, many(3, () => server("GET", "/a", 100)), { release: "gone", now: new Date(ago(90).getTime() - 0.1 * DAY) });
    await loadSpans(sql.api, many(2, () => server("GET", "/a", 100)), { release: "kept", now: ago(1) });
    await sweepPerf(sql.api, NOW, 90);
    expect(sql.rows("SELECT release FROM perf_releases")).toEqual([{ release: "kept" }]);
    expect(sql.rows("SELECT release, day, SUM(count) AS n FROM perf_hist WHERE release <> '' GROUP BY release, day ORDER BY release")).toEqual([
      { release: OLDER, day: "2026-09-06", n: 3 },
      { release: "kept", day: "2026-12-04", n: 2 },
    ]);
    expect(sum(sql, "release = ''")).toBe(5);
  });

  it("sweeps nothing for a number of days that is not one", async () => {
    const sql = d1();
    await loadVitals(sql.api, [vital("LCP", 1000)], { now: ago(400), release: "old" });
    for (const bad of [0, -1, Number.NaN, Infinity, "90" as never, undefined as never]) await sweepPerf(sql.api, NOW, bad);
    expect(sum(sql)).toBe(2);
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n).toBe(1);
  });

  it("keeps at most 200 release names per app: of names last seen at the same time, the newest", async () => {
    const sql = d1();
    for (let i = 0; i < 205; i++) sql.db.prepare("INSERT INTO perf_releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)").run(TOK, `n${i}`, new Date(NOW.getTime() - (300 - i) * 1000).toISOString(), NOW.toISOString());
    sql.db.prepare("INSERT INTO perf_releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)").run(OTHER, "theirs", ago(50).toISOString(), NOW.toISOString());
    await sweepPerf(sql.api, NOW, 90);
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_releases WHERE token = ?", TOK)[0]!.n).toBe(200);
    expect(sql.rows("SELECT release FROM perf_releases WHERE token = ? ORDER BY first_seen LIMIT 1", TOK)).toEqual([{ release: "n5" }]);
    expect(sql.rows("SELECT release FROM perf_releases WHERE token = ?", OTHER)).toEqual([{ release: "theirs" }]);
  });

  it("forgets one app and leaves the others", async () => {
    const sql = d1();
    for (const token of [TOK, OTHER]) {
      await loadVitals(sql.api, [vital("LCP", 1000, { target: "h1" })], { token, release: "v1" });
      await recordTimings(sql.api, token, batchOf({ source: "node", release: "v1", spans: [server("GET", "/a", 5)] }), NOW);
    }
    const { db, seen } = counted(sql.api);
    await forgetPerf(db, TOK);
    expect(seen.batches).toEqual([4]);
    for (const table of ["perf_hist", "perf_causes", "perf_releases", "perf_keys"]) {
      expect(sql.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE token = ?`, TOK)[0]!.n, table).toBe(0);
      expect(Number(sql.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE token = ?`, OTHER)[0]!.n), table).toBeGreaterThan(0);
    }
  });
});

// --------------------------------------------------------------------------------------------- review fixes

describe("perf per-app cap: at most `cap` keys and causes per app and day", () => {
  const keyRows = (sql: ReturnType<typeof d1>, token = TOK) => sql.rows("SELECT day, scope, release, key, n FROM perf_keys WHERE token = ? ORDER BY day, release, scope, key", token);

  it("takes the keys for all releases first, then the release copies, and counts what did not fit", async () => {
    const sql = d1();
    const spans = many(8, (i) => [server("GET", `/k${i}`, 10), server("GET", `/k${i}`, 12)]).flat();
    const w = await recordTimings(sql.api, TOK, batchOf({ source: "node", service: "api", release: "api@1", spans }), NOW, 5);
    // 8 keys, 2 samples each: 5 keys fit for all releases, no release copy fits
    expect(w).toEqual({ samples: 10, dropped: 6, causesDropped: 0 });
    expect(keyRows(sql).map((r) => [r.release, r.key, r.n])).toEqual(many(5, (i) => ["", `api\tGET /k${i}`, 2]));
    expect(sum(sql, "release = ''")).toBe(10);
    expect(sum(sql, "release <> ''")).toBe(0);
    // a key on the day's list still counts once the list is full; a new one does not
    const again = await recordTimings(sql.api, TOK, batchOf({ source: "node", service: "api", spans: [server("GET", "/k0", 10), server("GET", "/k9", 10)] }), NOW, 5);
    expect(again).toEqual({ samples: 1, dropped: 1, causesDropped: 0 });
    expect(sum(sql, "key = ?", "api\tGET /k0")).toBe(3);
    expect(sum(sql, "key = ?", "api\tGET /k9")).toBe(0);
    // the next day the list starts again
    const tomorrow = new Date(NOW.getTime() + DAY);
    expect((await recordTimings(sql.api, TOK, batchOf({ source: "node", service: "api", spans: [server("GET", "/k9", 10)] }), tomorrow, 5)).samples).toBe(1);
    // with room for both, a key and its release copy are written together
    const roomy = d1();
    expect(await recordTimings(roomy.api, TOK, batchOf({ source: "node", service: "api", release: "api@1", spans }), NOW, 16)).toEqual({ samples: 16, dropped: 0, causesDropped: 0 });
    expect(sum(roomy, "release = 'api@1'")).toBe(16);
    // one place short: every key for all releases, and all but the last release copy
    const short = d1();
    expect((await recordTimings(short.api, TOK, batchOf({ source: "node", service: "api", release: "api@1", spans }), NOW, 15)).samples).toBe(16);
    expect(sum(short, "release = 'api@1'")).toBe(14);
    expect(sum(short, "release = 'api@1' AND key = ?", "api\tGET /k7")).toBe(0);
  });

  it("never passes the cap when many calls add new keys at the same time", async () => {
    const sql = d1();
    const db = serial(sql.api);
    const cap = 37;
    const done = await Promise.all(many(30, (i) => recordVitals(db, TOK, batchOf({ vitals: many(4, (j) => vital("LCP", 1000 + j, { route: `/c${i}-${j}` })) }), NOW, cap)));
    expect(Number(sql.rows("SELECT COUNT(*) AS n FROM perf_keys")[0]!.n)).toBe(cap);
    const kept = done.reduce((a, w) => a + w.samples, 0);
    expect(kept).toBe(cap);
    expect(done.reduce((a, w) => a + w.dropped, 0)).toBe(30 * 4 - cap);
    expect(sum(sql)).toBe(kept);
    expect(Number(sql.rows("SELECT COUNT(DISTINCT key) AS n FROM perf_hist")[0]!.n)).toBe(cap);
  });

  it("puts causes after the keys, and never writes a cause without its measurement's key", async () => {
    const sql = d1();
    // 3 keys and 2 causes each: a cap of 5 takes the 3 keys and the first 2 causes
    const w = await recordVitals(sql.api, TOK, batchOf({ vitals: many(3, (i) => vital("LCP", 2000, { route: `/p${i}`, target: `img.h${i}`, file: `a/h${i}.jpg` })) }), NOW, 5);
    expect(w).toEqual({ samples: 3, dropped: 0, causesDropped: 4 });
    expect(sql.rows("SELECT route, kind, cause FROM perf_causes ORDER BY route, kind")).toEqual([
      { route: "/p0", kind: "file", cause: "a/h0.jpg" },
      { route: "/p0", kind: "target", cause: "img.h0" },
    ]);
    // a cause already on the list is written again only with its key: a key that did not fit takes its causes along
    const tight = d1();
    await recordVitals(tight.api, TOK, batchOf({ vitals: [vital("LCP", 2000, { route: "/a", target: "h1" })] }), NOW, 2);
    tight.db.prepare("DELETE FROM perf_keys WHERE scope = 'vital'").run();
    tight.db.prepare("INSERT INTO perf_keys (token, day, scope, release, key, n) VALUES (?, '2026-12-05', 'vital', '', '/other\tLCP\t', 1)").run(TOK);
    const again = await recordVitals(tight.api, TOK, batchOf({ vitals: [vital("LCP", 2000, { route: "/a", target: "h1" })] }), NOW, 2);
    expect(again).toEqual({ samples: 0, dropped: 1, causesDropped: 1 });
    expect(tight.rows("SELECT count FROM perf_causes")).toEqual([{ count: 1 }]);
  });

  it("holds a flood of new routes to KEYS_MAX a day by default", async () => {
    const sql = d1();
    const ins = sql.db.prepare("INSERT INTO perf_keys (token, day, scope, release, key, n) VALUES (?, '2026-12-05', 'browser', '', ?, 1)");
    sql.db.exec("BEGIN");
    for (let i = 0; i < KEYS_MAX - 1; i++) ins.run(TOK, `GET /flood/${i}`);
    sql.db.exec("COMMIT");
    const w = await recordTimings(sql.api, TOK, batchOf({ source: "browser", spans: [request("GET", "/new/a", 5), request("GET", "/new/b", 5)] }), NOW);
    expect(w).toEqual({ samples: 1, dropped: 1, causesDropped: 0 });
    expect(Number(sql.rows("SELECT COUNT(*) AS n FROM perf_keys WHERE token = ?", TOK)[0]!.n)).toBe(KEYS_MAX);
    // another app's list is its own
    expect((await recordTimings(sql.api, OTHER, batchOf({ source: "browser", spans: [request("GET", "/new/b", 5)] }), NOW)).samples).toBe(1);
    // a cap that is not a number is the default; 0 keeps nothing new
    expect((await recordTimings(d1().api, TOK, batchOf({ source: "browser", spans: [request("GET", "/x", 5)] }), NOW, Number.NaN)).samples).toBe(1);
    expect((await recordTimings(d1().api, TOK, batchOf({ source: "browser", spans: [request("GET", "/x", 5)] }), NOW, 0)).samples).toBe(0);
  });

  it("sweeps the lists of days before yesterday, and forgets them with the app", async () => {
    const sql = d1();
    for (const days of [0, 1, 2, 30]) await recordTimings(sql.api, TOK, batchOf({ source: "node", spans: [server("GET", "/a", 5)] }), ago(days));
    await sweepPerf(sql.api, NOW, 90);
    expect(sql.rows("SELECT DISTINCT day FROM perf_keys ORDER BY day").map((r) => r.day)).toEqual(["2026-12-04", "2026-12-05"]);
    expect(sum(sql)).toBe(4); // the histograms keep their 90 days
    await forgetPerf(sql.api, TOK);
    expect(sql.rows("SELECT * FROM perf_keys")).toEqual([]);
  });
});

describe("perf releases: new names per day and the cost of the order", () => {
  it("adds at most 50 new release names a day; the rest count under (older) until the next day", async () => {
    const sql = d1();
    for (let i = 0; i <= NEW_RELEASES_PER_DAY; i++) {
      await recordTimings(sql.api, TOK, batchOf({ source: "node", release: `n${i}`, spans: [server("GET", "/a", 5)] }), new Date(NOW.getTime() + i * 1000));
    }
    expect(Number(sql.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n)).toBe(NEW_RELEASES_PER_DAY);
    expect(sql.rows("SELECT release FROM perf_releases WHERE release = ?", `n${NEW_RELEASES_PER_DAY}`)).toEqual([]);
    expect(sum(sql, "release = ?", OLDER)).toBe(1);
    // a known name still moves its last sample on that day
    await recordTimings(sql.api, TOK, batchOf({ source: "node", release: "n0", spans: [server("GET", "/a", 5)] }), new Date(NOW.getTime() + 3_600_000));
    expect(sql.rows("SELECT last_seen FROM perf_releases WHERE release = 'n0'")).toEqual([{ last_seen: new Date(NOW.getTime() + 3_600_000).toISOString() }]);
    // the next day it is added, and it is the newest
    const tomorrow = new Date(NOW.getTime() + DAY);
    await recordTimings(sql.api, TOK, batchOf({ source: "node", release: `n${NEW_RELEASES_PER_DAY}`, spans: [server("GET", "/a", 5)] }), tomorrow);
    expect(sum(sql, "release = ?", `n${NEW_RELEASES_PER_DAY}`)).toBe(1);
    // a client that sends a new release name with every request adds rows and names a day only up to the limits
    const flood = d1();
    for (let i = 0; i < 300; i++) await recordTimings(flood.api, TOK, batchOf({ source: "node", release: `junk${i}`, spans: [server("GET", "/a", 5)] }), new Date(NOW.getTime() + i));
    expect(Number(flood.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n)).toBe(NEW_RELEASES_PER_DAY);
    expect(Number(flood.rows("SELECT COUNT(DISTINCT release) AS n FROM perf_hist")[0]!.n)).toBe(NEW_RELEASES_PER_DAY + 2); // '', the names, (older)
  });

  it("finds the newest releases through an index, not by sorting every name", async () => {
    const sql = d1();
    // every statement the module prepares, with its values, as the database would plan it
    const seen: { sql: string; params: unknown[] }[] = [];
    const wrap = (q: string, s: D1Stmt): D1Stmt => ({
      bind: (...v: unknown[]) => (seen.push({ sql: q, params: v }), wrap(q, s.bind(...v))),
      first: <T>() => s.first<T>(),
      all: <T>() => s.all<T>(),
      run: () => s.run(),
    });
    const db: D1Like = { prepare: (q) => wrap(q, sql.api.prepare(q)), batch: (stmts) => sql.api.batch(stmts) };
    await recordVitals(db, TOK, batchOf({ release: "web@1", vitals: [vital("LCP", 900, { target: "h1" })] }), NOW);
    await recordTimings(db, TOK, batchOf({ source: "node", release: "api@1", spans: [server("GET", "/a", 5)] }), NOW);
    await regressions(db, TOK, { now: NOW });
    const lines = seen.flatMap((s) => sql.rows(`EXPLAIN QUERY PLAN ${s.sql}`, ...s.params).map((r) => String(r.detail))).filter((d) => d.includes("perf_releases"));
    expect(lines.length).toBeGreaterThan(4);
    // a release's own row by its key, or the app's names in the order of the index; never all of them sorted
    for (const d of lines) expect(d).toMatch(/USING COVERING INDEX perf_releases_first \(token=\?(?: AND first_seen>\?)?\)|USING PRIMARY KEY \(token=\? AND release=\?\)/);
  });
});

describe("perf pageSpeed: a p75 just above a threshold", () => {
  it("is never shown rounded onto the threshold with the worse rating", async () => {
    const sql = d1();
    const put = sql.db.prepare("INSERT INTO perf_hist (token, scope, release, day, key, bucket, count, errors) VALUES (?, 'vital', '', '2026-12-05', ?, ?, ?, 0)");
    // 3,002 samples well under the edge and 1,001 just above it: the p75 is the 3,002.75th, just inside (edge, next]
    put.run(TOK, "/lcp\tLCP\t", bucketOf(1000), 3002);
    put.run(TOK, "/lcp\tLCP\t", bucketOf(2500.1), 1001);
    put.run(TOK, "/cls\tCLS\t", bucketOf(0.05, "cls"), 3002);
    put.run(TOK, "/cls\tCLS\t", bucketOf(0.1001, "cls"), 1001);
    expect(bucketBounds(bucketOf(2500.1)).lo).toBe(2500);
    const p = await pageSpeed(sql.api, TOK, { days: 1, now: NOW });
    const lcp = p.routes.find((r) => r.route === "/lcp")!.vitals[0]!;
    const cls = p.routes.find((r) => r.route === "/cls")!.vitals[0]!;
    // the estimate itself rounds to the edge
    const raw = quantile([{ bucket: bucketOf(1000), count: 3002 }, { bucket: bucketOf(2500.1), count: 1001 }], 0.75)!;
    expect(Math.round(raw * 10) / 10).toBe(2500);
    expect(raw).toBeGreaterThan(2500);
    expect(lcp).toMatchObject({ p75: 2500.1, rating: "needs-improvement" });
    expect(rate("LCP", lcp.p75)).toBe(lcp.rating);
    expect(cls).toMatchObject({ p75: 0.1001, rating: "needs-improvement" });
    expect(rate("CLS", cls.p75)).toBe(cls.rating);
  });
});

describe("perf scales: what a stored bucket number means", () => {
  it("keeps the bucket numbers rows were written with", () => {
    // these are stored in perf_hist: a change here makes every stored row mean another value
    expect([bucketOf(1), bucketOf(200), bucketOf(1000), bucketOf(2500), bucketOf(2500.1), bucketOf(60_000), bucketCount("log")]).toEqual([1, 63, 84, 96, 97, 135, 225]);
    expect([bucketOf(0.1, "cls"), bucketOf(0.25, "cls"), bucketCount("cls")]).toEqual([20, 50, 1001]);
  });
});

describe("perf writes: text that is not well-formed", () => {
  it("stores lone surrogates and NULs as text, so the day's list and the rows always agree", async () => {
    const sql = d1();
    const odd = ["/a\ud800b", "/c\u0000d", "/e\udc00", "/f g", '/h"i\\j', "/k\u{1F600}"];
    // through the cleaners, as the ingest route does it
    const body = {
      schema: INGEST_SCHEMA,
      source: "browser",
      release: "web\ud800@1",
      vitals: odd.map((r) => ({ name: "LCP", value: 1000, route: r, target: `div${r}`, scripts: [{ file: `a${r}.js`, fn: `f${r}`, ms: 3 }] })),
      spans: odd.map((r, i) => ({ traceId: `${"a".repeat(31)}${i}`, spanId: `${"b".repeat(15)}${i}`, name: "x", kind: "client", op: "http", ms: 5, attrs: { method: "GET", route: r } })),
    };
    const batch = readIngest(body, NOW.getTime())!;
    expect(batch.vitals.some((v) => /[\ud800-\udfff]/.test(v.route) && !/\u{1F600}/u.test(v.route))).toBe(true); // model.ts keeps them
    expect(await recordVitals(sql.api, TOK, batch, NOW)).toEqual({ samples: odd.length, dropped: 0, causesDropped: 0 });
    expect(await recordTimings(sql.api, TOK, batch, NOW)).toEqual({ samples: odd.length, dropped: 0, causesDropped: 0 });
    // and handed in as they are, as a careless adapter could
    const raw = batchOf({ release: "r\udc00", vitals: odd.map((r) => vital("LCP", 1000, { route: r, target: `div${r}` })) });
    expect(await recordVitals(sql.api, OTHER, raw, NOW)).toEqual({ samples: odd.length, dropped: 0, causesDropped: 0 });
    for (const table of ["perf_hist", "perf_keys"]) {
      for (const r of sql.rows(`SELECT key FROM ${table}`)) expect(String(r.key)).not.toMatch(/\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    }
    expect(Number(sql.rows("SELECT COUNT(*) AS n FROM perf_causes WHERE token = ?", OTHER)[0]!.n)).toBe(odd.length);
    expect(sum(sql, "token = ? AND release = 'r�'", OTHER)).toBe(odd.length);
    // a read finds them, and a route as a read returned it finds its own
    await loadVitals(sql.api, many(MIN_SAMPLES, () => vital("LCP", 1000, { route: "/a\ud800b" })), { token: OTHER });
    const p = await pageSpeed(sql.api, OTHER, { days: 1, now: NOW });
    expect(p.routes.map((r) => r.route)).toEqual(["/a�b"]);
    expect((await pageSpeed(sql.api, OTHER, { days: 1, route: p.routes[0]!.route, now: NOW })).routes[0]!.vitals[0]).toMatchObject({ samples: MIN_SAMPLES + 1, causes: [{ kind: "target", cause: "div/a�b", count: 1 }] });
  });
});

describe("perf releases: an old release that is still sent", () => {
  it("keeps its name past the 200, so its late samples are never taken for a new release", async () => {
    const sql = d1();
    const ins = sql.db.prepare("INSERT INTO perf_releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)");
    // "legacy" is the oldest release, and its clients still send; 205 newer ones were each seen only when they came out
    ins.run(TOK, "legacy", ago(80).toISOString(), ago(1).toISOString());
    for (let i = 0; i < 205; i++) {
      const at = new Date(ago(60).getTime() + i * 3_600_000).toISOString();
      ins.run(TOK, `v${i}`, at, at);
    }
    await sweepPerf(sql.api, NOW, 90);
    const names = sql.rows("SELECT release FROM perf_releases WHERE token = ? ORDER BY first_seen", TOK).map((r) => r.release);
    expect(names).toHaveLength(RELEASE_NAMES_MAX);
    expect(names[0]).toBe("legacy"); // seen most recently of all
    expect(names.slice(1, 3)).toEqual(["v6", "v7"]); // v0..v5 were seen longest ago
    // a late client of it: under (older), not a new release, and not compared with the newest
    await loadSpans(sql.api, many(60, () => server("GET", "/a", 100)), { release: "v204", now: ago(2) });
    await loadSpans(sql.api, many(60, () => server("GET", "/a", 900)), { release: "legacy", now: ago(1) });
    expect(sum(sql, "release = 'legacy'")).toBe(0);
    expect(sum(sql, "release = ?", OLDER)).toBe(60);
    expect(await regressions(sql.api, TOK, { now: NOW })).toEqual([]);
    // the 20 newest stay even when 200 others were seen later
    const busy = d1();
    const put = busy.db.prepare("INSERT INTO perf_releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < 20; i++) put.run(TOK, `new${i}`, ago(2).toISOString(), ago(2).toISOString());
    for (let i = 0; i < 230; i++) put.run(TOK, `old${i}`, ago(40).toISOString(), ago(1).toISOString());
    await sweepPerf(busy.api, NOW, 90);
    expect(Number(busy.rows("SELECT COUNT(*) AS n FROM perf_releases WHERE release LIKE 'new%'")[0]!.n)).toBe(20);
    expect(Number(busy.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n)).toBe(RELEASE_NAMES_MAX + RELEASES_MAX); // 200 seen latest, and the 20 newest
  });
});

describe("perf writes: a measurement that came with its trace and no route (Sentry 11's LCP, CLS and INP spans)", () => {
  const T = "771a43a4192642f0b136d5159a501700";
  const root: PSpan = { traceId: T, spanId: "a1b2c3d4e5f60718", name: "/checkout/:id", kind: "browser", op: "pageload", start: NOW.getTime() - 3000, ms: 1250, status: "ok", attrs: { route: "/checkout/:id" } };
  const lone = (name: PVital["name"], value: number, traceId = T): PVital => ({ name, value, route: "", traceId, ts: NOW.getTime() });
  const keys = (sql: ReturnType<typeof d1>) => sql.rows("SELECT DISTINCT key FROM perf_hist WHERE token = ? AND scope = 'vital' AND release = '' ORDER BY key", TOK).map((r) => String(r.key));

  it("takes the route of the page load in the same batch, with no read", async () => {
    const sql = d1();
    const { db, seen } = counted(sql.api);
    const w = await recordVitals(db, TOK, batchOf({ spans: [root], vitals: [lone("LCP", 812)] }), NOW);
    expect([w.samples, w.dropped]).toEqual([1, 0]);
    expect(keys(sql)).toEqual(["/checkout/:id\tLCP\t"]);
    expect(seen.trips).toBe(1); // the write only
  });

  it("takes the route of the trace the traces store kept from an earlier request, in one read", async () => {
    const sql = d1();
    await recordSpans(sql.api, TOK, batchOf({ spans: [root] }), NOW);
    const { db, seen } = counted(sql.api);
    const w = await recordVitals(db, TOK, batchOf({ vitals: [lone("LCP", 812), lone("CLS", 0.04), lone("INP", 120)] }), NOW);
    expect([w.samples, w.dropped]).toEqual([3, 0]);
    expect(keys(sql)).toEqual(["/checkout/:id\tCLS\t", "/checkout/:id\tINP\t", "/checkout/:id\tLCP\t"]);
    expect(seen.trips).toBe(2); // one read, one write
    // the trace id is used to find the route and kept nowhere in page speed
    for (const t of ["perf_hist", "perf_causes", "perf_keys"]) expect(JSON.stringify(sql.rows(`SELECT * FROM ${t}`)), t).not.toContain(T);
  });

  it("a trace of another app, or one not kept, gives no route: the measurement is dropped and counted", async () => {
    const sql = d1();
    await recordSpans(sql.api, OTHER, batchOf({ spans: [root] }), NOW);
    const w = await recordVitals(sql.api, TOK, batchOf({ vitals: [lone("LCP", 812), lone("LCP", 900, "0af7651916cd43dd8448eb211c80319c")] }), NOW);
    expect([w.samples, w.dropped]).toEqual([0, 2]);
    expect(keys(sql)).toEqual([]);
  });

  it("looks up at most TRACE_LOOKUPS_MAX traces in one call, with at most that many bound values and the key", async () => {
    const sql = d1();
    const { db, seen } = counted(sql.api);
    const ids = many(TRACE_LOOKUPS_MAX + 5, (i) => (i + 1).toString(16).padStart(32, "b"));
    const w = await recordVitals(db, TOK, batchOf({ vitals: ids.map((id) => lone("LCP", 500, id)) }), NOW);
    expect(w.dropped).toBe(ids.length);
    expect(seen.trips).toBe(1);
    expect(Math.max(...seen.binds)).toBe(TRACE_LOOKUPS_MAX + 1);
  });

  it("a failed read drops them and never throws", async () => {
    const sql = d1();
    const broken: D1Like = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("D1 down"); } }) }) as unknown as D1Stmt, batch: sql.api.batch };
    const w = await recordVitals(broken, TOK, batchOf({ vitals: [lone("LCP", 812)] }), NOW);
    expect([w.samples, w.dropped]).toEqual([0, 1]);
  });
});
