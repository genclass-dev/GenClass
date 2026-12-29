// Page speed and route latency with their causes, and regressions between releases (migration 0057). The ingest
// route gives it a cleaned batch (model.ts PBatch): its page-speed measurements (recordVitals) and its timed requests
// (recordTimings) are counted into histograms per day; the dashboard reads a p75 per page and measurement with its
// rating, trend and causes (pageSpeed), the percentiles of server routes and of the browser's requests (slowRoutes),
// and what got slower with the newest release (regressions).
//
// Invariants:
// - Only counts are kept, and only of what model.ts kept of a record. Nothing is scrubbed again here.
// - Histograms add up: a write never reads a counter first. Every counter is one INSERT ... ON CONFLICT DO UPDATE SET
//   count = count + excluded.count, and one call is one db.batch (one transaction, one round trip).
// - The work of a write is bounded whatever the batch holds: at most LIMITS.vitals measurements and LIMITS.spans spans
//   are looked at, at most HIST_ROWS_MAX (500, one per span) distinct (scope, key, bucket) cells and CAUSE_ROWS_MAX
//   (40) cause rows are written per call, and what is past a limit is dropped and counted in the answer (PerfWrite). A
//   cell is one row for all releases and one more for the batch's release. Statements per call: recordVitals at most 7
//   (1 release, 2 list, 1 histogram, 3 causes), recordTimings at most 4 (1 release, 2 list, 1 histogram), none at all
//   when nothing counts. recordVitals reads traces once before that when a measurement came with its trace and no route
//   (routeVitals, at most TRACE_LOOKUPS_MAX traces). The release's statement reads at most RELEASES_MAX + NEW_RELEASES_PER_DAY index entries.
// - The per-app cap. What an app may add per UTC day is a list (perf_keys) of at most `cap` (KEYS_MAX, 10,000, by
//   default; a parameter) entries: a histogram key under one release copy ('' for all releases, or the release it was
//   written under), or a cause. What is on the day's list is always counted; a new entry joins while the list, with the
//   new ones before it, fits the cap: first every key for all releases, then the release copies, then the causes, in
//   the order of the call. That is decided in the statement that writes the list, so calls at the same time never pass
//   the cap between them; the count of the list is read only when an entry is new. A cell or a cause is written only
//   when its entry is on the list (a cause also needs its measurement's key there), and what was not is counted in the
//   answer. So an app's rows of a day are at most `cap` keys and causes, each key with at most its scale's buckets,
//   and at most NEW_RELEASES_PER_DAY (50) new release names a day are added.
// - Scales (bucketOf, bucketBounds). A bucket holds the values above its lower edge up to and including its upper
//   edge; bucket 0 holds exactly 0. The scales are part of what is stored: a change to LOG_STEPS, LOG_TOP,
//   CLS_PER_ONE or THRESHOLDS changes what every stored bucket number means, so it needs new rows, never new code
//   over old rows.
//   "log", for milliseconds (and megabytes and counts): the edges are 2^(k/8) for k = 0..216, rounded to 0.001, so
//   the base is 2^(1/8) = 1.0905 and the last edge is 2^27 ms (about 37 hours; a larger value counts in the last
//   bucket). An estimate lies in the same bucket as the exact value (the nearest-rank quantile), so it is off by less
//   than 9.1% of it, and by less than 1 ms under 1 ms. The Web Vitals thresholds (THRESHOLDS) are edges too: a rating
//   made from an estimate is the rating of the exact value.
//   "cls", for CLS: steps of 0.005 up to 5 (a larger score counts in the last bucket). An estimate is off by less
//   than 0.005, and 0.1 and 0.25 are edges.
//   A read gives a value to 0.1 ms (CLS to 0.0001), which adds at most half of that to the error above; a p75 that
//   pageSpeed rates is never shown rounded onto a threshold it lies above (it shows one step more).
// - Releases. The batch's release gets its own copy of every cell while it is one of the app's RELEASES_MAX (20)
//   newest by first sample; a sample of any other release, or of a new one past the day's NEW_RELEASES_PER_DAY,
//   counts under OLDER ("(older)"), and the daily sweep moves the rows of a release that left the newest 20 there
//   (until then, more than 20 names can hold rows; reads compare only the newest 20). A release named "(older)" is
//   not kept by name, nor is one of an environment nobody visits (NOT_LIVE: development, preview, staging).
// - Reads are bounded: pageSpeed is 2 round trips (at most ROUTES_MAX routes), slowRoutes 1 (at most SLOW_MAX
//   keys), regressions 1 (at most REGRESSION_KEYS_MAX keys compared, REGRESSIONS_MAX listed). The database picks
//   each percentile's bucket; no read returns a histogram.
// - The sweep goes by app, scope and release name and deletes at most PERF_SWEEP_MAX (20,000) rows of a store a call,
//   in 2 round trips; forgetPerf is one db.batch of 4 statements.
// - Ratings and regressions are measured checks: fixed thresholds on measured numbers, the same answer for the same
//   rows. Ratings use the standard thresholds at the p75 (THRESHOLDS; a value on a threshold gets the better
//   rating), for a route and measurement with at least MIN_SAMPLES (20) samples. A trend is "same" under
//   TREND_FLAT_PCT (5%) of change, and none is given for a change under TREND_Z (3) standard errors; when every sample
//   sits on one value, a move across a bucket's edge shows as a change of up to 9%. A regression (regressions, isRegression) is the newest release with at least
//   REGRESSION_MIN_SAMPLES (100) samples on a key against the release before it with as many on the same key, over
//   REGRESSION_DAYS (30): its p75 is worse by REGRESSION_PCT (20%) or more, by at least REGRESSION_STEP_MS
//   (100 ms; REGRESSION_STEP_CLS, 0.05, for CLS), and by more than REGRESSION_Z (4) standard errors (clear). Both sides are estimates, each within its scale's error. MEM and
//   RENDERS are not compared (no step is defined for them).
// - How often the regression check is wrong, next to how often it is right (simulated, 2026-12-29: samples drawn
//   independently from a log-normal distribution, sigma 0.5 to 1; 30 pages, 2 devices, 5 measurements, so 300
//   comparisons a release). Releases that changed nothing and had something reported: 5 of 500 with 1,000 samples
//   before and 100 after, 2 of 200 when looked at 7 times while the samples grew from 100 to 800; without the standard
//   errors it was every one. Slowdowns reported, by page and measurement: 3 times slower 97% with 100 samples a side;
//   1.5 times slower 12% with 100 a side, 50% with 200, 93% with 500. Real page loads are not independent (one visitor,
//   one bad hour of a network), so the true rate of false reports is higher than the simulated one; it was not measured.
// - What counts: every page-speed measurement of a known name with a value; a span of kind server with a route (or
//   named by method and path); a browser's HTTP request with a route (recordTimings says which spans those are).
// - Time is the `now` passed in: a sample counts on the UTC day the collector received it.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { cleanRoute, LIMITS, VITALS } from "./model.js";
import type { PBatch, PSpan, PVital } from "./model.js";

// --------------------------------------------------------------------------------------------- limits and thresholds

/**
 * Distinct (scope, key, bucket) cells one call writes: one for every span a batch can hold, so that none is left out.
 * With fewer, the samples that need a cell of their own are lost first, and those are the rare slow ones.
 */
export const HIST_ROWS_MAX: number = LIMITS.spans;
/** Cause rows one call writes; a cause that needs one more is dropped and counted. */
export const CAUSE_ROWS_MAX = 40;
/** Releases an app's histograms keep by name: the newest by first sample. */
export const RELEASES_MAX = 20;
/** The release that samples of every older release count under. */
export const OLDER = "(older)";
/**
 * Release names kept per app after a sweep, those seen most recently (and the RELEASES_MAX newest besides), so that a
 * late sample of an old release is not taken for a new one.
 */
export const RELEASE_NAMES_MAX = 200;
/** New release names an app may add per UTC day; a sample of a release past it counts under OLDER that day. */
export const NEW_RELEASES_PER_DAY = 50;
/**
 * The per-app cap: entries an app may add to its list for a UTC day (perf_keys), by default. An entry is a histogram
 * key under one release copy ('' or the release it was written under) or a cause; a cell or a cause whose entry is
 * not on the day's list is not written.
 */
export const KEYS_MAX = 10_000;
/** Samples a route's measurement needs in the period before pageSpeed lists it, and a period needs for a trend. */
export const MIN_SAMPLES = 20;
/** Routes pageSpeed lists: the ones with the most samples. */
export const ROUTES_MAX = 50;
/** Keys slowRoutes lists: the ones with the most samples. */
export const SLOW_MAX = 100;
/** Causes listed for a route's measurement. */
export const CAUSES_SHOWN = 3;
/** Parts of a route's measurement listed, the largest first. */
export const PARTS_SHOWN = 8;
/** A change under this share of the earlier value is "same". */
export const TREND_FLAT_PCT = 5;
/** The longest period a read covers, in days. */
export const DAYS_MAX = 366;
/** Samples a release needs on a key before regressions compares it. */
export const REGRESSION_MIN_SAMPLES = 100;
/**
 * How far apart two p75s must lie to be told apart, in standard errors (clear): 4 for a release that got slower, which
 * is looked for on every page, device and measurement at once and sent as an alert; 3 for a trend.
 */
export const REGRESSION_Z = 4;
export const TREND_Z = 3;
/** A regression is a p75 worse by this share or more, and by at least the step below. */
export const REGRESSION_PCT = 20;
/** The least a duration's p75 must grow by, in milliseconds, to be a regression. */
export const REGRESSION_STEP_MS = 100;
/** The least a CLS p75 must grow by to be a regression. */
export const REGRESSION_STEP_CLS = 0.05;
/** The days of samples regressions compares, when none are given. */
export const REGRESSION_DAYS = 30;
/** Regressions one read returns: the largest changes. */
export const REGRESSIONS_MAX = 100;
/** Keys regressions compares in one read: those with the most samples. */
export const REGRESSION_KEYS_MAX = 1000;

/** The Web Vitals thresholds at the p75: up to the first is good, above the second is poor (web.dev). */
export const THRESHOLDS = {
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [0.1, 0.25],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
} as const;

/** A measurement's p75 by the Web Vitals thresholds. */
export type Rating = "good" | "needs-improvement" | "poor";
/** What a histogram counts: page-speed measurements, server routes, or the requests a browser makes. */
export type PerfScope = "vital" | "server" | "browser";
/** A page-speed measurement's name, as model.ts keeps it. */
export type VitalName = (typeof VITALS)[number];
/** A histogram's scale: logarithmic for milliseconds (and megabytes and counts), linear for CLS. */
export type Scale = "log" | "cls";

/** The rating of a measurement's p75 by the standard thresholds; null for a measurement that has none. */
export function rate(name: string, value: number): Rating | null {
  const t = Object.hasOwn(THRESHOLDS, name) ? THRESHOLDS[name as keyof typeof THRESHOLDS] : undefined;
  if (!t || !Number.isFinite(value)) return null;
  return value > t[1] ? "poor" : value > t[0] ? "needs-improvement" : "good";
}

const EPS = 1e-9;

/**
 * Whether a p75 that went from `before` to `after` is a regression: worse by REGRESSION_PCT or more and by at least
 * the scale's step (100 ms, or 0.05 for CLS). A value on a threshold counts.
 */
export function isRegression(before: number, after: number, scale: Scale = "log"): boolean {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before < 0) return false;
  const diff = after - before;
  const step = scale === "cls" ? REGRESSION_STEP_CLS : REGRESSION_STEP_MS;
  return diff + EPS >= step && diff * 100 + EPS >= before * REGRESSION_PCT;
}

// --------------------------------------------------------------------------------------------- scales

const LOG_STEPS = 8; // buckets per doubling: the base is 2^(1/8)
const LOG_TOP = 27; // the last edge is 2^27 ms
/** The upper edge of every "log" bucket, by its number; bucket 0 is exactly 0. */
const LOG_EDGES: readonly number[] = (() => {
  const set = new Set<number>([0]);
  for (let k = 0; k <= LOG_STEPS * LOG_TOP; k++) set.add(Math.round(2 ** (k / LOG_STEPS) * 1000) / 1000);
  for (const [name, t] of Object.entries(THRESHOLDS)) if (name !== "CLS") for (const edge of t) set.add(edge);
  return [...set].sort((a, b) => a - b);
})();
const CLS_PER_ONE = 200; // buckets per 1.0 of CLS: steps of 0.005
const CLS_LAST = 5 * CLS_PER_ONE;

/** How many buckets a scale has (bucket numbers run from 0 to one less). */
export const bucketCount = (scale: Scale = "log"): number => (scale === "cls" ? CLS_LAST + 1 : LOG_EDGES.length);

/** The bucket a value counts in. 0 for a value that is 0, below 0 or not a number; the last one for a value past the scale. */
export function bucketOf(value: number, scale: Scale = "log"): number {
  if (!(value > 0)) return 0;
  // CLS in whole ten-thousandths (as model.ts keeps it), so that a value on an edge is in the bucket below the edge
  if (scale === "cls") return Math.min(CLS_LAST, Math.ceil(Math.round(value * 10_000) / (10_000 / CLS_PER_ONE)));
  let lo = 1;
  let hi = LOG_EDGES.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (LOG_EDGES[mid]! >= value) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The values a bucket holds: above `lo`, up to and including `hi`. Bucket 0 holds exactly 0. */
export function bucketBounds(bucket: number, scale: Scale = "log"): { lo: number; hi: number } {
  const last = bucketCount(scale) - 1;
  const b = Number.isFinite(bucket) ? Math.min(last, Math.max(0, Math.floor(bucket))) : 0;
  if (b === 0) return { lo: 0, hi: 0 };
  return scale === "cls" ? { lo: (b - 1) / CLS_PER_ONE, hi: b / CLS_PER_ONE } : { lo: LOG_EDGES[b - 1]!, hi: LOG_EDGES[b]! };
}

/** The scale of a key: CLS has its own, everything else is on the logarithmic one. */
export const scaleOf = (scope: PerfScope, key: string): Scale => (scope === "vital" && key.split(TAB)[1] === "CLS" ? "cls" : "log");

/** The value at `rank` samples into a histogram, when `before` samples lie under a bucket that holds `count`. */
function within(scale: Scale, bucket: number, count: number, before: number, rank: number): number {
  const { lo, hi } = bucketBounds(bucket, scale);
  const frac = count > 0 ? Math.min(1, Math.max(0, (rank - before) / count)) : 1;
  return Math.min(hi, lo + (hi - lo) * frac);
}

/** One bucket of a histogram: its number on the scale and how many samples fell in it. */
export interface HistBucket {
  bucket: number;
  count: number;
}

/**
 * The q-quantile (0 to 1) of a histogram, as a value on its scale: the bucket that holds the sample of rank q × n,
 * and a straight line inside it. It lies in the bucket of the exact value. null for an empty histogram or a q that
 * is not a number. Pure: the order of `buckets` does not matter, and a bucket may be listed more than once.
 */
export function quantile(buckets: readonly HistBucket[], q: number, scale: Scale = "log"): number | null {
  if (!Array.isArray(buckets) || typeof q !== "number" || Number.isNaN(q)) return null;
  const sum = new Map<number, number>();
  let total = 0;
  for (const b of buckets) {
    if (!b || !Number.isFinite(b.bucket) || !Number.isFinite(b.count) || b.count <= 0) continue;
    const id = Math.max(0, Math.floor(b.bucket));
    sum.set(id, (sum.get(id) ?? 0) + b.count);
    total += b.count;
  }
  if (!(total > 0)) return null;
  const rank = Math.min(1, Math.max(0, q)) * total;
  const sorted = [...sum].sort((a, b) => a[0] - b[0]);
  let before = 0;
  for (const [bucket, count] of sorted) {
    if (before + count >= rank) return within(scale, bucket, count, before, rank);
    before += count;
  }
  const [bucket, count] = sorted[sorted.length - 1]!;
  return within(scale, bucket, count, total - count, rank);
}

// --------------------------------------------------------------------------------------------- small helpers

const TAB = "\t";
const VITAL_SET: ReadonlySet<string> = new Set(VITALS);
const DEVICES: ReadonlySet<string> = new Set(["mobile", "tablet", "desktop"]);
/** The measurements regressions compares: the durations and CLS (megabytes and render counts have no step). */
const COMPARED: ReadonlySet<string> = new Set(["LCP", "INP", "CLS", "FCP", "TTFB", "FREEZE"]);

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const dayBefore = (now: Date, days: number): string => dayOf(new Date(now.getTime() - days * 86_400_000));
const clampDays = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(DAYS_MAX, Math.max(1, Math.floor(v))) : 7);
/** A UTF-16 surrogate without its pair: not text, so it is stored as U+FFFD. One character of look-around. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
/**
 * A part of a key as it is stored: a tab separates the parts, so one inside a part becomes a space (model.ts leaves
 * none), and so does a NUL; a lone surrogate becomes U+FFFD. So a key reads back exactly as it was written, whether
 * it went to the database as a bound value or inside the day's list (JSON), and the two always match.
 */
const keyPart = (s: string): string => (/[\t\u0000\ud800-\udfff]/.test(s) ? s.replace(/[\t\u0000]/g, " ").replace(LONE_SURROGATE, "\ufffd") : s);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const amount = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const shown = (v: number, scale: Scale): number => (scale === "cls" ? Math.round(v * 10_000) / 10_000 : Math.round(v * 10) / 10);
const pct = (before: number, after: number): number | null => (before > 0 ? Math.round(((after - before) / before) * 1000) / 10 : null);
const unitOf = (name: string): "ms" | "score" | "MB" | "count" => (name === "CLS" ? "score" : name === "MEM" ? "MB" : name === "RENDERS" ? "count" : "ms");

// --------------------------------------------------------------------------------------------- writes

/** What a write did: samples counted, and what a limit left out. */
export interface PerfWrite {
  /** Samples counted into a histogram. */
  samples: number;
  /** Samples not counted: past the batch's or the call's limit, past the app's cap for the day, or without a usable value. */
  dropped: number;
  /** Causes that were not kept: past the call's limit or the app's cap for the day (recordVitals only). */
  causesDropped: number;
}

interface Cell {
  scope: PerfScope;
  key: string;
  bucket: number;
  count: number;
  errors: number;
}

/** One more sample in a cell; false when it needs a cell past the limit. */
function addCell(cells: Map<string, Cell>, scope: PerfScope, key: string, bucket: number, failed: boolean): boolean {
  const id = `${scope}\u0000${key}\u0000${bucket}`;
  const cell = cells.get(id);
  if (cell) {
    cell.count++;
    if (failed) cell.errors++;
    return true;
  }
  if (cells.size >= HIST_ROWS_MAX) return false;
  cells.set(id, { scope, key, bucket, count: 1, errors: failed ? 1 : 0 });
  return true;
}

/**
 * Environments nobody visits, by the names hosts and SDKs give them (Vercel's Sentry integration says "vercel-preview").
 * Their samples count, but not under a release: a preview build per commit would push the release that is live out of
 * the RELEASES_MAX newest, and a developer's own machine would read as a slow release. An environment of any other
 * name, or none, is taken for the live one.
 */
const NOT_LIVE = /^(?:[a-z]{1,20}-)?(?:dev|development|local|localhost|test|testing|ci|preview|staging|stage|qa)$/i;
/** The batch's release as histograms keep it (as keyPart stores text): null without one, for one named like the fold, and for one that is not live. */
const releaseOf = (batch: PBatch): string | null => {
  if (NOT_LIVE.test(text(batch.environment))) return null;
  const r = typeof batch.release === "string" ? keyPart(batch.release) : "";
  return r && r !== OLDER ? r : null;
};

/**
 * The release's name with the time of its first and latest sample. A name the app has not sent before is added only
 * while fewer than NEW_RELEASES_PER_DAY names were first seen on the same UTC day; past that it is not known, so its
 * samples count under OLDER (histStmts).
 */
function releaseStmt(db: D1Like, token: string, release: string, now: Date): D1Stmt {
  return db
    .prepare(
      "INSERT INTO perf_releases (token, release, first_seen, last_seen) SELECT ?1, ?2, ?3, ?3 " +
        "WHERE EXISTS (SELECT 1 FROM perf_releases WHERE token = ?1 AND release = ?2) " +
        "OR (SELECT count(*) FROM perf_releases WHERE token = ?1 AND first_seen >= ?4) < ?5 " +
        "ON CONFLICT (token, release) DO UPDATE SET last_seen = excluded.last_seen WHERE excluded.last_seen > perf_releases.last_seen",
    )
    .bind(token, release, now.toISOString(), `${dayOf(now)}T00:00:00.000Z`, NEW_RELEASES_PER_DAY);
}

/** The app's newest releases by first sample: the ones kept by name (index perf_releases_first). */
const NEWEST = `SELECT release FROM perf_releases WHERE token = ?1 ORDER BY first_seen DESC, release DESC LIMIT ${RELEASES_MAX}`;
const HIST_UPSERT = " ON CONFLICT (token, scope, release, day, key, bucket) DO UPDATE SET count = count + excluded.count, errors = errors + excluded.errors";
/**
 * The release copies a cell is written under, as a subquery of (release, rk): '' (rk 0) and, with the batch's release
 * in parameter `p`, its name while it is one of the newest, else OLDER (rk 1). The list and the cells use the same.
 */
const releasesSql = (p: number | null): string =>
  p === null ? "(SELECT '' AS release, 0 AS rk)" : `(SELECT '' AS release, 0 AS rk UNION ALL SELECT CASE WHEN ?${p} IN (${NEWEST}) THEN ?${p} ELSE '${OLDER}' END, 1)`;
/** An entry of the day's list (perf_keys), as a cell or a cause statement checks it. */
const ON_LIST = (scope: string, release: string, key: string): string =>
  `EXISTS (SELECT 1 FROM perf_keys AS k WHERE k.token = ?1 AND k.day = ?2 AND k.scope = ${scope} AND k.release = ${release} AND k.key = ${key})`;

/** One entry offered to the day's list: a histogram key (written under each release copy) or a cause. */
interface Entry {
  scope: PerfScope | "cause";
  key: string;
  /** Samples (a cause: measurements) of this call under it. */
  n: number;
}

/**
 * The day's list (perf_keys) with this call's new entries: one joins while the list, with the new ones before it, is
 * no longer than `cap`; one on the list is not written again. The order: every key once for all releases, then every
 * release copy, then the causes, each in the order of the call. Decided in this statement, so calls at the same time
 * never pass the cap between them. The entries go as one JSON value (5 bound values at most).
 */
function listStmt(db: D1Like, token: string, day: string, release: string | null, entries: string, cap: number): D1Stmt {
  const params: unknown[] = [token, day, cap, entries];
  if (release !== null) params.push(release);
  return db
    .prepare(
      `WITH r AS ${releasesSql(release === null ? null : 5)}, ` +
        "e AS (SELECT json_extract(j.value, '$[0]') AS scope, json_extract(j.value, '$[1]') AS key, json_extract(j.value, '$[2]') AS n, j.key AS ord FROM json_each(?4) AS j), " +
        `c AS (SELECT e.scope, r.release, e.key, e.n, e.scope = 'cause' AS late, r.rk, e.ord FROM e JOIN r ON e.scope <> 'cause' OR r.rk = 0 WHERE NOT ${ON_LIST("e.scope", "r.release", "e.key")}), ` +
        "f AS (SELECT scope, release, key, n, ROW_NUMBER() OVER (ORDER BY late, rk, ord) AS fresh FROM c) " +
        "INSERT INTO perf_keys (token, day, scope, release, key, n) SELECT ?1, ?2, scope, release, key, n FROM f " +
        "WHERE fresh + (SELECT count(*) FROM perf_keys WHERE token = ?1 AND day = ?2) <= ?3 ON CONFLICT DO NOTHING",
    )
    .bind(...params);
}

/** Which of the call's entries are on the day's list for all releases, by their place in the call (after listStmt). */
const listedStmt = (db: D1Like, token: string, day: string, entries: string): D1Stmt =>
  db.prepare(`SELECT j.key AS i FROM json_each(?3) AS j WHERE ${ON_LIST("json_extract(j.value, '$[0]')", "''", "json_extract(j.value, '$[1]')")}`).bind(token, day, entries);

/** The rows a statement of a db.batch returned (RETURNING); none when it returned no list. */
const rowsOf = (out: unknown): Record<string, unknown>[] => {
  const r = (out as { results?: unknown } | null)?.results;
  return Array.isArray(r) ? (r as Record<string, unknown>[]) : [];
};
const entryId = (scope: string, key: string): string => `${scope}\u0000${key}`;
/** The cap a call was given: a whole number of at least 0, else KEYS_MAX. */
const capOf = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : KEYS_MAX);

/**
 * The cells as one upsert: each cell once for all releases ('') and, with a release, once more under its name while it
 * is one of the newest (else under OLDER), each only when its entry is on the day's list. The cells go as one JSON
 * value (4 bound values at most).
 */
function histStmt(db: D1Like, token: string, day: string, release: string | null, cells: Cell[]): D1Stmt {
  const params: unknown[] = [token, day, JSON.stringify(cells.map((c) => [c.scope, c.key, c.bucket, c.count, c.errors]))];
  if (release !== null) params.push(release);
  const v = (i: number): string => `json_extract(j.value, '$[${i}]')`;
  return db
    .prepare(
      `INSERT INTO perf_hist (token, scope, release, day, key, bucket, count, errors) SELECT ?1, ${v(0)}, r.release, ?2, ${v(1)}, ${v(2)}, ${v(3)}, ${v(4)} ` +
        `FROM json_each(?3) AS j CROSS JOIN ${releasesSql(release === null ? null : 4)} AS r WHERE ${ON_LIST(v(0), "r.release", v(1))}` +
        HIST_UPSERT,
    )
    .bind(...params);
}

interface Cause {
  route: string;
  name: string;
  device: string;
  kind: "target" | "script" | "file" | "part";
  cause: string;
  count: number;
  total: number;
}

/** A cause's entry on the day's list: route TAB name TAB device TAB kind TAB cause. */
const causeKey = (c: Cause): string => `${c.route}${TAB}${c.name}${TAB}${c.device}${TAB}${c.kind}${TAB}${c.cause}`;
const C = "v.column";
/** The same two keys in SQL, from a cause row's columns (route, name, device, kind, cause). */
const CAUSE_KEY_SQL = `${C}1 || char(9) || ${C}2 || char(9) || ${C}3 || char(9) || ${C}4 || char(9) || ${C}5`;
const VITAL_KEY_SQL = `${C}1 || char(9) || ${C}2 || char(9) || ${C}3`;

/**
 * The causes as upserts, each only when it and its measurement's key are on the day's list: 7 bound values per row
 * and at most 100 per statement.
 */
function causeStmts(db: D1Like, token: string, day: string, causes: Cause[]): D1Stmt[] {
  const perStmt = Math.floor((100 - 2) / 7);
  const out: D1Stmt[] = [];
  for (let i = 0; i < causes.length; i += perStmt) {
    const params: unknown[] = [token, day];
    const rows: string[] = [];
    for (const c of causes.slice(i, i + perStmt)) {
      const n = params.length;
      rows.push(`(?${n + 1}, ?${n + 2}, ?${n + 3}, ?${n + 4}, ?${n + 5}, ?${n + 6}, ?${n + 7})`);
      params.push(c.route, c.name, c.device, c.kind, c.cause, c.count, c.total);
    }
    out.push(
      db
        .prepare(
          "INSERT INTO perf_causes (token, route, day, name, device, kind, cause, count, total) " +
            `SELECT ?1, ${C}1, ?2, ${C}2, ${C}3, ${C}4, ${C}5, ${C}6, ${C}7 FROM (VALUES ${rows.join(", ")}) AS v ` +
            `WHERE ${ON_LIST("'cause'", "''", CAUSE_KEY_SQL)} AND ${ON_LIST("'vital'", "''", VITAL_KEY_SQL)} ` +
            "ON CONFLICT (token, route, day, name, device, kind, cause) DO UPDATE SET count = count + excluded.count, total = total + excluded.total",
        )
        .bind(...params),
    );
  }
  return out;
}

/**
 * One call's writes as one db.batch: the release's name, the day's list, the cells and the causes. What the list did
 * not take is counted: the samples of a key that is not on it, and the causes not written (a cause is written when it
 * and its measurement's key are on it).
 */
async function write(db: D1Like, token: string, batch: PBatch, now: Date, cells: Cell[], causes: Cause[], cap: number): Promise<{ dropped: number; causesDropped: number }> {
  const day = dayOf(now);
  const release = releaseOf(batch);
  const keys = new Map<string, Entry>();
  for (const c of cells) {
    const id = `${c.scope}\u0000${c.key}`;
    const e = keys.get(id);
    if (e) e.n += c.count;
    else keys.set(id, { scope: c.scope, key: c.key, n: c.count });
  }
  const entries: Entry[] = [...keys.values(), ...causes.map((c): Entry => ({ scope: "cause", key: causeKey(c), n: c.count }))];
  const list = JSON.stringify(entries.map((e) => [e.scope, e.key, e.n]));
  const head = release === null ? [] : [releaseStmt(db, token, release, now)];
  const out = await db.batch([...head, listStmt(db, token, day, release, list, cap), listedStmt(db, token, day, list), histStmt(db, token, day, release, cells), ...causeStmts(db, token, day, causes)]);
  const listed = new Set<string>();
  for (const r of rowsOf(out[head.length + 1])) {
    const e = entries[num(r.i)];
    if (e) listed.add(entryId(e.scope, e.key));
  }
  let dropped = 0;
  for (const e of keys.values()) if (!listed.has(entryId(e.scope, e.key))) dropped += e.n;
  let causesDropped = 0;
  for (const c of causes) {
    if (!listed.has(entryId("cause", causeKey(c))) || !listed.has(entryId("vital", `${c.route}${TAB}${c.name}${TAB}${c.device}`))) causesDropped += c.count;
  }
  return { dropped, causesDropped };
}

/**
 * Counts a batch's page-speed measurements: each into the histogram of its route, name and device, and what was
 * behind it (its parts, its element, its file, the first 3 scripts that held the page up) into the causes of its
 * route, name and device. A cause is counted only with a measurement that was. A key or a cause that is not on the
 * app's list for the day and does not fit under `cap` (KEYS_MAX by default) is not written, and counted. One db.batch
 * of at most 7 statements; no round trip when the batch has no usable measurement.
 */
export async function recordVitals(db: D1Like, token: string, batch: PBatch, now: Date, cap: number = KEYS_MAX): Promise<PerfWrite> {
  const list = await routeVitals(db, token, batch);
  const cells = new Map<string, Cell>();
  const causes = new Map<string, Cause>();
  const looked = Math.min(list.length, LIMITS.vitals);
  let samples = 0;
  let dropped = list.length - looked;
  let causesDropped = 0;
  const cause = (route: string, name: string, device: string, kind: Cause["kind"], what: string, total: number): void => {
    const id = `${route}\u0000${name}\u0000${device}\u0000${kind}\u0000${what}`;
    const c = causes.get(id);
    if (c) {
      c.count++;
      c.total += total;
    } else if (causes.size < CAUSE_ROWS_MAX) causes.set(id, { route, name, device, kind, cause: what, count: 1, total });
    else causesDropped++;
  };
  for (let i = 0; i < looked; i++) {
    const v = list[i];
    const value = amount(v?.value);
    if (!v || !VITAL_SET.has(v.name) || value === undefined || !text(v.route)) {
      dropped++;
      continue;
    }
    const route = keyPart(v.route);
    const device = DEVICES.has(text(v.device)) ? text(v.device) : "";
    const key = `${route}${TAB}${v.name}${TAB}${device}`;
    if (!addCell(cells, "vital", key, bucketOf(value, v.name === "CLS" ? "cls" : "log"), false)) {
      dropped++;
      continue;
    }
    samples++;
    // the parts first: they are few names, and they say which part of the time dominates
    if (v.parts && typeof v.parts === "object") {
      let parts = 0;
      for (const part in v.parts) {
        if (parts++ >= 6) break;
        const t = Object.hasOwn(v.parts, part) ? amount(v.parts[part]) : undefined;
        if (part && t !== undefined) cause(route, v.name, device, "part", keyPart(part), t);
      }
    }
    if (text(v.target)) cause(route, v.name, device, "target", keyPart(text(v.target)), value);
    if (text(v.file)) cause(route, v.name, device, "file", keyPart(text(v.file)), value);
    for (const s of Array.isArray(v.scripts) ? v.scripts.slice(0, 3) : []) {
      const t = amount(s?.ms);
      const file = keyPart(text(s?.file));
      const fn = keyPart(text(s?.fn));
      if (t !== undefined && (file || fn)) cause(route, v.name, device, "script", `${file}${TAB}${fn}`, t);
    }
  }
  if (!cells.size) return { samples, dropped, causesDropped };
  const left = await write(db, token, batch, now, [...cells.values()], [...causes.values()], capOf(cap));
  return { samples: samples - left.dropped, dropped: dropped + left.dropped, causesDropped: causesDropped + left.causesDropped };
}

/** The most traces one call looks up for measurements that came without their route. */
export const TRACE_LOOKUPS_MAX = 20;

/**
 * The batch's measurements, each with a route: one that came with only its trace (model.ts PVital.traceId; a Sentry
 * SDK's LCP, CLS and INP spans arrive after the page load's own span, and without its address) takes the route of
 * that trace's root, from a root span of the same batch, else from the trace the traces store already kept (one read
 * of at most TRACE_LOOKUPS_MAX traces). One whose trace has no route yet keeps an empty route, so recordVitals drops
 * and counts it. The trace id goes no further than this. A failed read leaves them empty; never throws.
 */
export async function routeVitals(db: D1Like, token: string, batch: PBatch): Promise<PVital[]> {
  const list = Array.isArray(batch?.vitals) ? batch.vitals : [];
  const wanted = new Set<string>();
  for (const v of list) if (v && !text(v.route) && text(v.traceId)) wanted.add(text(v.traceId));
  if (!wanted.size) return list;
  const routes = new Map<string, string>();
  for (const sp of Array.isArray(batch.spans) ? batch.spans : []) {
    const r = text(sp?.attrs?.route);
    if (r && !sp.parentId && wanted.has(sp.traceId) && !routes.has(sp.traceId)) routes.set(sp.traceId, r);
  }
  const ask = [...wanted].filter((t) => !routes.has(t)).slice(0, TRACE_LOOKUPS_MAX);
  if (ask.length) {
    try {
      const { results } = await db
        .prepare(`SELECT trace_id, route FROM traces WHERE token = ? AND trace_id IN (${ask.map(() => "?").join(", ")}) AND route IS NOT NULL`)
        .bind(token, ...ask)
        .all<{ trace_id: string; route: string }>();
      for (const r of results ?? []) if (text(r.route)) routes.set(r.trace_id, text(r.route));
    } catch {
      /* the measurements stay without a route and are counted as dropped */
    }
  }
  return list.map((v) => {
    if (!v || text(v.route) || !text(v.traceId)) return v;
    const { traceId, ...rest } = v;
    return { ...rest, route: routes.get(traceId as string) ?? "" };
  });
}

/**
 * "GET /orders/:id": a span named by its method and a path, and nothing else (the name OpenTelemetry and Sentry give
 * an HTTP span). A name with more after the path is not read as a route.
 */
const METHOD_ROUTE = /^([A-Z]{1,10}) (\/\S{0,2000})$/;
/** An operation that is an HTTP request: "http", or Sentry's "http.client" and the like. */
const isHttpOp = (op: unknown): boolean => op === "http" || (typeof op === "string" && op.startsWith("http."));
/**
 * The platforms of a browser SDK: GenClass's own word, Sentry's (`javascript`) and OpenTelemetry's SDK language for
 * the browser (`webjs`). A batch from one of them is a browser's, whatever its source.
 */
const BROWSER_PLATFORMS: ReadonlySet<string> = new Set(["browser", "javascript", "webjs"]);

/** A span's method and route as one label: from its attributes, else from a name made of the two. */
function routeLabel(s: PSpan): string | undefined {
  const route = text(s.attrs?.route);
  if (route) {
    const method = text(s.attrs?.method);
    return keyPart(method ? `${method} ${route}` : route);
  }
  const m = METHOD_ROUTE.exec(text(s.name));
  const path = m ? cleanRoute(m[2]) : undefined;
  return m && path ? keyPart(`${m[1]} ${path}`) : undefined;
}

/** A request that failed: the SDK said so, or the server answered 500 or above. */
const failed = (s: PSpan): boolean => s.status === "error" || (typeof s.attrs?.status === "number" && s.attrs.status >= 500);

/**
 * Counts a batch's timed requests: a span of kind server that has a route (or is named by a method and a route)
 * into the histogram of its service and route, and a browser's HTTP request into the histogram of the browser's
 * requests, each with whether it failed. A browser's request is a span of kind client in a batch from a browser (its
 * source is "browser" or its platform one of BROWSER_PLATFORMS), or of kind browser, that is an HTTP request (its op
 * is http or http.*, it has a method, or it is named by a method and a route) and has a route. Other spans are not
 * looked at further. A key that is not on the app's list for the day and does not fit under `cap` (KEYS_MAX by
 * default) is not written, and its samples are counted as dropped. One db.batch of at most 4 statements; no round trip
 * when no span counts.
 */
export async function recordTimings(db: D1Like, token: string, batch: PBatch, now: Date, cap: number = KEYS_MAX): Promise<PerfWrite> {
  const list = Array.isArray(batch?.spans) ? batch.spans : [];
  const cells = new Map<string, Cell>();
  const looked = Math.min(list.length, LIMITS.spans);
  const fromBrowser = batch?.source === "browser" || BROWSER_PLATFORMS.has(text(batch?.platform));
  let samples = 0;
  let dropped = list.length - looked;
  for (let i = 0; i < looked; i++) {
    const s = list[i];
    if (!s) continue;
    const server = s.kind === "server";
    if (!server && !(fromBrowser && s.kind === "client") && s.kind !== "browser") continue;
    const label = routeLabel(s);
    if (!label) continue;
    if (!server && !isHttpOp(s.op) && !s.attrs?.method && !METHOD_ROUTE.test(text(s.name))) continue;
    const ms = amount(s.ms);
    if (ms === undefined) {
      dropped++;
      continue;
    }
    const key = server ? `${keyPart(text(s.service) || text(batch.service))}${TAB}${label}` : label;
    if (addCell(cells, server ? "server" : "browser", key, bucketOf(ms), failed(s))) samples++;
    else dropped++;
  }
  if (!cells.size) return { samples, dropped, causesDropped: 0 };
  const left = await write(db, token, batch, now, [...cells.values()], [], capOf(cap));
  return { samples: samples - left.dropped, dropped: dropped + left.dropped, causesDropped: 0 };
}

// --------------------------------------------------------------------------------------------- reads

/** The one row of a histogram that holds a percentile: the bucket, its count, the count up to and with it, and all. */
interface Rank {
  bucket: number;
  n: number;
  cum: number;
  total: number;
}
/**
 * Whether a histogram's row holds the sample of rank pct% × total. Counts are whole numbers, so this is exact in
 * JavaScript and in SQL alike (HOLDS): the row the database picks is the row the code reads, with no rounding of a
 * fraction like 0.95 in between.
 */
const holds = (r: Rank, pct: number): boolean => r.cum * 100 >= pct * r.total && (r.cum - r.n) * 100 < pct * r.total;
/** The SQL of `holds`, with the percent as a whole number. */
const HOLDS = (pct: number): string => `(cum * 100 >= ${Math.round(pct)} * total AND (cum - n) * 100 < ${Math.round(pct)} * total)`;
/** The value of the sample of rank pct% × total, inside the row that holds it. */
const valueAt = (r: Rank, pct: number, scale: Scale): number => within(scale, r.bucket, r.n, r.cum - r.n, (pct / 100) * r.total);

/**
 * A p75 with the range the exact one lies in: the values of the samples `z` standard errors of the rank (the square
 * root of 0.75 × 0.25 × total) below and above rank 75%. An end that needs more samples than there are is infinite.
 */
interface Ranged {
  p75: number;
  low: number;
  high: number;
}
/** The columns PICKS adds to a histogram's row that holds the p75: the rows that hold the two ends, null without one. */
interface Ends {
  low_bucket: number | null;
  low_n: number | null;
  low_cum: number | null;
  high_bucket: number | null;
  high_n: number | null;
  high_cum: number | null;
}
/**
 * The SQL of the rows that hold the two ends of the range. Rank r is at least the lower end when (75 total - 100 r)²
 * <= z² × 1875 total or r is past 75%, and at least the upper one the other way round: whole numbers, so no square
 * root is asked of the database.
 */
const OFF = (r: string): string => `(75 * total - 100 * (${r}))`;
const FROM_LOW = (r: string, z: number): string => `(${OFF(r)} <= 0 OR ${OFF(r)} * ${OFF(r)} <= ${z * z * 1875} * total)`;
const FROM_HIGH = (r: string, z: number): string => `(${OFF(r)} <= 0 AND ${OFF(r)} * ${OFF(r)} >= ${z * z * 1875} * total)`;
const HOLDS_LOW = (z: number): string => `(${FROM_LOW("cum", z)} AND NOT ${FROM_LOW("cum - n", z)})`;
const HOLDS_HIGH = (z: number): string => `(${FROM_HIGH("cum", z)} AND NOT ${FROM_HIGH("cum - n", z)})`;
/** The row that holds the p75 and the rows that hold the ends as one: columns of a GROUP BY of one histogram. */
const PICKS = (z: number): string => {
  const pick = (holds: string, as: string): string => ["bucket", "n", "cum"].map((c) => `MAX(CASE WHEN ${holds} THEN ${c} END) AS ${as}${c}`).join(", ");
  return [pick(HOLDS(75), ""), pick(HOLDS_LOW(z), "low_"), pick(HOLDS_HIGH(z), "high_")].join(", ");
};
/** The ends' ranks of `total` samples. */
const endRanks = (total: number, z: number): [number, number] => [0.75 * total - z * Math.sqrt(0.1875 * total), 0.75 * total + z * Math.sqrt(0.1875 * total)];
function rangeOf(r: Rank & Ends, z: number, scale: Scale): Ranged {
  const [low, high] = endRanks(r.total, z);
  const end = (bucket: number | null, n: number | null, cum: number | null, rank: number): number | null => (bucket === null || !n || cum === null ? null : within(scale, num(bucket), num(n), num(cum) - num(n), rank));
  return {
    p75: valueAt(r, 75, scale),
    low: end(r.low_bucket, r.low_n, r.low_cum, low) ?? -Infinity,
    high: end(r.high_bucket, r.high_n, r.high_cum, high) ?? Infinity,
  };
}
/**
 * Whether two p75s lie further apart than chance puts two samples of the same thing: their difference is larger than
 * the two ranges' halves that face each other, added as independent errors are (the square root of their squares).
 */
const clear = (a: Ranged, b: Ranged): boolean => {
  const [less, more] = a.p75 <= b.p75 ? [a, b] : [b, a];
  return more.p75 - less.p75 > Math.hypot(less.high - less.p75, more.p75 - more.low);
};
/** A row of the database as a Rank with its Ends. */
const rankOf = (r: Rank & Ends): Rank & Ends => ({ ...r, bucket: num(r.bucket), n: num(r.n), cum: num(r.cum), total: num(r.total) });

/** What was behind a measurement on a route, and how often. */
export interface SpeedCause {
  kind: "target" | "script" | "file";
  /** The element's selector, the file's path, or "function (file)" for a script. */
  cause: string;
  /** A script's file and function, when it named them. */
  file?: string;
  fn?: string;
  /** Measurements that named it, and their share of the route's measurements of this name (0 to 1). */
  count: number;
  share: number;
  /** A script: the milliseconds it ran, on average. An element or a file: the measurement's value with it, on average. */
  avg: number;
}

/** One part of a measurement's time, on average, and its share of all the parts (0 to 1). */
export interface SpeedPart {
  part: string;
  ms: number;
  share: number;
}

/** One measurement of one route over the period. */
export interface VitalSpeed {
  name: VitalName;
  unit: "ms" | "score" | "MB" | "count";
  /** The 75th percentile, an estimate within the scale's error. */
  p75: number;
  /** By the standard thresholds; null for a measurement that has none (FREEZE, MEM, RENDERS). */
  rating: Rating | null;
  samples: number;
  /** Against the period before, when that had MIN_SAMPLES too and the change is one that chance does not make; lower is "better". */
  trend: { previous: number; changePct: number | null; direction: "better" | "worse" | "same" } | null;
  /** The causes named most often, at most CAUSES_SHOWN. */
  causes: SpeedCause[];
  /** The parts of its time, the largest first, and the largest again as `dominant`. */
  parts: SpeedPart[];
  dominant: { part: string; share: number } | null;
}

export interface RouteSpeed {
  route: string;
  /** The samples of its measurement with the most. */
  samples: number;
  vitals: VitalSpeed[];
}

export interface PageSpeed {
  /** The period: the `days` days up to and with `to` (UTC days); the period before it is as long. */
  days: number;
  /** The device asked for; null: every device together. */
  device: "mobile" | "tablet" | "desktop" | "" | null;
  from: string;
  to: string;
  routes: RouteSpeed[];
}

/**
 * Page speed per route: for each route and measurement with at least MIN_SAMPLES samples in the last `days` days,
 * the p75, its rating, the trend against the days before, the causes named most and the part of its time that
 * dominates. At most ROUTES_MAX routes, the busiest first; `route` asks for one route (as a read returned it).
 * Every device together, or only `device` ("" for the samples whose device was not known); the Web Vitals are
 * usually judged for phones and computers apart. 2 round trips at most.
 */
export async function pageSpeed(db: D1Like, token: string, opts: { days: number; route?: string; device?: "mobile" | "tablet" | "desktop" | ""; now: Date }): Promise<PageSpeed> {
  const days = clampDays(opts.days);
  const to = dayOf(opts.now);
  const mid = dayBefore(opts.now, days);
  const from = dayBefore(opts.now, 2 * days);
  const one = typeof opts.route === "string" && opts.route ? keyPart(opts.route) : null;
  const asked: unknown = opts.device;
  const device: PageSpeed["device"] = asked === "" || asked === "mobile" || asked === "tablet" || asked === "desktop" ? asked : null;
  // a vital's key ends in a tab and a device of lower-case letters (or nothing): without them it is "route TAB name TAB"
  const params: unknown[] = [token, from, mid, to, MIN_SAMPLES, ROUTES_MAX];
  let only = "";
  if (one !== null) {
    params.push(`${one}${TAB}`, `${one}\n`);
    only += ` AND key >= ?${params.length - 1} AND key < ?${params.length}`;
  }
  if (device !== null) {
    params.push(device);
    only += ` AND key = rtrim(key, 'abcdefghijklmnopqrstuvwxyz') || ?${params.length}`;
  }
  const sql =
    "WITH h AS (SELECT (day <= ?3) AS prev, rtrim(key, 'abcdefghijklmnopqrstuvwxyz') AS k, bucket, SUM(count) AS n FROM perf_hist " +
    `WHERE token = ?1 AND scope = 'vital' AND release = '' AND day > ?2 AND day <= ?4${only} GROUP BY 1, 2, 3), ` +
    "c AS (SELECT prev, k, bucket, n, SUM(n) OVER (PARTITION BY prev, k ORDER BY bucket) AS cum, SUM(n) OVER (PARTITION BY prev, k) AS total FROM h), " +
    `q AS (SELECT prev, k, total, ${PICKS(TREND_Z)} FROM c WHERE total >= ?5 GROUP BY prev, k, total), ` +
    "top AS (SELECT substr(k, 1, instr(k, char(9)) - 1) AS route FROM q WHERE prev = 0 GROUP BY 1 ORDER BY MAX(total) DESC, 1 LIMIT ?6) " +
    "SELECT * FROM q WHERE substr(k, 1, instr(k, char(9)) - 1) IN (SELECT route FROM top)";
  const { results } = await db.prepare(sql).bind(...params).all<Rank & Ends & { prev: number; k: string }>();

  const byRoute = new Map<string, Map<string, { now?: Rank & Ends; before?: Rank & Ends }>>();
  for (const r of results) {
    const [route, name] = text(r.k).split(TAB);
    if (route === undefined || !name || !VITAL_SET.has(name)) continue;
    const names = byRoute.get(route) ?? new Map<string, { now?: Rank & Ends; before?: Rank & Ends }>();
    byRoute.set(route, names);
    const slot = names.get(name) ?? {};
    names.set(name, slot);
    const pick = rankOf(r);
    if (num(r.prev)) slot.before = pick;
    else slot.now = pick;
  }
  const out: PageSpeed = { days, device, from: dayBefore(opts.now, days - 1), to, routes: [] };
  if (!byRoute.size) return out;

  // the causes of those routes: per route and name the CAUSES_SHOWN named most (on a tie a script, then an element,
  // then a file), and the parts by their time; of the device asked for, or of every device
  const causeParams: unknown[] = [token, mid, to, JSON.stringify([...byRoute.keys()]), PARTS_SHOWN, CAUSES_SHOWN];
  if (device !== null) causeParams.push(device);
  const causes = await db
    .prepare(
      "WITH g AS (SELECT route, name, kind, cause, SUM(count) AS n, SUM(total) AS total FROM perf_causes " +
        `WHERE token = ?1 AND day > ?2 AND day <= ?3 AND route IN (SELECT value FROM json_each(?4))${device === null ? "" : " AND device = ?7"} GROUP BY route, name, kind, cause), ` +
        "r AS (SELECT route, name, kind, cause, n, total, " +
        "ROW_NUMBER() OVER (PARTITION BY route, name, kind = 'part' ORDER BY CASE WHEN kind = 'part' THEN total ELSE n END DESC, " +
        "CASE kind WHEN 'script' THEN 0 WHEN 'target' THEN 1 ELSE 2 END, total DESC, cause) AS rn, " +
        "SUM(total) OVER (PARTITION BY route, name, kind = 'part') AS whole FROM g) " +
        "SELECT route, name, kind, cause, n, total, whole FROM r WHERE rn <= CASE WHEN kind = 'part' THEN ?5 ELSE ?6 END ORDER BY route, name, rn",
    )
    .bind(...causeParams)
    .all<{ route: string; name: string; kind: string; cause: string; n: number; total: number; whole: number }>();
  const behind = new Map<string, { causes: SpeedCause[]; parts: SpeedPart[] }>();
  const samplesOf = (route: string, name: string): number => byRoute.get(route)?.get(name)?.now?.total ?? 0;
  for (const r of causes.results) {
    const id = `${r.route}${TAB}${r.name}`;
    const b = behind.get(id) ?? { causes: [], parts: [] };
    behind.set(id, b);
    const n = num(r.n);
    const total = num(r.total);
    if (n <= 0) continue;
    const scale: Scale = r.name === "CLS" ? "cls" : "log";
    if (r.kind === "part") {
      const whole = num(r.whole);
      b.parts.push({ part: r.cause, ms: shown(total / n, "log"), share: whole > 0 ? Math.round((total / whole) * 1000) / 1000 : 0 });
    } else if (r.kind === "target" || r.kind === "file" || r.kind === "script") {
      const samples = samplesOf(r.route, r.name);
      const share = samples > 0 ? Math.min(1, Math.round((n / samples) * 1000) / 1000) : 0;
      if (r.kind === "script") {
        const [file = "", fn = ""] = text(r.cause).split(TAB);
        b.causes.push({ kind: "script", cause: fn && file ? `${fn} (${file})` : fn || file, ...(file ? { file } : {}), ...(fn ? { fn } : {}), count: n, share, avg: shown(total / n, "log") });
      } else b.causes.push({ kind: r.kind, cause: r.cause, count: n, share, avg: shown(total / n, scale) });
    }
  }

  for (const [route, names] of byRoute) {
    const vitals: VitalSpeed[] = [];
    for (const name of VITALS) {
      const slot = names.get(name);
      if (!slot?.now) continue;
      const scale: Scale = name === "CLS" ? "cls" : "log";
      const p75 = valueAt(slot.now, 75, scale);
      let trend: VitalSpeed["trend"] = null;
      if (slot.before) {
        const previous = valueAt(slot.before, 75, scale);
        const diff = p75 - previous;
        const flat = diff === 0 || Math.abs(diff) * 100 < TREND_FLAT_PCT * previous;
        // a change that chance alone makes of so few samples is not a trend: nothing is said
        if (flat || clear(rangeOf(slot.before, TREND_Z, scale), rangeOf(slot.now, TREND_Z, scale))) {
          trend = { previous: shown(previous, scale), changePct: pct(previous, p75), direction: flat ? "same" : diff < 0 ? "better" : "worse" };
        }
      }
      const b = behind.get(`${route}${TAB}${name}`);
      const parts = b?.parts ?? [];
      const rating = rate(name, p75);
      // a p75 just above a threshold is never shown rounded onto it: the number shown has the rating given
      let p75Shown = shown(p75, scale);
      if (rating !== null && rate(name, p75Shown) !== rating) p75Shown = shown(p75Shown + (scale === "cls" ? 0.0001 : 0.1), scale);
      vitals.push({ name, unit: unitOf(name), p75: p75Shown, rating, samples: slot.now.total, trend, causes: b?.causes ?? [], parts, dominant: parts[0] && parts[0].share > 0 ? { part: parts[0].part, share: parts[0].share } : null });
    }
    if (vitals.length) out.routes.push({ route, samples: Math.max(...vitals.map((v) => v.samples)), vitals });
  }
  out.routes.sort((a, b) => b.samples - a.samples || (a.route < b.route ? -1 : a.route > b.route ? 1 : 0));
  return out;
}

/** The timings of one server route or one request the browser makes, over the period. */
export interface SlowRoute {
  /** The histogram's key: service TAB "METHOD route" for a server route, "METHOD route" for a browser request. */
  key: string;
  /** The service that answered (server routes), null when the SDK named none. */
  service: string | null;
  /** "GET /orders/:id". */
  route: string;
  /** Milliseconds, estimates within the scale's error. */
  p50: number;
  p75: number;
  p95: number;
  count: number;
  /** The share of the requests that failed (0 to 1). */
  errorRate: number;
  /** The period before: its p75 and count; null when it had no request on this key. */
  previous: { p75: number; count: number } | null;
  /** The p75 against the period before, in percent; null unless both periods have MIN_SAMPLES requests, and for a change that chance makes. */
  changePct: number | null;
}

export interface SlowRoutes {
  scope: "server" | "browser";
  days: number;
  from: string;
  to: string;
  /** The slowest p75 first. */
  routes: SlowRoute[];
}

/**
 * Route latency: for the SLOW_MAX server routes (scope "server") or requests the browser makes (scope "browser")
 * with the most samples in the last `days` days, the p50, p75 and p95, the count, the share that failed and the
 * change of the p75 against the days before. The slowest p75 first. 1 round trip.
 */
export async function slowRoutes(db: D1Like, token: string, opts: { days: number; scope: "server" | "browser"; now: Date }): Promise<SlowRoutes> {
  const days = clampDays(opts.days);
  const scope = opts.scope === "browser" ? "browser" : "server";
  const to = dayOf(opts.now);
  const mid = dayBefore(opts.now, days);
  const sql =
    "WITH h AS (SELECT (day <= ?3) AS prev, key AS k, bucket, SUM(count) AS n, SUM(errors) AS e FROM perf_hist " +
    "WHERE token = ?1 AND scope = ?5 AND release = '' AND day > ?2 AND day <= ?4 GROUP BY 1, 2, 3), " +
    "c AS (SELECT prev, k, bucket, n, SUM(n) OVER (PARTITION BY prev, k ORDER BY bucket) AS cum, SUM(n) OVER (PARTITION BY prev, k) AS total, SUM(e) OVER (PARTITION BY prev, k) AS errs FROM h), " +
    `q AS (SELECT prev, k, bucket, n, cum, total, errs FROM c WHERE ${HOLDS(50)} OR ${HOLDS(75)} OR ${HOLDS(95)} OR ${HOLDS_LOW(TREND_Z)} OR ${HOLDS_HIGH(TREND_Z)}), ` +
    "top AS (SELECT k FROM q WHERE prev = 0 GROUP BY k ORDER BY MAX(total) DESC, k LIMIT ?6) " +
    "SELECT prev, k, bucket, n, cum, total, errs FROM q WHERE k IN (SELECT k FROM top)";
  const { results } = await db
    .prepare(sql)
    .bind(token, dayBefore(opts.now, 2 * days), mid, to, scope, SLOW_MAX)
    .all<Rank & { prev: number; k: string; errs: number }>();

  interface Side {
    picks: Rank[];
    total: number;
    errs: number;
  }
  const byKey = new Map<string, { now?: Side; before?: Side }>();
  for (const r of results) {
    const key = text(r.k);
    const slot = byKey.get(key) ?? {};
    byKey.set(key, slot);
    const which = num(r.prev) ? "before" : "now";
    const side = slot[which] ?? { picks: [], total: num(r.total), errs: num(r.errs) };
    slot[which] = side;
    side.picks.push({ bucket: num(r.bucket), n: num(r.n), cum: num(r.cum), total: num(r.total) });
  }
  const at = (side: Side, pct: number): number => {
    const pick = side.picks.find((p) => holds(p, pct));
    return pick ? valueAt(pick, pct, "log") : 0;
  };
  const range = (side: Side): Ranged => {
    const [low, high] = endRanks(side.total, TREND_Z);
    const end = (rank: number): number | undefined => {
      const pick = side.picks.find((p) => p.cum >= rank && p.cum - p.n < rank);
      return pick && within("log", pick.bucket, pick.n, pick.cum - pick.n, rank);
    };
    return { p75: at(side, 75), low: end(low) ?? -Infinity, high: end(high) ?? Infinity };
  };
  const out: SlowRoutes = { scope, days, from: dayBefore(opts.now, days - 1), to, routes: [] };
  for (const [key, slot] of byKey) {
    if (!slot.now || slot.now.total <= 0) continue;
    const cut = scope === "server" ? key.indexOf(TAB) : -1;
    const p75 = at(slot.now, 75);
    const before = slot.before && slot.before.total > 0 ? { p75: at(slot.before, 75), count: slot.before.total } : null;
    const known = before !== null && before.count >= MIN_SAMPLES && slot.now.total >= MIN_SAMPLES;
    out.routes.push({
      key,
      service: cut > 0 ? key.slice(0, cut) : null,
      route: cut >= 0 ? key.slice(cut + 1) : key,
      p50: shown(at(slot.now, 50), "log"),
      p75: shown(p75, "log"),
      p95: shown(at(slot.now, 95), "log"),
      count: slot.now.total,
      errorRate: Math.min(1, Math.round((slot.now.errs / slot.now.total) * 10_000) / 10_000),
      previous: before ? { p75: shown(before.p75, "log"), count: before.count } : null,
      changePct: known && (Math.abs(p75 - before.p75) * 100 < TREND_FLAT_PCT * before.p75 || clear(range(slot.before!), range(slot.now))) ? pct(before.p75, p75) : null,
    });
  }
  out.routes.sort((a, b) => b.p75 - a.p75 || b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

/** A key that got slower with the newest release: a measured check, never a model finding. */
export interface PerfRegression {
  kind: "check";
  scope: PerfScope;
  /** The histogram's key (see perf_hist): route TAB name TAB device, service TAB "METHOD route", or "METHOD route". */
  key: string;
  /** A page-speed measurement's name, route and device ("" when not known). */
  name?: VitalName;
  route?: string;
  device?: string;
  /** The newest release with enough samples on the key, and the release before it that it is compared with. */
  release: string;
  previous: string;
  /** The p75 of the earlier release and of the newest one: milliseconds, or the score for CLS. */
  before: number;
  after: number;
  /** The change in percent; null when `before` is 0. */
  changePct: number | null;
  /** The newest release's samples on the key. */
  samples: number;
}

/** A vital's key whose measurement regressions does not compare (megabytes and render counts have no step). */
const NOT_COMPARED_SQL = VITALS.filter((n) => !COMPARED.has(n))
  .map((n) => `instr(key, char(9) || '${n}' || char(9)) > 0`)
  .join(" OR ");

/**
 * What got slower with the newest release: per key, the newest release with at least REGRESSION_MIN_SAMPLES samples
 * in the last `days` days (REGRESSION_DAYS when not given) against the release before it with as many on the same
 * key; listed when isRegression says so and the two p75s lie further apart than chance puts them (clear, with
 * REGRESSION_Z). Page-speed durations and CLS, server routes and browser requests, at most
 * REGRESSION_KEYS_MAX keys (those with the most samples). The largest change first, at most REGRESSIONS_MAX.
 * 1 round trip.
 */
export async function regressions(db: D1Like, token: string, opts: { now: Date; days?: number }): Promise<PerfRegression[]> {
  const days = clampDays(opts.days ?? REGRESSION_DAYS);
  const sql =
    `WITH win AS (SELECT release, first_seen FROM perf_releases WHERE token = ?1 ORDER BY first_seen DESC, release DESC LIMIT ${RELEASES_MAX}), ` +
    "h AS (SELECT scope, key, release, bucket, SUM(count) AS n FROM perf_hist " +
    "WHERE token = ?1 AND scope IN ('vital', 'server', 'browser') AND release IN (SELECT release FROM win) AND day > ?2 AND day <= ?3 " +
    `AND NOT (scope = 'vital' AND (${NOT_COMPARED_SQL})) GROUP BY scope, key, release, bucket), ` +
    "c AS (SELECT scope, key, release, bucket, n, SUM(n) OVER (PARTITION BY scope, key, release ORDER BY bucket) AS cum, SUM(n) OVER (PARTITION BY scope, key, release) AS total FROM h), " +
    `q AS (SELECT scope, key, release, total, ${PICKS(REGRESSION_Z)} FROM c WHERE total >= ?4 GROUP BY scope, key, release, total), ` +
    "r AS (SELECT q.*, " +
    "ROW_NUMBER() OVER (PARTITION BY q.scope, q.key ORDER BY w.first_seen DESC, w.release DESC) AS rn, COUNT(*) OVER (PARTITION BY q.scope, q.key) AS have, " +
    "MAX(q.total) OVER (PARTITION BY q.scope, q.key) AS most FROM q JOIN win w ON w.release = q.release) " +
    "SELECT * FROM r WHERE have >= 2 AND rn <= 2 ORDER BY most DESC, scope, key, rn LIMIT ?5";
  const { results } = await db
    .prepare(sql)
    .bind(token, dayBefore(opts.now, days), dayOf(opts.now), REGRESSION_MIN_SAMPLES, 2 * REGRESSION_KEYS_MAX)
    .all<Rank & Ends & { scope: string; key: string; release: string; rn: number }>();

  const out: PerfRegression[] = [];
  let newest: (Rank & Ends & { scope: string; key: string; release: string }) | null = null;
  for (const r of results) {
    const row = { ...rankOf(r), scope: text(r.scope), key: text(r.key), release: text(r.release) };
    if (num(r.rn) === 1) {
      newest = row;
      continue;
    }
    if (!newest || newest.scope !== row.scope || newest.key !== row.key) continue;
    const scope = row.scope as PerfScope;
    const [route, name, device] = scope === "vital" ? row.key.split(TAB) : [];
    if (scope === "vital" && (!name || !COMPARED.has(name))) continue;
    const scale = scaleOf(scope, row.key);
    const was = rangeOf(row, REGRESSION_Z, scale);
    const is = rangeOf(newest, REGRESSION_Z, scale);
    const before = was.p75;
    const after = is.p75;
    if (!isRegression(before, after, scale) || !clear(was, is)) continue;
    out.push({
      kind: "check",
      scope,
      key: row.key,
      ...(scope === "vital" ? { name: name as VitalName, route: route ?? "", device: device ?? "" } : {}),
      release: newest.release,
      previous: row.release,
      before: shown(before, scale),
      after: shown(after, scale),
      changePct: pct(before, after),
      samples: newest.total,
    });
  }
  out.sort((a, b) => (b.changePct ?? Infinity) - (a.changePct ?? Infinity) || (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out.slice(0, REGRESSIONS_MAX);
}

// --------------------------------------------------------------------------------------------- retention

/** Rows one call of the sweep deletes at most of each store (and moves under OLDER at most). */
export const PERF_SWEEP_MAX = 20_000;
/** Releases (per scope) whose rows one call of the sweep moves under OLDER at most. */
const FOLDS_MAX = 200;

/** The apps with rows in a store, found by one seek each: no index of these tables starts with the day, so none is read whole. */
const APPS_OF = (table: string): string =>
  `a (token) AS (SELECT min(token) FROM ${table} UNION ALL SELECT (SELECT min(token) FROM ${table} WHERE token > a.token) FROM a WHERE a.token IS NOT NULL)`;
const SCOPES = "(SELECT 'vital' AS scope UNION ALL SELECT 'server' UNION ALL SELECT 'browser')";
/** Whether rows are kept under the name of a release `r` (its token and release). */
const HAS_ROWS = `EXISTS (SELECT 1 FROM perf_hist AS h WHERE h.token = r.token AND h.scope IN ('vital', 'server', 'browser') AND h.release = r.release)`;
/** Release names to be forgotten or folded, ?1 the cut-off time: `dead` were not seen since; the others by their place per app by first sample (rn, 1 the newest) and by latest sample (seen, 1 the latest). */
const RANKED =
  "SELECT token, release, 1 AS dead, 0 AS rn, 0 AS seen FROM perf_releases WHERE last_seen < ?1 UNION ALL " +
  "SELECT token, release, 0, ROW_NUMBER() OVER (PARTITION BY token ORDER BY first_seen DESC, release DESC), " +
  "ROW_NUMBER() OVER (PARTITION BY token ORDER BY last_seen DESC, first_seen DESC, release DESC) FROM perf_releases WHERE last_seen >= ?1";
/** The day's lists before a day (?1). */
const OLD_KEYS = "a CROSS JOIN perf_keys AS k ON k.token = a.token AND k.day < ?1";
/** The histogram rows before a day (?1), by app, release and scope: '' and OLDER of every app, then its named releases. */
const OLD_HIST =
  `(SELECT token, '' AS release FROM a UNION ALL SELECT token, '${OLDER}' FROM a UNION ALL SELECT token, release FROM perf_releases) AS r ` +
  `CROSS JOIN ${SCOPES} AS s CROSS JOIN perf_hist AS h ON h.token = r.token AND h.scope = s.scope AND h.release = r.release AND h.day < ?1`;
const ROUTE_OF_KEY = "substr(h.key, 1, instr(h.key, char(9)) - 1)";
/** The rows of the releases to fold, given as one JSON value (?1): the same rows in the same order in both statements. */
const FOLDED =
  "json_each(?1) AS j CROSS JOIN perf_hist AS h ON h.token = json_extract(j.value, '$[0]') AND h.scope = json_extract(j.value, '$[1]') AND h.release = json_extract(j.value, '$[2]') LIMIT ?2";
const HIST_PK = "token, scope, release, day, key, bucket";
const OF = (alias: string, columns: string): string => columns.split(", ").map((c) => `${alias}.${c}`).join(", ");

/**
 * The daily sweep: histograms and causes of days more than `keepDays` back are deleted (the day `keepDays` back is
 * kept); the rows of a release that is not one of its app's RELEASES_MAX newest, or was not seen for `keepDays`, move
 * under OLDER; then the names not seen for `keepDays`, and past the RELEASE_NAMES_MAX seen most recently per app those
 * that are not one of its RELEASES_MAX newest (so at most 220 stay), are deleted once no row is kept under them: a
 * release whose old clients still send keeps its name, and is never taken for a new one. The cap's lists (perf_keys)
 * of days before yesterday are deleted whatever `keepDays` is: a write only reads its own day's.
 *
 * At most `max` rows of each store go per call (never more than PERF_SWEEP_MAX); `more` says that some are left, so
 * the caller may call again. A call reads one entry per app, scope and release name, and the rows it deletes: never a
 * store from end to end. A cause is found through its measurement's rows of the day (it is only written with one),
 * so those go after it. At most 2 round trips and 8 statements. A `keepDays` that is not a number of at least 1
 * sweeps nothing.
 */
export async function sweepPerf(db: D1Like, now: Date, keepDays: number, max: number = PERF_SWEEP_MAX): Promise<{ more: boolean }> {
  if (typeof keepDays !== "number" || !Number.isFinite(keepDays) || keepDays < 1) return { more: false };
  const limit = typeof max === "number" && Number.isFinite(max) && max >= 1 ? Math.min(PERF_SWEEP_MAX, Math.floor(max)) : PERF_SWEEP_MAX;
  const cutoff = new Date(now.getTime() - Math.floor(keepDays) * 86_400_000);
  const day = dayOf(cutoff);
  const lists = dayBefore(now, 1);
  const { results } = await db
    .prepare(
      `SELECT r.token, s.scope, r.release FROM (SELECT token, release FROM (${RANKED}) WHERE dead OR rn > ${RELEASES_MAX}) AS r CROSS JOIN ${SCOPES} AS s ` +
        `WHERE EXISTS (SELECT 1 FROM perf_hist AS h WHERE h.token = r.token AND h.scope = s.scope AND h.release = r.release) LIMIT ${FOLDS_MAX}`,
    )
    .bind(cutoff.toISOString())
    .all<{ token: string; scope: string; release: string }>();
  const folds = JSON.stringify(results.map((r) => [r.token, r.scope, r.release]));
  const causePk = "token, route, day, name, device, kind, cause";
  const out = await db.batch([
    db.prepare(`WITH RECURSIVE ${APPS_OF("perf_keys")} DELETE FROM perf_keys WHERE (token, day, scope, release, key) IN (SELECT ${OF("k", "token, day, scope, release, key")} FROM ${OLD_KEYS} LIMIT ?2)`).bind(lists, limit),
    db
      .prepare(
        `WITH RECURSIVE ${APPS_OF("perf_hist")}, ` +
          `d AS (SELECT DISTINCT token, route, day FROM (SELECT h.token, ${ROUTE_OF_KEY} AS route, h.day FROM a CROSS JOIN perf_hist AS h ON h.token = a.token AND h.scope = 'vital' AND h.release = '' AND h.day < ?1 LIMIT ?2)) ` +
          `DELETE FROM perf_causes WHERE (${causePk}) IN (SELECT ${OF("c", causePk)} FROM d CROSS JOIN perf_causes AS c ON c.token = d.token AND c.route = d.route AND c.day = d.day LIMIT ?2)`,
      )
      .bind(day, limit),
    db
      .prepare(
        `WITH RECURSIVE ${APPS_OF("perf_hist")} DELETE FROM perf_hist WHERE (${HIST_PK}) IN (SELECT ${OF("h", HIST_PK)} FROM ${OLD_HIST} ` +
          `WHERE NOT (h.scope = 'vital' AND h.release = '' AND EXISTS (SELECT 1 FROM perf_causes AS c WHERE c.token = h.token AND c.route = ${ROUTE_OF_KEY} AND c.day = h.day)) LIMIT ?2)`,
      )
      .bind(day, limit),
    ...(results.length
      ? [
          db.prepare(`INSERT INTO perf_hist (token, scope, release, day, key, bucket, count, errors) SELECT token, scope, '${OLDER}', day, key, bucket, count, errors FROM (SELECT h.* FROM ${FOLDED}) WHERE 1${HIST_UPSERT}`).bind(folds, limit),
          db.prepare(`DELETE FROM perf_hist WHERE (${HIST_PK}) IN (SELECT ${OF("h", HIST_PK)} FROM ${FOLDED})`).bind(folds, limit),
        ]
      : []),
    db.prepare(`DELETE FROM perf_releases WHERE (token, release) IN (SELECT r.token, r.release FROM (${RANKED}) AS r WHERE (r.dead OR (r.seen > ${RELEASE_NAMES_MAX} AND r.rn > ${RELEASES_MAX})) AND NOT ${HAS_ROWS})`).bind(cutoff.toISOString()),
    db.prepare(`WITH RECURSIVE ${APPS_OF("perf_keys")} SELECT EXISTS (SELECT 1 FROM ${OLD_KEYS}) AS more`).bind(lists),
    db.prepare(`WITH RECURSIVE ${APPS_OF("perf_hist")} SELECT EXISTS (SELECT 1 FROM ${OLD_HIST}) OR EXISTS (SELECT 1 FROM json_each(?2) AS j CROSS JOIN perf_hist AS h ON h.token = json_extract(j.value, '$[0]') AND h.scope = json_extract(j.value, '$[1]') AND h.release = json_extract(j.value, '$[2]')) AS more`).bind(day, folds),
  ]);
  return { more: results.length >= FOLDS_MAX || out.slice(-2).some((r) => num(rowsOf(r)[0]?.more) === 1) };
}

/** Everything of one app is deleted: its histograms, causes, release names and the cap's lists. One db.batch of 4 statements. */
export async function forgetPerf(db: D1Like, token: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM perf_hist WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM perf_causes WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM perf_releases WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM perf_keys WHERE token = ?1").bind(token),
  ]);
}
