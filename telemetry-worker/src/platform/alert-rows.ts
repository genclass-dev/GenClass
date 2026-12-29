// The rows of platform_alerts (migration 0059) as they go: past their days, with their app, with their monitor.
// Apart from alerts.ts, which writes them and sends the emails: auth.ts deletes an account's apps through lifecycle.ts,
// and report.ts reads auth.ts, so an import of the email code from here would close a circle in which
// report-email.ts runs before report.ts has its exports (test/platform-lifecycle.test.ts holds this).

import type { D1Like } from "../dashboard.js";

const DAY_MS = 86_400_000;
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The daily retention: an issue rule's rows 2 days after their last alert, a job's or an uptime check's 30 days after
 * its last change, any row after 90 days, and the rows of apps that no longer exist. One db.batch of 4 statements.
 */
export async function alertRetention(db: D1Like, now: Date): Promise<void> {
  const t = now.getTime();
  await db.batch([
    db.prepare("DELETE FROM platform_alerts WHERE rule IN ('issue.new', 'issue.regressed', 'issue.spike') AND sent < ?1").bind(iso(t - 2 * DAY_MS)),
    db.prepare("DELETE FROM platform_alerts WHERE rule IN ('job', 'uptime') AND sent < ?1").bind(iso(t - 30 * DAY_MS)),
    db.prepare("DELETE FROM platform_alerts WHERE sent < ?1").bind(iso(t - 90 * DAY_MS)),
    db.prepare("DELETE FROM platform_alerts WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.token = platform_alerts.token)"),
  ]);
}

/** Delete an app's alert rows (its project key), with the app. One statement. */
export async function forgetAlerts(db: D1Like, token: string): Promise<void> {
  await db.prepare("DELETE FROM platform_alerts WHERE token = ?1").bind(token).run();
}

/** Delete the alert rows of one job or uptime check of an app (its name), with the monitor. One statement. */
export async function forgetMonitorAlerts(db: D1Like, token: string, slug: string): Promise<void> {
  await db.prepare("DELETE FROM platform_alerts WHERE token = ?1 AND rule IN ('job', 'uptime') AND subject = ?2").bind(token, slug).run();
}
