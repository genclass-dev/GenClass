// What each app used of the platform today (platform_usage, migrations/0062): the limits that hold for an app as a
// whole, and for the database every customer shares. A project key is public and a flood can come from many addresses,
// so the limiter per address (ingest.ts) does not bound what one app can make D1 hold or write; this does.
//
// The day's budget (takeRoom, before the stores): each request adds the rows and bytes its cleaned records are
// estimated to write; what the trace, log and metric stores then refuse is given back, but for the little a refused
// record still costs. Past DAY_WRITES or DAY_BYTES an app's spans, logs, metrics, page speed and sessions of that UTC
// day are dropped and counted as dropped. Its errors go on until ERRORS_UNTIL times that, and its check-ins until
// CHECKINS_UNTIL times: a dropped check-in would be told to its owner as a job that did not run, and the check-ins
// kept per app are few (monitors.ts). Past that, nothing more is kept that day. Apps with neither an account nor a plan share one such budget (NO_ACCOUNT): anyone can make those
// without signing up, so a budget each bounds nothing.
//
// The database's size: D1 answers every statement with the size of the database after it. At SIZE_STOP the platform
// keeps check-ins only, for any app, so that a full database (10 GB, which cannot be raised, and then refuses every
// write) never stops what else is in it: sign-in, billing and the dashboards. The sweeps make room again. sizeNotice
// (the hourly run) tells us by e-mail from SIZE_WARN on.
//
// Invariants:
// - One row per app and UTC day, only added to (but for what is given back), and not at all once it is past the last
//   limit (the limit is in the statement's own WHERE); no text of a record is kept here.
// - Only what is kept is counted: past the day's budget a request adds its errors' and check-ins' share, not the spans
//   that are dropped, so that a flood of one kind does not use up the room kept for the other.
// - A counter that cannot be read or written (a database before migration 0062, a D1 error) refuses nothing: the
//   stores' own limits still hold, and a counter must never lose an app's records.
// - What an isolate knows to be past a limit costs no D1 query for AGAIN_MS; then it asks again (an app may have been
//   given an account meanwhile, or the database room).
// - Time comes in as `now`. Nothing here throws except the statements a caller puts into its own batch.

import type { Env } from "../collector.js";
import type { D1Like, D1Stmt } from "../dashboard.js";
import { metricBucketOf, tagsText } from "./metrics.js";
import { alsoProblems, type PBatch, type PMetric } from "./model.js";

// --------------------------------------------------------------------------------------------- limits

/** Rows one app's records may write in a UTC day, by the estimate below. */
export const DAY_WRITES = 5_000_000;
/** Bytes one app's records may take in a UTC day, by the estimate below. */
export const DAY_BYTES = 250_000_000;
/** Errors are kept until this many times the day's budget, check-ins until that many. */
export const ERRORS_UNTIL = 1.25;
export const CHECKINS_UNTIL = 2;
/** The database's size, in bytes, from which the platform keeps check-ins only. D1's own limit is 10 GB. */
export const SIZE_STOP = 7_000_000_000;
/** The size from which the hourly run writes to us about it, once a day. */
export const SIZE_WARN = 4_000_000_000;
/** The row that apps with neither an account nor a plan count on together. */
export const NO_ACCOUNT = "(no account)";
/** The row that says a size notice went out on its day. */
const NOTICE = "(size notice)";
/** How long an isolate goes by what it learned about an app or the database's size before it asks again. */
export const AGAIN_MS = 60_000;
/** Days a counter is kept, its own included. */
export const USAGE_DAYS = 3;

type Kind = "errors" | "spans" | "logs" | "metrics" | "checkins" | "sessions" | "vitals";
/** Rows one record of a kind writes, index rows included (measured on D1's own rows_written, small batches). */
const WRITES: Record<Exclude<Kind, "metrics">, number> = { errors: 7, spans: 3, logs: 2, checkins: 4, sessions: 3, vitals: 5 };
/** Rows such an error writes besides, in the tables of the overview and Problems (five, with their indexes; model.ts alsoProblems). */
const PROBLEM_WRITES = 14;
/**
 * What a refused record still costs, in rows written: a span its part in the request timings (perf.ts), which count
 * every request; a metric point the look for its series (a flood of made-up series must reach the budget too).
 */
const REFUSED_WRITES: Partial<Record<Kind, number>> = { spans: 0.5, metrics: 0.1 };
/** What a stored span or log line takes besides its text; the other kinds mostly add to rows that are there. */
const ROW_BYTES: Partial<Record<Kind, number>> = { spans: 120, logs: 120 };
/** What a metric's row takes besides its name and tags. */
const METRIC_ROW_BYTES = 60;
const KINDS: readonly Kind[] = ["errors", "spans", "logs", "metrics", "checkins", "sessions", "vitals"];

// --------------------------------------------------------------------------------------------- the counters

/** What else is counted: session ids whose outcome is kept and release names that were new (releases.ts). */
export const USAGE_KINDS = ["session_ids", "releases"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export const usageDay = (now: Date): string => now.toISOString().slice(0, 10);
const whole = (n: number | undefined): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** Add to an app's counters of the day, for a caller's own batch. One statement, one row. */
export function addUsage(db: D1Like, token: string, now: Date, add: Partial<Record<UsageKind, number>>): D1Stmt {
  return db
    .prepare(
      "INSERT INTO platform_usage (token, day, session_ids, releases) VALUES (?1, ?2, ?3, ?4) " +
        "ON CONFLICT (token, day) DO UPDATE SET session_ids = platform_usage.session_ids + excluded.session_ids, releases = platform_usage.releases + excluded.releases",
    )
    .bind(token, usageDay(now), whole(add.session_ids), whole(add.releases));
}

/** What an app used of one kind today; 0 when it cannot be read. One read of one row. */
export async function usedToday(db: D1Like, token: string, now: Date, kind: UsageKind): Promise<number> {
  try {
    const r = await db.prepare(`SELECT ${kind === "releases" ? "releases" : "session_ids"} AS used FROM platform_usage WHERE token = ?1 AND day = ?2`).bind(token, usageDay(now)).first<{ used: number }>();
    return Number(r?.used) || 0;
  } catch {
    return 0;
  }
}

/** The daily sweep: counters of days before the last USAGE_DAYS. One statement (the table holds one row per app and day). */
export async function sweepUsage(db: D1Like, now: Date): Promise<void> {
  await db.prepare("DELETE FROM platform_usage WHERE day < ?1").bind(usageDay(new Date(now.getTime() - (USAGE_DAYS - 1) * 86_400_000))).run();
}

/** Delete every counter of one app (the app was deleted). One statement. */
export async function forgetUsage(db: D1Like, token: string): Promise<void> {
  await db.prepare("DELETE FROM platform_usage WHERE token = ?1").bind(token).run();
}

// --------------------------------------------------------------------------------------------- the day's budget

/** What there is room for: every record, errors and check-ins, check-ins, nothing. */
export type Room = "all" | "errors" | "checkins" | "none";
/** In the order a day goes through them; the row's `level` is the place in this list. */
const ROOMS: readonly Room[] = ["all", "errors", "checkins", "none"];
const KEPT: Record<Room, readonly Kind[]> = { all: KINDS, errors: ["errors", "checkins"], checkins: ["checkins"], none: [] };

interface Known {
  day: string;
  room: Room;
  until: number;
}
const past = new Map<string, Known>();
const PAST_MAX = 5_000;
/** Until when an isolate goes by a database that was too large; 0 when it was not. */
let fullUntil = 0;

/** For the tests: forget what this isolate knows. */
export function clearUsageCache(): void {
  past.clear();
  fullUntil = 0;
}

interface Cost {
  records: number;
  writes: number;
  bytes: number;
}

const utf8 = new TextEncoder();

/**
 * What a batch's metric points write. metrics.ts adds them up first: a row for each series in the day's list, one
 * (and its index row) for each series and hour, one for each of a timing's sizes. A server that times every request
 * sends hundreds of points that become some 30 rows; counting each point would use up its app's day in hours.
 */
function metricCost(list: readonly PMetric[]): { writes: number; bytes: number } {
  const series = new Map<string, number>();
  const rows = new Set<string>();
  let writes = 1; // the app's metric_usage row
  let bytes = 0;
  const HOUR = 3_600_000;
  for (const m of list) {
    const sid = `${m.name}\u0000${tagsText(m.tags) ?? ""}`;
    let size = series.get(sid);
    if (size === undefined) {
      size = utf8.encode(sid).length + METRIC_ROW_BYTES;
      series.set(sid, size);
      writes++;
      bytes += size;
    }
    const hour = `${sid}\u0000${Math.floor(m.ts / HOUR)}`;
    if (!rows.has(hour)) {
      rows.add(hour);
      writes += 2;
      bytes += size;
    }
    if (m.type !== "distribution") continue;
    const bucket = `${hour}\u0000${metricBucketOf(m.value)}`;
    if (!rows.has(bucket)) {
      rows.add(bucket);
      writes++;
      bytes += size;
    }
  }
  return { writes, bytes };
}

/** What each kind of these batches is estimated to cost, from the records as model.ts cleaned them. */
function costs(batches: PBatch[]): Record<Kind, Cost> {
  const out = {} as Record<Kind, Cost>;
  for (const k of KINDS) {
    const c: Cost = { records: 0, writes: 0, bytes: 0 };
    for (const b of batches) {
      const n = b[k].length;
      if (!n) continue;
      c.records += n;
      if (k === "metrics") {
        const m = metricCost(b.metrics);
        c.writes += m.writes;
        c.bytes += m.bytes;
        continue;
      }
      c.writes += n * (WRITES[k] + (k === "errors" && alsoProblems(b) ? PROBLEM_WRITES : 0));
      c.bytes += utf8.encode(JSON.stringify(b[k])).length + n * (ROW_BYTES[k] ?? 0);
    }
    out[k] = c;
  }
  return out;
}

const sum = (c: Record<Kind, Cost>, kinds: readonly Kind[]): Cost =>
  kinds.reduce((t, k) => ({ records: t.records + c[k].records, writes: t.writes + c[k].writes, bytes: t.bytes + c[k].bytes }), { records: 0, writes: 0, bytes: 0 });

/** Whose row an app counts on: its own, or the one apps with neither an account nor a plan share. */
const ROW = `COALESCE((SELECT p.token FROM projects p WHERE p.token = ?1 AND (p.account_id IS NOT NULL OR p.plan IS NOT NULL)), '${NO_ACCOUNT}')`;
const U = "platform_usage";
/** The place in ROOMS of the row as it was before the request. */
const LEVEL = `CASE WHEN ${U}.writes < ?9 AND ${U}.bytes < ?10 THEN 0 WHEN ${U}.writes < ?11 AND ${U}.bytes < ?12 THEN 1 ELSE 2 END`;
// SELECT ... WHERE true: SQLite needs the WHERE to read ON CONFLICT after a SELECT as the upsert's
const SPEND =
  `INSERT INTO ${U} (token, day, writes, bytes, level) SELECT ${ROW}, ?2, ?3, ?4, 0 WHERE true ON CONFLICT (token, day) DO UPDATE SET ` +
  `writes = ${U}.writes + CASE ${LEVEL} WHEN 0 THEN ?3 WHEN 1 THEN ?5 ELSE ?7 END, ` +
  `bytes = ${U}.bytes + CASE ${LEVEL} WHEN 0 THEN ?4 WHEN 1 THEN ?6 ELSE ?8 END, ` +
  `level = ${LEVEL} WHERE ${U}.writes < ?13 AND ${U}.bytes < ?14 RETURNING token, level`;

/** The batches with these kinds only, and how many records of each other kind that left out. */
function only(batches: PBatch[], room: Room): { batches: PBatch[]; dropped: Record<string, number> } {
  if (room === "all") return { batches, dropped: {} };
  const out = KINDS.filter((k) => !KEPT[room].includes(k));
  const dropped: Record<string, number> = {};
  for (const b of batches) for (const k of out) if (b[k].length) dropped[k] = (dropped[k] ?? 0) + b[k].length;
  if (room === "none") return { batches: [], dropped };
  const empty = Object.fromEntries(out.map((k) => [k, []]));
  return { batches: Object.keys(dropped).length ? batches.map((b) => ({ ...b, ...empty }) as PBatch) : batches, dropped };
}

/** What takeRoom let through, what it left out by kind, and how to give back what the stores then refused. */
export interface Taken {
  room: Room;
  batches: PBatch[];
  dropped: Record<string, number>;
  /** Take the spans, log lines and metric points the stores did not keep off the day's count again. Never throws. */
  giveBack: (refused: Record<string, number>) => Promise<void>;
}

const nothingBack = async (): Promise<void> => undefined;

/**
 * What of a request's batches there is room for. At most one statement; none for a request this isolate knows there
 * is no room for. Never throws: when the counter cannot be used, everything is let through.
 */
export async function takeRoom(db: D1Like, token: string, batches: PBatch[], now: Date): Promise<Taken> {
  const day = usageDay(now);
  const nowMs = now.getTime();
  const known = past.get(token);
  let before: Room = known && known.day === day && known.until > nowMs ? known.room : "all";
  if (nowMs < fullUntil && before !== "none") before = "checkins";
  const answer = (room: Room, giveBack: Taken["giveBack"] = nothingBack): Taken => ({ room, ...only(batches, room), giveBack });
  const cost = costs(batches);
  const all = sum(cost, KEPT[before]);
  if (!all.records) return answer(before);
  const errors = sum(cost, KEPT[before].filter((k) => KEPT.errors.includes(k)));
  const checkins = sum(cost, KEPT.checkins);
  let r: { results: { token: string; level: number }[]; meta?: { size_after?: unknown } };
  try {
    r = await db
      .prepare(SPEND)
      .bind(
        token, day, all.writes, all.bytes, errors.writes, errors.bytes, checkins.writes, checkins.bytes,
        DAY_WRITES, DAY_BYTES, DAY_WRITES * ERRORS_UNTIL, DAY_BYTES * ERRORS_UNTIL, DAY_WRITES * CHECKINS_UNTIL, DAY_BYTES * CHECKINS_UNTIL,
      )
      .all<{ token: string; level: number }>();
  } catch {
    return answer(before);
  }
  const row = r.results?.[0];
  let room: Room = row ? (ROOMS[Number(row.level)] ?? "all") : "none";
  if (room !== "all") {
    if (past.size >= PAST_MAX) past.clear();
    past.set(token, { day, room, until: nowMs + AGAIN_MS });
  }
  const size = r.meta?.size_after;
  if (typeof size === "number" && size >= SIZE_STOP) {
    if (nowMs >= fullUntil) {
      // the one line an operator can find in the worker's log: no app, no record
      console.error(`platform: the database holds ${megabytes(size)}, over ${megabytes(SIZE_STOP)}; only check-ins are kept until it is smaller`);
    }
    fullUntil = nowMs + AGAIN_MS;
  }
  if (nowMs < fullUntil && room !== "none") room = "checkins";
  if (ROOMS.indexOf(before) > ROOMS.indexOf(room)) room = before;
  if (room !== "all" || !row) return answer(room);
  return answer(room, async (refused) => {
    const back = { writes: 0, bytes: 0 };
    for (const k of ["spans", "logs", "metrics"] as const) {
      const c = cost[k];
      if (!c.records) continue;
      const n = Math.min(whole(refused[k]), c.records);
      back.writes += Math.max(0, Math.floor(n * (c.writes / c.records - (REFUSED_WRITES[k] ?? 0))));
      back.bytes += Math.floor((c.bytes * n) / c.records);
    }
    if (!back.writes) return;
    await db
      .prepare(`UPDATE ${U} SET writes = MAX(0, writes - ?3), bytes = MAX(0, bytes - ?4) WHERE token = ?1 AND day = ?2`)
      .bind(row.token, day, back.writes, back.bytes)
      .run()
      .catch(() => undefined);
  });
}

// --------------------------------------------------------------------------------------------- telling us

function megabytes(n: number): string {
  return `${Math.round(n / 1e6).toLocaleString("en-CA")} MB`;
}

/**
 * The hourly run: once a day while the database is over SIZE_WARN, a short e-mail to our own support address, because
 * at SIZE_STOP the platform keeps next to nothing for anybody and nothing else would say so. No app and no customer is named.
 * Whether one was sent. Never throws.
 */
export async function sizeNotice(env: Pick<Env, "DB" | "EMAIL">, now: Date): Promise<boolean> {
  try {
    const db = env.DB;
    if (!db || !env.EMAIL) return false;
    const r = (await db.prepare("SELECT 1 AS one").all()) as { meta?: { size_after?: unknown } };
    const size = r.meta?.size_after;
    if (typeof size !== "number" || size < SIZE_WARN) return false;
    // claimed before it is sent: two runs of one hour send one
    const mine = await db.prepare("INSERT INTO platform_usage (token, day) VALUES (?1, ?2) ON CONFLICT (token, day) DO NOTHING RETURNING token").bind(NOTICE, usageDay(now)).first();
    if (!mine) return false;
    const stopped = size >= SIZE_STOP;
    await env.EMAIL.send({
      to: "support@genclass.dev",
      from: { email: "report@genclass.dev", name: "GenClass" },
      subject: stopped ? "The collector's database is full: errors, traces and logs are not being stored" : "The collector's database is filling up",
      text:
        `The collector's D1 database holds ${megabytes(size)} of the 10,000 MB it can hold.\n\n` +
        (stopped
          ? `Since ${megabytes(SIZE_STOP)} no error, trace, log line or metric is stored for any app (check-ins still are), so that sign-in, billing and the dashboards keep working. It starts again by itself once the database is smaller.\n`
          : `At ${megabytes(SIZE_STOP)} the platform stops storing records for every app, so that sign-in, billing and the dashboards keep working.\n`) +
        "\nWhich apps wrote the most today: SELECT token, writes, bytes FROM platform_usage ORDER BY day DESC, bytes DESC LIMIT 20\n",
    });
    return true;
  } catch {
    return false;
  }
}
