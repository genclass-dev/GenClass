// The platform's scheduled work and its part of deleting an app (PRIVACY.md "Errors, traces, logs and monitoring";
// AGENTS.md rule 15): the minute run that checks jobs and uptime (MONITOR_CRON), the daily retention of every store,
// the hourly run of the sweeps that delete a bounded number of rows per call, and forgetPlatform, which deletes an
// app's rows and source maps with the app, its settings row (the sealed Sentry DSN, upstream.ts) and its alert rows
// (alerts.ts) included.
//
// Invariants:
// - Each store's sweep and forget runs on its own: one whose table is missing (a database without its migration) or
//   that fails does not stop the others.
// - Retention is what PRIVACY.md says, for every plan: issues 90 days after they were last seen, traces 14 days, log
//   lines 7, metrics 30, page speed, request timings, releases and the runs of jobs and uptime checks 90; a source map
//   90 days after it was last used.
// - Bounded work per run: a sweep that says it has more is called again at most SWEEP_ROUNDS times; the rest waits
//   for the next run. The sweeps with a cap per call across every app (traces, log lines, metric points, session ids,
//   page speed, source maps: platformSweeps) run every hour as well as daily (src/index.ts): 25 runs a day can delete
//   12.5 million log lines, 5 million traces and 5 million metric point rows, what about 60 apps write at their own
//   caps all day (logs.ts LOG_QUOTA, traces.ts TRACE_BUDGET). Past that the oldest rows wait for the next run.

import type { BucketLike } from "../collector.js";
import type { D1Like } from "../dashboard.js";
import { forgetAlerts } from "./alert-rows.js";
import { forgetIssues, sweepIssues } from "./issues.js";
import { forgetLogs, sweepLogs } from "./logs.js";
import { forgetMetrics, sweepMetrics } from "./metrics.js";
import { forgetMonitors, noteSweep, sweepMonitorRows, sweepMonitors, type MonitorChange } from "./monitors.js";
import { forgetPerf, sweepPerf } from "./perf.js";
import { forgetReleases, sweepReleases, sweepSessionState } from "./releases.js";
import { forgetSourceMaps, sweepSourceMaps } from "./sourcemaps.js";
import { forgetTraces, sweepTraces } from "./traces.js";
import { forgetPlatformSettings } from "./upstream.js";
import { forgetUsage, sweepUsage } from "./usage.js";

/** The minute trigger (wrangler.toml `crons`): due jobs and uptime checks. */
export const MONITOR_CRON = "* * * * *";

/** Days each store keeps, as PRIVACY.md says. */
export const KEEP_DAYS = { issues: 90, traces: 14, logs: 7, metrics: 30, perf: 90, releases: 90, monitorRuns: 90 } as const;

/** The most times one run (hourly or daily) calls a sweep that has more to delete. */
export const SWEEP_ROUNDS = 10;

/**
 * The most rows one call of a capped sweep deletes: traces (traces.ts SWEEP_MAX), log lines (logs.ts LOG_SWEEP_MAX)
 * and metric point rows (metrics.ts METRIC_SWEEP_MAX), session ids (releases.ts SESSION_SWEEP_MAX), when not given.
 * Tests pass small ones.
 */
export interface SweepMax {
  traces?: number;
  logs?: number;
  metrics?: number;
  sessions?: number;
}

const quiet = <T>(p: Promise<T>): Promise<T | undefined> => p.catch(() => undefined);

async function rounds(sweep: () => Promise<{ more: boolean }>): Promise<void> {
  for (let i = 0; i < SWEEP_ROUNDS; i++) {
    const r = await sweep().catch(() => ({ more: false }));
    if (!r.more) return;
  }
}

/**
 * The minute run: jobs whose check-in is late, runs that never ended, and uptime checks that are due
 * (monitors.ts sweepMonitors), which hands what changed to `onChanges` (the alert engine) itself: the jobs' before the
 * first uptime request. The run is noted (noteSweep), so that after GenClass was away no job is told as missed. Never
 * throws.
 */
export async function platformMinute(db: D1Like, now: Date, onChanges?: (changes: MonitorChange[]) => Promise<void>): Promise<MonitorChange[]> {
  const lastSweep = await noteSweep(db, now);
  return (await quiet(sweepMonitors(db, now, { lastSweep, ...(onChanges ? { onChanges } : {}) }))) ?? [];
}

/**
 * The sweeps that delete at most a fixed number of rows per call across every app: traces, log lines, metric point
 * rows, session ids and, with a bucket, source maps unused for 90 days, each called again while it has more, at most SWEEP_ROUNDS
 * times. Run every hour (src/index.ts, REPORT_CRON) and by the daily retention. Never throws.
 */
export async function platformSweeps(db: D1Like, bucket: BucketLike | undefined, now: Date, max: SweepMax = {}): Promise<void> {
  await Promise.all([
    rounds(() => sweepTraces(db, now, KEEP_DAYS.traces, max.traces)),
    rounds(() => sweepLogs(db, now, KEEP_DAYS.logs, max.logs)),
    rounds(() => sweepMetrics(db, now, KEEP_DAYS.metrics, max.metrics)),
    rounds(() => sweepSessionState(db, now, max.sessions)),
    rounds(() => sweepPerf(db, now, KEEP_DAYS.perf)),
    bucket ? rounds(() => sweepSourceMaps(db, bucket, now)) : Promise.resolve(),
  ]);
}

/** Apps whose left-over rows one daily run deletes. */
const ORPHANS_MAX = 50;

/**
 * Apps the platform still keeps something for that no longer exist: their deletion failed half way, or another isolate
 * went on taking their key from its cache for its last minutes. Uptime checks above all: one would run for ever. Read
 * from the small tables only (one row per check, setting, map, and app and day).
 */
async function forgetOrphans(db: D1Like, bucket: BucketLike | undefined): Promise<void> {
  const r = await db
    .prepare(
      `SELECT t.token FROM (SELECT token FROM monitors UNION SELECT token FROM platform_settings UNION SELECT token FROM sourcemaps UNION SELECT token FROM platform_usage WHERE token LIKE 'gc\\_%' ESCAPE '\\') t
        WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.token = t.token) LIMIT ${ORPHANS_MAX}`,
    )
    .all<{ token: string }>();
  await forgetPlatform(db, bucket, (r.results ?? []).map((x) => x.token));
}

/** The daily retention of every platform store, platformSweeps' included. Never throws. */
export async function platformRetention(db: D1Like, bucket: BucketLike | undefined, now: Date, max: SweepMax = {}): Promise<void> {
  await Promise.all([
    quiet(sweepIssues(db, now, KEEP_DAYS.issues)),
    platformSweeps(db, bucket, now, max),
    quiet(sweepReleases(db, now, KEEP_DAYS.releases)),
    quiet(sweepMonitorRows(db, now, KEEP_DAYS.monitorRuns)),
    // one after the other: the usage rows say which apps wrote something, for apps that no longer exist too
    quiet(forgetOrphans(db, bucket)).then(() => quiet(sweepUsage(db, now))),
  ]);
}

/** Stop asking for the addresses these apps have uptime checks for: nobody is left who could remove one. Never throws. */
export async function stopUptime(db: D1Like, tokens: string[]): Promise<void> {
  for (const token of tokens) {
    await quiet(
      db.batch([
        db.prepare("DELETE FROM monitor_runs WHERE token = ?1 AND slug IN (SELECT slug FROM monitors WHERE token = ?1 AND kind = 'uptime')").bind(token),
        db.prepare("DELETE FROM monitors WHERE token = ?1 AND kind = 'uptime'").bind(token),
      ]),
    );
  }
}

/** Delete everything the platform keeps for these apps (their canonical keys): the app was deleted. Never throws. */
export async function forgetPlatform(db: D1Like, bucket: BucketLike | undefined, tokens: string[]): Promise<void> {
  for (const token of tokens) {
    await Promise.all([
      quiet(forgetIssues(db, token)),
      quiet(forgetTraces(db, token)),
      quiet(forgetLogs(db, token)),
      quiet(forgetMetrics(db, token)),
      quiet(forgetPerf(db, token)),
      quiet(forgetReleases(db, token)),
      quiet(forgetMonitors(db, token)),
      quiet(forgetPlatformSettings(db, token)),
      quiet(forgetUsage(db, token)),
      quiet(forgetAlerts(db, token)),
      bucket ? quiet(forgetSourceMaps(db, bucket, token)) : Promise.resolve(),
    ]);
  }
}
