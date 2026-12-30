// Monitors: the check-ins of an app's scheduled jobs and uptime checks of its own site (docs/platform/PROTOCOL.md
// 2.5; migrations/0056_monitors_releases.sql). A job reports that it started, finished or failed; this module works
// out when the next run is expected and says when one failed, did not start, ran too long or came back. An uptime
// check requests one address of the app's own site every few minutes and says when it stops answering.
//
// Invariants:
// - Measured, never inferred: "missed" means no check-in arrived for an expected run, "timed-out" that a started run
//   reported no end in time, "down" that DOWN_AFTER (3) requests in a row got no 2xx or 3xx answer, "up" that one
//   request passed after that. A single failed request never changes the state.
// - A check-in is what src/platform/model.ts kept of it. Nothing else is stored, and nothing is scrubbed again.
// - Every state change is one statement that reads the old state back (`was`), so two requests at once report one
//   change; each MonitorChange carries it, so the alert engine tells a job's change of state once and a repeat of
//   the same state never, whatever its own rows say. Counters are added in SQL, never read and written back. What a
//   check-in read before its batch (is it the newest, which schedule is stored) is checked again in that statement,
//   so a request that read before another's batch was stored cannot undo it.
// - Bounded work. nextRun jumps field by field: at most MAX_STEPS (4,000) steps in all and at most 6 tries of about 30
//   time-zone lookups each, with no loop over the minutes of a year; a schedule with no date (31 February) answers
//   NEVER_MS. recordCheckIns: 1 read, then 1 batch of at most 3 statements per check-in plus 1 (61 for the 20
//   check-ins a request may carry). upsertUptime: 1 batch of 3. sweepMonitors: 3 round trips; it handles at most
//   SWEEP_MONITORS (200) due monitors (at most PROBES_MAX of them uptime checks, read on their own so that checks
//   waiting for a request never hold up the jobs) and SWEEP_RUNS (50) overdue runs, writes at most 312 statements,
//   then sends at most PROBES_MAX (20) requests, PROBES_AT_ONCE (5) at a time, each ended PROBE_TIMEOUT_MS (10 s) after
//   it was sent (40 s in all when none answers), and stores them with 41.
//   listMonitors and getMonitor: 1 batch of 2. Every statement binds at most 99 values.
// - One app never holds up another's alerts. A project key is public and a check-in brings its own time, so no due
//   time or deadline is stored earlier than the collector's clock, and the sweep takes the overdue jobs and runs of
//   all apps in turn: the longest overdue of each app, then the second of each, and so on (of the SWEEP_SCAN longest
//   overdue).
// - Cloudflare lets one invocation have six connections waiting for an answer and queues the rest, so requests that
//   hang must never use up the time of the ones behind them: a request's time starts when it is sent.
// - An uptime check only requests an address that passed src/forward.ts publicHttpsUrl (https, a public host name,
//   the default port, no credentials, not GenClass itself) and whose host is one the app itself reports from. It never
//   follows a redirect. The address is checked again before every request.
// - Limits per app: MONITORS_MAX (100) jobs, UPTIME_MAX (10) uptime checks, RUNS_KEPT (30) runs or requests each:
//   the runs in progress (the ones whose time is over first) and then the newest finished ones, so that later runs
//   never push out a run that hangs before it is told.
// - What GenClass could not see is not reported: when the last sweep that worked (`opts.lastSweep`) is more than
//   AWAY_MS back, check-ins could not be stored either, so a job whose run was expected in that time moves on to its next
//   expected run without a "missed". A run that was expected before it is still told.
// - A job with no check-in for MISSES_STOP (30) expected runs in a row stops being expected until it checks in again,
//   so a job that was removed from the app does not report a missed run for ever.
// - No clock but the `now` passed in (a request's duration comes from `opts.clock`). sweepMonitors never throws.
//
// Daylight saving: a crontab line is read in the monitor's time zone. A wall-clock time that a change skips is not
// expected that day; one that a change repeats is expected once, at its first occurrence, and a job that runs every
// few minutes is not expected again until the repeated stretch is over. Cron programs differ here, and this choice
// never expects a run that one of them would not start.
//
// Day of month and day of week: as in cron, when both are restricted a day matches when either one does. A field
// that starts with `*` (also `*/2`) counts as not restricted, as in Vixie cron.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { publicHttpsUrl } from "../forward.js";
import { LIMITS, type PBatch, type PCheckIn } from "./model.js";

// --------------------------------------------------------------------------------------------- limits and types

/** Scheduled jobs one app may have; a check-in of another job is dropped. */
export const MONITORS_MAX = 100;
/** Uptime checks one app may have. */
export const UPTIME_MAX = 10;
/** Runs of a job (the ones in progress, then the newest) and requests of an uptime check (the newest) that are kept. */
export const RUNS_KEPT = 30;
/** Minutes a start may be late before the run counts as missed, when the job's config gives none. */
export const MARGIN_MIN = 5;
/** Minutes a run may take before it counts as timed out, when the job's config gives none. */
export const MAX_RUNTIME_MIN = 30;
/** Failed requests in a row after which an uptime check is down. One passed request makes it up again. */
export const DOWN_AFTER = 3;
/** Expected runs in a row with no check-in after which a job stops being expected until it checks in again. */
export const MISSES_STOP = 30;
/** Due monitors one sweep handles, uptime checks (at most PROBES_MAX of them) and jobs together. */
export const SWEEP_MONITORS = 200;
/** Overdue runs one sweep handles. */
export const SWEEP_RUNS = 50;
/** Overdue jobs, and overdue runs, a sweep looks at to take them in turn, the longest overdue. */
export const SWEEP_SCAN = 20_000;
/** Requests one sweep sends. */
export const PROBES_MAX = 20;
/** Requests one sweep has waiting for an answer at a time: under Cloudflare's six per invocation. */
export const PROBES_AT_ONCE = 5;
/** Milliseconds a request of an uptime check may take. */
export const PROBE_TIMEOUT_MS = 10_000;
/** The user agent of an uptime check's request. */
export const UPTIME_UA = "GenClass-Uptime/1 (+https://genclass.dev)";
/** A check-in up to this long before a crontab line's time counts for that time: clocks differ. */
export const EARLY_MS = 30_000;
/** A sweep this long after the last one that worked: GenClass itself was away, not one late minute run. */
export const AWAY_MS = 150_000;
/** What nextRun answers (as a Date) for a schedule that never runs again: 9999-12-31T00:00:00Z. */
export const NEVER_MS = Date.UTC(9999, 11, 31);

/** When a job is expected: a crontab line of 5 fields, or every so many minutes, hours, days, weeks or months. */
export type Schedule = NonNullable<NonNullable<PCheckIn["config"]>["schedule"]>;
/** A scheduled job that checks in, or an address of the app's own site that GenClass requests. */
export type MonitorKind = "cron" | "uptime";
/**
 * ok; failing (a job's last run failed or timed out); missed (a job's expected run got no check-in); down (an uptime
 * check failed DOWN_AFTER requests in a row); unknown (nothing has been seen yet).
 */
export type MonitorState = "ok" | "failing" | "missed" | "down" | "unknown";
/** A run that is still going, ended (ok, error), was expected and did not start (missed), or ran too long (timeout). */
export type RunStatus = "in_progress" | "ok" | "error" | "missed" | "timeout";

/** Something that happened to a monitor, for the alert engine. `at` is an ISO time, `detail` one or two plain sentences. */
export interface MonitorChange {
  /** The app's project key. */
  token: string;
  slug: string;
  kind: MonitorKind;
  /**
   * failed: a run reported an error (one per failed run). missed: an expected run got no check-in (one per expected
   * run). timed-out: a started run reported no end in time (one per run). recovered: a run finished without an error
   * after the job was failing or missed. down, up: an uptime check changed state.
   */
  change: "failed" | "missed" | "timed-out" | "recovered" | "down" | "up";
  /**
   * The monitor's state just before this change, read back by the statement that made it (`was`): a job's failed or
   * timed-out run with `was` "failing", or a missed run with `was` "missed", is one more of the same, not a change of
   * state. The alert engine (alerts.ts) tells a job's problem only when it changes the state.
   */
  was: MonitorState;
  at: string;
  detail: string;
}

/** A state as a statement read it back; "unknown" for anything else. */
const stateOf = (v: unknown): MonitorState => (v === "ok" || v === "failing" || v === "missed" || v === "down" ? v : "unknown");

/** One run of a job or one request of an uptime check. */
export interface MonitorRun {
  id: string;
  /** ISO time it started, was expected (missed), or was sent. */
  at: string;
  status: RunStatus;
  /** Milliseconds it took; null while it runs and for a missed run. */
  ms: number | null;
  /** Uptime: the HTTP status, 0 with no answer. */
  code: number | null;
}

/** A monitor as the dashboard reads it. Times are ISO strings. */
export interface MonitorView {
  slug: string;
  kind: MonitorKind;
  state: MonitorState;
  since: string;
  /** The schedule in words: "every day at 03:00 UTC", "every 15 minutes", "no schedule". */
  schedule: string;
  /** The schedule as it was given; null for an uptime check and for a job with none. */
  cron: Schedule | null;
  timezone: string | null;
  marginMin: number;
  maxRuntimeMin: number;
  /** Uptime: the address and the minutes between requests. */
  url: string | null;
  intervalMin: number | null;
  /** The next expected start of a job, or the next request of an uptime check; null when none is expected. */
  nextExpected: string | null;
  /** A job's expected start has passed and no check-in came yet. */
  overdue: boolean;
  /** Failed runs or requests in a row. */
  fails: number;
  lastRun: MonitorRun | null;
  /** The kept runs or requests, oldest first, at most RUNS_KEPT. */
  runs: MonitorRun[];
  /** Uptime: percent of the kept requests that passed, one decimal; null for a job or with no request yet. */
  uptime: number | null;
  created: string;
}

/** What sweepMonitors may be given: lastSweep and onChanges by the minute cron (lifecycle.ts), the rest by tests. */
export interface SweepOptions {
  /** Sends the uptime requests; the global fetch when not given. */
  fetchFn?: (url: string, init: { method: string; redirect: "manual"; cache: "no-store"; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; body?: { cancel(): Promise<void> | void } | null }>;
  /** Requests one sweep may send, 0 to PROBES_MAX (the default). */
  maxProbes?: number;
  /** A clock in milliseconds a request's duration is measured with; performance.now when not given. */
  clock?: () => number;
  /** Milliseconds a request may take, at most PROBE_TIMEOUT_MS (the default). */
  timeoutMs?: number;
  /** When the last sweep that worked ran, in epoch milliseconds (noteSweep); null or not given: not known. */
  lastSweep?: number | null;
  /**
   * Takes what changed as soon as it is stored: the jobs' changes before the first uptime request is sent (which can
   * take 40 s, and a run may end before), the uptime checks' after the last. Each call is waited for, and one that
   * fails is passed over. The answer still holds every change.
   */
  onChanges?: (changes: MonitorChange[]) => Promise<void>;
}

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const rowsOf = <T>(res: unknown[], i: number): T[] => ((res[i] as { results?: T[] } | undefined)?.results ?? []) as T[];

// --------------------------------------------------------------------------------------------- crontab

interface Cron {
  minute: boolean[];
  hour: boolean[];
  /** Index 1 to 31. */
  dom: boolean[];
  /** Index 1 to 12. */
  month: boolean[];
  /** Index 0 (Sunday) to 6. */
  dow: boolean[];
  /** Day of month and day of week are both restricted: a day matches when either one does. */
  either: boolean;
  fields: [string, string, string, string, string];
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WORDS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

/** A number or a name (JAN, MON) of a crontab field; null when it is neither or out of range. */
function cronValue(text: string, min: number, max: number, names: string[] | null, base: number): number | null {
  if (/^\d{1,2}$/.test(text)) {
    const n = Number(text);
    return n >= min && n <= max ? n : null;
  }
  const i = names ? names.indexOf(text.toLowerCase()) : -1;
  return i >= 0 ? i + base : null;
}

/** One crontab field as a set of values: lists, ranges, steps, `*`. null when it cannot be read. */
function cronField(text: string, min: number, max: number, names: string[] | null, base: number, any: boolean): boolean[] | null {
  const set: boolean[] = new Array<boolean>(max + 1).fill(false);
  const parts = text.split(",");
  if (parts.length > 40) return null;
  for (const part of parts) {
    const slash = part.indexOf("/");
    const range = slash < 0 ? part : part.slice(0, slash);
    let step = 1;
    if (slash >= 0) {
      const s = part.slice(slash + 1);
      if (!/^\d{1,2}$/.test(s)) return null;
      step = Number(s);
      if (step < 1) return null;
    }
    let lo: number;
    let hi: number;
    if (range === "*" || (any && range === "?")) {
      lo = min;
      hi = max;
    } else {
      const dash = range.indexOf("-");
      if (dash < 0) {
        const v = cronValue(range, min, max, names, base);
        if (v === null) return null;
        lo = v;
        hi = slash >= 0 ? max : v;
      } else {
        const a = cronValue(range.slice(0, dash), min, max, names, base);
        let b = cronValue(range.slice(dash + 1), min, max, names, base);
        // a week that ends on Sunday: MON-SUN, 5-0
        if (names === DAY_NAMES && a !== null && b === 0 && a > 0) b = 7;
        if (a === null || b === null || a > b) return null;
        lo = a;
        hi = b;
      }
    }
    for (let v = lo; v <= hi; v += step) set[v] = true;
  }
  return set;
}

/** A crontab line of 5 fields, or one of the @ words, as sets of values; null when it cannot be read. */
function parseCron(value: unknown): Cron | null {
  if (typeof value !== "string" || value.length > 300) return null;
  const text = value.trim();
  const fields = (WORDS[text.toLowerCase()] ?? text).split(/\s+/);
  if (fields.length !== 5) return null;
  const [mi, h, dm, mo, dw] = fields as [string, string, string, string, string];
  const minute = cronField(mi, 0, 59, null, 0, false);
  const hour = cronField(h, 0, 23, null, 0, false);
  const dom = cronField(dm, 1, 31, null, 0, true);
  const month = cronField(mo, 1, 12, MONTH_NAMES, 1, false);
  const dow = cronField(dw, 0, 7, DAY_NAMES, 0, true);
  if (!minute || !hour || !dom || !month || !dow) return null;
  if (dow[7]) dow[0] = true;
  const open = (f: string): boolean => f.startsWith("*") || f.startsWith("?");
  return { minute, hour, dom, month, dow, either: !open(dm) && !open(dw), fields: [mi, h, dm, mo, dw] };
}

/** Steps one nextRun call may take in all, over every try. */
export const MAX_STEPS = 4000;
/** A date of a crontab line lies at most this many years ahead (29 February across a century that has none). */
const HORIZON_YEARS = 8;

/**
 * The first wall-clock minute at or after `from` that a crontab line matches, both as milliseconds of a calendar
 * with no time zone (UTC arithmetic). null when there is none within HORIZON_YEARS or the budget runs out. One field
 * moves per step; every step takes one from `budget.steps`.
 */
function nextWall(c: Cron, from: number, budget: { steps: number }): number | null {
  const d0 = new Date(from);
  let y = d0.getUTCFullYear();
  let mo = d0.getUTCMonth() + 1;
  let d = d0.getUTCDate();
  let h = d0.getUTCHours();
  let mi = d0.getUTCMinutes();
  const last = y + HORIZON_YEARS;
  while (budget.steps-- > 0) {
    if (y > last) return null;
    if (!c.month[mo] || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) {
      mo++;
      d = 1;
      h = 0;
      mi = 0;
      if (mo > 12) {
        mo = 1;
        y++;
      }
      continue;
    }
    const weekday = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    if (h > 23 || !(c.either ? c.dom[d] || c.dow[weekday] : c.dom[d] && c.dow[weekday])) {
      d++;
      h = 0;
      mi = 0;
      continue;
    }
    if (mi > 59 || !c.hour[h]) {
      h++;
      mi = 0;
      continue;
    }
    if (!c.minute[mi]) {
      mi++;
      continue;
    }
    return Date.UTC(y, mo - 1, d, h, mi);
  }
  return null;
}

// --------------------------------------------------------------------------------------------- time zones

/** One formatter per zone name; null for a name the runtime does not know. At most 64 are kept. */
const ZONES = new Map<string, Intl.DateTimeFormat | null>();

/** The formatter of a zone; null for UTC, no zone, or a name the runtime does not know (read as UTC). */
function zoneOf(timezone: unknown): Intl.DateTimeFormat | null {
  if (typeof timezone !== "string" || !timezone || timezone === "UTC" || timezone.length > 64) return null;
  const hit = ZONES.get(timezone);
  if (hit !== undefined) return hit;
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  } catch {
    fmt = null;
  }
  if (ZONES.size >= 64) ZONES.clear();
  ZONES.set(timezone, fmt);
  return fmt;
}

/** A time zone name the runtime knows ("Europe/Berlin", "UTC"). */
export function validTimezone(timezone: unknown): boolean {
  return timezone === "UTC" || zoneOf(timezone) !== null;
}

/** Milliseconds a zone's wall clock is ahead of UTC at an instant. */
function offsetAt(fmt: Intl.DateTimeFormat, t: number): number {
  let y = 1970;
  let mo = 1;
  let d = 1;
  let h = 0;
  let mi = 0;
  let s = 0;
  for (const p of fmt.formatToParts(new Date(t))) {
    if (p.type === "year") y = Number(p.value);
    else if (p.type === "month") mo = Number(p.value);
    else if (p.type === "day") d = Number(p.value);
    else if (p.type === "hour") h = Number(p.value) % 24;
    else if (p.type === "minute") mi = Number(p.value);
    else if (p.type === "second") s = Number(p.value);
  }
  return Date.UTC(y, mo - 1, d, h, mi, s) - Math.floor(t / 1000) * 1000;
}

/**
 * A wall-clock minute of a zone as an instant. `at` is null when a clock change skips that minute. When a change
 * repeats it, `at` is its first occurrence. `resume` is the first wall-clock minute after the change's skipped or
 * repeated stretch (only worked out when asked for).
 */
function wallToInstant(fmt: Intl.DateTimeFormat, wall: number): { at: number | null; resume: () => number } {
  const before = offsetAt(fmt, wall - DAY_MS);
  const after = offsetAt(fmt, wall + DAY_MS);
  if (before === after) return { at: wall - before, resume: () => wall + MIN_MS };
  const a = wall - before;
  const b = wall - after;
  const okA = offsetAt(fmt, a) === before;
  const okB = offsetAt(fmt, b) === after;
  const resume = (): number => {
    // the change lies between the two readings; find it to the second, then step past its stretch of wall clock
    let lo = Math.min(a, b);
    let hi = Math.max(a, b);
    for (let i = 0; i < 24 && hi - lo > 1000; i++) {
      const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
      if (mid <= lo) break;
      if (offsetAt(fmt, mid) === after) hi = mid;
      else lo = mid;
    }
    return Math.max(wall + MIN_MS, Math.ceil((hi + Math.max(before, after)) / MIN_MS) * MIN_MS);
  };
  if (okA && okB) return { at: Math.min(a, b), resume };
  if (okA) return { at: a, resume };
  if (okB) return { at: b, resume };
  return { at: null, resume };
}

// --------------------------------------------------------------------------------------------- nextRun

const UNIT_MS: Record<string, number> = { minute: MIN_MS, hour: 3_600_000, day: DAY_MS, week: 7 * DAY_MS };
/** Wall-clock minutes a crontab line may land on that a clock change skips or repeats, before nextRun gives up. */
const ZONE_TRIES = 6;

/**
 * The next time a schedule runs, strictly after `after`. Pure.
 *
 * A crontab line has 5 fields (minute, hour, day of month, month, day of week) with lists, ranges, steps, names
 * (JAN, MON), 7 as Sunday, or is one of @hourly, @daily, @midnight, @weekly, @monthly, @yearly, @annually. It is read
 * in `timezone` (an IANA name; UTC when not given or not known). When day of month and day of week are both
 * restricted, either one matching is enough. An interval runs `value` units after `after`; a month is a calendar
 * month in UTC, with the day kept or cut to the month's end.
 *
 * A schedule that cannot be read (6 fields, `L`, `W`, `#`) or that has no date (31 February) answers
 * `new Date(NEVER_MS)`. Bounded: at most MAX_STEPS steps in all, and at most ZONE_TRIES tries of about 30 time-zone
 * lookups each.
 */
export function nextRun(schedule: Schedule, after: Date, timezone?: string | null): Date {
  const never = new Date(NEVER_MS);
  const budget = { steps: MAX_STEPS };
  try {
    const t = after.getTime();
    if (!Number.isFinite(t) || t < 0 || t >= NEVER_MS - 400 * DAY_MS) return never;
    if (schedule.type === "interval") {
      const n = schedule.value;
      if (!Number.isInteger(n) || n < 1) return never;
      if (schedule.unit === "month") {
        const d = new Date(t);
        const months = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
        const y = Math.floor(months / 12);
        const m = months % 12;
        if (y >= 9999) return never;
        const day = Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
        return new Date(Date.UTC(y, m, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
      }
      const unit = UNIT_MS[schedule.unit];
      const next = unit ? t + n * unit : NEVER_MS;
      return next < NEVER_MS ? new Date(next) : never;
    }
    if (schedule.type !== "crontab") return never;
    const c = parseCron(schedule.value);
    if (!c) return never;
    const zone = zoneOf(timezone);
    // the wall-clock minute after `after`
    let from = Math.floor((t + (zone ? offsetAt(zone, t) : 0)) / MIN_MS) * MIN_MS + MIN_MS;
    for (let tries = 0; tries < ZONE_TRIES; tries++) {
      const wall = nextWall(c, from, budget);
      if (wall === null) return never;
      if (!zone) return new Date(wall);
      const r = wallToInstant(zone, wall);
      // a skipped minute, or the first occurrence of a repeated one that `after` is already past: go on behind it
      if (r.at !== null && r.at > t) return new Date(r.at);
      from = r.resume();
    }
    return never;
  } catch {
    return never;
  }
}

// --------------------------------------------------------------------------------------------- words

const DAY_WORDS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_WORDS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const two = (n: number): string => String(n).padStart(2, "0");
const every = (n: number, unit: string): string => (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`);

/** A schedule in words: "every 15 minutes", "every weekday at 09:30 (Europe/Berlin)", "no schedule". */
export function scheduleWords(schedule: Schedule | null, timezone?: string | null): string {
  if (!schedule) return "no schedule";
  if (schedule.type === "interval") return every(schedule.value, schedule.unit);
  const c = parseCron(schedule.value);
  if (!c) return `cron "${schedule.value.slice(0, 80)}" (not understood, no run is expected)`;
  const [mi, h, dm, mo, dw] = c.fields;
  const zone = typeof timezone === "string" && timezone !== "UTC" && zoneOf(timezone) ? ` (${timezone})` : " UTC";
  const all = (f: string): boolean => f === "*" || f === "?";
  const num = (f: string): boolean => /^\d{1,2}$/.test(f);
  const stepOf = (f: string): number => (/^\*\/\d{1,2}$/.test(f) ? Number(f.slice(2)) : 0);
  const rest = all(dm) && all(mo) && all(dw);
  if (rest && all(h)) {
    if (all(mi)) return "every minute";
    if (stepOf(mi)) return every(stepOf(mi), "minute");
    if (num(mi)) return `every hour at minute ${Number(mi)}`;
  }
  if (rest && num(mi) && stepOf(h)) return `${every(stepOf(h), "hour")} at minute ${Number(mi)}`;
  if (num(mi) && num(h)) {
    const time = `${two(Number(h))}:${two(Number(mi))}${zone}`;
    if (rest) return `every day at ${time}`;
    if (all(dm) && all(mo)) {
      const days = c.dow.slice(0, 7).flatMap((on, i) => (on ? [i] : []));
      if (days.length === 5 && !c.dow[0] && !c.dow[6]) return `every weekday at ${time}`;
      if (days.length === 1) return `every ${DAY_WORDS[days[0]!]} at ${time}`;
      // Monday first, Sunday last
      const names = [...days.filter((i) => i > 0), ...days.filter((i) => i === 0)].map((i) => DAY_WORDS[i]!);
      return `on ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} at ${time}`;
    }
    if (num(dm) && all(dw)) {
      if (all(mo)) return `on day ${Number(dm)} of every month at ${time}`;
      const months = c.month.flatMap((on, i) => (on ? [i] : []));
      if (months.length === 1) return `every year on ${Number(dm)} ${MONTH_WORDS[months[0]! - 1]} at ${time}`;
    }
  }
  return `cron "${c.fields.join(" ")}"${zone}`;
}

/** A duration in words: "850 ms", "3.2 s", "12 min", "2.5 h". */
function took(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < MIN_MS) return `${Math.round(ms / 100) / 10} s`;
  if (ms < 3_600_000) return `${Math.round(ms / MIN_MS)} min`;
  return `${Math.round(ms / 360_000) / 10} h`;
}

/** An ISO time to the minute, for a sentence: "2026-12-05 03:00 UTC". */
const minuteOf = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

// --------------------------------------------------------------------------------------------- rows

interface MonitorRow {
  token: string;
  slug: string;
  kind: string;
  created: string;
  updated: string;
  schedule_type: string | null;
  schedule_value: string | null;
  schedule_unit: string | null;
  timezone: string | null;
  margin_min: number | null;
  max_runtime_min: number | null;
  url: string | null;
  interval_min: number | null;
  state: string;
  was: string;
  since: string;
  fails: number;
  misses: number;
  next_at: string | null;
  due_at: string | null;
  last_at: string | null;
  last_status: string | null;
  last_ms: number | null;
}

interface RunRow {
  token?: string;
  slug: string;
  id: string;
  at: string;
  status: string;
  ms: number | null;
  code: number | null;
  deadline?: string | null;
}

const UNITS = ["minute", "hour", "day", "week", "month"] as const;

/** The schedule a monitor's row holds; null with none. */
function scheduleOf(r: Pick<MonitorRow, "schedule_type" | "schedule_value" | "schedule_unit">): Schedule | null {
  if (r.schedule_type === "crontab" && typeof r.schedule_value === "string") return { type: "crontab", value: r.schedule_value };
  if (r.schedule_type === "interval") {
    const value = Number(r.schedule_value);
    const unit = UNITS.find((u) => u === r.schedule_unit);
    if (Number.isInteger(value) && value >= 1 && unit) return { type: "interval", value, unit };
  }
  return null;
}

const sameSchedule = (a: Schedule | null, b: Schedule | null): boolean =>
  a === b || (!!a && !!b && a.type === b.type && String(a.value) === String(b.value) && (a.type !== "interval" || (b.type === "interval" && a.unit === b.unit)));

/** The next expected start after a time and when it counts as missed, as ISO times; nulls when none is expected. */
function expected(schedule: Schedule | null, timezone: string | null, afterMs: number, marginMin: number): { next: string | null; due: string | null } {
  if (!schedule) return { next: null, due: null };
  const n = nextRun(schedule, new Date(afterMs), timezone).getTime();
  if (n >= NEVER_MS) return { next: null, due: null };
  return { next: iso(n), due: iso(n + marginMin * MIN_MS) };
}

/**
 * Statements that cut the runs of the given monitors down to RUNS_KEPT: one per 45 monitors. Runs in progress stay
 * first, the ones that time out first before the others (a run that hangs stays until the sweep tells it), then the
 * newest of the finished ones.
 */
function trims(db: D1Like, pairs: [token: string, slug: string][]): D1Stmt[] {
  const out: D1Stmt[] = [];
  for (let i = 0; i < pairs.length; i += 45) {
    const chunk = pairs.slice(i, i + 45);
    out.push(
      db
        .prepare(
          "DELETE FROM monitor_runs WHERE (token, slug, id) IN (SELECT token, slug, id FROM (" +
            "SELECT token, slug, id, ROW_NUMBER() OVER (PARTITION BY token, slug ORDER BY status <> 'in_progress', CASE WHEN status = 'in_progress' THEN deadline END, at DESC, id DESC) AS rn FROM monitor_runs " +
            `WHERE (token, slug) IN (VALUES ${chunk.map(() => "(?, ?)").join(", ")})) WHERE rn > ${RUNS_KEPT})`,
        )
        .bind(...chunk.flat()),
    );
  }
  return out;
}

/** Milliseconds between a run's start (the row's `at`) and the ISO time bound to the given parameter, in SQL. */
const elapsedSql = (param: string): string => `MAX(0, CAST(ROUND((julianday(${param}) - julianday(at)) * 86400000) AS INTEGER))`;

// --------------------------------------------------------------------------------------------- check-ins

/**
 * An end (?15 ok or error, id ?17, at ?11) has a run to close: the run with its id, or with no id an open run that
 * started before it. An end whose id matches no run closes the newest open run that started before it without an id
 * (an SDK that sent the start's id in a form the model did not keep). Bound as ?1 token, ?2 slug.
 */
const ENDS_A_RUN =
  "EXISTS (SELECT 1 FROM monitor_runs r WHERE r.token = ?1 AND r.slug = ?2 AND (" +
  "(?17 IS NOT NULL AND (r.id = ?17 OR (r.status = 'in_progress' AND substr(r.id, 1, 1) = 't' AND r.at <= ?11))) OR (?17 IS NULL AND r.status = 'in_progress' AND r.at <= ?11)))";

/**
 * The check-in (?11) is not older than the monitor's newest. Only such a check-in changes the state or the settings:
 * one that is older but was read before the newer one was stored (two requests at once) is a run and nothing else.
 */
const FRESH = "(?11 >= COALESCE(monitors.last_at, ''))";
/** The settings stored are the ones the check-in read (?20 to ?24), which its next expected start was worked out under. */
const AS_READ = "(monitors.schedule_type IS ?20 AND monitors.schedule_value IS ?21 AND monitors.schedule_unit IS ?22 AND monitors.timezone IS ?23 AND monitors.margin_min IS ?24)";
/** The settings stored are the ones a check-in with a whole config (?19 = 1) sets. */
const AS_SET = "(monitors.schedule_type IS ?4 AND monitors.schedule_value IS ?5 AND monitors.schedule_unit IS ?6 AND monitors.timezone IS ?7 AND monitors.margin_min IS ?8)";
/**
 * When the next expected start (?12, its due time ?13) is written. An older check-in writes nothing. A whole config
 * that changes the settings writes its own. A check-in whose settings were changed by another request since it read
 * them leaves what that one wrote. One that changed some of the settings (?14) writes its own. Else the expected
 * start moves forward with a check-in that starts a run, and one that ends a run that is open leaves it.
 */
const nextCase = (col: "next_at" | "due_at", param: "?12" | "?13"): string =>
  `CASE WHEN NOT ${FRESH} THEN monitors.${col} WHEN ?19 = 1 AND (?14 = 1 OR NOT ${AS_SET}) THEN ${param} ` +
  `WHEN ?19 = 0 AND NOT ${AS_READ} THEN monitors.${col} WHEN ?14 = 1 THEN ${param} ` +
  `WHEN ?15 <> 'in_progress' AND ${ENDS_A_RUN} THEN monitors.${col} ` +
  `WHEN ?12 IS NOT NULL AND (monitors.next_at IS NULL OR monitors.next_at < ?12) THEN ${param} ELSE monitors.${col} END`;

/** The run this check-in ends is stored as failed already: the same check-in sent again, or the end of a run that timed out. */
const FAILED_BEFORE = "EXISTS (SELECT 1 FROM monitor_runs r WHERE r.token = ?1 AND r.slug = ?2 AND r.id = COALESCE(?17, 't' || ?11) AND r.status IN ('error', 'timeout'))";

/**
 * ?1 token, ?2 slug, ?3 now, ?4 to ?9 the settings worked out (schedule type, value, unit, zone, margin, longest run
 * time), ?10 the state the check-in sets (null: none), ?11 its time, ?12 and ?13 the next expected start and its due
 * time, ?14 the settings changed, ?15 status, ?16 ms, ?17 id, ?18 MONITORS_MAX, ?19 a whole config was given, ?20 to
 * ?24 the settings the check-in read, ?25 to ?27 the margin, longest run time and zone a config without a schedule
 * names (null: not named).
 */
const CHECKIN_UPSERT =
  "INSERT INTO monitors (token, slug, kind, created, updated, schedule_type, schedule_value, schedule_unit, timezone, margin_min, max_runtime_min, " +
  "state, was, since, fails, misses, next_at, due_at, last_at, last_status, last_ms) " +
  "SELECT ?1, ?2, 'cron', ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, COALESCE(?10, 'unknown'), 'unknown', ?11, CASE WHEN ?10 = 'failing' THEN 1 ELSE 0 END, 0, ?12, ?13, ?11, ?15, ?16 " +
  "WHERE EXISTS (SELECT 1 FROM monitors WHERE token = ?1 AND slug = ?2) OR (SELECT COUNT(*) FROM monitors WHERE token = ?1 AND kind = 'cron') < ?18 " +
  "ON CONFLICT (token, slug) DO UPDATE SET updated = excluded.updated, " +
  `schedule_type = CASE WHEN ${FRESH} AND ?19 = 1 THEN excluded.schedule_type ELSE monitors.schedule_type END, ` +
  `schedule_value = CASE WHEN ${FRESH} AND ?19 = 1 THEN excluded.schedule_value ELSE monitors.schedule_value END, ` +
  `schedule_unit = CASE WHEN ${FRESH} AND ?19 = 1 THEN excluded.schedule_unit ELSE monitors.schedule_unit END, ` +
  // a config without a schedule changes only the fields it names, never the ones another request set meanwhile
  `timezone = CASE WHEN NOT ${FRESH} THEN monitors.timezone WHEN ?19 = 1 THEN excluded.timezone ELSE COALESCE(?27, monitors.timezone) END, ` +
  `margin_min = CASE WHEN NOT ${FRESH} THEN monitors.margin_min WHEN ?19 = 1 THEN excluded.margin_min ELSE COALESCE(?25, monitors.margin_min) END, ` +
  `max_runtime_min = CASE WHEN NOT ${FRESH} THEN monitors.max_runtime_min WHEN ?19 = 1 THEN excluded.max_runtime_min ELSE COALESCE(?26, monitors.max_runtime_min) END, ` +
  `was = monitors.state, state = CASE WHEN ${FRESH} THEN COALESCE(?10, monitors.state) ELSE monitors.state END, ` +
  `since = CASE WHEN ${FRESH} AND ?10 IS NOT NULL AND ?10 <> monitors.state THEN ?11 ELSE monitors.since END, ` +
  `fails = CASE WHEN NOT ${FRESH} THEN monitors.fails WHEN ?10 = 'ok' THEN 0 WHEN ?10 = 'failing' THEN MAX(1, monitors.fails + NOT ${FAILED_BEFORE}) ELSE monitors.fails END, ` +
  `misses = CASE WHEN ${FRESH} THEN 0 ELSE monitors.misses END, ` +
  `next_at = ${nextCase("next_at", "?12")}, due_at = ${nextCase("due_at", "?13")}, ` +
  `last_at = MAX(COALESCE(monitors.last_at, ''), excluded.last_at), last_status = CASE WHEN ${FRESH} THEN excluded.last_status ELSE monitors.last_status END, ` +
  `last_ms = CASE WHEN ${FRESH} THEN excluded.last_ms ELSE monitors.last_ms END ` +
  "WHERE monitors.kind = 'cron' RETURNING slug, was, state, fails, last_at";

const IS_JOB = "EXISTS (SELECT 1 FROM monitors WHERE token = ?1 AND slug = ?2 AND kind = 'cron')";

/** What storeCheckIns did with a request: what changed, and the check-ins it did not keep (no room for the job). */
export interface CheckInResult {
  changes: MonitorChange[];
  dropped: number;
}

/** storeCheckIns' changes alone. */
export async function recordCheckIns(db: D1Like, token: string, batch: Pick<PBatch, "checkins">, now: Date): Promise<MonitorChange[]> {
  return (await storeCheckIns(db, token, batch, now)).changes;
}

/**
 * Store the check-ins of one request and say what changed. A check-in creates its monitor when there is none (at
 * most MONITORS_MAX jobs per app; past that it is dropped) and sets the monitor's schedule when it carries a config:
 * a config with a schedule replaces the settings, one without changes the fields it names. `in_progress` opens a
 * run. `ok` or `error` closes one: the run with the check-in's id, or with no id the newest open run that started
 * before it (an id that matches no run takes the newest open run that started before it without an id); when there
 * is none it is a finished run of its own, `ms` before the check-in. The newest RUNS_KEPT runs are kept. A check-in
 * for the name of an uptime check is dropped. A check-in older than the monitor's newest is stored as a run and
 * changes nothing else (a start of that kind with no id is dropped: it could never be matched to its end). The
 * statements check this again against what is stored, so two requests at once that arrive out of order, or one that
 * changes the schedule while another checks in, cannot undo each other.
 *
 * Returns "failed" for every run that reported an error and "recovered" for the first `ok` after the job was failing
 * or missed, for check-ins that are not older than the newest; and in `dropped` how many check-ins were of a job the
 * app has no room for, or had an uptime check's name, so that the SDK is told. 1 read and 1 batch (at most 3 statements
 * per check-in, plus 1). Throws when the storage fails.
 */
export async function storeCheckIns(db: D1Like, token: string, batch: Pick<PBatch, "checkins">, now: Date): Promise<CheckInResult> {
  const list = [...batch.checkins.slice(0, LIMITS.checkins)].sort((a, b) => a.ts - b.ts);
  if (!list.length) return { changes: [], dropped: 0 };
  let dropped = 0;
  const slugs = [...new Set(list.map((c) => c.slug))];
  const read = await db
    .prepare(`SELECT slug, kind, schedule_type, schedule_value, schedule_unit, timezone, margin_min, max_runtime_min, last_at FROM monitors WHERE token = ? AND slug IN (${slugs.map(() => "?").join(", ")})`)
    .bind(token, ...slugs)
    .all<Pick<MonitorRow, "slug" | "kind" | "schedule_type" | "schedule_value" | "schedule_unit" | "timezone" | "margin_min" | "max_runtime_min" | "last_at">>();
  interface Known {
    kind: string;
    schedule: Schedule | null;
    timezone: string | null;
    margin: number | null;
    maxRuntime: number | null;
    lastAt: string | null;
  }
  const known = new Map<string, Known>();
  for (const r of read.results) known.set(r.slug, { kind: r.kind, schedule: scheduleOf(r), timezone: r.timezone, margin: r.margin_min, maxRuntime: r.max_runtime_min, lastAt: r.last_at });

  const nowIso = now.toISOString();
  const stmts: D1Stmt[] = [];
  const asked: { at: number; c: PCheckIn }[] = [];
  for (const c of list) {
    const k = known.get(c.slug);
    if (k && k.kind !== "cron") {
      dropped++;
      continue;
    }
    const at = iso(c.ts);
    const id = c.id && !/^0+$/.test(c.id) ? c.id : null;
    let schedule = k?.schedule ?? null;
    let timezone = k?.timezone ?? null;
    let margin = k?.margin ?? null;
    let maxRuntime = k?.maxRuntime ?? null;
    const cfg = c.config;
    // what a config without a schedule names, written field by field
    let named: [margin: number | null, maxRuntime: number | null, timezone: string | null] = [null, null, null];
    if (cfg) {
      const zone = cfg.timezone && validTimezone(cfg.timezone) ? cfg.timezone : null;
      if (cfg.schedule) {
        schedule = cfg.schedule;
        timezone = zone;
        margin = cfg.marginMin ?? null;
        maxRuntime = cfg.maxRuntimeMin ?? null;
      } else {
        if (zone) timezone = zone;
        if (cfg.marginMin) margin = cfg.marginMin;
        if (cfg.maxRuntimeMin) maxRuntime = cfg.maxRuntimeMin;
        named = [cfg.marginMin ?? null, cfg.maxRuntimeMin ?? null, zone];
      }
    }
    const stale = !!k?.lastAt && at < k.lastAt;
    if (!stale) {
      const reset = !!k && !!cfg && (!sameSchedule(k.schedule, schedule) || k.timezone !== timezone || k.margin !== margin);
      const exp = expected(schedule, timezone, c.ts + (schedule?.type === "crontab" ? EARLY_MS : 0), margin ?? MARGIN_MIN);
      // a check-in's own time may lie days back: what is due then is due now, never ahead of what waits already
      if (exp.due !== null && exp.due < nowIso) exp.due = nowIso;
      const target = c.status === "ok" ? "ok" : c.status === "error" ? "failing" : null;
      const seen = k?.schedule ?? null;
      asked.push({ at: stmts.length, c });
      stmts.push(
        db
          .prepare(CHECKIN_UPSERT)
          .bind(
            token,
            c.slug,
            nowIso,
            schedule?.type ?? null,
            schedule ? String(schedule.value) : null,
            schedule?.type === "interval" ? schedule.unit : null,
            timezone,
            margin,
            maxRuntime,
            target,
            at,
            exp.next,
            exp.due,
            reset ? 1 : 0,
            c.status,
            c.ms ?? null,
            id,
            MONITORS_MAX,
            cfg?.schedule ? 1 : 0,
            seen?.type ?? null,
            seen ? String(seen.value) : null,
            seen?.type === "interval" ? seen.unit : null,
            k?.timezone ?? null,
            k?.margin ?? null,
            ...named,
          ),
      );
      known.set(c.slug, { kind: "cron", schedule, timezone, margin, maxRuntime, lastAt: at });
    }
    if (c.status === "in_progress") {
      // a start with no id that is older than the newest check-in cannot be told from a run that already ended: no
      // run is opened for it, so it can never time out by mistake. The read may be older than a check-in another
      // request stored meanwhile, so the statement looks again (?6 = 0: no id).
      if (stale && !id) continue;
      stmts.push(
        db
          .prepare(
            `INSERT INTO monitor_runs (token, slug, id, at, status, deadline) SELECT ?1, ?2, ?3, ?4, 'in_progress', ?5 WHERE ${IS_JOB} ` +
              "AND (?6 = 1 OR NOT EXISTS (SELECT 1 FROM monitors WHERE token = ?1 AND slug = ?2 AND last_at > ?4)) ON CONFLICT (token, slug, id) DO NOTHING",
          )
          .bind(token, c.slug, id ?? `t${at}`, at, iso(Math.max(now.getTime(), c.ts + (maxRuntime ?? MAX_RUNTIME_MIN) * MIN_MS)), id ? 1 : 0),
      );
    } else if (id) {
      stmts.push(
        // no run has this id: the newest open run that started before the end without one takes it, and the next
        // statement ends it
        db
          .prepare(
            "UPDATE monitor_runs SET id = ?3 WHERE token = ?1 AND slug = ?2 AND NOT EXISTS (SELECT 1 FROM monitor_runs WHERE token = ?1 AND slug = ?2 AND id = ?3) " +
              "AND id = (SELECT id FROM monitor_runs WHERE token = ?1 AND slug = ?2 AND status = 'in_progress' AND substr(id, 1, 1) = 't' AND at <= ?4 ORDER BY at DESC, id DESC LIMIT 1)",
          )
          .bind(token, c.slug, id, at),
        db
          .prepare(
            `INSERT INTO monitor_runs (token, slug, id, at, status, ms) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${IS_JOB} ` +
              `ON CONFLICT (token, slug, id) DO UPDATE SET status = excluded.status, ms = COALESCE(excluded.ms, ${elapsedSql("?7")}), deadline = NULL`,
          )
          .bind(token, c.slug, id, iso(c.ts - (c.ms ?? 0)), c.status, c.ms ?? null, at),
      );
    } else {
      // with no id an end closes the newest open run that started before it; with none, it is a run of its own
      stmts.push(
        db
          .prepare(
            `INSERT INTO monitor_runs (token, slug, id, at, status, ms) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${IS_JOB} ` +
              "AND NOT EXISTS (SELECT 1 FROM monitor_runs WHERE token = ?1 AND slug = ?2 AND status = 'in_progress' AND at <= ?7) " +
              "ON CONFLICT (token, slug, id) DO UPDATE SET status = excluded.status, ms = excluded.ms",
          )
          .bind(token, c.slug, `t${at}`, iso(c.ts - (c.ms ?? 0)), c.status, c.ms ?? null, at),
        db
          .prepare(
            `UPDATE monitor_runs SET status = ?3, ms = COALESCE(?4, ${elapsedSql("?5")}), deadline = NULL WHERE token = ?1 AND slug = ?2 ` +
              "AND id = (SELECT id FROM monitor_runs WHERE token = ?1 AND slug = ?2 AND status = 'in_progress' AND id <> ?6 AND at <= ?5 ORDER BY at DESC, id DESC LIMIT 1)",
          )
          .bind(token, c.slug, c.status, c.ms ?? null, at, `t${at}`),
      );
    }
  }
  if (!stmts.length) return { changes: [], dropped };
  stmts.push(...trims(db, slugs.map((s): [string, string] => [token, s])));
  const res = await db.batch(stmts);

  const changes: MonitorChange[] = [];
  for (const { at, c } of asked) {
    const row = rowsOf<{ slug: string; was: string; state: string; fails: number; last_at: string | null }>(res, at)[0];
    if (!row) {
      dropped++;
      continue;
    }
    const when = iso(c.ts);
    // another request stored a newer check-in after this one's read: this one changed nothing but its run
    if (row.last_at && row.last_at > when) continue;
    if (c.status === "error") {
      const after = c.ms !== undefined ? ` after ${took(c.ms)}` : "";
      changes.push({ token, slug: c.slug, kind: "cron", change: "failed", was: stateOf(row.was), at: when, detail: `The job reported an error${after}.${row.fails > 1 ? ` ${row.fails} failed runs in a row.` : ""}` });
    } else if (c.status === "ok" && row.state === "ok" && (row.was === "failing" || row.was === "missed")) {
      changes.push({ token, slug: c.slug, kind: "cron", change: "recovered", was: stateOf(row.was), at: when, detail: `The job finished without an error. It was ${row.was === "missed" ? "missed" : "failing"} before.` });
    }
  }
  return { changes, dropped };
}

// --------------------------------------------------------------------------------------------- uptime checks

/** An uptime check's name from its address: the host and path in lower case, and 8 hex characters of its hash. */
async function uptimeSlug(href: string, u: URL): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(href)));
  let hex = "";
  for (let i = 0; i < 4; i++) hex += digest[i]!.toString(16).padStart(2, "0");
  const words = `${u.hostname}${u.pathname}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return `${words || "site"}-${hex}`;
}

/** An address without its query, for a sentence that may leave GenClass (a query can hold a key). */
function plainAddress(url: string | null): string {
  const u = publicHttpsUrl(url);
  return u ? `${u.origin}${u.pathname}` : "the address";
}

/** upsertUptime's answer: the check's name and whether it is new, or why it was refused, in a sentence for the person. */
export type UptimeResult = { ok: true; slug: string; created: boolean } | { ok: false; reason: string };

/**
 * Save an uptime check of one address of the app's own site, or change the interval of the check that address
 * already has. The address must pass publicHttpsUrl (https, a public host name, the default port, no credentials,
 * not GenClass itself), be at most 500 characters, and its host must be exactly one of `ownHosts` (the hosts the app
 * itself reports from); `intervalMin` is a whole number from 1 to 60. At most UPTIME_MAX per app. A refusal says why
 * in a sentence for the person. The address is stored as typed, without its fragment; the first request goes out
 * with the next sweep. One batch of 3 statements. Throws when the storage fails.
 */
export async function upsertUptime(db: D1Like, token: string, check: { url: unknown; intervalMin: unknown }, ownHosts: string[], now: Date): Promise<UptimeResult> {
  const interval = check.intervalMin;
  if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 1 || interval > 60) return { ok: false, reason: "The interval must be a whole number of minutes from 1 to 60." };
  if (typeof check.url !== "string" || check.url.trim().length > 500) return { ok: false, reason: "The address must be at most 500 characters." };
  const u = publicHttpsUrl(check.url);
  if (!u) return { ok: false, reason: "The address must be an https address on a public host name, on the default port and without a user name or password." };
  const hosts = (Array.isArray(ownHosts) ? ownHosts : [])
    .slice(0, 200)
    .filter((h): h is string => typeof h === "string")
    .map((h) => h.trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
  if (!hosts.length) return { ok: false, reason: "GenClass has not seen this app report from a site yet. An uptime check can only watch the app's own site." };
  const host = u.hostname.toLowerCase();
  if (!hosts.includes(host)) return { ok: false, reason: `The address must be on a host this app reports from (${hosts.slice(0, 3).join(", ")}). GenClass only requests an app's own site.` };
  u.hash = "";
  const href = u.href;
  const slug = await uptimeSlug(href, u);
  const nowIso = now.toISOString();
  const first = iso(Math.floor(now.getTime() / MIN_MS) * MIN_MS);
  const res = await db.batch([
    db
      .prepare(
        "INSERT INTO monitors (token, slug, kind, created, updated, url, interval_min, state, was, since, due_at) SELECT ?1, ?2, 'uptime', ?3, ?3, ?4, ?5, 'unknown', 'unknown', ?3, ?6 " +
          "WHERE EXISTS (SELECT 1 FROM monitors WHERE token = ?1 AND slug = ?2) OR (SELECT COUNT(*) FROM monitors WHERE token = ?1 AND kind = 'uptime') < ?7 " +
          "ON CONFLICT (token, slug) DO UPDATE SET updated = excluded.updated, url = excluded.url, interval_min = excluded.interval_min, " +
          "due_at = CASE WHEN monitors.due_at IS NULL OR monitors.due_at > ?8 THEN ?8 ELSE monitors.due_at END WHERE monitors.kind = 'uptime' RETURNING slug, created",
      )
      .bind(token, slug, nowIso, href, interval, first, UPTIME_MAX, iso(Math.floor(now.getTime() / MIN_MS) * MIN_MS + interval * MIN_MS)),
    db.prepare("SELECT COUNT(*) AS n FROM monitors WHERE token = ? AND kind = 'uptime'").bind(token),
    db.prepare("SELECT kind FROM monitors WHERE token = ? AND slug = ?").bind(token, slug),
  ]);
  const row = rowsOf<{ slug: string; created: string }>(res, 0)[0];
  if (row) return { ok: true, slug, created: row.created === nowIso };
  if (rowsOf<{ kind: string }>(res, 2)[0]?.kind === "cron") return { ok: false, reason: "A scheduled job already has this check's name. Delete that monitor first." };
  return { ok: false, reason: `An app can have at most ${UPTIME_MAX} uptime checks. Delete one first.` };
}

interface Probe {
  ok: boolean;
  /** The HTTP status, 0 with no answer. */
  code: number;
  ms: number;
  /** "HTTP 503", "no answer within 10 s", "no answer". */
  why: string;
}

/** One request of an uptime check: GET, no redirect followed, ended after `timeoutMs`. 2xx and 3xx pass. Never throws. */
async function probe(url: string | null, opts: SweepOptions, timeoutMs: number): Promise<Probe> {
  const clock = opts.clock ?? ((): number => performance.now());
  let start = 0;
  let code = 0;
  let why = "no answer";
  // the time a request may take starts here, when it is sent: sweepMonitors calls this only when a place is free
  try {
    const target = publicHttpsUrl(url);
    if (!target) return { ok: false, code: 0, ms: 0, why: "the address is not a public https address" };
    start = clock();
    const signal = AbortSignal.timeout(timeoutMs);
    // the timeout also ends the wait when the sender ignores the signal
    const ended = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    // before the request is sent: a sender that throws at once leaves nobody waiting for this one
    ended.catch(() => undefined);
    const send = opts.fetchFn ?? ((u: string, init: RequestInit): Promise<Response> => fetch(u, init));
    // no-store: an answer from Cloudflare's cache would say the site is up while it is down
    const sent = send(target.href, { method: "GET", redirect: "manual", cache: "no-store", headers: { "user-agent": UPTIME_UA }, signal });
    sent.catch(() => undefined);
    const res = await Promise.race([sent, ended]);
    code = typeof res.status === "number" && res.status >= 100 && res.status <= 599 ? res.status : 0;
    why = code ? `HTTP ${code}` : "no answer";
    try {
      await res.body?.cancel();
    } catch {
      // the answer's status is all that is read
    }
  } catch (e) {
    code = 0;
    why = (e as { name?: string } | null)?.name === "TimeoutError" ? `no answer within ${Math.round(timeoutMs / 100) / 10} s` : "no answer";
  }
  let ms = 0;
  try {
    ms = Math.max(0, Math.round(clock() - start));
  } catch {
    ms = 0;
  }
  return { ok: code >= 200 && code < 400, code, ms: Number.isFinite(ms) ? ms : 0, why };
}

/** `work` for each item, at most `size` at a time, each started when one before it is done; the results in the items' order. */
async function pooled<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, lane));
  return out;
}

// --------------------------------------------------------------------------------------------- the minute sweep

/**
 * Note that the minute run is on (platform_marks, one row) and say when it was noted before, for `lastSweep`; null
 * the first time and on a database without the table. One batch of 2 statements. Never throws.
 */
export async function noteSweep(db: D1Like, now: Date): Promise<number | null> {
  try {
    const out = await db.batch([
      db.prepare("SELECT at FROM platform_marks WHERE name = 'sweep'"),
      db.prepare("INSERT INTO platform_marks (name, at) VALUES ('sweep', ?1) ON CONFLICT (name) DO UPDATE SET at = MAX(platform_marks.at, excluded.at)").bind(now.getTime()),
    ]);
    const at = rowsOf<{ at: number }>(out, 0)[0]?.at;
    return typeof at === "number" ? at : null;
  } catch {
    return null;
  }
}

/** Jobs one read of moveOn takes, and the most reads; past those 10,000 jobs the rest is told as missed. */
const MOVE_ON = 500;
const MOVE_ON_ROUNDS = 20;

/**
 * GenClass was away from `last` to `now`: every job whose run was expected in that time (or in the minute before,
 * whose check-in may have been on its way) goes on to its first expected run after `now`, and nothing is reported.
 * At most MOVE_ON_ROUNDS reads and as many statements. Throws when the storage fails.
 */
async function moveOn(db: D1Like, last: number, nowMs: number): Promise<void> {
  type Job = Pick<MonitorRow, "token" | "slug" | "schedule_type" | "schedule_value" | "schedule_unit" | "timezone" | "margin_min" | "next_at">;
  for (let i = 0; i < MOVE_ON_ROUNDS; i++) {
    const read = await db
      .prepare(
        "SELECT token, slug, schedule_type, schedule_value, schedule_unit, timezone, margin_min, next_at FROM monitors " +
          "WHERE kind = 'cron' AND due_at > ?1 AND next_at > ?1 AND next_at <= ?2 ORDER BY due_at LIMIT ?3",
      )
      .bind(iso(last - MIN_MS), iso(nowMs), MOVE_ON)
      .all<Job>();
    if (!read.results.length) return;
    const rows = read.results.map((m) => {
      const exp = expected(scheduleOf(m), m.timezone, nowMs, m.margin_min ?? MARGIN_MIN);
      return [m.token, m.slug, m.next_at, exp.next, exp.due];
    });
    await db
      .prepare(
        "UPDATE monitors SET next_at = j.next, due_at = j.due FROM (SELECT value ->> 0 AS token, value ->> 1 AS slug, value ->> 2 AS was, value ->> 3 AS next, value ->> 4 AS due FROM json_each(?1)) j " +
          "WHERE monitors.token = j.token AND monitors.slug = j.slug AND monitors.kind = 'cron' AND monitors.next_at = j.was",
      )
      .bind(JSON.stringify(rows))
      .run();
    if (rows.length < MOVE_ON) return;
  }
}

/**
 * The minute cron's work, for every app: a job whose expected start plus its margin (MARGIN_MIN when it has none)
 * has passed with no check-in is "missed", once per expected run; a run in progress for longer than the job's
 * longest run time (MAX_RUNTIME_MIN when it has none) is "timed-out", once; uptime checks that are due are requested
 * and are "down" after DOWN_AFTER failed requests in a row, "up" after one that passed. When a sweep was late, the
 * expected runs it did not see in time count as one missed run; when GenClass was away (`lastSweep`), as none.
 *
 * Bounded: 3 round trips, at most SWEEP_MONITORS due monitors and SWEEP_RUNS overdue runs handled (every app's
 * longest overdue first, then every app's second; the rest wait for the next sweep), at most `maxProbes` (PROBES_MAX)
 * requests, PROBES_AT_ONCE at a time, each ended after PROBE_TIMEOUT_MS. Of the monitors handled, at most `maxProbes`
 * are uptime checks, read on their own: checks that wait for a request never take the places of jobs. The jobs'
 * changes go to `onChanges` before the first request is sent. Never throws: a storage failure ends the sweep with the
 * changes made so far, and a `now` that is not a time does nothing.
 */
export async function sweepMonitors(db: D1Like, now: Date, opts: SweepOptions = {}): Promise<MonitorChange[]> {
  const changes: MonitorChange[] = [];
  let nowMs: number;
  let nowIso: string;
  try {
    nowMs = now.getTime();
    nowIso = iso(nowMs);
  } catch {
    // not a time: nothing can be due
    return changes;
  }
  const maxProbes = Math.max(0, Math.min(PROBES_MAX, Math.floor(typeof opts.maxProbes === "number" && Number.isFinite(opts.maxProbes) ? opts.maxProbes : PROBES_MAX)));
  const timeoutMs = Math.max(1, Math.min(PROBE_TIMEOUT_MS, Math.floor(typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : PROBE_TIMEOUT_MS)));
  type Due = Pick<MonitorRow, "token" | "slug" | "kind" | "schedule_type" | "schedule_value" | "schedule_unit" | "timezone" | "margin_min" | "url" | "interval_min" | "next_at" | "due_at">;
  let claimed: Due[] = [];
  try {
    if (typeof opts.lastSweep === "number" && nowMs - opts.lastSweep > AWAY_MS) await moveOn(db, opts.lastSweep, nowMs);
    const cols = "token, slug, kind, schedule_type, schedule_value, schedule_unit, timezone, margin_min, url, interval_min, next_at, due_at";
    const read = await db.batch([
      // uptime checks and jobs are read each on their own: only `maxProbes` checks can be requested, and checks that
      // wait for a request must never take the places of jobs whose runs are due (every job read is handled)
      db
        .prepare(
          `SELECT * FROM (SELECT ${cols} FROM monitors WHERE kind = 'uptime' AND due_at <= ?1 ORDER BY due_at LIMIT ?3) ` +
            // the apps in turn (rn), so one app's overdue jobs never fill every place
            `UNION ALL SELECT * FROM (SELECT ${cols} FROM (SELECT ${cols}, ROW_NUMBER() OVER (PARTITION BY token ORDER BY due_at, slug) AS rn ` +
            `FROM (SELECT ${cols} FROM monitors WHERE kind = 'cron' AND due_at <= ?1 ORDER BY due_at LIMIT ?4)) ORDER BY rn, due_at ` +
            "LIMIT ?2 - (SELECT COUNT(*) FROM (SELECT 1 FROM monitors WHERE kind = 'uptime' AND due_at <= ?1 LIMIT ?3)))",
        )
        .bind(nowIso, SWEEP_MONITORS, maxProbes, SWEEP_SCAN),
      db
        .prepare(
          "SELECT token, slug, id, at, deadline FROM (SELECT token, slug, id, at, deadline, ROW_NUMBER() OVER (PARTITION BY token ORDER BY deadline, slug, id) AS rn FROM (" +
            "SELECT token, slug, id, at, deadline FROM monitor_runs WHERE status = 'in_progress' AND deadline <= ?1 ORDER BY deadline LIMIT ?3)) ORDER BY rn, deadline LIMIT ?2",
        )
        .bind(nowIso, SWEEP_RUNS, SWEEP_SCAN),
    ]);
    const due = rowsOf<Due>(res(read), 0);
    const late = rowsOf<RunRow>(res(read), 1);
    const stmts: D1Stmt[] = [];
    const touched: [string, string][] = [];

    // runs that took too long: the monitor first (it looks at the run), then the run
    const lateAt: { at: number; run: RunRow }[] = [];
    for (const run of late) {
      lateAt.push({ at: stmts.length, run });
      stmts.push(
        db
          .prepare(
            "UPDATE monitors SET was = state, state = 'failing', since = CASE WHEN state = 'failing' THEN since ELSE ?3 END, fails = fails + 1, updated = ?3 " +
              "WHERE token = ?1 AND slug = ?2 AND kind = 'cron' AND EXISTS (SELECT 1 FROM monitor_runs WHERE token = ?1 AND slug = ?2 AND id = ?4 AND status = 'in_progress') RETURNING slug, was, fails",
          )
          .bind(run.token, run.slug, nowIso, run.id),
        db.prepare(`UPDATE monitor_runs SET status = 'timeout', ms = ${elapsedSql("?4")}, deadline = NULL WHERE token = ?1 AND slug = ?2 AND id = ?3 AND status = 'in_progress'`).bind(run.token, run.slug, run.id, nowIso),
      );
    }

    // jobs with no check-in for an expected run: the missed runs' rows first (they read next_at), then each monitor
    const jobs = due.filter((m) => m.kind === "cron" && m.next_at);
    for (let i = 0; i < jobs.length; i += 33) {
      const chunk = jobs.slice(i, i + 33);
      stmts.push(
        db
          .prepare(
            "INSERT INTO monitor_runs (token, slug, id, at, status) SELECT m.token, m.slug, 'm' || m.next_at, m.next_at, 'missed' FROM monitors m " +
              `WHERE m.kind = 'cron' AND (m.token, m.slug, m.next_at) IN (VALUES ${chunk.map(() => "(?, ?, ?)").join(", ")}) ON CONFLICT (token, slug, id) DO NOTHING`,
          )
          .bind(...chunk.flatMap((m) => [m.token, m.slug, m.next_at])),
      );
    }
    const missedAt: { at: number; m: Due }[] = [];
    for (const m of jobs) {
      const schedule = scheduleOf(m);
      const margin = m.margin_min ?? MARGIN_MIN;
      const expectedMs = Date.parse(m.next_at!);
      let next = expected(schedule, m.timezone, expectedMs, margin);
      // a late sweep: the runs it did not see in time count as this one
      if (next.due !== null && next.due <= nowIso) next = expected(schedule, m.timezone, nowMs - margin * MIN_MS, margin);
      missedAt.push({ at: stmts.length, m });
      stmts.push(
        db
          .prepare(
            "UPDATE monitors SET was = state, state = 'missed', since = CASE WHEN state = 'missed' THEN since ELSE ?3 END, misses = misses + 1, updated = ?3, " +
              "next_at = CASE WHEN misses + 1 >= ?7 THEN NULL ELSE ?5 END, due_at = CASE WHEN misses + 1 >= ?7 THEN NULL ELSE ?6 END " +
              "WHERE token = ?1 AND slug = ?2 AND kind = 'cron' AND next_at = ?4 RETURNING slug, was, misses",
          )
          .bind(m.token, m.slug, nowIso, m.next_at, next.next, next.due, MISSES_STOP),
      );
      touched.push([m.token, m.slug]);
    }

    // rows that are due and expect nothing (a job with no next start): nothing is due any more
    for (const m of due) {
      if (m.kind === "cron" && !m.next_at) stmts.push(db.prepare("UPDATE monitors SET due_at = NULL WHERE token = ? AND slug = ? AND kind = 'cron' AND next_at IS NULL").bind(m.token, m.slug));
    }

    // uptime checks: the next request's time is set before the request goes out, so two sweeps never send it twice
    const probes = due.filter((m) => m.kind === "uptime").slice(0, maxProbes);
    const claimAt: { at: number; m: Due }[] = [];
    for (const m of probes) {
      const every = Math.max(1, Math.min(60, m.interval_min ?? 5));
      claimAt.push({ at: stmts.length, m });
      stmts.push(
        db.prepare("UPDATE monitors SET due_at = ?3 WHERE token = ?1 AND slug = ?2 AND kind = 'uptime' AND due_at = ?4 RETURNING slug").bind(m.token, m.slug, iso(Math.floor(nowMs / MIN_MS) * MIN_MS + every * MIN_MS), m.due_at),
      );
    }

    if (stmts.length) {
      stmts.push(...trims(db, touched));
      const out = await db.batch(stmts);
      for (const { at, run } of lateAt) {
        const row = rowsOf<{ slug: string; was: string; fails: number }>(out, at)[0];
        if (!row) continue;
        const minutes = run.deadline ? Math.max(1, Math.round((Date.parse(run.deadline) - Date.parse(run.at)) / MIN_MS)) : MAX_RUNTIME_MIN;
        changes.push({ token: run.token!, slug: run.slug, kind: "cron", change: "timed-out", was: stateOf(row.was), at: run.deadline ?? nowIso, detail: `The run that started at ${minuteOf(run.at)} reported no end within ${minutes} ${minutes === 1 ? "minute" : "minutes"}.` });
      }
      for (const { at, m } of missedAt) {
        const row = rowsOf<{ slug: string; was: string; misses: number }>(out, at)[0];
        if (!row) continue;
        const margin = m.margin_min ?? MARGIN_MIN;
        const stop = row.misses >= MISSES_STOP ? ` After ${MISSES_STOP} missed runs in a row the job is no longer expected until it checks in again.` : row.misses > 1 ? ` ${row.misses} missed runs in a row.` : "";
        changes.push({ token: m.token, slug: m.slug, kind: "cron", change: "missed", was: stateOf(row.was), at: m.next_at!, detail: `No check-in for the run expected at ${minuteOf(m.next_at!)}, ${margin} ${margin === 1 ? "minute" : "minutes"} after it was due.${stop}` });
      }
      claimed = claimAt.filter(({ at }) => rowsOf<{ slug: string }>(out, at).length > 0).map(({ m }) => m);
    }
  } catch {
    return changes;
  }
  const hand = async (some: MonitorChange[]): Promise<void> => {
    try {
      if (some.length) await opts.onChanges?.(some);
    } catch {
      // the alert engine's failure is its own
    }
  };
  await hand([...changes]);
  if (!claimed.length) return changes;

  const jobs = changes.length;
  const results = await pooled(claimed, PROBES_AT_ONCE, (m) => probe(m.url, opts, timeoutMs).catch((): Probe => ({ ok: false, code: 0, ms: 0, why: "no answer" })));
  try {
    const stmts: D1Stmt[] = [];
    claimed.forEach((m, i) => {
      const p = results[i]!;
      stmts.push(
        db
          .prepare("INSERT INTO monitor_runs (token, slug, id, at, status, ms, code) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM monitors WHERE token = ?1 AND slug = ?2 AND kind = 'uptime') ON CONFLICT (token, slug, id) DO NOTHING")
          .bind(m.token, m.slug, `p${nowIso}`, nowIso, p.ok ? "ok" : "error", p.ms, p.code),
        db
          .prepare(
            "UPDATE monitors SET was = state, fails = CASE WHEN ?3 = 1 THEN 0 ELSE fails + 1 END, " +
              "state = CASE WHEN ?3 = 1 THEN 'ok' WHEN fails + 1 >= ?4 THEN 'down' ELSE state END, " +
              "since = CASE WHEN ?3 = 1 AND state <> 'ok' THEN ?5 WHEN ?3 = 0 AND fails + 1 >= ?4 AND state <> 'down' THEN ?5 ELSE since END, " +
              "last_at = ?5, last_status = ?6, last_ms = ?7, updated = ?5 WHERE token = ?1 AND slug = ?2 AND kind = 'uptime' RETURNING slug, was, state, fails",
          )
          .bind(m.token, m.slug, p.ok ? 1 : 0, DOWN_AFTER, nowIso, p.ok ? "ok" : "error", p.ms),
      );
    });
    stmts.push(...trims(db, claimed.map((m): [string, string] => [m.token, m.slug])));
    const out = await db.batch(stmts);
    claimed.forEach((m, i) => {
      const p = results[i]!;
      const row = rowsOf<{ slug: string; was: string; state: string; fails: number }>(out, i * 2 + 1)[0];
      if (!row) return;
      if (row.state === "down" && row.was !== "down") {
        changes.push({ token: m.token, slug: m.slug, kind: "uptime", change: "down", was: stateOf(row.was), at: nowIso, detail: `${plainAddress(m.url)} failed ${row.fails} requests in a row. The last one: ${p.why}.` });
      } else if (row.state === "ok" && row.was === "down") {
        changes.push({ token: m.token, slug: m.slug, kind: "uptime", change: "up", was: "down", at: nowIso, detail: `${plainAddress(m.url)} answers again (${p.why}, ${took(p.ms)}).` });
      }
    });
  } catch {
    return changes;
  }
  await hand(changes.slice(jobs));
  return changes;
}

/** A batch's answer as a list (a stand-in may answer with something else when it fails quietly). */
const res = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// --------------------------------------------------------------------------------------------- reads

const STATES: readonly MonitorState[] = ["ok", "failing", "missed", "down", "unknown"];
const RUN_STATUSES: readonly RunStatus[] = ["in_progress", "ok", "error", "missed", "timeout"];

function runOf(r: RunRow): MonitorRun {
  return { id: r.id, at: r.at, status: RUN_STATUSES.find((s) => s === r.status) ?? "error", ms: typeof r.ms === "number" ? r.ms : null, code: typeof r.code === "number" ? r.code : null };
}

function viewOf(m: MonitorRow, rows: RunRow[], now: Date): MonitorView {
  const kind: MonitorKind = m.kind === "uptime" ? "uptime" : "cron";
  const runs = rows
    .map(runOf)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))
    .slice(-RUNS_KEPT);
  const schedule = kind === "cron" ? scheduleOf(m) : null;
  const passed = runs.filter((r) => r.status === "ok").length;
  return {
    slug: m.slug,
    kind,
    state: STATES.find((s) => s === m.state) ?? "unknown",
    since: m.since,
    schedule: kind === "uptime" ? every(m.interval_min ?? 5, "minute") : scheduleWords(schedule, m.timezone),
    cron: schedule,
    timezone: kind === "cron" ? m.timezone : null,
    marginMin: m.margin_min ?? MARGIN_MIN,
    maxRuntimeMin: m.max_runtime_min ?? MAX_RUNTIME_MIN,
    url: kind === "uptime" ? m.url : null,
    intervalMin: kind === "uptime" ? m.interval_min : null,
    nextExpected: kind === "uptime" ? m.due_at : m.next_at,
    overdue: kind === "cron" && !!m.next_at && m.next_at <= now.toISOString(),
    fails: m.fails,
    lastRun: runs[runs.length - 1] ?? null,
    runs,
    uptime: kind === "uptime" && runs.length ? Math.round((passed / runs.length) * 1000) / 10 : null,
    created: m.created,
  };
}

/**
 * Every monitor of an app, jobs first, by name: its state and since when, its schedule in words, the next expected
 * start (or request), the last run, the kept runs oldest first for a strip chart, and for an uptime check the percent
 * of the kept requests that passed. One round trip.
 */
export async function listMonitors(db: D1Like, token: string, now: Date): Promise<MonitorView[]> {
  const out = await db.batch([
    db.prepare("SELECT * FROM monitors WHERE token = ? ORDER BY kind, slug LIMIT ?").bind(token, MONITORS_MAX + UPTIME_MAX),
    db.prepare("SELECT slug, id, at, status, ms, code FROM monitor_runs WHERE token = ? ORDER BY slug, at DESC LIMIT ?").bind(token, (MONITORS_MAX + UPTIME_MAX) * (RUNS_KEPT + 2)),
  ]);
  const runs = new Map<string, RunRow[]>();
  for (const r of rowsOf<RunRow>(out, 1)) {
    const list = runs.get(r.slug);
    if (list) list.push(r);
    else runs.set(r.slug, [r]);
  }
  return rowsOf<MonitorRow>(out, 0).map((m) => viewOf(m, runs.get(m.slug) ?? [], now));
}

/** One monitor of an app as listMonitors gives it; null when the app has none of that name. One round trip. */
export async function getMonitor(db: D1Like, token: string, slug: string, now: Date): Promise<MonitorView | null> {
  const out = await db.batch([
    db.prepare("SELECT * FROM monitors WHERE token = ? AND slug = ?").bind(token, slug),
    db.prepare("SELECT slug, id, at, status, ms, code FROM monitor_runs WHERE token = ? AND slug = ? ORDER BY at DESC, id DESC LIMIT ?").bind(token, slug, RUNS_KEPT),
  ]);
  const m = rowsOf<MonitorRow>(out, 0)[0];
  return m ? viewOf(m, rowsOf<RunRow>(out, 1), now) : null;
}

/** Delete one monitor of an app with its runs. false when the app has none of that name. One batch. */
export async function deleteMonitor(db: D1Like, token: string, slug: string): Promise<boolean> {
  const out = await db.batch([db.prepare("DELETE FROM monitor_runs WHERE token = ? AND slug = ?").bind(token, slug), db.prepare("DELETE FROM monitors WHERE token = ? AND slug = ? RETURNING slug").bind(token, slug)]);
  return rowsOf(out, 1).length > 0;
}

/**
 * The daily retention: runs older than `keepDays` go, and so does a job that expects no run (it has no schedule, or
 * it stopped being expected) and had no check-in for `keepDays`. A job with an expected run and an uptime check
 * stay. One batch of 3 statements.
 */
export async function sweepMonitorRows(db: D1Like, now: Date, keepDays: number): Promise<void> {
  const days = Math.max(1, Math.min(3650, Math.floor(Number.isFinite(keepDays) ? keepDays : 90)));
  const cut = iso(now.getTime() - days * DAY_MS);
  await db.batch([
    db.prepare("DELETE FROM monitor_runs WHERE at < ?").bind(cut),
    db.prepare("DELETE FROM monitor_runs WHERE (token, slug) IN (SELECT token, slug FROM monitors WHERE kind = 'cron' AND due_at IS NULL AND updated < ?)").bind(cut),
    db.prepare("DELETE FROM monitors WHERE kind = 'cron' AND due_at IS NULL AND updated < ?").bind(cut),
  ]);
}

/** Delete every monitor and run of one app (the app was deleted). One batch. */
export async function forgetMonitors(db: D1Like, token: string): Promise<void> {
  await db.batch([db.prepare("DELETE FROM monitor_runs WHERE token = ?").bind(token), db.prepare("DELETE FROM monitors WHERE token = ?").bind(token)]);
}
