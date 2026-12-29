// What each app used of the platform today (platform_usage, migrations/0061): the limits that hold for an app as a
// whole, and for the database every customer shares. A project key is public and a flood can come from many addresses,
// so the limiter per address (ingest.ts) does not bound what one app can make D1 hold or write; this does.
//
// The day's budget (takeRoom, before the stores): each request adds the rows and bytes its records are estimated to
// write. Past DAY_WRITES or DAY_BYTES an app's spans, logs, metrics, page speed and sessions of that UTC day are
// dropped and counted as dropped; its errors and check-ins go on until SPARE times that, because a dropped check-in would
// be told to its owner as a job that did not run. Past that, nothing more is kept that day. Apps with no account share
// one such budget between them (NO_ACCOUNT): anyone can make those without signing up, so a budget each bounds nothing.
//
// The database's size (sizeNotice, the hourly run, tells us by e-mail from SIZE_WARN on): D1 answers every statement with the size of the database after it. At SIZE_STOP the platform keeps
// nothing, for any app, so that a full database (10 GB, which cannot be raised, and then refuses every write) never
// stops what else is in it: sign-in, billing and the dashboards. The sweeps make room again.
//
// Invariants:
// - One row per app and UTC day, only ever added to, and not at all once it is past the last limit (the limit is in the
//   statement's own WHERE); no text of a record is kept here.
// - A counter that cannot be read or written (a database before migration 0061, a D1 error) refuses nothing: the
//   stores' own limits still hold, and a counter must never lose an app's records.
// - What an isolate knows to be past a limit costs no D1 query until the day ends (an app) or SIZE_AGAIN_MS (the size).
// - Time comes in as `now`. Nothing here throws except the statements a caller puts into its own batch.

import type { Env } from "../collector.js";
import type { D1Like, D1Stmt } from "../dashboard.js";
import type { PBatch } from "./model.js";

// --------------------------------------------------------------------------------------------- limits

/** Rows one app's records may write in a UTC day, by the estimate below. */
export const DAY_WRITES = 1_000_000;
/** Bytes one app's records may take in a UTC day, by the estimate below. */
export const DAY_BYTES = 100_000_000;
/** Errors and check-ins are kept until this many times the day's budget. */
export const SPARE = 1.25;
/** The database's size, in bytes, at which the platform keeps nothing more. D1's own limit is 10 GB. */
export const SIZE_STOP = 7_000_000_000;
/** The size from which the hourly run writes to us about it, once a day. */
export const SIZE_WARN = 4_000_000_000;
/** The row that apps with no account count on together. */
export const NO_ACCOUNT = "(no account)";
/** The row that says a size notice went out on its day. */
const NOTICE = "(size notice)";
/** How long an isolate goes by a size over SIZE_STOP before it asks again. */
export const SIZE_AGAIN_MS = 60_000;
/** Days a counter is kept, its own included. */
export const USAGE_DAYS = 3;

/** Rows one record of a kind writes, index rows included (measured on D1's own rows_written, small batches). */
const WRITES = { errors: 7, spans: 3, logs: 2, metrics: 4, checkins: 4, sessions: 3, vitals: 5 } as const;
/** What a row takes besides the record's own text. */
const ROW_BYTES = 120;
/** The most text of one error or check-in counted when the rest of its request is dropped. */
const SMALL_BYTES = 4_000;

type Kind = keyof typeof WRITES;
const KINDS = Object.keys(WRITES) as Kind[];
/** Dropped first: past the day's budget. */
const FIRST: readonly Kind[] = ["spans", "logs", "metrics", "sessions", "vitals"];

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

/** "all": every record; "last": errors and check-ins only; "none": nothing. */
export type Room = "all" | "last" | "none";

const past = new Map<string, { day: string; room: "last" | "none" }>();
const PAST_MAX = 5_000;
/** Until when an isolate goes by a database that was too large; 0 when it was not. */
let fullUntil = 0;

/** For the tests: forget what this isolate knows. */
export function clearUsageCache(): void {
  past.clear();
  fullUntil = 0;
}

const count = (batches: PBatch[], kinds: readonly Kind[]): { records: number; writes: number } => {
  let records = 0;
  let writes = 0;
  for (const b of batches)
    for (const k of kinds) {
      records += b[k].length;
      writes += b[k].length * WRITES[k];
    }
  return { records, writes };
};

/** Add a request to the day's counters; how much room was left, and the database's size when D1 says it. */
async function spend(db: D1Like, token: string, day: string, writes: number, bytes: number): Promise<{ room: Room; size: number | null }> {
  const r = (await db
    .prepare(
      // SELECT ... WHERE true: SQLite needs the WHERE to read ON CONFLICT after a SELECT as the upsert's
      `INSERT INTO platform_usage (token, day, writes, bytes) SELECT COALESCE((SELECT p.token FROM projects p WHERE p.token = ?1 AND p.account_id IS NOT NULL), '${NO_ACCOUNT}'), ?2, ?3, ?4 WHERE true ` +
        "ON CONFLICT (token, day) DO UPDATE SET " +
        "writes = platform_usage.writes + excluded.writes, bytes = platform_usage.bytes + excluded.bytes " +
        "WHERE platform_usage.writes < ?5 AND platform_usage.bytes < ?6 RETURNING writes, bytes",
    )
    .bind(token, day, writes, bytes, DAY_WRITES * SPARE, DAY_BYTES * SPARE)
    .all<{ writes: number; bytes: number }>()) as { results: { writes: number; bytes: number }[]; meta?: { size_after?: unknown } };
  const size = typeof r.meta?.size_after === "number" ? r.meta.size_after : null;
  const used = r.results?.[0];
  if (!used) return { room: "none", size };
  // what was used before this request decides: the one that passes the budget is still kept whole
  return { room: used.writes - writes < DAY_WRITES && used.bytes - bytes < DAY_BYTES ? "all" : "last", size };
}

/** The batches without these kinds, and how many records of each that left out. */
function without(batches: PBatch[], kinds: readonly Kind[]): { batches: PBatch[]; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  for (const b of batches) for (const k of kinds) if (b[k].length) dropped[k] = (dropped[k] ?? 0) + b[k].length;
  const empty = Object.fromEntries(kinds.map((k) => [k, []]));
  return { batches: Object.keys(dropped).length ? batches.map((b) => ({ ...b, ...empty }) as PBatch) : batches, dropped };
}

/**
 * What of a request's batches there is room for, and what was left out, by kind. `bytes`: the decoded body's length.
 * At most one statement; none for a request this isolate knows there is no room for. Never throws: when the counter
 * cannot be used, everything is let through.
 */
export async function takeRoom(db: D1Like, token: string, batches: PBatch[], bytes: number, now: Date): Promise<{ batches: PBatch[]; dropped: Record<string, number>; room: Room }> {
  const day = usageDay(now);
  const none = (): { batches: PBatch[]; dropped: Record<string, number>; room: Room } => ({ ...without(batches, KINDS), batches: [], room: "none" });
  if (now.getTime() < fullUntil) return none();
  const known = past.get(token);
  const before: Room = known && known.day === day ? known.room : "all";
  if (before === "none") return none();
  const cut = before === "last" ? without(batches, FIRST) : { batches, dropped: {} };
  const { records, writes } = count(cut.batches, KINDS);
  if (!records) return { ...cut, room: before };
  const text = before === "last" ? Math.min(whole(bytes), records * SMALL_BYTES) : whole(bytes);
  let got: { room: Room; size: number | null };
  try {
    got = await spend(db, token, day, writes, text + writes * ROW_BYTES);
  } catch {
    return { ...cut, room: before };
  }
  if (got.size !== null && got.size >= SIZE_STOP) {
    fullUntil = now.getTime() + SIZE_AGAIN_MS;
    // the one line an operator can find in the worker's log: no app, no record
    console.error(`platform: the database holds ${Math.round(got.size / 1e6)} MB, over ${SIZE_STOP / 1e6} MB; no platform record is kept until it is smaller`);
    return none();
  }
  if (got.room === "all") return { ...cut, room: "all" };
  if (past.size >= PAST_MAX) past.clear();
  past.set(token, { day, room: got.room });
  if (got.room === "none") return none();
  const last = without(cut.batches, FIRST);
  return { batches: last.batches, dropped: { ...cut.dropped, ...last.dropped }, room: "last" };
}

// --------------------------------------------------------------------------------------------- telling us

const megabytes = (n: number): string => `${Math.round(n / 1e6).toLocaleString("en-CA")} MB`;

/**
 * The hourly run: once a day while the database is over SIZE_WARN, a short e-mail to our own support address, because
 * at SIZE_STOP the platform keeps nothing for anybody and nothing else would say so. No app and no customer is named.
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
          ? `Since ${megabytes(SIZE_STOP)} no error, trace, log line, metric or check-in is stored for any app, so that sign-in, billing and the dashboards keep working. It starts again by itself once the database is smaller.\n`
          : `At ${megabytes(SIZE_STOP)} the platform stops storing records for every app, so that sign-in, billing and the dashboards keep working.\n`) +
        "\nWhich apps wrote the most today: SELECT token, writes, bytes FROM platform_usage ORDER BY day DESC, bytes DESC LIMIT 20\n",
    });
    return true;
  } catch {
    return false;
  }
}
