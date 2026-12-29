// Application metrics of the platform (owner request, 2026-12-05; migration 0054): the counters, gauges and
// distributions an app's SDKs report, added up at ingest per series and hour, listed, and read back as a series for a
// chart, with percentiles for distributions. What arrives is a PBatch that src/platform/model.ts already cut down (a
// name of safe characters, at most 8 short tags); nothing is stored here that is not in it, and nothing is scrubbed
// again.
//
// Invariants:
// - Never one row per point. A series is a name and its tags; the tags are kept as canonical text (tagsText: a JSON
//   object with its keys sorted, '{}' without tags). Points of one call that share a series and an hour are folded in
//   memory first, and each (series, hour) is then one upsert into metric_points: count and sum add, min and max take
//   MIN() and MAX(), `last` is the value of the point with the latest time (of two with the same time, the later to
//   arrive), never simply the one that arrived last; a point's time keeps the fraction of a millisecond the SDK sent,
//   so that order holds within a millisecond too. A distribution's points also add to metric_buckets. A write never
//   reads first, so calls at the same time add up. A sum is held within the largest finite double.
// - The series cap. An app may have at most `cap` (METRIC_SERIES_CAP, 500, by default; a parameter) distinct series
//   per UTC day of the collector's clock. The day's list is metric_series: a series on it is always kept. A project
//   key is public and one bad tag makes a series per customer, so the first to come each day must not push out what
//   the app already had: four fifths of the cap are places that are held (metric_series.held). A series that has one
//   keeps it until it sent nothing for HELD_DAYS (7) days, and is always let in; a new one gets one, in the order of
//   its first point in the call, while fewer are held; past that it is a newcomer of that day only, in the fifth that
//   is left. Places held over those days never pass the four fifths, so the list never passes the cap. All of it is
//   decided in the statement that writes the list, so calls at the same time never pass the cap between them. The
//   points of a series that did not fit are not stored; they are counted in the answer and, per day, in metric_usage
//   (points offered less the points the day's series kept).
// - A series' hour takes the type of its first point and the first unit given; a point of another type still adds to
//   count, sum, min, max and last, and only a distribution point adds to the buckets.
// - The bucket quota. The scale has about 33,600 buckets, so points spread over many sizes could make one bucket row
//   each. A bucket row that exists always adds; a new one is added only while the app's new bucket rows that UTC day
//   of the collector's clock (metric_usage.buckets) are fewer than `buckets` (METRIC_BUCKET_QUOTA, 200,000, by
//   default; a parameter). Each batch of buckets is granted its slots by one update in the same transaction as its
//   insert, so calls at the same time never pass the quota between them. A point whose new bucket did not fit is
//   still counted in metric_points (count, sum, min, max, last); it is only left out of the percentiles.
// - The buckets' scale (metricBucketOf, metricBucketMid): BUCKETS_PER_DOUBLING (8) buckets per doubling of a value's
//   size, so a bucket spans a factor of 2^(1/8); a negative value goes in the mirrored bucket, 0 in bucket 0, and the
//   bucket order is the value order. A percentile is the nearest-rank sample's bucket (the database picks it with
//   whole-number arithmetic), reported as the bucket's geometric middle held within the period's min and max: it is
//   off by less than 4.5% (2^(1/16) - 1) of the exact nearest-rank value of the points that have a bucket (all of
//   them while the app is within its bucket quota).
// - Writes. recordMetrics is one db.batch of at most 70 statements for LIMITS.metrics (500) points: at most 11 that
//   write the day's series list, 1 usage counter, 36 point upserts, and 11 bucket quota updates each followed by its
//   bucket upsert, each with at most 100 bound values; no round trip when no point is valid. Points past
//   LIMITS.metrics in one call are dropped and counted.
// - Reads. listMetrics is one statement (at most METRICS_LISTED names). queryMetric is one db.batch of 2 statements,
//   one round trip, over at most METRIC_HOURS_MAX (744) hours or METRIC_DAYS_MAX (366) days; no read returns a
//   histogram.
// - Retention. sweepMetrics deletes the hours more than keepDays back (30 by default), at most `max` point rows and
//   five times as many of their buckets per call, a point row only with the last of its buckets, and says whether more
//   are left; forgetMetrics deletes all of an app's rows. One
//   db.batch each.
// - Time is the `now` passed in and each point's own time as model.ts kept it; no clock is read here.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { AHEAD_MS, LIMITS, METRIC_TYPES, PAST_MS } from "./model.js";
import type { PBatch, PMetric } from "./model.js";

// --------------------------------------------------------------------------------------------- limits

/** Distinct series (a name and its tags) an app may have per UTC day by default. */
export const METRIC_SERIES_CAP = 500;
/** New bucket rows (metric_buckets) an app may add per UTC day by default; a bucket row that exists always adds. */
export const METRIC_BUCKET_QUOTA = 200_000;
/** Days metric rows are kept by default (sweepMetrics). */
export const METRIC_KEEP_DAYS = 30;
/** Hours one queryMetric with step "hour" covers, at most: the latest of the range asked for. */
export const METRIC_HOURS_MAX = 24 * 31;
/** Days one queryMetric with step "day" covers, at most: the latest of the range asked for. */
export const METRIC_DAYS_MAX = 366;
/** Names listMetrics returns, at most (by name). */
export const METRICS_LISTED = 500;
/** Point rows one sweepMetrics call deletes, at most, by default (each once its buckets are gone). */
export const METRIC_SWEEP_MAX = 20_000;
/** Bucket rows one sweepMetrics call deletes, at most, for each point row it may delete. */
const SWEEP_BUCKETS = 5;
/** Buckets per doubling of a value's size. */
export const BUCKETS_PER_DOUBLING = 8;

const H = 3_600_000;
const D = 86_400_000;
/** The part of the series cap for a day's newcomers, series with no place of their own: one in this many. */
const NEWCOMERS = 5;
/** Days a series that sent nothing keeps its place. */
const HELD_DAYS = 7;
const TS_MAX = 8.64e15;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.:/-]{0,99}$/;
const UNIT_RE = /^[A-Za-z%/_.{}0-9-]{1,24}$/;
const TAG_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/;
const TAGS_MAX = 8;
const TYPE_SET: ReadonlySet<string> = new Set(METRIC_TYPES);

/** Statements' bound values: shared ones first, then per row; at most 100 per statement (D1). */
const SERIES_PER_STMT = Math.floor((100 - 4) / 2); // token, day, places held, newcomers; name, tags
const POINTS_PER_STMT = Math.floor((100 - 2) / 7); // token, day; name, tags, unit, sum, min, max, last
const CELLS_PER_STMT = Math.floor((100 - 3) / 2); // token, day, bucket quota; name, tags

// --------------------------------------------------------------------------------------------- types

/** counter | gauge | distribution, as model.ts names them. */
export type MetricType = (typeof METRIC_TYPES)[number];

/** What a call to recordMetrics kept and dropped (past the series cap, past LIMITS.metrics, or not a valid point). */
export interface MetricWrite {
  kept: number;
  dropped: number;
}

/** One metric name of an app, as listMetrics gives it. */
export interface MetricInfo {
  name: string;
  /** Of the series' hour with the latest point. */
  type: MetricType;
  unit: string;
  /** Tag keys seen on its series, sorted. */
  tagKeys: string[];
  /** Distinct series (tag sets) it had. */
  series: number;
  /** The value of its latest point and that point's time (epoch ms). */
  last: number;
  lastTs: number;
}

/** One period of queryMetric: its start (epoch ms) and its points added up; percentiles for distributions. */
export interface MetricPeriod {
  t: number;
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
  last: number;
  p50?: number;
  p75?: number;
  p95?: number;
}

/** A read of one metric. Times are epoch ms; the hours (or days) that since and until fall in are both included. */
export interface MetricQuery {
  name: string;
  /** By default 24 hours (step hour) or 30 days (step day) before `until`. */
  since?: number;
  /** By default `now`. */
  until?: number;
  step?: "hour" | "day";
  /** Only the series that have every one of these tags (others may have more). */
  tags?: Record<string, string>;
  now: Date;
}

/** An app's series cap counter for one day. */
export interface MetricUsage {
  day: string;
  /** Series on the day's list. */
  series: number;
  /** Points kept, and points dropped by the series cap. */
  kept: number;
  dropped: number;
}

// --------------------------------------------------------------------------------------------- scale

/** The bucket number of the smallest positive bucket's exponent (2^-1074 is the smallest double). */
const K_MIN = -1074 * BUCKETS_PER_DOUBLING;
const K_MAX = 1024 * BUCKETS_PER_DOUBLING;
/** Positive buckets are k + OFFSET (at least 8), negative ones the same number negated, 0 is bucket 0. */
const OFFSET = 8600;

/**
 * The bucket a value counts in: bucket k + OFFSET holds the values above 2^((k-1)/8) up to and including 2^(k/8),
 * the negative value -x is in minus the bucket of x, and 0 is in bucket 0. Bucket order is value order.
 */
export function metricBucketOf(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  const k = Math.min(K_MAX, Math.max(K_MIN, Math.ceil(Math.log2(Math.abs(value)) * BUCKETS_PER_DOUBLING)));
  return value < 0 ? -(k + OFFSET) : k + OFFSET;
}

/** A bucket's geometric middle: what a percentile in it is reported as (before it is held within min and max). */
export function metricBucketMid(bucket: number): number {
  if (!Number.isFinite(bucket) || bucket === 0) return 0;
  const k = Math.abs(bucket) - OFFSET;
  const mid = 2 ** ((k - 0.5) / BUCKETS_PER_DOUBLING);
  return bucket < 0 ? -mid : mid;
}

// --------------------------------------------------------------------------------------------- helpers

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const nowOf = (now: unknown): number | undefined => {
  const ms = now instanceof Date ? now.getTime() : NaN;
  return Number.isFinite(ms) && ms >= 0 && ms <= TS_MAX ? ms : undefined;
};
const intIn = (v: unknown, min: number, max: number): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : undefined);
const timeIn = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(TS_MAX, Math.max(0, Math.floor(v))) : undefined);
/** A number held within the finite doubles (a sum of large values can pass them). */
const finite = (v: unknown): number => {
  const n = Number(v);
  if (Number.isNaN(n)) return 0;
  return Math.min(Number.MAX_VALUE, Math.max(-Number.MAX_VALUE, n));
};
const resultsOf = <T>(out: unknown): T[] => {
  const r = (out as { results?: unknown } | null)?.results;
  return Array.isArray(r) ? (r as T[]) : [];
};

/**
 * Tags as canonical text: a JSON object with its keys sorted, '{}' without tags. undefined when they are not tags as
 * model.ts keeps them (at most 8, keys of letters, digits and _ . -, text values).
 */
export function tagsText(tags: unknown): string | undefined {
  if (tags === undefined || tags === null) return "{}";
  if (typeof tags !== "object" || Array.isArray(tags)) return undefined;
  const keys = Object.keys(tags);
  if (keys.length > TAGS_MAX) return undefined;
  const sorted: Record<string, string> = {};
  for (const k of keys.sort()) {
    const v = (tags as Record<string, unknown>)[k];
    if (!TAG_KEY_RE.test(k) || typeof v !== "string") return undefined;
    sorted[k] = v;
  }
  return JSON.stringify(sorted);
}

interface Point {
  name: string;
  tags: string;
  type: MetricType;
  unit: string;
  value: number;
  ts: number;
}

/**
 * A point of a PBatch as it is stored; null when it is not a point. model.ts makes only valid ones, with a time
 * within PAST_MS before and AHEAD_MS after its clock; a time further out (with a day and an hour of slack for two
 * readings of the clock) is not a point of that batch. The sweep relies on it.
 */
function pointOf(m: PMetric | undefined, nowMs: number): Point | null {
  if (!m || typeof m !== "object") return null;
  if (typeof m.name !== "string" || !NAME_RE.test(m.name) || typeof m.type !== "string" || !TYPE_SET.has(m.type)) return null;
  if (typeof m.value !== "number" || !Number.isFinite(m.value)) return null;
  if (typeof m.ts !== "number" || !Number.isFinite(m.ts) || m.ts < nowMs - PAST_MS - D || m.ts > nowMs + AHEAD_MS + H) return null;
  const tags = tagsText(m.tags);
  if (tags === undefined) return null;
  const unit = typeof m.unit === "string" && UNIT_RE.test(m.unit) ? m.unit : "";
  // the time as sent, fraction included: a gauge's last value is the latest point's also within one millisecond
  return { name: m.name, tags, type: m.type as MetricType, unit, value: m.value, ts: Math.max(0, m.ts) };
}

interface Fold {
  name: string;
  tags: string;
  hour: number;
  type: MetricType;
  unit: string;
  count: number;
  sum: number;
  min: number;
  max: number;
  last: number;
  lastTs: number;
}

interface Series {
  name: string;
  tags: string;
  points: number;
  ord: number;
}

interface Cell {
  name: string;
  tags: string;
  hour: number;
  bucket: number;
  count: number;
}

// --------------------------------------------------------------------------------------------- write

/**
 * Adds a batch's metric points for an app: folded per series and hour, then upserted. A point of a series that is not
 * on the app's list for the UTC day of `now`, has no place held and does not fit under `cap` (METRIC_SERIES_CAP by default) is dropped,
 * as are points past LIMITS.metrics in this call and any that are not valid points; all of them are counted in
 * `dropped`. A distribution point adds to its bucket; a bucket row that does not exist yet is added only while the
 * app's new bucket rows that UTC day are fewer than `buckets` (METRIC_BUCKET_QUOTA by default), else the point is
 * kept without a bucket. One db.batch of at most 70 statements; no round trip when no point is valid.
 */
export async function recordMetrics(
  db: D1Like,
  token: string,
  batch: PBatch,
  now: Date,
  cap: number = METRIC_SERIES_CAP,
  buckets: number = METRIC_BUCKET_QUOTA,
): Promise<MetricWrite> {
  const list: unknown[] = Array.isArray(batch?.metrics) ? batch.metrics : [];
  const nowMs = nowOf(now);
  if (typeof token !== "string" || !token || nowMs === undefined) return { kept: 0, dropped: list.length };
  const looked = Math.min(list.length, LIMITS.metrics);
  const folds = new Map<string, Fold>();
  const series = new Map<string, Series>();
  const cells = new Map<string, Cell>();
  let valid = 0;
  for (let i = 0; i < looked; i++) {
    const p = pointOf(list[i] as PMetric | undefined, nowMs);
    if (!p) continue;
    valid++;
    const sid = `${p.name}\u0000${p.tags}`;
    const s = series.get(sid);
    if (s) s.points++;
    else series.set(sid, { name: p.name, tags: p.tags, points: 1, ord: series.size });
    const hour = Math.floor(p.ts / H);
    const fid = `${sid}\u0000${hour}`;
    const f = folds.get(fid);
    if (!f) {
      folds.set(fid, { name: p.name, tags: p.tags, hour, type: p.type, unit: p.unit, count: 1, sum: p.value, min: p.value, max: p.value, last: p.value, lastTs: p.ts });
    } else {
      f.count++;
      f.sum = finite(f.sum + p.value);
      if (p.value < f.min) f.min = p.value;
      if (p.value > f.max) f.max = p.value;
      if (p.ts >= f.lastTs) {
        f.last = p.value;
        f.lastTs = p.ts;
      }
      if (!f.unit) f.unit = p.unit;
    }
    if (p.type === "distribution") {
      const bucket = metricBucketOf(p.value);
      const cid = `${fid}\u0000${bucket}`;
      const c = cells.get(cid);
      if (c) c.count++;
      else cells.set(cid, { name: p.name, tags: p.tags, hour, bucket, count: 1 });
    }
  }
  const invalid = list.length - valid;
  if (!valid) return { kept: 0, dropped: invalid };
  const limit = intIn(cap, 0, Number.MAX_SAFE_INTEGER) ?? METRIC_SERIES_CAP;
  const day = dayOf(nowMs);
  const stmts: D1Stmt[] = [];
  const seriesList = [...series.values()];
  const newcomers = Math.floor(limit / NEWCOMERS);
  const held = limit - newcomers;
  // the days a place is held, today last, as literals: dates made here
  const days = Array.from({ length: HELD_DAYS + 1 }, (_, i) => `'${dayOf(Math.max(0, nowMs - (HELD_DAYS - i) * D))}'`);
  const LISTED = "SELECT 1 FROM metric_series AS s WHERE s.token = ?1 AND s.name = v.column1 AND s.tags = v.column2 AND";
  // what is left for series that are not known: places to hold, then places for today only
  const OWN = `max(0, ?3 - (SELECT count(*) FROM (SELECT DISTINCT name, tags FROM metric_series WHERE token = ?1 AND day IN (${days.join(", ")}) AND held LIMIT ?3)))`;
  const TODAY = "max(0, ?4 - (SELECT count(*) FROM metric_series WHERE token = ?1 AND day = ?2 AND NOT held))";
  for (let i = 0; i < seriesList.length; i += SERIES_PER_STMT) {
    const params: unknown[] = [token, day, held, newcomers];
    const rows: string[] = [];
    for (const s of seriesList.slice(i, i + SERIES_PER_STMT)) {
      const k = params.length;
      rows.push(`(?${k + 1}, ?${k + 2}, ${s.points}, ${s.ord})`);
      params.push(s.name, s.tags);
    }
    // a series on the day's list, or with a place held for it, is kept; the others, in their order, while there is room
    stmts.push(
      db
        .prepare(
          `WITH room AS MATERIALIZED (SELECT ${OWN} AS own, ${TODAY} AS today) ` +
            "INSERT INTO metric_series (token, day, name, tags, points, held) " +
            "SELECT ?1, ?2, name, tags, n, CASE WHEN known THEN 1 ELSE fresh <= (SELECT own FROM room) END FROM (" +
            "SELECT name, tags, n, known, sum(1 - known) OVER (ORDER BY ord ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS fresh FROM (" +
            "SELECT v.column1 AS name, v.column2 AS tags, v.column3 AS n, v.column4 AS ord, " +
            `(EXISTS (${LISTED} s.day = ?2) OR EXISTS (${LISTED} s.day IN (${days.slice(0, -1).join(", ")}) AND s.held)) AS known ` +
            `FROM (VALUES ${rows.join(", ")}) AS v)) ` +
            "WHERE known OR fresh <= (SELECT own + today FROM room) " +
            "ON CONFLICT (token, day, name, tags) DO UPDATE SET points = points + excluded.points RETURNING name, tags",
        )
        .bind(...params),
    );
  }
  const seriesStmts = stmts.length;
  stmts.push(db.prepare("INSERT INTO metric_usage (token, day, offered) VALUES (?1, ?2, ?3) ON CONFLICT (token, day) DO UPDATE SET offered = offered + excluded.offered").bind(token, day, valid));
  const ON_LIST = "EXISTS (SELECT 1 FROM metric_series AS s WHERE s.token = ?1 AND s.day = ?2 AND s.name = v.column1 AND s.tags = v.column2)";
  const foldList = [...folds.values()];
  for (let i = 0; i < foldList.length; i += POINTS_PER_STMT) {
    const params: unknown[] = [token, day];
    const rows: string[] = [];
    for (const f of foldList.slice(i, i + POINTS_PER_STMT)) {
      const k = params.length;
      // the hour, count, time and type are written as literals: whole numbers and a finite time made here, a METRIC_TYPES name
      rows.push(`(?${k + 1}, ?${k + 2}, ${f.hour}, '${f.type}', ?${k + 3}, ${f.count}, ?${k + 4}, ?${k + 5}, ?${k + 6}, ?${k + 7}, ${f.lastTs})`);
      params.push(f.name, f.tags, f.unit, f.sum, f.min, f.max, f.last);
    }
    stmts.push(
      db
        .prepare(
          "INSERT INTO metric_points (token, name, tags, hour, type, unit, count, sum, min, max, last, last_ts) " +
            "SELECT ?1, v.column1, v.column2, v.column3, v.column4, v.column5, v.column6, v.column7, v.column8, v.column9, v.column10, v.column11 " +
            `FROM (VALUES ${rows.join(", ")}) AS v WHERE ${ON_LIST} ` +
            "ON CONFLICT (token, name, hour, tags) DO UPDATE SET count = count + excluded.count, " +
            `sum = min(max(sum + excluded.sum, ${-Number.MAX_VALUE}), ${Number.MAX_VALUE}), ` +
            "min = min(min, excluded.min), max = max(max, excluded.max), " +
            "last = CASE WHEN excluded.last_ts >= last_ts THEN excluded.last ELSE last END, last_ts = max(last_ts, excluded.last_ts), " +
            "unit = CASE WHEN unit = '' THEN excluded.unit ELSE unit END",
        )
        .bind(...params),
    );
  }
  // each batch of buckets: an update grants it the new bucket rows left of the day's quota, then the insert adds to the
  // buckets that exist and makes the first `granted` new ones (in the order of the list); nothing writes metric_buckets
  // between the two, so both see the same new ones
  const bucketQuota = intIn(buckets, 0, Number.MAX_SAFE_INTEGER) ?? METRIC_BUCKET_QUOTA;
  const HAS_BUCKET = "EXISTS (SELECT 1 FROM metric_buckets AS b WHERE b.token = ?1 AND b.name = v.column1 AND b.hour = v.column3 AND b.tags = v.column2 AND b.bucket = v.column4)";
  const cellList = [...cells.values()];
  for (let i = 0; i < cellList.length; i += CELLS_PER_STMT) {
    const chunk = cellList.slice(i, i + CELLS_PER_STMT);
    const values = (first: number): string =>
      chunk.map((c, j) => `(?${first + 2 * j}, ?${first + 2 * j + 1}, ${c.hour}, ${c.bucket}, ${c.count}, ${j})`).join(", ");
    const pairs = chunk.flatMap((c) => [c.name, c.tags]);
    stmts.push(
      db
        .prepare(
          `WITH fresh AS (SELECT count(*) AS n FROM (VALUES ${values(4)}) AS v WHERE ${ON_LIST} AND NOT ${HAS_BUCKET}) ` +
            "UPDATE metric_usage SET granted = min((SELECT n FROM fresh), max(0, ?3 - buckets)), " +
            "buckets = buckets + min((SELECT n FROM fresh), max(0, ?3 - buckets)) WHERE token = ?1 AND day = ?2",
        )
        .bind(token, day, bucketQuota, ...pairs),
    );
    stmts.push(
      db
        .prepare(
          "INSERT INTO metric_buckets (token, name, tags, hour, bucket, count) SELECT ?1, name, tags, hour, bucket, n FROM (" +
            "SELECT name, tags, hour, bucket, n, old, sum(1 - old) OVER (ORDER BY ord ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS fresh FROM (" +
            `SELECT v.column1 AS name, v.column2 AS tags, v.column3 AS hour, v.column4 AS bucket, v.column5 AS n, v.column6 AS ord, ${HAS_BUCKET} AS old ` +
            `FROM (VALUES ${values(3)}) AS v WHERE ${ON_LIST})) ` +
            "WHERE old OR fresh <= (SELECT granted FROM metric_usage WHERE token = ?1 AND day = ?2) " +
            "ON CONFLICT (token, name, hour, tags, bucket) DO UPDATE SET count = count + excluded.count",
        )
        .bind(token, day, ...pairs),
    );
  }
  const out = await db.batch(stmts);
  const admitted = new Set<string>();
  for (let i = 0; i < seriesStmts; i++) for (const r of resultsOf<{ name: unknown; tags: unknown }>(out[i])) admitted.add(`${String(r.name)}\u0000${String(r.tags)}`);
  let kept = 0;
  for (const [sid, s] of series) if (admitted.has(sid)) kept += s.points;
  return { kept, dropped: list.length - kept };
}

// --------------------------------------------------------------------------------------------- reads

/**
 * An app's metric names with points in the hours from `since` on (epoch ms): each with the type and unit of its
 * latest hour, the tag keys seen, how many series, and its latest point's value and time. Sorted by name, at most
 * METRICS_LISTED. One statement.
 */
export async function listMetrics(db: D1Like, token: string, opts: { since: number }): Promise<MetricInfo[]> {
  if (typeof token !== "string" || !token) return [];
  const since = timeIn(opts?.since) ?? 0;
  const sql =
    "WITH p AS MATERIALIZED (SELECT name, tags, hour, type, unit, last, last_ts FROM metric_points WHERE token = ?1 AND hour >= ?2), " +
    "latest AS (SELECT name, type, unit, last, last_ts FROM (SELECT name, type, unit, last, last_ts, row_number() OVER (PARTITION BY name ORDER BY last_ts DESC, hour DESC, tags DESC) AS rn FROM p) WHERE rn = 1), " +
    "series AS (SELECT name, count(DISTINCT tags) AS n FROM p GROUP BY name), " +
    "keys AS (SELECT d.name AS name, group_concat(DISTINCT j.key) AS keys FROM (SELECT DISTINCT name, tags FROM p) AS d, json_each(d.tags) AS j GROUP BY d.name) " +
    "SELECT l.name, l.type, l.unit, l.last, l.last_ts, s.n AS series, k.keys FROM latest AS l JOIN series AS s ON s.name = l.name LEFT JOIN keys AS k ON k.name = l.name " +
    `ORDER BY l.name LIMIT ${METRICS_LISTED}`;
  const rows = resultsOf<{ name: string; type: string; unit: string; last: number; last_ts: number; series: number; keys: string | null }>(await db.prepare(sql).bind(token, Math.floor(since / H)).all());
  return rows.map((r) => ({
    name: String(r.name),
    type: (TYPE_SET.has(r.type) ? r.type : "counter") as MetricType,
    unit: String(r.unit ?? ""),
    tagKeys: typeof r.keys === "string" && r.keys ? r.keys.split(",").sort() : [],
    series: Number(r.series),
    last: finite(r.last),
    lastTs: Number(r.last_ts),
  }));
}

/**
 * One metric as a series of periods (hours or UTC days), oldest first, only the periods that have points: the
 * points of every series with the tags asked for added up, `last` the latest point's value, and for a distribution
 * its p50, p75 and p95. An unknown name or a tag filter no series can match gives []. One db.batch of 2 statements.
 */
export async function queryMetric(db: D1Like, token: string, q: MetricQuery): Promise<MetricPeriod[]> {
  const nowMs = nowOf(q?.now);
  if (typeof token !== "string" || !token || nowMs === undefined || typeof q.name !== "string" || !NAME_RE.test(q.name)) return [];
  const day = q.step === "day";
  const size = day ? D : H;
  const until = timeIn(q.until) ?? nowMs;
  const since = timeIn(q.since) ?? Math.max(0, until - (day ? 30 * D : 24 * H));
  if (since > until) return [];
  const last = Math.floor(until / size);
  const first = Math.max(Math.floor(since / size), last - (day ? METRIC_DAYS_MAX : METRIC_HOURS_MAX) + 1);
  const per = day ? 24 : 1;
  const params: unknown[] = [token, q.name, first * per, last * per + per - 1];
  let where = "token = ?1 AND name = ?2 AND hour >= ?3 AND hour <= ?4";
  if (q.tags !== undefined && q.tags !== null) {
    if (typeof q.tags !== "object" || Array.isArray(q.tags)) return [];
    const pairs = Object.entries(q.tags);
    if (pairs.length > TAGS_MAX) return [];
    for (const [k, v] of pairs) {
      const value = typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : undefined;
      if (!TAG_KEY_RE.test(k) || value === undefined) return [];
      params.push(`$."${k}"`, value);
      where += ` AND json_extract(tags, ?${params.length - 1}) = ?${params.length}`;
    }
  }
  const points =
    "SELECT t, c, s, lo, hi, last FROM (SELECT t, sum(count) OVER w AS c, sum(sum) OVER w AS s, min(min) OVER w AS lo, max(max) OVER w AS hi, last, " +
    "row_number() OVER (PARTITION BY t ORDER BY last_ts DESC, hour DESC, tags DESC) AS rn " +
    `FROM (SELECT hour / ${per} AS t, hour, tags, count, sum, min, max, last, last_ts FROM metric_points WHERE ${where}) WINDOW w AS (PARTITION BY t)) ` +
    "WHERE rn = 1 ORDER BY t";
  const rank = (pct: number): string => `min(CASE WHEN cum * 100 >= ${pct} * total THEN bucket END) AS p${pct}`;
  const pcts =
    `SELECT t, ${rank(50)}, ${rank(75)}, ${rank(95)} FROM (` +
    "SELECT t, bucket, sum(n) OVER (PARTITION BY t ORDER BY bucket ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum, sum(n) OVER (PARTITION BY t) AS total FROM (" +
    `SELECT hour / ${per} AS t, bucket, sum(count) AS n FROM metric_buckets WHERE ${where} GROUP BY t, bucket)) GROUP BY t`;
  const out = await db.batch([db.prepare(points).bind(...params), db.prepare(pcts).bind(...params)]);
  const byT = new Map<number, { p50: unknown; p75: unknown; p95: unknown }>();
  for (const r of resultsOf<{ t: number; p50: unknown; p75: unknown; p95: unknown }>(out[1])) byT.set(Number(r.t), r);
  return resultsOf<{ t: number; c: number; s: number; lo: number; hi: number; last: number }>(out[0]).map((r) => {
    const count = Number(r.c);
    const sum = finite(r.s);
    const min = finite(r.lo);
    const max = finite(r.hi);
    const period: MetricPeriod = { t: Number(r.t) * size, count, sum, min, max, avg: count > 0 ? Math.min(max, Math.max(min, sum / count)) : 0, last: finite(r.last) };
    const p = byT.get(Number(r.t));
    if (p) {
      const at = (b: unknown): number | undefined => (b === null || b === undefined ? undefined : Math.min(max, Math.max(min, metricBucketMid(Number(b)))));
      const p50 = at(p.p50);
      const p75 = at(p.p75);
      const p95 = at(p.p95);
      if (p50 !== undefined) period.p50 = p50;
      if (p75 !== undefined) period.p75 = p75;
      if (p95 !== undefined) period.p95 = p95;
    }
    return period;
  });
}

/** An app's series cap counter on the UTC day of `now`: series on the day's list, points kept and dropped by the cap. */
export async function metricUsage(db: D1Like, token: string, now: Date): Promise<MetricUsage> {
  const day = dayOf(nowOf(now) ?? 0);
  const row = await db
    .prepare(
      "SELECT (SELECT offered FROM metric_usage WHERE token = ?1 AND day = ?2) AS offered, count(*) AS series, coalesce(sum(points), 0) AS kept " +
        "FROM metric_series WHERE token = ?1 AND day = ?2",
    )
    .bind(token, day)
    .first<{ offered: number | null; series: number; kept: number }>();
  const kept = Number(row?.kept ?? 0);
  return { day, series: Number(row?.series ?? 0), kept, dropped: Math.max(0, Number(row?.offered ?? 0) - kept) };
}

// --------------------------------------------------------------------------------------------- retention

/** Apps that have sent points: their usage rows outlive their point rows (sweepMetrics). */
const APPS = "SELECT DISTINCT token FROM metric_usage";

/**
 * The daily sweep: point rows (and their buckets) of hours more than `keepDays` before `now` are deleted, at most
 * `max` point rows per call (METRIC_SWEEP_MAX by default) and SWEEP_BUCKETS times as many buckets: one point row can
 * have hundreds, and a statement that takes too long would fail the same way every hour. A point row whose buckets are
 * not all gone waits for the next call. `more` says that old rows are left and the sweep should be called again. Series lists older than keepDays are deleted; a usage row once its day is more than keepDays + 1 back
 * and its app has no point row that old left. One db.batch of 5 statements. A `keepDays` that is not a number of at
 * least 1 sweeps nothing.
 */
export async function sweepMetrics(db: D1Like, now: Date, keepDays: number = METRIC_KEEP_DAYS, max: number = METRIC_SWEEP_MAX): Promise<{ more: boolean }> {
  const nowMs = nowOf(now);
  if (nowMs === undefined || typeof keepDays !== "number" || !Number.isFinite(keepDays) || keepDays < 1) return { more: false };
  const cutoff = Math.max(0, nowMs - Math.floor(keepDays) * D);
  const hour = Math.floor(cutoff / H);
  const lim = intIn(max, 1, 1_000_000) ?? METRIC_SWEEP_MAX;
  // the same rows for both deletes: the oldest by the (token, hour) index's order, which the buckets delete leaves as it is
  const OLD = `SELECT token, name, hour, tags FROM metric_points WHERE token IN (${APPS}) AND hour < ?1 ORDER BY token, hour, name, tags LIMIT ?2`;
  const THEIRS = "b.token = o.token AND b.name = o.name AND b.hour = o.hour AND b.tags = o.tags";
  const out = await db.batch([
    db.prepare(`DELETE FROM metric_buckets WHERE (token, name, hour, tags, bucket) IN (SELECT b.token, b.name, b.hour, b.tags, b.bucket FROM (${OLD}) AS o CROSS JOIN metric_buckets AS b ON ${THEIRS} LIMIT ?3)`).bind(hour, lim, lim * SWEEP_BUCKETS),
    db.prepare(`DELETE FROM metric_points WHERE (token, name, hour, tags) IN (SELECT o.token, o.name, o.hour, o.tags FROM (${OLD}) AS o WHERE NOT EXISTS (SELECT 1 FROM metric_buckets AS b WHERE ${THEIRS}))`).bind(hour, lim),
    db.prepare(`DELETE FROM metric_series WHERE token IN (${APPS}) AND day < ?1`).bind(dayOf(cutoff)),
    // a point may be up to 5 minutes ahead of the day it arrived: its usage row is kept a day longer than its hour
    db.prepare("DELETE FROM metric_usage WHERE day < ?2 AND NOT EXISTS (SELECT 1 FROM metric_points AS p WHERE p.token = metric_usage.token AND p.hour < ?1)").bind(hour, dayOf(Math.max(0, cutoff - D))),
    db.prepare(`SELECT EXISTS (SELECT 1 FROM metric_points WHERE token IN (${APPS}) AND hour < ?1) AS more`).bind(hour),
  ]);
  return { more: Number(resultsOf<{ more: unknown }>(out[4])[0]?.more ?? 0) === 1 };
}

/** Everything of one app is deleted: its points, buckets, series lists and usage counters. One db.batch of 4 statements. */
export async function forgetMetrics(db: D1Like, token: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM metric_buckets WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM metric_points WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM metric_series WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM metric_usage WHERE token = ?1").bind(token),
  ]);
}
