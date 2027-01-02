// How many rows one app can add to D1, whatever is sent with its key, and how its counters are read back in bounded
// work. A project key is public (it ships in the app's page), so a sender chooses the routes, function names, error
// types, page-load ids and visit ids, and the database these rows are in also holds accounts, sessions and billing.
//
// Invariants:
// - Counters (`daily`, `hourly`): per app, bucket (UTC day or hour) and metric at most KEY_LIMITS different keys. A key
//   the bucket already has always goes on counting; totals (key '') and closed sets have no limit and need none; a
//   new key past the limit is counted under one key, "(other)", so a metric's sum is what it would have been. As many
//   places as the app had keys the day before, up to half of the limit (keptPlaces), are kept for those keys, so a
//   flood of made-up ones does not use up the places of the app's own pages (someone who sends yesterday's keys again
//   on purpose can still take them). An app that had few or none has the whole limit for its new ones.
// - A key counts once per KEY_BYTES of its text, so the limits bound the bytes too; no key a page really has is longer.
// - The check and the insert are one statement in one D1 transaction, and D1 runs one transaction at a time: batches
//   handled at the same moment cannot add more than the limit between them. No statement counts a bucket's keys: how
//   many there are is itself a row of the same table (metric KEYS_METRIC, key: the metric's name), raised by the
//   statement that adds keys and only then (NEW_METRIC: those not there the day before). So a batch whose keys are all
//   known writes what it always wrote.
//   A bucket that was open when this first ran has no such row, so it can hold one limit on top of what it had.
// - Rows made one at a time (a page load's state, a visit, a page view's paint timings) have a ceiling per app and UTC
//   day (ROW_LIMITS), counted in the same table (metric ROWS_METRIC). The paint timings' is checked in the insert; the
//   others' is read just before their rows are written, so batches in flight at that moment can go past it, by their
//   own rows and no more. What happens past one is said where it is used (dashboard.ts aggregate, watch-heat.ts
//   saveVitals); the counters go on in every case.
// - The bookkeeping metrics start with "#", which no counter's name does: every read here leaves them out, and the
//   daily sweep deletes them once nothing reads them (dashboard.ts retention).
// - No key is taken apart by a character a sender can send, and none holds a NUL (wellFormed): SQLite's text functions
//   stop at one.
// - Reads: readAll goes through at most READ_ROWS counter rows in one pass. A period with more (a year of an ordinary
//   app has more) is read by countKeys, one metric at a time, to the same numbers. Either way D1 answers with at most
//   TOP_KEYS keys per metric, how many there were and their sum, so nothing a sender did makes the answer large.

import type { D1Like, D1Stmt } from "./dashboard.js";
import { storedKey } from "./names.mjs";

/** Where keys past a metric's limit are counted. */
export const OTHER = "(other)";
/**
 * The bookkeeping rows' metrics: the places a metric's keys take in the bucket, those of them the app did not have the
 * day before, and how many rows of a kind the day has.
 */
export const KEYS_METRIC = "#keys";
export const NEW_METRIC = "#new";
export const ROWS_METRIC = "#rows";
/** All of them, for an IN (...). */
export const BOOKKEEPING = `'${KEYS_METRIC}', '${NEW_METRIC}', '${ROWS_METRIC}'`;

/** Different keys a metric may have: in a UTC day (`daily`), in a UTC hour (`hourly`). */
export type KeyLimit = readonly [day: number, hour: number];

/**
 * A metric keyed by a page or a function, and any metric not named below. A large site has a few hundred normalised
 * routes; a store whose product pages keep their names has more, but the dashboard lists at most 200 keys of a metric,
 * and a page that belongs in that list is among a day's first ones.
 */
export const PAGE_KEYS: KeyLimit = [1000, 500];
/** A page and one of its four scroll marks, or a page and how it was reached (seven ways, few of them common). */
const MARK_KEYS: KeyLimit = [4 * PAGE_KEYS[0], 4 * PAGE_KEYS[1]];
/**
 * A page and the one it was reached from; a page and an element clicked on it, or used first; a path of up to five
 * pages. Of these a site has several per page and, unlike pages, more the more visits it has. A made-up shop of 400
 * pages with 5,000 page views in its busiest hours and 104,000 a day has 9,300 different steps, 4,400 clicks, 1,600
 * first elements and 16,300 paths a day, and 2,200, 2,200, 1,500 and 1,500 an hour. The common ones come early in a
 * day: past the limit there is the tail of paths and steps taken once or twice.
 */
const STEP_KEYS: KeyLimit = [12_000, 2500];
const CLICK_KEYS: KeyLimit = [8000, 2500];
const FIRST_KEYS: KeyLimit = [6000, 2000];
const PATH_KEYS: KeyLimit = [8000, 2000];
/** Rage and dead clicks: the same pairs, of the few elements that make people click in vain. */
const TROUBLE_KEYS: KeyLimit = [3000, 1000];
/** A kind of visual check and a page: a fault in a shared template is on every page, and there can be a few of them. */
const CHECK_KEYS: KeyLimit = [2000, 1000];
/** Keyed by a word the runtime chose (a trigger, a diagnosis, a mode, a version): a few dozen exist. */
const WORD_KEYS: KeyLimit = [200, 100];
const HOST_KEYS: KeyLimit = [300, 100];
const SOURCE_KEYS: KeyLimit = [500, 200];

/** Metrics whose keys the collector itself chooses from a short list (or Cloudflare does: the country): no limit. */
const CLOSED = new Set(["latency_bucket", "webgpu_available", "visual_setting", "check_fix", "check_tier", "ix_device", "ix_browser", "ix_os", "ix_country", "ix_returning", ROWS_METRIC]);
/** How a page view was reached (`nav` of an interactions event); any other word is counted as OTHER. */
export const WAYS_IN: ReadonlySet<string> = new Set(["load", "reload", "back_forward", "push", "back", "forward", "pop"]);

const named = (limit: KeyLimit, metrics: string): [string, KeyLimit][] => metrics.split(" ").map((m) => [m, limit]);
export const KEY_LIMITS: ReadonlyMap<string, KeyLimit> = new Map([
  ...named(MARK_KEYS, "ix_scroll ix_arrive"),
  ...named(CHECK_KEYS, "check_issue"),
  ...named(STEP_KEYS, "ix_nav ix_nav_ms"),
  ...named(CLICK_KEYS, "ix_click"),
  ...named(FIRST_KEYS, "ix_first"),
  ...named(PATH_KEYS, "ix_path"),
  ...named(TROUBLE_KEYS, "ix_rage ix_dead"),
  ...named(
    WORD_KEYS,
    "runtime model_version mode model_kind model_state backend trigger diagnosis detect_diagnosis possible_diagnosis detect_trigger decision_mode " +
      "acted_action intervention action_outcome model_error_events fail_open model_errors action_limits check_kind error_type local_detect_diagnosis local_check_kind",
  ),
  // one per deployment address: a host that gives every preview its own name makes a few dozen a day
  ...named(HOST_KEYS, "host ix_utm_source ix_utm_medium ix_utm_campaign"),
  // dashboard.ts keeps the 200 kinds of error seen last (ERROR_KINDS), whatever this is
  ...named(SOURCE_KEYS, "ix_ref error_issue"),
]);

/**
 * Where a metric's keys past its limit are counted: OTHER, as a page or an element of its own. In ix_arrive that word
 * is already a way in that has no name, so its pages go under a pair of it.
 */
export const otherKey = (metric: string): string => (metric === "ix_arrive" ? `${OTHER}\t${OTHER}` : OTHER);

/**
 * The most keys a metric may have in a day or an hour, for this key; null when it needs none: a total, otherKey, a
 * closed set (the ways in, which ix_arrive also counts without a page, are one). A metric not listed has PAGE_KEYS.
 */
export const keyLimit = (metric: string, key: string, hourly: boolean): number | null =>
  key === "" || key === otherKey(metric) || CLOSED.has(metric) || (metric === "ix_arrive" && (key === OTHER || WAYS_IN.has(key))) ? null : (KEY_LIMITS.get(metric) ?? PAGE_KEYS)[hourly ? 1 : 0];

/**
 * Of a limit, the most places kept for keys the app also had the day before: half; a quarter for steps, clicks and
 * paths, of which many of an ordinary day's are new.
 */
const keptPlaces = (metric: string, limit: number): number => Math.floor(limit / ([STEP_KEYS, CLICK_KEYS, FIRST_KEYS, PATH_KEYS].includes(KEY_LIMITS.get(metric)!) ? 4 : 2));

/** A key takes one place of its metric's limit per this many bytes: two routes of 100 characters and what joins them fit. */
export const KEY_BYTES = 256;
const utf8 = new TextEncoder();
export const byteLength = (s: string): number => utf8.encode(s).length;
/** A character of a string is at most three bytes of UTF-8, so a short one needs no encoding to know it is one place. */
const placesOf = (s: string, each: number): number => (s.length * 3 <= each ? 1 : Math.max(1, Math.ceil(byteLength(s) / each)));

/**
 * Rows one app may add in a UTC day, by kind:
 * - page_loads: the state that makes a page load's totals exact (`sessions`, kept 2 days). 1.5 million page loads a
 *   month; past it a page load's state goes into one of PAGE_LOAD_SLOTS (dashboard.ts aggregate), and stays exact.
 * - visits: `visits` rows (kept 90 days), which entry and exit pages, bounces and funnels come from; one counts once per
 *   VISIT_BYTES of the page names in it, so the limit bounds the bytes too. About a million visits a month.
 * Paint timings depend on the app's plan (watch-heat.ts vitalsPerDay).
 */
export const ROW_LIMITS = { page_loads: 50_000, visits: 40_000 } as const;
export type RowKind = keyof typeof ROW_LIMITS | "paint_timings";

/** Rows an app's page loads past the day's limit share: each belongs to the page load that wrote to it last. */
export const PAGE_LOAD_SLOTS = 65_536;

/** What one place of the visits' limit holds: entry, exit and about ten routes of an ordinary site. */
const VISIT_BYTES = 256;
/** The places a visit takes, for this many bytes of page names (its entry page, its exit page and its routes). */
export const visitPlaces = (bytes: number): number => Math.max(1, Math.ceil(bytes / VISIT_BYTES));

/** The most one batch may add to one counter: keeps every sum finite (REAL, and JSON has no Infinity). */
const COUNT_MAX = 1e12;

/** The UTC day before a bucket's (`2026-12-23` or `2026-12-23T10`). */
export const dayBefore = (bucket: string): string => new Date(Date.parse(`${bucket.slice(0, 10)}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * A text for a JSON parameter: half a surrogate pair becomes the replacement character, as in a bound text, and so does
 * a NUL, at which SQLite would end the text (two keys would become one, or a key a total).
 */
// eslint-disable-next-line no-control-regex
export const wellFormed = (s: string): string => s.replace(/[\p{Surrogate}\u0000]/gu, "\ufffd");

/**
 * Add a batch's counters to a bucket: one statement (none when there is nothing to add), whatever their number.
 * `entries`: metric, key, count. `guard`: apply only while the condition holds (its parameters are ?5 and on).
 *
 * j: the batch's counters; `w`: the places a key takes; `fresh`: the bucket does not have the key; `old`: the day before
 * did. a: the fresh ones that fit, by the last place they take among the metric's keys (`nth`) and, for a new one,
 * among its new ones: as many places as the metric had the day before, at most `keep`, are not for those. Then every
 * counter, under its key or OTHER, and per metric the places taken.
 */
export function addCounters(db: D1Like, table: "daily" | "hourly", token: string, bucket: string, entries: Iterable<readonly [string, string, number]>, guard?: { sql: string; params: unknown[] }): D1Stmt[] {
  const col = table === "daily" ? "day" : "hour";
  // names that are no page and no kind share a key (names.mjs storedKey): counted once each here, they take one place
  const sums = new Map<string, [string, string, number]>();
  for (const [metric, raw, n] of entries) {
    if (!(n > 0)) continue;
    const key = storedKey(metric, wellFormed(raw));
    const had = sums.get(`${metric}\n${key}`);
    if (had) had[2] += n;
    else sums.set(`${metric}\n${key}`, [metric, key, n]);
  }
  const rows: [string, string, number, number | null, number, number][] = [];
  for (const [metric, key, n] of sums.values()) {
    const top = keyLimit(metric, key, table === "hourly");
    rows.push([metric, key, Math.min(n, COUNT_MAX), top, placesOf(key, KEY_BYTES), keptPlaces(metric, top ?? 0)]);
  }
  if (!rows.length) return [];
  const has = (t: string, c: string, day: string, x: string) => `EXISTS (SELECT 1 FROM ${t} o WHERE o.token = ?1 AND o.${c} = ${day} AND o.metric = ${x}.m AND o.key = ${x}.k)`;
  const taken = (kind: string, t: string, c: string, day: string, x: string) => `COALESCE((SELECT count FROM ${t} WHERE token = ?1 AND ${c} = ${day} AND metric = '${kind}' AND key = ${x}.m), 0)`;
  return [
    db
      .prepare(
        `INSERT INTO ${table} (token, ${col}, metric, key, count) ` +
          "WITH j AS MATERIALIZED (SELECT i, m, k, c, top, w, keep, (top IS NOT NULL AND NOT " +
          `${has(table, col, "?2", "v")}) AS fresh FROM (SELECT key AS i, value ->> 0 AS m, value ->> 1 AS k, value ->> 2 AS c, value ->> 3 AS top, value ->> 4 AS w, value ->> 5 AS keep FROM json_each(?3)) v), ` +
          `f AS (SELECT i, m, top, w, keep, ${has("daily", "day", "?4", "j")} AS old FROM j WHERE fresh), ` +
          "a AS MATERIALIZED (SELECT i, m, w, old FROM (SELECT i, m, top, w, keep, old, " +
          `SUM(w) OVER (PARTITION BY m ORDER BY old DESC, i) + ${taken(KEYS_METRIC, table, col, "?2", "f")} AS nth, ` +
          `SUM(CASE WHEN old THEN 0 ELSE w END) OVER (PARTITION BY m ORDER BY old DESC, i) + ${taken(NEW_METRIC, table, col, "?2", "f")} AS new FROM f) n ` +
          `WHERE nth <= top AND (old OR new <= top - MIN(keep, ${taken(KEYS_METRIC, "daily", "day", "?4", "n")}))) ` +
          "SELECT ?1, ?2, m, k, c FROM (" +
          `SELECT m, CASE WHEN fresh AND i NOT IN (SELECT i FROM a) THEN (CASE m WHEN 'ix_arrive' THEN '${otherKey("ix_arrive")}' ELSE '${OTHER}' END) ELSE k END AS k, SUM(c) AS c FROM j GROUP BY 1, 2 ` +
          `UNION ALL SELECT '${KEYS_METRIC}', m, SUM(w) FROM a GROUP BY m UNION ALL SELECT '${NEW_METRIC}', m, SUM(w) FROM a WHERE NOT old GROUP BY m` +
          `) WHERE ${guard?.sql ?? "true"} ` +
          `ON CONFLICT (token, ${col}, metric, key) DO UPDATE SET count = count + excluded.count`,
      )
      .bind(token, bucket, JSON.stringify(rows), dayBefore(bucket), ...(guard?.params ?? [])),
  ];
}

/** SQL for how many rows of a kind the app has this UTC day; `token` and `day` are parameters or columns there. */
export const rowsToday = (kind: RowKind, token: string, day: string): string => `COALESCE((SELECT count FROM daily WHERE token = ${token} AND day = ${day} AND metric = '${ROWS_METRIC}' AND key = '${kind}'), 0)`;

// ------------------------------------------------------------------------------------------ reading

/** Counter rows one read goes through at once: a year of an app with 1,300 of them a day. */
export const READ_ROWS = 500_000;
/** Keys per metric an answer holds (the most counted); the dashboard lists 200 at most. */
export const TOP_KEYS = 500;
/**
 * Keys of one metric in one bucket that countKeys reads. No bucket the limits apply to has that many, nor does an
 * ordinary app's from before them; one that was flooded then is read this far by name. PAIR_LEAST, a little over the
 * highest limit, when the period has more than PAIR_SUM such keys in all.
 */
export const PAIR_ROWS = 20_000;
const PAIR_LEAST = Math.max(...[...KEY_LIMITS.values()].map(([day]) => day)) + 2;
const PAIR_SUM = 12_000_000;
/**
 * Keys countKeys adds up for one metric (it holds them while it does), over a period's buckets: a bucket brings its most
 * counted ones, never fewer than BUCKET_LEAST. So a metric keyed by a page is never cut in a period of up to a year.
 */
const GROUP_KEYS = 400_000;
const BUCKET_LEAST = PAGE_KEYS[0] + 2;
/** Rows the statements of one D1 batch go through, about (a statement has 30 seconds). */
const BATCH_ROWS = 2_000_000;

export interface KeyCounts {
  /** key '' per metric. */
  totals: Record<string, number>;
  /** Per metric its most counted keys, at most TOP_KEYS. */
  top: Record<string, { key: string; count: number }[]>;
  /** For a metric with more keys than that: how many more, and their sum. */
  rest: Record<string, { keys: number; count: number }>;
  /** Counter rows the one-pass read went through; over READ_ROWS it stopped, and the answer is not complete. */
  read: number;
  /** Metrics with more keys in a bucket than countKeys reads (flooded before the limits): keys may be missing. */
  partial: string[];
}

/** From `g` (metric, key, c, n): the keys ranked per metric, the totals beside them. */
const RANKED =
  "w AS (SELECT metric, key, c, ROW_NUMBER() OVER (PARTITION BY metric, key = '' ORDER BY c DESC, key) AS nth, COUNT(*) OVER (PARTITION BY metric, key = '') AS keys, " +
  "SUM(c) OVER (PARTITION BY metric, key = '') AS total, SUM(n) OVER () AS seen FROM g) " +
  `SELECT metric, key, c, keys, total, seen FROM w WHERE nth <= ${TOP_KEYS} ORDER BY metric, key`;

/** The counters of a period in one pass over its rows, as every read was; it stops after READ_ROWS. */
export const readAll = (db: D1Like, table: "daily" | "hourly", token: string, from: string, most = READ_ROWS): D1Stmt =>
  db
    .prepare(
      `WITH src AS (SELECT metric, key, count FROM ${table} WHERE token = ?1 AND ${table === "daily" ? "day" : "hour"} >= ?2 AND metric NOT IN (${BOOKKEEPING}) LIMIT ?3), ` +
        "g AS (SELECT metric, key, SUM(count) AS c, COUNT(*) AS n FROM src GROUP BY metric, key), " +
        RANKED,
    )
    .bind(token, from, most + 1);

/** What readAll answered, or one metric's statement of countKeys. */
export function keyCounts(rows: Record<string, unknown>[]): KeyCounts {
  const out: KeyCounts = { totals: {}, top: {}, rest: {}, read: Number(rows[0]?.seen) || 0, partial: [] };
  for (const r of rows) {
    const metric = String(r.metric);
    const key = String(r.key ?? "");
    const count = Number(r.c) || 0;
    if (key === "") {
      out.totals[metric] = count;
      continue;
    }
    (out.top[metric] ??= []).push({ key, count });
    const keys = Number(r.keys) || 0;
    if (keys <= TOP_KEYS) continue;
    const rest = (out.rest[metric] ??= { keys, count: Number(r.total) || 0 });
    rest.keys--;
    rest.count -= count;
  }
  return out;
}

/**
 * The counters of the buckets named, one metric at a time by the primary key: what readAll answers, for a period with
 * more rows than one pass goes through (`metrics`: only these). The totals, the sums and the counts of the keys listed
 * are exact. Work and memory are bounded whatever the table holds:
 * - A metric with more keys in the period than GROUP_KEYS brings each bucket's most counted ones, and the ones listed
 *   are then counted over every bucket. `rest.keys` is then the least there were.
 * - A bucket with more keys of a metric than PAIR_ROWS has its first ones by name read, and the metric is `partial`.
 */
export async function countKeys(db: D1Like, table: "daily" | "hourly", token: string, buckets: string[], metrics?: string[]): Promise<KeyCounts> {
  const out: KeyCounts = { totals: {}, top: {}, rest: {}, read: 0, partial: [] };
  if (!buckets.length) return out;
  const col = table === "daily" ? "day" : "hour";
  const days = JSON.stringify(buckets);
  const first = (b: string, after: string) => `(SELECT MIN(metric) FROM ${table} WHERE token = ?1 AND ${col} = ${b} AND metric > ${after})`;
  // the metrics each bucket has, one seek each ('$' is the first character after '#', the bookkeeping rows'), or the
  // ones asked for; then how many keys each metric has in the bucket that has most, and in all
  const pairs = metrics
    ? "p(b, m) AS (SELECT b.value, m.value FROM json_each(?2) b CROSS JOIN json_each(?4) m)"
    : `p(b, m) AS (SELECT value, ${first("value", "'$'")} FROM json_each(?2) UNION ALL SELECT b, ${first("p.b", "p.m")} FROM p WHERE m IS NOT NULL)`;
  const sizes = (
    await db
      .prepare(
        `WITH RECURSIVE ${pairs} SELECT m, MAX(n) AS most, SUM(n) AS n FROM (SELECT m, (SELECT COUNT(*) FROM (SELECT 1 FROM ${table} WHERE token = ?1 AND ${col} = p.b AND metric = p.m LIMIT ?3)) AS n FROM p WHERE m IS NOT NULL) GROUP BY m HAVING SUM(n) > 0`,
      )
      .bind(token, days, PAIR_ROWS + 1, ...(metrics ? [JSON.stringify(metrics)] : []))
      .all<{ m: string; most: number; n: number }>()
  ).results ?? [];
  const cap = sizes.reduce((s, x) => s + Number(x.n), 0) > PAIR_SUM ? PAIR_LEAST : PAIR_ROWS;
  const each = Math.max(BUCKET_LEAST, Math.floor(GROUP_KEYS / buckets.length));

  const cut: string[] = [];
  const todo = sizes.map(({ m, most, n }) => {
    const where = `r.token = ?1 AND r.${col} = q.b AND r.metric = ?3`;
    const far = Number(most) > cap;
    if (far) out.partial.push(m);
    if (Number(most) <= each) {
      return { n: Number(n), stmt: db.prepare(`WITH q AS (SELECT value AS b FROM json_each(?2)), g AS (SELECT ?3 AS metric, r.key AS key, SUM(r.count) AS c, 0 AS n FROM q CROSS JOIN ${table} r WHERE ${where} GROUP BY r.key), ${RANKED}`).bind(token, days, m) };
    }
    cut.push(m);
    // upto: the key a bucket is read up to (a blob sorts after every text, so x'' is "no end"). least: the count of the
    // first one it leaves out (null: it brings every key). The row with key x'' is the sum of what was left out
    const upto = far ? `COALESCE((SELECT key FROM ${table} WHERE token = ?1 AND ${col} = value AND metric = ?3 ORDER BY key LIMIT 1 OFFSET ${cap}), x'')` : "x''";
    return {
      n: 3 * Number(n),
      stmt: db
        .prepare(
          `WITH d AS MATERIALIZED (SELECT value AS b, ${upto} AS upto FROM json_each(?2)), ` +
            `q AS MATERIALIZED (SELECT b, upto, (SELECT r.count FROM ${table} r WHERE r.token = ?1 AND r.${col} = d.b AND r.metric = ?3 AND r.key > '' AND r.key < d.upto ORDER BY r.count DESC LIMIT 1 OFFSET ?4) AS least FROM d), ` +
            `g AS (SELECT ?3 AS metric, r.key AS key, SUM(r.count) AS c, 0 AS n FROM q CROSS JOIN ${table} r WHERE ${where} AND r.key < q.upto AND (q.least IS NULL OR r.key = '' OR r.count > q.least) GROUP BY r.key), ` +
            `l AS (SELECT SUM(r.count) AS c FROM q CROSS JOIN ${table} r WHERE q.least IS NOT NULL AND ${where} AND r.key > '' AND r.key < q.upto AND r.count <= q.least), ` +
            RANKED.replace("SUM(n) OVER () AS seen", "(SELECT c FROM l) AS seen"),
        )
        .bind(token, days, m, each),
    };
  });
  for (let i = 0; i < todo.length; ) {
    const part: D1Stmt[] = [];
    for (let n = 0; i < todo.length && (!part.length || n + todo[i]!.n <= BATCH_ROWS); i++) {
      part.push(todo[i]!.stmt);
      n += todo[i]!.n;
    }
    for (const r of await db.batch(part)) {
      const one = keyCounts(((r as { results?: Record<string, unknown>[] } | null)?.results ?? []) as Record<string, unknown>[]);
      Object.assign(out.totals, one.totals);
      Object.assign(out.top, one.top);
      Object.assign(out.rest, one.rest);
      // `read` is what this metric's buckets left out
      for (const m of Object.keys(one.top)) if (one.read > 0) (out.rest[m] ??= { keys: 0, count: 0 }).count += one.read;
    }
  }
  // a listed key's count over every bucket, also where it was not among the most counted
  const listed = cut.filter((m) => out.rest[m] && out.top[m]);
  if (listed.length) {
    const exact = await db.batch(listed.map((m) => readKeys(db, table, token, buckets, m, out.top[m]!.map((x) => x.key))));
    listed.forEach((m, i) => {
      const counts = new Map(((exact[i] as { results?: Record<string, unknown>[] })?.results ?? []).map((r) => [String(r.key), Number(r.c) || 0]));
      for (const x of out.top[m]!) {
        const c = counts.get(x.key) ?? x.count;
        out.rest[m]!.count -= c - x.count;
        x.count = c;
      }
      out.rest[m]!.count = Math.max(0, out.rest[m]!.count);
    });
  }
  return out;
}

/** The counts of one metric's keys in each bucket (`b`, `key`, `c`), at most `most` keys of a bucket. */
export const readPerBucket = (db: D1Like, table: "daily" | "hourly", token: string, buckets: string[], metric: string, most = WORD_KEYS[0] + 2): D1Stmt => {
  const col = table === "daily" ? "day" : "hour";
  return db
    .prepare(
      `WITH q AS MATERIALIZED (SELECT value AS b, COALESCE((SELECT key FROM ${table} WHERE token = ?1 AND ${col} = value AND metric = ?3 ORDER BY key LIMIT 1 OFFSET ?4), x'') AS upto FROM json_each(?2)) ` +
        `SELECT q.b AS b, r.key AS key, r.count AS c FROM q CROSS JOIN ${table} r WHERE r.token = ?1 AND r.${col} = q.b AND r.metric = ?3 AND r.key < q.upto`,
    )
    .bind(token, JSON.stringify(buckets), metric, most);
};

/** Totals (key '') of the metrics named in each bucket (`b`, `metric`, `c`): one row each, by the primary key. */
export const readTotals = (db: D1Like, table: "daily" | "hourly", token: string, buckets: string[], metrics: string[]): D1Stmt =>
  db
    .prepare(
      `SELECT b.value AS b, r.metric AS metric, r.count AS c FROM json_each(?2) b CROSS JOIN json_each(?3) m CROSS JOIN ${table} r ` +
        `WHERE r.token = ?1 AND r.${table === "daily" ? "day" : "hour"} = b.value AND r.metric = m.value AND r.key = ''`,
    )
    .bind(token, JSON.stringify(buckets), JSON.stringify(metrics));

/** The most counted keys of one metric that hold one of these texts (in small letters), at most 200, over the buckets named. */
export const namedKeys = (db: D1Like, table: "daily" | "hourly", token: string, buckets: string[], metric: string, parts: readonly string[]): D1Stmt =>
  db
    .prepare(
      `SELECT r.key AS key, SUM(r.count) AS c FROM json_each(?2) b CROSS JOIN ${table} r WHERE r.token = ?1 AND r.${table === "daily" ? "day" : "hour"} = b.value AND r.metric = ?3 AND r.key > '' ` +
        "AND EXISTS (SELECT 1 FROM json_each(?4) k WHERE instr(lower(r.key), k.value) > 0) GROUP BY r.key ORDER BY c DESC, r.key LIMIT 200",
    )
    .bind(token, JSON.stringify(buckets), metric, JSON.stringify(parts));

/** The counts of the keys named (`key`, `c`) over the buckets, each by the primary key. */
export const readKeys = (db: D1Like, table: "daily" | "hourly", token: string, buckets: string[], metric: string, keys: string[]): D1Stmt =>
  db
    .prepare(
      `SELECT r.key AS key, SUM(r.count) AS c FROM json_each(?2) b CROSS JOIN json_each(?4) k CROSS JOIN ${table} r ` +
        `WHERE r.token = ?1 AND r.${table === "daily" ? "day" : "hour"} = b.value AND r.metric = ?3 AND r.key = k.value GROUP BY r.key`,
    )
    .bind(token, JSON.stringify(buckets), metric, JSON.stringify(keys));
