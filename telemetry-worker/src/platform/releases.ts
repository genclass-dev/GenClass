// Release health: the releases an app's records name, when each was first and last seen and deployed, and how its
// sessions ended (docs/platform/PROTOCOL.md 2.6; migrations/0034_monitors_releases.sql). From these come a release's
// crash-free share, its errored share and its adoption (its share of the app's sessions in the last 24 hours).
//
// Invariants:
// - A batch's release and its sessions are what src/platform/model.ts kept. Nothing else is stored, and nothing is
//   scrubbed again. A deploy mark's name comes from outside a batch, so it goes through model.ts cleanName first.
// - Sessions of a batch that names no release count under NONE ("(none)"), which is never a release of its own.
// - Counters are added in SQL (INSERT ... ON CONFLICT DO UPDATE), never read and written back, so two requests at once
//   add up.
// - At most RELEASES_MAX (200) releases per app: a new one replaces the one seen longest ago, with its sessions, in
//   the same transaction. last_seen moves at most once a minute (LAST_SEEN_STEP_MS), so a busy app does not write
//   its release row on every request.
// - Bounded work. recordRelease and markDeploy: 1 batch of 4 statements. recordSessions: 1 batch of at most 9 (the
//   release's 4, at most 3 for the days and 2 for the hours of the 50 session records a request may carry).
//   listReleases: 1 batch of 3 reads. releaseOrder: 1 read. sweepReleases: 1 batch of 5. forgetReleases: 1 batch of 3.
//   Every statement binds at most 96 values.
// - No clock but the `now` passed in.
//
// Updates. A record with `update` (a Sentry SDK's session update: its first error, its crash) moves sessions that
// were counted as ok when they started to its outcome, on the update's day: it adds to that outcome and takes as many
// off ok, and adds nothing to the hours. With no session id, a session that errored and then crashed moves from ok
// twice; listReleases takes that overlap off errored, so a release's total and its crashes stay exact and errored is
// at most the overlap too high. A window that holds the update but not the start counts that session's crash alone.
//
// Shares. crashFree: the percent of sessions that did not end in a crash (an abnormal end, such as the app being
// killed, is not a crash and is counted on its own). errored: the percent that ended with an error that did not crash
// it. Both are null under MIN_SESSIONS (20) sessions, where a share says little. adoption: the percent of all the
// app's sessions in the current UTC hour and the 23 before it, every release and NONE together; null when it had
// none. Percents have two decimals.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { cleanName, LIMITS, type PBatch, SESSION_STATUSES } from "./model.js";

// --------------------------------------------------------------------------------------------- limits and types

/** Releases kept per app. */
export const RELEASES_MAX = 200;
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

/**
 * The release seen longest ago, when `?2` is new to the app and the app is at `?3` releases; else no row. The same
 * answer for each statement of one batch until the last of them deletes it.
 */
const VICTIM =
  "(SELECT release FROM releases WHERE token = ?1 AND NOT EXISTS (SELECT 1 FROM releases WHERE token = ?1 AND release = ?2) " +
  "AND (SELECT COUNT(*) FROM releases WHERE token = ?1) >= ?3 ORDER BY last_seen, release LIMIT 1)";

/** The 4 statements that note a release: make room when it is new and the app is full, then insert or move it. */
function releaseStmts(db: D1Like, token: string, release: string, now: Date, environment: string | null, deployed: boolean): D1Stmt[] {
  const nowIso = now.toISOString();
  return [
    db.prepare(`DELETE FROM release_sessions WHERE token = ?1 AND release = ${VICTIM}`).bind(token, release, RELEASES_MAX),
    db.prepare(`DELETE FROM release_hours WHERE token = ?1 AND release = ${VICTIM}`).bind(token, release, RELEASES_MAX),
    db.prepare(`DELETE FROM releases WHERE token = ?1 AND release = ${VICTIM}`).bind(token, release, RELEASES_MAX),
    db
      .prepare(
        "INSERT INTO releases (token, release, first_seen, last_seen, deployed_at, environment) VALUES (?1, ?2, ?3, ?3, ?4, ?5) " +
          "ON CONFLICT (token, release) DO UPDATE SET last_seen = MAX(releases.last_seen, excluded.last_seen), " +
          "deployed_at = COALESCE(excluded.deployed_at, releases.deployed_at), environment = COALESCE(excluded.environment, releases.environment) " +
          // a row that was moved less than a minute ago is not written again, unless something else changed
          "WHERE excluded.deployed_at IS NOT NULL OR releases.last_seen <= ?6 OR (excluded.environment IS NOT NULL AND releases.environment IS NOT excluded.environment)",
      )
      .bind(token, release, nowIso, deployed ? nowIso : null, environment, iso(now.getTime() - LAST_SEEN_STEP_MS)),
  ];
}

/**
 * Note that a batch named a release: the first time sets first_seen, a later one moves last_seen (at most once a
 * minute) and keeps the environment it names. Called for every batch that names a release; a batch with sessions
 * needs only recordSessions, which does this too. A new release past RELEASES_MAX replaces the one seen longest ago,
 * with its sessions. false, and nothing written, when the name is not one a batch can carry. One batch of 4
 * statements. Throws when the storage fails.
 */
export async function recordRelease(db: D1Like, token: string, release: string, now: Date, opts: { environment?: string | null } = {}): Promise<boolean> {
  const name = releaseOf(release);
  if (!name) return false;
  await db.batch(releaseStmts(db, token, name, now, environmentOf(opts?.environment), false));
  return true;
}

/**
 * Mark a release as deployed now (a deploy command, an API call): deployed_at is set to `now`, and the release is
 * noted as recordRelease does (created when it is new). The name comes from outside a batch, so it is cleaned with
 * model.ts cleanName (64 characters). Returns the name as it is kept; null, and nothing written, when nothing of it
 * is left or it is NONE. One batch of 4 statements. Throws when the storage fails.
 */
export async function markDeploy(db: D1Like, token: string, release: unknown, now: Date, opts: { environment?: unknown } = {}): Promise<string | null> {
  const name = releaseOf(cleanName(release, 64));
  if (!name) return null;
  const environment = environmentOf(cleanName(opts?.environment, 40));
  await db.batch(releaseStmts(db, token, name, now, environment, true));
  return name;
}

/**
 * Add a batch's sessions: per release, UTC day and outcome, and per release and UTC hour for adoption (only the hours
 * adoption reads). Sessions of a batch that names no release count under NONE. A batch that names a release notes
 * it as recordRelease does, in the same transaction, so its sessions always belong to a kept release. Returns how
 * many sessions were added. One batch of at most 9 statements; none when the batch has no sessions. Throws when the
 * storage fails.
 */
export async function recordSessions(db: D1Like, token: string, batch: Pick<PBatch, "release" | "environment" | "sessions">, now: Date): Promise<number> {
  const list = (Array.isArray(batch.sessions) ? batch.sessions : []).slice(0, LIMITS.sessions);
  if (!list.length) return 0;
  const release = releaseOf(batch.release);
  const key = release ?? NONE;
  const firstHour = hourKey(now.getTime() - (ADOPTION_HOURS - 1) * HOUR_MS);
  const days = new Map<string, number>();
  const hours = new Map<string, number>();
  let total = 0;
  let moved = 0;
  for (const s of list) {
    if (!(SESSION_STATUSES as readonly string[]).includes(s.status) || !Number.isInteger(s.count) || s.count < 1 || !Number.isFinite(s.ts)) continue;
    const d = `${dayKey(s.ts)}\t${s.status}`;
    days.set(d, (days.get(d) ?? 0) + s.count);
    if (s.update === true && s.status !== "ok") {
      // sessions counted as ok when they started move to this outcome: no new session, no hour
      const ok = `${dayKey(s.ts)}\tok`;
      days.set(ok, (days.get(ok) ?? 0) - s.count);
      moved += s.count;
      continue;
    }
    const h = hourKey(s.ts);
    if (h >= firstHour) hours.set(h, (hours.get(h) ?? 0) + s.count);
    total += s.count;
  }
  for (const [k, n] of days) if (n === 0) days.delete(k);
  if (!total && !moved) return 0;

  const stmts: D1Stmt[] = release ? releaseStmts(db, token, release, now, environmentOf(batch.environment), false) : [];
  const dayRows = [...days].map(([k, n]): [string, string, number] => {
    const [day, status] = k.split("\t") as [string, string];
    return [day, status, n];
  });
  for (let i = 0; i < dayRows.length; i += 19) {
    const chunk = dayRows.slice(i, i + 19);
    stmts.push(
      db
        .prepare(
          `INSERT INTO release_sessions (token, release, day, status, count) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")} ` +
            "ON CONFLICT (token, release, day, status) DO UPDATE SET count = release_sessions.count + excluded.count",
        )
        .bind(...chunk.flatMap(([day, status, n]) => [token, key, day, status, n])),
    );
  }
  const hourRows = [...hours];
  for (let i = 0; i < hourRows.length; i += 24) {
    const chunk = hourRows.slice(i, i + 24);
    stmts.push(
      db
        .prepare(
          `INSERT INTO release_hours (token, release, hour, count) VALUES ${chunk.map(() => "(?, ?, ?, ?)").join(", ")} ` +
            "ON CONFLICT (token, release, hour) DO UPDATE SET count = release_hours.count + excluded.count",
        )
        .bind(...chunk.flatMap(([hour, n]) => [token, key, hour, n])),
    );
  }
  await db.batch(stmts);
  return total;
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
      c.errored = Math.max(0, c.errored + c.ok);
      c.ok = 0;
    }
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
 * counts. One batch of 5 statements.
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

/** Delete every release and session count of one app (the app was deleted). One batch of 3 statements. */
export async function forgetReleases(db: D1Like, token: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM release_sessions WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM release_hours WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM releases WHERE token = ?1").bind(token),
  ]);
}
