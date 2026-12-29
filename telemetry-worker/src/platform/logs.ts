// Structured logs of the platform (owner request, 2026-12-05; migration 0054): the log lines an app's SDKs report,
// kept per app for a few days, read newest first with filters and a cursor, and counted per hour and level for a
// small chart. What arrives is a PBatch that src/platform/model.ts already cut down (a body scrubbed and cut to 1,000
// characters, at most 16 short attributes); nothing is stored here that is not in it, and nothing is scrubbed again.
//
// Invariants:
// - A daily quota per app: at most `quota` lines (LOG_QUOTA, 200,000, by default; a parameter) are kept per UTC day
//   of the collector's clock, and past it only lines at fatal and error, up to a tenth of the quota more (at most
//   220,000 lines in all): a level that logs every request must not cost the app the lines that say what broke. One
//   upsert on log_quota hands a call the slots that are left, in the same transaction as its inserts, so calls at the
//   same time never keep more than that between them. `granted` lines of a call are kept: its fatal and error lines
//   first, then the others, each in their order; the rest are not stored and are counted in log_quota.dropped and in
//   the answer. The kept lines take the slots in the order they were sent, whatever their level.
// - Order. A line's place is (ts, seq), newest first. seq is the receiving day's number times SEQ_DAY plus the
//   line's slot that day, so it is unique per app, and a cursor "ts:seq" names exactly one line. Walking the pages
//   of a query with its cursors gives every line once.
// - Writes. recordLogs is one db.batch: one quota upsert and at most ceil(LIMITS.logs / LINES_PER_INSERT) = 22
//   multi-row inserts (5 shared and 4 bound values per line, at most 100 per statement): at most 23 statements, and
//   no round trip when no line is valid. Lines past LIMITS.logs (500) in one call are dropped and counted.
// - Reads. queryLogs is one statement. Without a filter on the lines themselves it walks the time order (or the trace
//   index) and stops after `limit` + 1 lines. With one (minLevel, service, search) it reads at most LOG_SCAN
//   (10,000) lines per call: a page may then hold fewer than `limit` lines and still have a next cursor, which goes
//   on after the oldest line looked at. logCounts is one statement over at most LOG_COUNT_HOURS_MAX (744) hours.
// - Search is a plain substring of the body, at most LOG_SEARCH_MAX (80) characters, compared with instr() in lower
//   case (SQLite's lower() changes ASCII letters only). Never with LIKE: D1 refuses a LIKE pattern over 50 bytes.
// - Retention. sweepLogs deletes the lines more than keepDays back (7 by default), at most `max` (LOG_SWEEP_MAX) per
//   call, and says whether more are left; forgetLogs deletes all of an app's lines and counters. One db.batch each.
// - Time is the `now` passed in; no clock is read here.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { AHEAD_MS, cleanLevel, LEVELS, LIMITS, PAST_MS } from "./model.js";
import type { Level, PBatch, PLog } from "./model.js";

// --------------------------------------------------------------------------------------------- limits

/** Lines an app may keep per UTC day by default; the rest of the day's lines are dropped and counted. */
export const LOG_QUOTA = 200_000;
/** Past the quota, fatal and error lines go on for one part in this many of it. */
const URGENT_PART = 10;
/** Days a line is kept by default (sweepLogs). */
export const LOG_KEEP_DAYS = 7;
/** seq = day number × SEQ_DAY + the line's slot that day; a quota is held to half of it at most. */
export const SEQ_DAY = 1_000_000_000;
/** Lines one page holds by default. */
export const LOG_LIST_DEFAULT = 100;
/** Lines one page holds at most. */
export const LOG_LIST_MAX = 500;
/** Lines one filtered read looks at, at most. */
export const LOG_SCAN = 10_000;
/** Characters of a search that are used. */
export const LOG_SEARCH_MAX = 80;
/** Hours logCounts covers, at most: the latest ones of the range asked for. */
export const LOG_COUNT_HOURS_MAX = 24 * 31;
/** Lines one sweepLogs call deletes, at most, by default. */
export const LOG_SWEEP_MAX = 50_000;

const H = 3_600_000;
const D = 86_400_000;
/** The largest time a Date can hold: a line's time is never past it. */
const TS_MAX = 8.64e15;
const SHARED = 5; // token, day, service, release, environment
const PER_LINE = 4; // body, attrs, trace_id, span_id
/** Lines per multi-row insert: 5 shared and 4 bound values per line stay within D1's 100 per statement. */
export const LINES_PER_INSERT = Math.floor((100 - SHARED) / PER_LINE);

const LEVEL_SET: ReadonlySet<string> = new Set(LEVELS);
/** The levels that have room of their own past the quota. */
const URGENT: ReadonlySet<string> = new Set<Level>(["fatal", "error"]);
const COLS = "ts, seq, level, body, attrs, trace_id, span_id, service, release, environment";

// --------------------------------------------------------------------------------------------- types

/** What a call to recordLogs kept and dropped (over the quota, past LIMITS.logs, or not a valid line). */
export interface LogWrite {
  kept: number;
  dropped: number;
}

/** A read of an app's lines. Times are epoch milliseconds; since and until are both included. */
export interface LogQuery {
  since?: number;
  until?: number;
  /** Lines at this level or more severe (fatal is the most severe, trace the least). */
  minLevel?: Level | string;
  /** Only the lines of this trace (32 hex characters); another value finds nothing. */
  traceId?: string;
  /** Only the lines of this service, as it was stored. */
  service?: string;
  /** A plain substring of the body: the first LOG_SEARCH_MAX characters; ASCII letters match in either case. */
  search?: string;
  /** A page's `next`: the lines after it. A cursor that is not one gives an empty page. */
  before?: string;
  /** Lines per page: 1 to LOG_LIST_MAX, LOG_LIST_DEFAULT by default. */
  limit?: number;
}

/** One stored line. */
export interface LogLine {
  ts: number;
  seq: number;
  level: Level;
  body: string;
  attrs?: Record<string, string | number | boolean>;
  traceId?: string;
  spanId?: string;
  service?: string;
  release?: string;
  environment?: string;
}

/** A page of lines, newest first, and the cursor of the next page (null when there is none). */
export interface LogPage {
  lines: LogLine[];
  next: string | null;
}

/** One hour of logCounts: its start (epoch ms) and its lines per level. */
export interface LogHour {
  t: number;
  fatal: number;
  error: number;
  warning: number;
  info: number;
  debug: number;
  trace: number;
}

/** An app's quota counter for one day. */
export interface LogUsage {
  day: string;
  used: number;
  dropped: number;
}

// --------------------------------------------------------------------------------------------- helpers

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const nowOf = (now: unknown): number | undefined => {
  const ms = now instanceof Date ? now.getTime() : NaN;
  return Number.isFinite(ms) && ms >= 0 && ms <= TS_MAX ? ms : undefined;
};
/** A whole number in [min, max]; undefined for anything else. */
const intIn = (v: unknown, min: number, max: number): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : undefined);
const timeIn = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(TS_MAX, Math.max(0, Math.floor(v))) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** The `results` of one statement of a db.batch answer. */
const resultsOf = <T>(out: unknown): T[] => {
  const r = (out as { results?: unknown } | null)?.results;
  return Array.isArray(r) ? (r as T[]) : [];
};

interface Line {
  ts: number;
  level: Level;
  body: string;
  attrs: string | null;
  traceId: string | null;
  spanId: string | null;
}

/**
 * A line of a PBatch as it is stored; null when it is not a line. model.ts makes only valid ones, with a time within
 * PAST_MS before and AHEAD_MS after its clock; a time further out (with a day and an hour of slack for two readings
 * of the clock) is not a line of that batch. The sweep relies on it: a line is never more than a day ahead of the
 * day it arrived.
 */
function lineOf(l: PLog | undefined, nowMs: number): Line | null {
  if (!l || typeof l !== "object") return null;
  if (typeof l.ts !== "number" || !Number.isFinite(l.ts) || l.ts < nowMs - PAST_MS - D || l.ts > nowMs + AHEAD_MS + H) return null;
  if (typeof l.body !== "string" || !l.body || typeof l.level !== "string" || !LEVEL_SET.has(l.level)) return null;
  let attrs: string | null = null;
  if (l.attrs && typeof l.attrs === "object" && !Array.isArray(l.attrs) && Object.keys(l.attrs).length) {
    try {
      attrs = JSON.stringify(l.attrs);
    } catch {
      attrs = null;
    }
  }
  return { ts: Math.max(0, Math.floor(l.ts)), level: l.level, body: l.body, attrs, traceId: str(l.traceId) ?? null, spanId: str(l.spanId) ?? null };
}

/** A cursor "ts:seq" as numbers; undefined when it is not one. */
function parseCursor(v: unknown): { ts: number; seq: number } | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^(\d{1,16}):(\d{1,16})$/.exec(v);
  if (!m) return undefined;
  const ts = Number(m[1]);
  const seq = Number(m[2]);
  return Number.isSafeInteger(ts) && Number.isSafeInteger(seq) ? { ts, seq } : undefined;
}

/** What a search looks for: its first LOG_SEARCH_MAX characters (whole code points). */
export function searchText(search: string): string {
  return [...search.slice(0, LOG_SEARCH_MAX * 2)].slice(0, LOG_SEARCH_MAX).join("");
}

interface Row {
  tail?: number;
  ts: number;
  seq: number;
  level: string;
  body: string;
  attrs: string | null;
  trace_id: string | null;
  span_id: string | null;
  service: string | null;
  release: string | null;
  environment: string | null;
}

function toLine(r: Row): LogLine {
  const out: LogLine = { ts: Number(r.ts), seq: Number(r.seq), level: (LEVEL_SET.has(r.level) ? r.level : "info") as Level, body: String(r.body ?? "") };
  if (typeof r.attrs === "string") {
    try {
      const a: unknown = JSON.parse(r.attrs);
      if (a && typeof a === "object" && !Array.isArray(a)) out.attrs = a as Record<string, string | number | boolean>;
    } catch {
      // a stored value that is not JSON is left out
    }
  }
  if (r.trace_id) out.traceId = r.trace_id;
  if (r.span_id) out.spanId = r.span_id;
  if (r.service) out.service = r.service;
  if (r.release) out.release = r.release;
  if (r.environment) out.environment = r.environment;
  return out;
}

const cursorOf = (l: { ts: number; seq: number }): string => `${l.ts}:${l.seq}`;

// --------------------------------------------------------------------------------------------- write

/**
 * Stores a batch's log lines for an app, within its daily quota: at most `quota` lines per UTC day of `now`
 * (LOG_QUOTA by default), and a tenth of it more for lines at fatal and error. The lines past that, past LIMITS.logs
 * in this call, and any that are not valid lines are not stored; they are counted in `dropped` (the quota's in log_quota.dropped too). One db.batch of at most 23
 * statements; no round trip when no line is valid.
 */
export async function recordLogs(db: D1Like, token: string, batch: PBatch, now: Date, quota: number = LOG_QUOTA): Promise<LogWrite> {
  const list: unknown[] = Array.isArray(batch?.logs) ? batch.logs : [];
  const looked = Math.min(list.length, LIMITS.logs);
  const nowMs = nowOf(now);
  if (typeof token !== "string" || !token || nowMs === undefined) return { kept: 0, dropped: list.length };
  const lines: Line[] = [];
  for (let i = 0; i < looked; i++) {
    const l = lineOf(list[i] as PLog | undefined, nowMs);
    if (l) lines.push(l);
  }
  const invalid = list.length - lines.length;
  if (!lines.length) return { kept: 0, dropped: invalid };
  const q = intIn(quota, 0, SEQ_DAY / 2) ?? LOG_QUOTA;
  const dayNum = Math.floor(nowMs / D);
  const day = dayOf(dayNum * D);
  const base = dayNum * SEQ_DAY;
  const n = lines.length;
  const urgent = lines.reduce((k, l) => k + (URGENT.has(l.level) ? 1 : 0), 0);
  // the day's lines after this call when they were `used` before: the urgent ones up to ?4, then the others up to ?6
  const after = (used: string): string => {
    const u = `max(${used}, min(${used} + ?3, ?4))`;
    return `max(${u}, min(${u} + ?5, ?6))`;
  };
  const stmts: D1Stmt[] = [
    db
      .prepare(
        `INSERT INTO log_quota (token, day, used, dropped, granted) VALUES (?1, ?2, ${after("0")}, ?3 + ?5 - ${after("0")}, ${after("0")}) ` +
          `ON CONFLICT (token, day) DO UPDATE SET used = ${after("used")}, granted = ${after("used")} - used, ` +
          `dropped = dropped + ?3 + ?5 - (${after("used")} - used) RETURNING granted`,
      )
      .bind(token, day, urgent, q + Math.floor(q / URGENT_PART), n - urgent, q),
  ];
  const shared = [token, day, str(batch.service) ?? null, str(batch.release) ?? null, str(batch.environment) ?? null];
  // what was granted went to the urgent lines first; a kept line's slot is the number of kept lines before it
  const forUrgent = `min(${urgent}, q.granted)`;
  const forOthers = `(q.granted - ${forUrgent})`;
  let urgentBefore = 0;
  for (let i = 0; i < n; i += LINES_PER_INSERT) {
    const params: unknown[] = [...shared];
    const rows: string[] = [];
    for (let j = i; j < Math.min(n, i + LINES_PER_INSERT); j++) {
      const l = lines[j]!;
      const k = params.length;
      const isUrgent = URGENT.has(l.level);
      // ts, the lines before it of either kind, its kind and the level are written as literals: a whole number checked
      // above, two counters, 1 or 0, a LEVELS name
      rows.push(`(${l.ts}, ${urgentBefore}, ${j - urgentBefore}, ${isUrgent ? 1 : 0}, '${l.level}', ?${k + 1}, ?${k + 2}, ?${k + 3}, ?${k + 4})`);
      if (isUrgent) urgentBefore++;
      params.push(l.body, l.attrs, l.traceId, l.spanId);
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO logs (token, ${COLS}) ` +
            `SELECT ?1, v.column1, ${base} + q.used - q.granted + min(v.column2, ${forUrgent}) + min(v.column3, ${forOthers}), v.column5, v.column6, v.column7, v.column8, v.column9, ?3, ?4, ?5 ` +
            `FROM (VALUES ${rows.join(", ")}) AS v, log_quota AS q ` +
            `WHERE q.token = ?1 AND q.day = ?2 AND CASE WHEN v.column4 THEN v.column2 < ${forUrgent} ELSE v.column3 < ${forOthers} END ON CONFLICT DO NOTHING`,
        )
        .bind(...params),
    );
  }
  const out = await db.batch(stmts);
  const granted = Number(resultsOf<{ granted: unknown }>(out[0])[0]?.granted ?? 0);
  const kept = Number.isFinite(granted) ? Math.min(n, Math.max(0, granted)) : 0;
  return { kept, dropped: invalid + n - kept };
}

// --------------------------------------------------------------------------------------------- reads

/**
 * An app's lines, newest first, with the filters given, and the cursor of the next page. One statement. A filter on
 * the lines themselves (minLevel, service, search) reads at most LOG_SCAN lines per call, so a page can hold fewer
 * than `limit` lines and still have a `next`.
 */
export async function queryLogs(db: D1Like, token: string, query: LogQuery = {}): Promise<LogPage> {
  const empty: LogPage = { lines: [], next: null };
  if (typeof token !== "string" || !token) return empty;
  const o: LogQuery = query && typeof query === "object" ? query : {};
  const limit = intIn(o.limit, 1, LOG_LIST_MAX) ?? LOG_LIST_DEFAULT;
  // lines have whole milliseconds: a since with a fraction starts at the next one, an until ends at its own
  const since = timeIn(typeof o.since === "number" ? Math.ceil(o.since) : undefined) ?? 0;
  const until = timeIn(o.until) ?? TS_MAX;
  if (since > until) return empty;
  const params: unknown[] = [token, since, until];
  let where = "token = ?1 AND ts >= ?2 AND ts <= ?3";
  let from = "logs";
  if (o.before !== undefined && o.before !== null && o.before !== "") {
    const c = parseCursor(o.before);
    if (!c) return empty;
    // the page starts at the cursor when that is the earlier of the two ends: with one end, not two, the index goes
    // straight to it and no line of an earlier page is read again
    if (c.ts <= until) {
      params[2] = c.ts;
      params.push(c.seq);
      where = "token = ?1 AND ts >= ?2 AND (ts, seq) < (?3, ?4)";
    }
  }
  if (o.traceId !== undefined && o.traceId !== null && o.traceId !== "") {
    const t = typeof o.traceId === "string" ? o.traceId.toLowerCase() : "";
    if (!/^[0-9a-f]{32}$/.test(t)) return empty;
    params.push(t);
    where += ` AND trace_id = ?${params.length}`;
    from = "logs INDEXED BY logs_by_trace";
  }
  const filters: string[] = [];
  if (typeof o.minLevel === "string" && o.minLevel) {
    const level = cleanLevel(o.minLevel, "trace");
    const levels = LEVELS.slice(0, LEVELS.indexOf(level) + 1);
    if (levels.length < LEVELS.length) filters.push(`level IN (${levels.map((l) => `'${l}'`).join(", ")})`);
  }
  if (typeof o.service === "string" && o.service) {
    params.push(o.service.slice(0, 200));
    filters.push(`service = ?${params.length}`);
  }
  if (typeof o.search === "string" && o.search) {
    params.push(searchText(o.search));
    filters.push(`instr(lower(body), lower(?${params.length})) > 0`);
  }

  if (!filters.length) {
    const rows = resultsOf<Row>(await db.prepare(`SELECT ${COLS} FROM ${from} WHERE ${where} ORDER BY ts DESC, seq DESC LIMIT ${limit + 1}`).bind(...params).all<Row>());
    const lines = rows.slice(0, limit).map(toLine);
    return { lines, next: rows.length > limit ? cursorOf(lines[limit - 1]!) : null };
  }

  const nulls = Array.from({ length: COLS.split(",").length - 2 }, () => "NULL").join(", ");
  const sql =
    `WITH scan AS MATERIALIZED (SELECT ${COLS} FROM ${from} WHERE ${where} ORDER BY ts DESC, seq DESC LIMIT ${LOG_SCAN}) ` +
    `SELECT * FROM (SELECT 0 AS tail, ${COLS} FROM scan WHERE ${filters.join(" AND ")} ORDER BY ts DESC, seq DESC LIMIT ${limit + 1}) ` +
    `UNION ALL SELECT * FROM (SELECT (SELECT count(*) FROM scan) AS tail, ts, seq, ${nulls} FROM scan ORDER BY ts ASC, seq ASC LIMIT 1)`;
  const rows = resultsOf<Row>(await db.prepare(sql).bind(...params).all<Row>());
  const hits = rows.filter((r) => Number(r.tail) === 0).sort((a, b) => Number(b.ts) - Number(a.ts) || Number(b.seq) - Number(a.seq));
  const tail = rows.find((r) => Number(r.tail) > 0);
  const lines = hits.slice(0, limit).map(toLine);
  if (hits.length > limit) return { lines, next: cursorOf(lines[limit - 1]!) };
  // every line of a full window was looked at: the next page goes on after the oldest of them
  if (tail && Number(tail.tail) >= LOG_SCAN) return { lines, next: cursorOf({ ts: Number(tail.ts), seq: Number(tail.seq) }) };
  return { lines, next: null };
}

/**
 * An app's lines per level in each hour that [since, until) touches (whole hours, the latest LOG_COUNT_HOURS_MAX of
 * them at most), oldest first, with every hour listed (0 when it had none). One statement.
 */
export async function logCounts(db: D1Like, token: string, range: { since: number; until: number }): Promise<LogHour[]> {
  const since = timeIn(range?.since);
  const until = timeIn(range?.until);
  if (typeof token !== "string" || !token || since === undefined || until === undefined || until <= since) return [];
  const to = Math.ceil(until / H);
  const from = Math.max(Math.floor(since / H), to - LOG_COUNT_HOURS_MAX);
  const rows = resultsOf<{ h: number; level: string; n: number }>(
    await db.prepare(`SELECT ts / ${H} AS h, level, count(*) AS n FROM logs WHERE token = ?1 AND ts >= ?2 AND ts < ?3 GROUP BY h, level`).bind(token, from * H, to * H).all(),
  );
  const hours: LogHour[] = [];
  for (let h = from; h < to; h++) hours.push({ t: h * H, fatal: 0, error: 0, warning: 0, info: 0, debug: 0, trace: 0 });
  for (const r of rows) {
    const hour = hours[Number(r.h) - from];
    if (hour && LEVEL_SET.has(r.level)) hour[r.level as Level] += Number(r.n);
  }
  return hours;
}

/** An app's quota counter on the UTC day of `now`: lines kept and dropped. */
export async function logUsage(db: D1Like, token: string, now: Date): Promise<LogUsage> {
  const nowMs = nowOf(now) ?? 0;
  const day = dayOf(nowMs);
  const row = await db.prepare("SELECT used, dropped FROM log_quota WHERE token = ?1 AND day = ?2").bind(token, day).first<{ used: number; dropped: number }>();
  return { day, used: Number(row?.used ?? 0), dropped: Number(row?.dropped ?? 0) };
}

// --------------------------------------------------------------------------------------------- retention

/** Apps that have sent lines: the quota rows outlive the lines (sweepLogs), so this lists every app with a line. */
const APPS = "SELECT DISTINCT token FROM log_quota";

/**
 * The daily sweep: lines whose time is more than `keepDays` before `now` are deleted, at most `max` of them per call
 * (LOG_SWEEP_MAX by default); `more` says that old lines are left and the sweep should be called again. A quota row
 * is deleted once its day is more than keepDays + 1 back and its app has no line that old left. One db.batch of 3
 * statements. A `keepDays` that is not a number of at least 1 sweeps nothing.
 */
export async function sweepLogs(db: D1Like, now: Date, keepDays: number = LOG_KEEP_DAYS, max: number = LOG_SWEEP_MAX): Promise<{ more: boolean }> {
  const nowMs = nowOf(now);
  if (nowMs === undefined || typeof keepDays !== "number" || !Number.isFinite(keepDays) || keepDays < 1) return { more: false };
  const cutoff = Math.max(0, nowMs - Math.floor(keepDays) * D);
  const lim = intIn(max, 1, 1_000_000) ?? LOG_SWEEP_MAX;
  const out = await db.batch([
    db.prepare(`DELETE FROM logs WHERE (token, ts, seq) IN (SELECT token, ts, seq FROM logs WHERE token IN (${APPS}) AND ts < ?1 LIMIT ?2)`).bind(cutoff, lim),
    // a line may be up to 5 minutes ahead of the day it arrived: its quota row is kept a day longer than the line
    db.prepare("DELETE FROM log_quota WHERE day < ?2 AND NOT EXISTS (SELECT 1 FROM logs WHERE logs.token = log_quota.token AND logs.ts < ?1)").bind(cutoff, dayOf(Math.max(0, cutoff - D))),
    db.prepare(`SELECT EXISTS (SELECT 1 FROM logs WHERE token IN (${APPS}) AND ts < ?1) AS more`).bind(cutoff),
  ]);
  return { more: Number(resultsOf<{ more: unknown }>(out[2])[0]?.more ?? 0) === 1 };
}

/** Everything of one app is deleted: its lines and its quota counters. One db.batch of 2 statements. */
export async function forgetLogs(db: D1Like, token: string): Promise<void> {
  await db.batch([db.prepare("DELETE FROM logs WHERE token = ?1").bind(token), db.prepare("DELETE FROM log_quota WHERE token = ?1").bind(token)]);
}
