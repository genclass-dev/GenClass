// Release health: the releases an app's records name, when each was first and last seen and deployed, and how its
// sessions ended (docs/platform/PROTOCOL.md 2.6; migrations/0055_monitors_releases.sql). From these come a release's
// crash-free share, its errored share and its adoption (its share of the app's sessions in the last 24 hours).
//
// Invariants:
// - A batch's release and its sessions are what src/platform/model.ts kept. Nothing else is stored, and nothing is
//   scrubbed again. A deploy mark's name comes from outside a batch, so it goes through model.ts cleanName first.
// - Sessions of a batch that names no release count under NONE ("(none)"), which is never a release of its own.
// - Counters are added in SQL (INSERT ... ON CONFLICT DO UPDATE), never read and written back, so two requests at once
//   add up. What a session with an id adds is decided in the same batch from the state stored then, so two requests
//   at once with the same session count it once.
// - At most RELEASES_MAX (200) releases per app: a new one replaces the one seen longest ago (one with a deploy mark
//   only when every release has one), with its sessions, in the same transaction. A project key is public, so an app
//   gets at most NEW_RELEASES_DAY (30) new names a UTC day from its records, counted in platform_usage (usage.ts) and
//   checked in the batch that adds the name; past it a new name is not kept and its sessions count under NONE. A
//   deploy mark comes from the account and is not counted. last_seen moves at most once a minute (LAST_SEEN_STEP_MS),
//   so a busy app does not write its release row on every request.
// - Bounded work. recordRelease: 1 batch of 5 statements; markDeploy: 1 of 4. recordSessions: with session ids, 2
//   reads at once first (their state, the ids kept today); then 1 batch of at most 12 (the release's 5, 1 for the
//   days, 1 for the hours and 5 for the sessions with an id). A database without platform_usage (before migration
//   0061) answers the batch with an error once, and it is sent again without the counters.
//   listReleases: 1 batch of 3 reads. releaseOrder: 1 read. sweepReleases: 1 batch of 5. sweepSessionState: 1 batch of
//   2, at most SESSION_SWEEP_MAX rows. forgetReleases: 1 batch of 3 and 1 statement. Every statement binds at most 96
//   values (recordSessions passes its rows as one JSON value).
// - No clock but the `now` passed in.
//
// Updates. A record with `update` (a Sentry SDK's session update: its first error, its crash) moves sessions that
// were counted as ok when they started to its outcome, on the update's day: it adds to that outcome and takes as many
// off ok, and adds nothing to the hours. With no session id, a session that errored and then crashed moves from ok
// twice; listReleases takes that overlap off errored, so a release's total and its crashes stay exact and errored is
// at most the overlap too high. A window that holds the update but not the start counts that session's crash alone.
//
// Sessions with an id (a Sentry SDK's single sessions; model.ts PSession.sid). The first record of an id counts one
// session at its outcome and keeps that outcome in session_state (migrations/0060) for SESSION_STATE_DAYS; a later
// record moves it only to a worse outcome (ok, then errored, then crashed or abnormal), on the release and the day it
// was counted on, so each session is counted once at its worst outcome, whatever its first record said. A record whose
// id is no longer kept counts as a new session. Without the table (a database before migration 0060) these records
// count as the Updates rule above says, and so do sessions whose id is new once an app has SESSION_IDS_DAY (20,000)
// new ids kept that UTC day: they are counted, only their ids are not kept.
//
// Shares. crashFree: the percent of sessions that did not end in a crash (an abnormal end, such as the app being
// killed, is not a crash and is counted on its own). errored: the percent that ended with an error that did not crash
// it. Both are null under MIN_SESSIONS (20) sessions, where a share says little. adoption: the percent of all the
// app's sessions in the current UTC hour and the 23 before it, every release and NONE together; null when it had
// none. Percents have two decimals.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { cleanName, LIMITS, NOT_LIVE, type PBatch, type PSession, SESSION_STATUSES } from "./model.js";
import { addUsage, usageDay, usedToday } from "./usage.js";

// --------------------------------------------------------------------------------------------- limits and types

/** Releases kept per app. */
export const RELEASES_MAX = 200;
/** New release names an app's records may add per UTC day; past it a new name's sessions count under NONE. */
export const NEW_RELEASES_DAY = 30;
/** Of those, the ones an environment nobody visits (model.ts NOT_LIVE) leaves to the release that goes live: a preview build per commit is many names a day. */
const LIVE_RELEASES_DAY = 10;
/** Days a session id's outcome is kept (session_state), for its later records. */
export const SESSION_STATE_DAYS = 3;
/** New session ids kept per app and UTC day; past it a session is counted and its id is not kept. */
export const SESSION_IDS_DAY = 20_000;
/** Rows one sweepSessionState call deletes, at most, by default. */
export const SESSION_SWEEP_MAX = 50_000;
/** Sessions under which a release's crash-free and errored shares are null. */
export const MIN_SESSIONS = 20;
/** What sessions of a batch that names no release count under. */
export const NONE = "(none)";
/** A release's last_seen moves when it is at least this old. */
export const LAST_SEEN_STEP_MS = 60_000;
/** Hours the adoption share looks back over, the current one included. */
export const ADOPTION_HOURS = 24;
/** Hours an hourly count is kept. */
export const HOURS_KEPT = 48;
/** The longest window listReleases reads, in days. */
export const DAYS_MAX = 90;
/** The window listReleases reads when given none, in days. */
export const DAYS_DEFAULT = 30;

/** How a session ended: ok, errored (with an error that did not crash it), crashed, abnormal (killed, frozen). */
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/** One release as the dashboard reads it. Times are ISO strings; shares are percents with two decimals. */
export interface ReleaseView {
  /** The release's name, or NONE for sessions of records that named no release. */
  release: string;
  /** When a record first and last named it; null for NONE. */
  firstSeen: string | null;
  lastSeen: string | null;
  /** The last explicit deploy mark; null when none was given. */
  deployedAt: string | null;
  /** The environment of the last record that named one. */
  environment: string | null;
  /** Sessions in the window. */
  sessions: number;
  /** Sessions in the window by how they ended. */
  counts: Record<SessionStatus, number>;
  /** Percent of the window's sessions that did not crash; null under MIN_SESSIONS. */
  crashFree: number | null;
  /** Percent of the window's sessions that ended errored (not crashed); null under MIN_SESSIONS. */
  errored: number | null;
  /** Percent of all the app's sessions in the last ADOPTION_HOURS hours that were this release's; null when none. */
  adoption: number | null;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const dayKey = (ms: number): string => iso(ms).slice(0, 10);
const hourKey = (ms: number): string => iso(ms).slice(0, 13);
const rowsOf = <T>(res: unknown[], i: number): T[] => ((res[i] as { results?: T[] } | undefined)?.results ?? []) as T[];
const pct = (part: number, whole: number): number => Math.round((part / whole) * 10_000) / 100;

/**
 * A release name as a batch carries it (model.ts cut it to 64 characters, which is at most 128 UTF-16 units) and not
 * NONE; else null. A guard against a caller that passes something else, not a second cleaner.
 */
const releaseOf = (v: unknown): string | null => (typeof v === "string" && v.length >= 1 && v.length <= 128 && v !== NONE ? v : null);
/** An environment as a batch carries it (model.ts cut it to 40 characters); else null. */
const environmentOf = (v: unknown): string | null => (typeof v === "string" && v.length >= 1 && v.length <= 80 ? v : null);

// --------------------------------------------------------------------------------------------- writes

/** The app (?1) has the release ?2. */
const HAS = "EXISTS (SELECT 1 FROM releases WHERE token = ?1 AND release = ?2)";
/** The new names the app's records brought today are within NEW_RELEASES_DAY, the one of this batch counted already. */
const roomSql = (day: string, max: string): string => `COALESCE((SELECT releases FROM platform_usage WHERE token = ?1 AND day = ${day}), 0) <= ${max}`;

/**
 * The statements that note a release: make room when it is new and the app is full (the release seen longest ago goes,
 * one without a deploy mark before one with), then insert or move it. The same answer for each statement of one batch
 * until the last of them changes it. With `counted` (a name from an app's records, not a deploy mark) a new name is
 * counted first, and one past NEW_RELEASES_DAY (LIVE_RELEASES_DAY fewer when nobody visits its environment) changes
 * nothing; the counter stops one past the limit, so a flood of names does not write it for ever.
 */
function releaseStmts(db: D1Like, token: string, release: string, now: Date, environment: string | null, deployed: boolean, counted: boolean): D1Stmt[] {
  const nowIso = now.toISOString();
  const limit = counted ? [usageDay(now), NEW_RELEASES_DAY - (environment && NOT_LIVE.test(environment) ? LIVE_RELEASES_DAY : 0)] : [];
  const victim =
    `(SELECT release FROM releases WHERE token = ?1 AND NOT ${HAS} ${counted ? `AND ${roomSql("?4", "?5")} ` : ""}` +
    "AND (SELECT COUNT(*) FROM releases WHERE token = ?1) >= ?3 ORDER BY deployed_at IS NOT NULL, last_seen, release LIMIT 1)";
  const stmts: D1Stmt[] = [];
  if (counted) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO platform_usage (token, day, releases) SELECT ?1, ?3, 1 WHERE NOT ${HAS} ` +
            "ON CONFLICT (token, day) DO UPDATE SET releases = platform_usage.releases + 1 WHERE platform_usage.releases <= ?4",
        )
        .bind(token, release, ...limit),
    );
  }
  for (const table of ["release_sessions", "release_hours", "releases"]) stmts.push(db.prepare(`DELETE FROM ${table} WHERE token = ?1 AND release = ${victim}`).bind(token, release, RELEASES_MAX, ...limit));
  stmts.push(
    db
      .prepare(
        `INSERT INTO releases (token, release, first_seen, last_seen, deployed_at, environment) SELECT ?1, ?2, ?3, ?3, ?4, ?5 WHERE ${counted ? `${HAS} OR ${roomSql("?7", "?8")}` : "TRUE"} ` +
          "ON CONFLICT (token, release) DO UPDATE SET last_seen = MAX(releases.last_seen, excluded.last_seen), " +
          "deployed_at = COALESCE(excluded.deployed_at, releases.deployed_at), environment = COALESCE(excluded.environment, releases.environment) " +
          // a row that was moved less than a minute ago is not written again, unless something else changed
          "WHERE excluded.deployed_at IS NOT NULL OR releases.last_seen <= ?6 OR (excluded.environment IS NOT NULL AND releases.environment IS NOT excluded.environment)",
      )
      .bind(token, release, nowIso, deployed ? nowIso : null, environment, iso(now.getTime() - LAST_SEEN_STEP_MS), ...limit),
  );
  return stmts;
}

/**
 * Send a batch that counts in platform_usage. A database without that table (before migration 0061) refuses the whole
 * batch, so nothing of it was stored: it is sent again without the counters, and no record is lost.
 */
async function sendCounted(db: D1Like, make: (counted: boolean) => D1Stmt[]): Promise<unknown[]> {
  try {
    return await db.batch(make(true));
  } catch (e) {
    if (!/no such table: platform_usage/i.test(String((e as { message?: unknown } | null)?.message ?? e))) throw e;
    return db.batch(make(false));
  }
}

/**
 * Note that a batch named a release: the first time sets first_seen, a later one moves last_seen (at most once a
 * minute) and keeps the environment it names. Called for every batch that names a release; a batch with sessions
 * needs only recordSessions, which does this too. A new release past RELEASES_MAX replaces the one seen longest ago,
 * with its sessions; a new name past NEW_RELEASES_DAY that day is not kept. false, and nothing written, when the name
 * is not one a batch can carry. One batch of 5 statements. Throws when the storage fails.
 */
export async function recordRelease(db: D1Like, token: string, release: string, now: Date, opts: { environment?: string | null } = {}): Promise<boolean> {
  const name = releaseOf(release);
  if (!name) return false;
  await sendCounted(db, (counted) => releaseStmts(db, token, name, now, environmentOf(opts?.environment), false, counted));
  return true;
}

/**
 * Mark a release as deployed now (a deploy command, an API call): deployed_at is set to `now`, and the release is
 * noted as recordRelease does (created when it is new, whatever its records added that day). The name comes from
 * outside a batch, so it is cleaned with model.ts cleanName (64 characters). Returns the name as it is kept; null, and
 * nothing written, when nothing of it is left or it is NONE. One batch of 4 statements. Throws when the storage fails.
 */
export async function markDeploy(db: D1Like, token: string, release: unknown, now: Date, opts: { environment?: unknown } = {}): Promise<string | null> {
  const name = releaseOf(cleanName(release, 64));
  if (!name) return null;
  const environment = environmentOf(cleanName(opts?.environment, 40));
  await db.batch(releaseStmts(db, token, name, now, environment, true, false));
  return name;
}

/** Outcomes from best to worst: a session only moves to a worse one. Crashed and abnormal both end it. */
const RANK: Record<SessionStatus, number> = { ok: 0, errored: 1, abnormal: 2, crashed: 2 };
/** RANK of a status, in SQL. */
const rankSql = (status: string): string => `CASE ${status} WHEN 'ok' THEN 0 WHEN 'errored' THEN 1 ELSE 2 END`;
/** What sessions count under, in SQL: the release ?2 when the app (?1) has it once this batch noted it, else NONE. */
const KEY = `CASE WHEN ${HAS} THEN ?2 ELSE '${NONE}' END`;
/** The sessions with an id of one batch, from their JSON (?3): [id, outcome, day, hour or null]. */
const IDS = "(SELECT value ->> 0 AS sid, value ->> 1 AS status, value ->> 2 AS day, value ->> 3 AS hour FROM json_each(?3)) j";
/** The stored state of a session of IDS. */
const STORED = "session_state s ON s.token = ?1 AND s.sid = j.sid";
/** A session of IDS that moves: counted before under the same release, and its outcome is worse now. */
const WORSE = `s.release = ${KEY} AND ${rankSql("j.status")} > ${rankSql("s.status")}`;

/**
 * The 4 statements for a batch's sessions with an id, each once with its worst outcome (`rows`, as IDS reads them).
 * The first three read the state as it is stored before this batch, the last writes it: how many are new; per day and
 * outcome, one more for a new session, and for one that moves one more at its new outcome and one less at its old one,
 * on the day it was counted on; per hour, the new ones; and the state itself. The stored state is always looked up by
 * its key (CROSS JOIN keeps SQLite from reading every id of the app instead).
 */
function idStmts(db: D1Like, token: string, key: string, rows: string, nowMs: number): D1Stmt[] {
  return [
    db.prepare(`SELECT COUNT(*) AS n, ?2 AS release FROM ${IDS} LEFT JOIN ${STORED} WHERE s.sid IS NULL`).bind(token, key, rows),
    db
      .prepare(
        "INSERT INTO release_sessions (token, release, day, status, count) SELECT ?1, " +
          `${KEY}, day, status, SUM(n) FROM (SELECT COALESCE(s.day, j.day) AS day, j.status AS status, 1 AS n FROM ${IDS} LEFT JOIN ${STORED} WHERE s.sid IS NULL OR (${WORSE}) ` +
          `UNION ALL SELECT s.day, s.status, -1 FROM ${IDS} CROSS JOIN ${STORED} WHERE ${WORSE}) WHERE TRUE GROUP BY day, status HAVING SUM(n) <> 0 ` +
          "ON CONFLICT (token, release, day, status) DO UPDATE SET count = release_sessions.count + excluded.count",
      )
      .bind(token, key, rows),
    db
      .prepare(
        `INSERT INTO release_hours (token, release, hour, count) SELECT ?1, ${KEY}, j.hour, COUNT(*) FROM ${IDS} LEFT JOIN ${STORED} WHERE s.sid IS NULL AND j.hour IS NOT NULL GROUP BY j.hour ` +
          "ON CONFLICT (token, release, hour) DO UPDATE SET count = release_hours.count + excluded.count",
      )
      .bind(token, key, rows),
    db
      .prepare(
        `INSERT INTO session_state (token, sid, release, day, status, at) SELECT ?1, j.sid, ${KEY}, j.day, j.status, ?4 FROM ${IDS} LEFT JOIN ${STORED} WHERE s.sid IS NULL OR (${WORSE}) ` +
          "ON CONFLICT (token, sid) DO UPDATE SET status = excluded.status",
      )
      .bind(token, key, rows, nowMs),
  ];
}

/**
 * Add a batch's sessions: per release, UTC day and outcome, and per release and UTC hour for adoption (only the hours
 * adoption reads). Sessions of a batch that names no release, or a new one past NEW_RELEASES_DAY, count under NONE. A
 * batch that names a release notes it as recordRelease does, in the same transaction, so its sessions always belong to
 * a kept release. Returns how many sessions were added. One batch of at most 12 statements, after 2 reads when
 * sessions have ids; none when the batch has no sessions. Throws when the storage fails.
 */
export async function recordSessions(db: D1Like, token: string, batch: Pick<PBatch, "release" | "environment" | "sessions">, now: Date): Promise<number> {
  const list = (Array.isArray(batch.sessions) ? batch.sessions : []).slice(0, LIMITS.sessions);
  if (!list.length) return 0;
  const release = releaseOf(batch.release);
  const key = release ?? NONE;
  const firstHour = hourKey(now.getTime() - (ADOPTION_HOURS - 1) * HOUR_MS);
  const hourOf = (ts: number): string | null => (hourKey(ts) >= firstHour ? hourKey(ts) : null);
  const days = new Map<string, number>();
  const hours = new Map<string, number>();
  let total = 0;
  let moved = 0;
  const add = (map: Map<string, number>, k: string, n: number): void => void map.set(k, (map.get(k) ?? 0) + n);
  const valid = list.filter((s) => (SESSION_STATUSES as readonly string[]).includes(s.status) && Number.isInteger(s.count) && s.count >= 1 && Number.isFinite(s.ts));

  // sessions with an id: which are kept, and how many new ones today still leaves room for (none when the table is
  // missing: the Updates rule applies)
  const sids = [...new Set(valid.flatMap((s) => (typeof s.sid === "string" ? [s.sid] : [])))];
  const [state, used] = sids.length ? await Promise.all([readState(db, token, sids), usedToday(db, token, now, "session_ids")]) : [null, 0];
  const fresh = state ? sids.filter((sid) => !state.has(sid)).slice(0, Math.max(0, SESSION_IDS_DAY - used)) : [];
  const keeps = new Set([...(state?.keys() ?? []), ...fresh]);
  /** Each of them once: its worst outcome in this batch, on the day and hour of its first record. */
  const byId = new Map<string, { status: SessionStatus; day: string; hour: string | null }>();
  for (const s of valid) {
    if (typeof s.sid === "string" && keeps.has(s.sid)) {
      const seen = byId.get(s.sid);
      if (!seen) byId.set(s.sid, { status: s.status, day: dayKey(s.ts), hour: hourOf(s.ts) });
      else if (RANK[s.status] > RANK[seen.status]) seen.status = s.status;
      continue;
    }
    // no id kept (none sent, no room left today, or no table): the Updates rule
    if (s.update === true) {
      // a healthy later record of a session counted at its start adds nothing
      if (s.status === "ok") continue;
      // sessions counted as ok when they started move to this outcome: no new session, no hour
      add(days, `${dayKey(s.ts)}\t${s.status}`, s.count);
      add(days, `${dayKey(s.ts)}\tok`, -s.count);
      moved += s.count;
      continue;
    }
    add(days, `${dayKey(s.ts)}\t${s.status}`, s.count);
    const hour = hourOf(s.ts);
    if (hour) add(hours, hour, s.count);
    total += s.count;
  }
  // an outcome only gets worse, so one that is no worse than the one read can change nothing
  for (const [sid, s] of byId) if (state?.has(sid) && RANK[s.status] <= RANK[state.get(sid)!]) byId.delete(sid);
  if (!total && !moved && !byId.size) return 0;

  const dayRows = [...days].filter(([, n]) => n !== 0).map(([k, n]) => [...k.split("\t"), n]);
  let newAt = -1;
  const out = await sendCounted(db, (counted) => {
    const stmts: D1Stmt[] = release ? releaseStmts(db, token, release, now, environmentOf(batch.environment), false, counted) : [];
    if (dayRows.length) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO release_sessions (token, release, day, status, count) SELECT ?1, ${KEY}, value ->> 0, value ->> 1, value ->> 2 FROM json_each(?3) WHERE TRUE ` +
              "ON CONFLICT (token, release, day, status) DO UPDATE SET count = release_sessions.count + excluded.count",
          )
          .bind(token, key, JSON.stringify(dayRows)),
      );
    }
    if (hours.size) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO release_hours (token, release, hour, count) SELECT ?1, ${KEY}, value ->> 0, value ->> 1 FROM json_each(?3) WHERE TRUE ` +
              "ON CONFLICT (token, release, hour) DO UPDATE SET count = release_hours.count + excluded.count",
          )
          .bind(token, key, JSON.stringify([...hours])),
      );
    }
    if (byId.size) {
      newAt = stmts.length;
      stmts.push(...idStmts(db, token, key, JSON.stringify([...byId].map(([sid, s]) => [sid, s.status, s.day, s.hour])), now.getTime()));
      if (counted && fresh.length) stmts.push(addUsage(db, token, now, { session_ids: fresh.length }));
    }
    return stmts;
  });
  return total + (newAt < 0 ? 0 : Number(rowsOf<{ n: number }>(out, newAt)[0]?.n) || 0);
}

/** The outcome each of these session ids (at most LIMITS.sessions) is counted at; null when it cannot be read (no table yet). */
async function readState(db: D1Like, token: string, sids: string[]): Promise<Map<string, SessionStatus> | null> {
  try {
    const list = sids.slice(0, LIMITS.sessions);
    const r = await db
      .prepare(`SELECT sid, status FROM session_state WHERE token = ? AND sid IN (${list.map(() => "?").join(", ")})`)
      .bind(token, ...list)
      .all<{ sid: string; status: PSession["status"] }>();
    return new Map((r.results ?? []).map((x) => [x.sid, x.status]));
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------------------------- reads

interface ReleaseRow {
  release: string;
  first_seen: string;
  last_seen: string;
  deployed_at: string | null;
  environment: string | null;
}

const noCounts = (): Record<SessionStatus, number> => ({ ok: 0, errored: 0, crashed: 0, abnormal: 0 });

/**
 * An app's releases, newest first (by first_seen), each with its sessions in the last `days` UTC days (today
 * included; 1 to DAYS_MAX, DAYS_DEFAULT when not a number), its crash-free and errored shares, and its adoption.
 * NONE comes last, and only when records that named no release had sessions in the window or the last 24 hours.
 * At most RELEASES_MAX + 1 entries. One batch of 3 reads.
 */
export async function listReleases(db: D1Like, token: string, opts: { days?: number; now: Date }): Promise<ReleaseView[]> {
  const nowMs = opts.now.getTime();
  const raw = typeof opts.days === "number" && Number.isFinite(opts.days) ? Math.floor(opts.days) : DAYS_DEFAULT;
  const days = Math.max(1, Math.min(DAYS_MAX, raw));
  const fromDay = dayKey(nowMs - (days - 1) * DAY_MS);
  const fromHour = hourKey(nowMs - (ADOPTION_HOURS - 1) * HOUR_MS);
  const out = await db.batch([
    db.prepare("SELECT release, first_seen, last_seen, deployed_at, environment FROM releases WHERE token = ?1 ORDER BY first_seen DESC, release DESC LIMIT ?2").bind(token, RELEASES_MAX),
    db.prepare("SELECT release, status, SUM(count) AS n FROM release_sessions WHERE token = ?1 AND day >= ?2 GROUP BY release, status").bind(token, fromDay),
    db.prepare("SELECT release, SUM(count) AS n FROM release_hours WHERE token = ?1 AND hour >= ?2 GROUP BY release").bind(token, fromHour),
  ]);
  const counts = new Map<string, Record<SessionStatus, number>>();
  for (const r of rowsOf<{ release: string; status: string; n: number }>(out, 1)) {
    const status = SESSION_STATUSES.find((s) => s === r.status);
    if (!status) continue;
    const c = counts.get(r.release) ?? noCounts();
    c[status] += Number(r.n) || 0;
    counts.set(r.release, c);
  }
  for (const c of counts.values()) {
    // A session that errored and then crashed moved from ok twice (two updates), so ok can fall below zero by the
    // sessions counted both errored and crashed: those come off errored, which keeps the total and the crashes exact.
    if (c.ok < 0) {
      c.errored += c.ok;
    }
    // a count is never shown below zero (sessions whose start lies before the window, or went with a release)
    for (const status of SESSION_STATUSES) c[status] = Math.max(0, c[status]);
  }
  const recent = new Map<string, number>();
  let recentTotal = 0;
  for (const r of rowsOf<{ release: string; n: number }>(out, 2)) {
    const n = Number(r.n) || 0;
    recent.set(r.release, n);
    recentTotal += n;
  }
  const view = (release: string, row: ReleaseRow | null): ReleaseView => {
    const c = counts.get(release) ?? noCounts();
    const sessions = c.ok + c.errored + c.crashed + c.abnormal;
    const enough = sessions >= MIN_SESSIONS;
    return {
      release,
      firstSeen: row?.first_seen ?? null,
      lastSeen: row?.last_seen ?? null,
      deployedAt: row?.deployed_at ?? null,
      environment: row?.environment ?? null,
      sessions,
      counts: c,
      crashFree: enough ? pct(sessions - c.crashed, sessions) : null,
      errored: enough ? pct(c.errored, sessions) : null,
      adoption: recentTotal > 0 ? pct(recent.get(release) ?? 0, recentTotal) : null,
    };
  };
  const list = rowsOf<ReleaseRow>(out, 0).map((r) => view(r.release, r));
  if (counts.has(NONE) || recent.has(NONE)) list.push(view(NONE, null));
  return list;
}

/** An app's release names, oldest first by first_seen, for modules that compare releases. At most RELEASES_MAX. One read. */
export async function releaseOrder(db: D1Like, token: string): Promise<string[]> {
  const res = await db.prepare("SELECT release FROM releases WHERE token = ?1 ORDER BY first_seen, release LIMIT ?2").bind(token, RELEASES_MAX).all<{ release: string }>();
  return res.results.map((r) => r.release);
}

// --------------------------------------------------------------------------------------------- retention

/**
 * The daily retention: session counts of days before the last `keepDays` UTC days (1 to 3650; 90 when not a number),
 * hourly counts older than HOURS_KEPT hours, and releases no record named for `keepDays`, with what is left of their
 * counts. One batch of 5 statements. The session ids have a sweep of their own (sweepSessionState).
 */
export async function sweepReleases(db: D1Like, now: Date, keepDays: number): Promise<void> {
  const nowMs = now.getTime();
  const days = Math.max(1, Math.min(3650, Math.floor(typeof keepDays === "number" && Number.isFinite(keepDays) ? keepDays : 90)));
  const cut = iso(nowMs - days * DAY_MS);
  const gone = "SELECT token, release FROM releases WHERE last_seen < ?1";
  await db.batch([
    db.prepare("DELETE FROM release_sessions WHERE day < ?1").bind(dayKey(nowMs - (days - 1) * DAY_MS)),
    db.prepare("DELETE FROM release_hours WHERE hour < ?1").bind(hourKey(nowMs - (HOURS_KEPT - 1) * HOUR_MS)),
    db.prepare(`DELETE FROM release_sessions WHERE (token, release) IN (${gone})`).bind(cut),
    db.prepare(`DELETE FROM release_hours WHERE (token, release) IN (${gone})`).bind(cut),
    db.prepare("DELETE FROM releases WHERE last_seen < ?1").bind(cut),
  ]);
}

/**
 * The retention of session ids: those first counted more than SESSION_STATE_DAYS days before `now` are deleted, at
 * most `max` of them per call (SESSION_SWEEP_MAX by default), the oldest first; `more` says that old ones are left and
 * the sweep should be called again. One batch of 2 statements. A database without the table (before migration 0060)
 * has nothing to delete.
 */
export async function sweepSessionState(db: D1Like, now: Date, max: number = SESSION_SWEEP_MAX): Promise<{ more: boolean }> {
  const cut = now.getTime() - SESSION_STATE_DAYS * DAY_MS;
  const limit = Number.isInteger(max) && max >= 1 ? Math.min(max, 1_000_000) : SESSION_SWEEP_MAX;
  try {
    const out = await db.batch([
      db.prepare("DELETE FROM session_state WHERE rowid IN (SELECT rowid FROM session_state WHERE at < ?1 ORDER BY at LIMIT ?2)").bind(cut, limit),
      db.prepare("SELECT EXISTS (SELECT 1 FROM session_state WHERE at < ?1) AS more").bind(cut),
    ]);
    return { more: Number(rowsOf<{ more: number }>(out, 1)[0]?.more) === 1 };
  } catch {
    return { more: false };
  }
}

/** Delete every release and session count of one app (the app was deleted). One batch of 3 statements, then the session ids. */
export async function forgetReleases(db: D1Like, token: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM release_sessions WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM release_hours WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM releases WHERE token = ?1").bind(token),
  ]);
  await db
    .prepare("DELETE FROM session_state WHERE token = ?1")
    .bind(token)
    .run()
    .catch(() => undefined);
}
