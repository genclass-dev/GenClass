// How often the measured checks of page speed are wrong, next to how often they are right (src/platform/perf.ts;
// AGENTS.md rule 1): releases that changed nothing are not reported as slower, a real slowdown is; a quiet page has no
// trend; what a busy server sends in one request is counted whole; a preview build is not a release to compare; and the
// daily sweep reads only what it deletes, in bounded calls. The samples are drawn, seeded, from a log-normal
// distribution (sigma 0.5 to 1, an assumption about page loads and requests).
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { emptyBatch, LIMITS } from "../src/platform/model.js";
import type { PBatch, PSpan, PVital } from "../src/platform/model.js";
import { bucketOf, OLDER, pageSpeed, recordTimings, recordVitals, REGRESSION_MIN_SAMPLES, regressions, RELEASES_MAX, slowRoutes, sweepPerf } from "../src/platform/perf.js";
import { d1 } from "./d1.js";

const TOK = "gc_perfperfperfperfperf01";
const OTHER = "gc_perfperfperfperfperf02";
const DAY = 86_400_000;
const NOW = new Date("2026-12-05T12:00:00Z");
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY);
const day = (d: Date): string => d.toISOString().slice(0, 10);

/** mulberry32: seeded, so every run draws the same samples. */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
const normal = (r: () => number): number => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

/** What an app of `pages` pages measures: five measurements on two devices, with a median and a spread. */
const MEASURED = [["LCP", 2200, 0.6], ["INP", 160, 0.8], ["FCP", 1500, 0.5], ["TTFB", 500, 0.7], ["FREEZE", 300, 1]] as const;

type Sql = ReturnType<typeof d1>;
/** `n` drawn samples of every key of an app, written as recordVitals would have: once for all releases, once by name. */
function fill(sql: Sql, r: () => number, o: { pages: number; n: number; at: Date; release?: string; times?: number }): number {
  const ins = sql.db.prepare("INSERT INTO perf_hist (token, scope, release, day, key, bucket, count, errors) VALUES (?, 'vital', ?, ?, ?, ?, ?, 0) ON CONFLICT DO UPDATE SET count = count + excluded.count");
  if (o.release) sql.db.prepare("INSERT INTO perf_releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)").run(TOK, o.release, o.at.toISOString(), o.at.toISOString());
  let keys = 0;
  sql.db.exec("BEGIN");
  for (let p = 0; p < o.pages; p++)
    for (const device of ["mobile", "desktop"])
      for (const [name, median, sigma] of MEASURED) {
        keys++;
        const cells = new Map<number, number>();
        for (let i = 0; i < o.n; i++) {
          const b = bucketOf(median * (o.times ?? 1) * Math.exp(sigma * normal(r)));
          cells.set(b, (cells.get(b) ?? 0) + 1);
        }
        for (const [b, n] of cells) for (const release of o.release ? ["", o.release] : [""]) ins.run(TOK, release, day(o.at), `/page${p}\t${name}\t${device}`, b, n);
      }
  sql.db.exec("COMMIT");
  return keys;
}

describe("perf regressions: false reports next to recall", () => {
  /** Releases with something reported, and the share of the keys reported, over `runs` deploys. */
  async function deploys(o: { runs: number; pages: number; before: number; after: number; times?: number; seed: number }): Promise<{ releases: number; keys: number }> {
    const r = rng(o.seed);
    let releases = 0;
    let hits = 0;
    let keys = 0;
    for (let i = 0; i < o.runs; i++) {
      const sql = d1();
      fill(sql, r, { pages: o.pages, n: o.before, at: ago(6), release: "v1" });
      keys += fill(sql, r, { pages: o.pages, n: o.after, at: ago(1), release: "v2", times: o.times });
      // the answer holds at most REGRESSIONS_MAX keys, so the recall is measured on a list shorter than that
      const found = await regressions(sql.api, TOK, { now: NOW });
      if (found.length) releases++;
      hits += found.length;
      sql.db.close();
    }
    return { releases, keys: hits / keys };
  }

  it("says nothing about 24 releases that changed nothing, over 30 pages each (300 comparisons a release)", async () => {
    expect((await deploys({ runs: 8, pages: 30, before: 1000, after: REGRESSION_MIN_SAMPLES, seed: 1 })).releases).toBe(0);
    expect((await deploys({ runs: 8, pages: 30, before: REGRESSION_MIN_SAMPLES, after: REGRESSION_MIN_SAMPLES, seed: 2 })).releases).toBe(0);
    expect((await deploys({ runs: 8, pages: 30, before: 400, after: 200, seed: 3 })).releases).toBe(0);
  }, 30_000);

  it("finds a page three times slower from the least samples on, and one half as slow again with 500", async () => {
    expect((await deploys({ runs: 4, pages: 9, before: REGRESSION_MIN_SAMPLES, after: REGRESSION_MIN_SAMPLES, times: 3, seed: 4 })).keys).toBeGreaterThan(0.9);
    expect((await deploys({ runs: 4, pages: 9, before: 500, after: 500, times: 1.5, seed: 5 })).keys).toBeGreaterThan(0.85);
  }, 30_000);
});

describe("perf trends: false reports next to recall", () => {
  /** The share of pages with a trend that says better or worse, and of request routes with a change, over `runs` periods. */
  async function periods(o: { runs: number; before: number; after: number; times?: number; seed: number }): Promise<{ vitals: number; routes: number }> {
    const r = rng(o.seed);
    let said = 0;
    let all = 0;
    let changed = 0;
    let routes = 0;
    for (let i = 0; i < o.runs; i++) {
      const sql = d1();
      fill(sql, r, { pages: 20, n: o.before, at: ago(9) });
      fill(sql, r, { pages: 20, n: o.after, at: ago(1), times: o.times });
      for (const p of (await pageSpeed(sql.api, TOK, { days: 7, now: NOW })).routes)
        for (const v of p.vitals) {
          all++;
          if (v.trend && v.trend.direction !== "same") said++;
        }
      sql.db.exec("UPDATE perf_hist SET scope = 'server'");
      for (const s of (await slowRoutes(sql.api, TOK, { days: 7, scope: "server", now: NOW })).routes) {
        routes++;
        if (s.changePct !== null && Math.abs(s.changePct) >= 5) changed++;
      }
      sql.db.close();
    }
    return { vitals: said / all, routes: changed / routes };
  }

  it("says better or worse of at most 1 in 100 pages that did not change, on a quiet site and on a busy one", async () => {
    for (const n of [21, 60, 400]) {
      const f = await periods({ runs: 10, before: n, after: n, seed: n });
      expect(f.vitals, `${n} loads a period`).toBeLessThanOrEqual(0.01);
      expect(f.routes, `${n} requests a period`).toBeLessThanOrEqual(0.01);
    }
  }, 30_000);

  it("still says that a page became half as slow again", async () => {
    const f = await periods({ runs: 3, before: 1000, after: 1000, times: 1.5, seed: 6 });
    expect(f.vitals).toBeGreaterThan(0.95);
    expect(f.routes).toBeGreaterThan(0.95);
  }, 30_000);
});

describe("perf sweep: bounded, and never a whole store", () => {
  const TABLES = ["perf_hist", "perf_causes", "perf_keys"];
  const count = (sql: Sql, table: string): number => Number(sql.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);
  /** The plan lines of every statement a call runs that read a store without the app's key. */
  async function scans(sql: Sql, run: (db: D1Like) => Promise<unknown>): Promise<string[]> {
    const seen = new Set<string>();
    await run({ prepare: (q): D1Stmt => (seen.add(q), sql.api.prepare(q)), batch: (s) => sql.api.batch(s) });
    expect(seen.size).toBeGreaterThan(5);
    return [...seen].flatMap((q) =>
      sql
        .rows(`EXPLAIN QUERY PLAN ${q}`)
        .map((r) => String(r.detail))
        .filter((l) => /^SCAN (perf_hist|perf_causes|perf_keys|h|k|c)\b/.test(l) || /^SEARCH (perf_hist|perf_causes|perf_keys|h|k|c)\b[^(]*\(token=\?\)$/.test(l))
        .map((l) => `${l} | ${q.slice(0, 120)}`),
    );
  }
  const vitals = (route: string, n: number): PVital[] => Array.from({ length: n }, (_, i) => ({ name: "LCP", value: 500 * 1.1 ** i, route, ts: NOW.getTime(), device: "desktop", target: `img.a${i}` }));
  const load = async (sql: Sql, token: string, at: Date, release?: string): Promise<void> => {
    const b: PBatch = { ...emptyBatch("browser", { release }), vitals: [...vitals("/a", 20), ...vitals("/b", 20)] };
    expect((await recordVitals(sql.api, token, b, at)).dropped).toBe(0);
  };

  it("no statement reads a store without the key of an app, a scope and a release", async () => {
    const sql = d1();
    for (const token of [TOK, OTHER]) for (const at of [200, 95, 1]) await load(sql, token, ago(at), `v${at}`);
    expect(await scans(sql, (db) => sweepPerf(db, NOW, 90))).toEqual([]);
  });

  it("deletes and moves at most `max` rows of a store a call, says when there is more, and ends where one call would", async () => {
    const one = d1();
    const many = d1();
    for (const sql of [one, many])
      for (const token of [TOK, OTHER]) {
        for (const at of [200, 95, 91, 90.2, 1]) await load(sql, token, ago(at), `v${at}`);
        for (let i = 0; i < RELEASES_MAX + 1; i++) await load(sql, token, ago(0.5 - i / 100), `n${i}`);
      }
    expect(await sweepPerf(one.api, NOW, 90)).toEqual({ more: false });
    let calls = 0;
    for (let more = true; more; calls++) {
      const before = TABLES.map((t) => count(many, t));
      ({ more } = await sweepPerf(many.api, NOW, 90, 25));
      TABLES.forEach((t, i) => expect(before[i]! - count(many, t), t).toBeLessThanOrEqual(t === "perf_hist" ? 50 : 25));
      expect(calls).toBeLessThan(200);
    }
    expect(calls).toBeGreaterThan(5);
    for (const t of [...TABLES, "perf_releases"]) expect(many.rows(`SELECT * FROM ${t} ORDER BY 1, 2, 3, 4`), t).toEqual(one.rows(`SELECT * FROM ${t} ORDER BY 1, 2, 3, 4`));
    // what is left: the kept days, every sample still counted once for all releases and once under a name or (older)
    expect(one.rows("SELECT MIN(day) AS d FROM perf_hist")[0]!.d).toBe(day(ago(90)));
    expect(one.rows("SELECT MIN(day) AS d FROM perf_causes")[0]!.d).toBe(one.rows("SELECT MIN(day) AS d FROM perf_hist")[0]!.d);
    expect(one.rows("SELECT SUM(count) AS n FROM perf_hist WHERE release = ''")).toEqual(one.rows("SELECT SUM(count) AS n FROM perf_hist WHERE release <> ''"));
    expect(Number(one.rows("SELECT SUM(count) AS n FROM perf_hist WHERE release = ?", OLDER)[0]!.n)).toBeGreaterThan(0);
  });
});

describe("perf writes: what a busy server sends is counted whole, and written once", () => {
  let seq = 0;
  const span = (route: string, ms: number, failed = false): PSpan => {
    const id = (++seq).toString(16).padStart(16, "0");
    return { traceId: id.padStart(32, "a"), spanId: id, name: `GET ${route}`, kind: "server", op: "http", start: NOW.getTime(), ms, status: failed ? "error" : "ok", attrs: { method: "GET", route } };
  };
  const timed = (spans: PSpan[], head: { release?: string; environment?: string } = {}): PBatch => ({ ...emptyBatch("node", { service: "api", ...head }), spans });

  it("500 requests on 12 routes, 2% failed and eight times slower: all counted, with their failures", async () => {
    const sql = d1();
    const r = rng(7);
    const all: { ms: number; failed: boolean }[] = [];
    for (let b = 0; b < 10; b++) {
      const spans = Array.from({ length: LIMITS.spans }, (_, i) => {
        const failed = r() < 0.02;
        const ms = 80 * Math.exp(0.6 * normal(r)) * (failed ? 8 : 1);
        all.push({ ms, failed });
        return span(`/r${i % 12}`, ms, failed);
      });
      expect(await recordTimings(sql.api, TOK, timed(spans, { release: "v1" }), NOW)).toEqual({ samples: LIMITS.spans, dropped: 0, causesDropped: 0 });
    }
    expect(Number(sql.rows("SELECT SUM(count) AS n FROM perf_hist WHERE release = ''")[0]!.n)).toBe(all.length);
    expect(Number(sql.rows("SELECT SUM(errors) AS n FROM perf_hist WHERE release = 'v1'")[0]!.n)).toBe(all.filter((x) => x.failed).length);
    const routes = (await slowRoutes(sql.api, TOK, { days: 1, scope: "server", now: NOW })).routes;
    expect(routes.reduce((n, x) => n + x.count, 0)).toBe(all.length);
  });

  it("the same routes again write their cells and the release's time, not the day's list once more", async () => {
    const sql = d1();
    const written = (): number => Number(sql.rows("SELECT total_changes() AS n")[0]!.n);
    const spans = Array.from({ length: 40 }, (_, i) => span(`/r${i % 20}`, i < 20 ? 100 : 200));
    let was = written();
    await recordTimings(sql.api, TOK, timed(spans, { release: "v1" }), NOW);
    expect(written() - was).toBe(1 + 2 * 20 + 2 * 40); // the release, 20 keys and 40 cells, each for all releases and by name
    was = written();
    expect((await recordTimings(sql.api, TOK, timed(spans, { release: "v1" }), new Date(NOW.getTime() + 5000))).samples).toBe(40);
    expect(written() - was).toBe(1 + 2 * 40);
  });

  it("preview builds never push the live release out of the comparison, and a developer's machine is not a release", async () => {
    const sql = d1();
    const load = (release: string, ms: number, environment: string | undefined, at: Date) => recordTimings(sql.api, TOK, timed(Array.from({ length: 120 }, () => span("/cart", ms)), { release, environment }), at);
    await load("prod-1", 1500, "production", ago(6));
    await load("prod-2", 5000, "production", ago(2));
    for (let i = 0; i < RELEASES_MAX + 5; i++) await load(`preview-${i}`, 900, i % 2 ? "vercel-preview" : "staging", ago(1.9 - i / 100));
    await load("next", 20_000, "development", ago(0.5));
    const found = await regressions(sql.api, TOK, { now: NOW });
    expect(found.map((r) => [r.release, r.previous])).toEqual([["prod-2", "prod-1"]]);
    expect(sql.rows("SELECT release FROM perf_releases ORDER BY release").map((r) => r.release)).toEqual(["prod-1", "prod-2"]);
    // a name that is not on the list, or none, is taken for the live one
    await load("eu-1", 1500, "eu-west", ago(0.4));
    await load("bare-1", 1500, undefined, ago(0.3));
    expect(sql.rows("SELECT COUNT(*) AS n FROM perf_releases")[0]!.n).toBe(4);
  });
});
