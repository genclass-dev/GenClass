// Worker entry point. Only the default export and the Durable Object class live here: the Workers runtime treats every
// named export of the main module as an entrypoint, so the collector and dashboard code (and their constants) live in
// collector.ts.
import { authRetention } from "./auth.js";
import { handle, reply, type Env } from "./collector.js";
import { githubSweep, SWEEP_CRON } from "./github/handlers.js";
import { githubRetention } from "./github/store.js";
import { suggestRetention } from "./suggest.js";
import { planRetention, stripeMode } from "./plans.js";
import { REPORT_CRON } from "./report.js";
import { reportRetention, reportSweep } from "./report-sweep.js";
import { watchRetention } from "./watch.js";
import { storySweep } from "./watch-heat.js";
import { MONITOR_CRON, platformMinute, platformRetention } from "./platform/lifecycle.js";
import { dailyAlerts, monitorAlerts } from "./platform/alerts.js";
// Live Watch's rooms: a Durable Object class must be a named export of the main module (wrangler.toml WATCH)
export { WatchRoom } from "./watch.js";

interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

export default {
  fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    // Unserved genclass.dev paths go to the site worker through a service binding (a plain fetch() from a route to a
    // custom-domain origin fails with 522).
    const site = env.SITE;
    const passthrough = site ? (r: Request) => site.fetch(r) : undefined;
    return handle(request, env, { waitUntil: (p) => ctx.waitUntil(p), passthrough }).catch(() =>
      reply(500, { ok: false, error: "internal error" }),
    );
  },
  /**
   * Four cron triggers (wrangler.toml `crons`), told apart by the trigger's own expression (`event.cron`).
   *
   * Every minute (MONITOR_CRON): jobs whose check-in is late, runs that never ended and uptime checks that are due
   * (src/platform/monitors.ts), and the alerts for what changed (src/platform/alerts.ts monitorAlerts).
   *
   * At 7 minutes past every hour (REPORT_CRON): GenClass reports that are due and P0 alerts (src/report-sweep.ts).
   *
   * Every 20 minutes (SWEEP_CRON): the GitHub App's owed reviews (src/github/handlers.ts githubSweep), which is what
   * finishes a check that an unfinished job left in progress, and the stories of recordings that ended or went quiet
   * (src/watch-heat.ts storySweep), so the Heatmap and the lists find them made.
   *
   * Daily, and for any other trigger (a collector whose configuration has only the daily one): delete dashboard rows,
   * export copies and their index past each plan's retention (src/plans.ts; R2's lifecycle rules expire events/ after
   * 90 days and export/ after a year), and expired sign-in challenges, device codes and sessions, and what the GitHub
   * App no longer needs (handled delivery ids, closed pull requests' rows), and the platform's records past their
   * retention (src/platform/lifecycle.ts). Then the GitHub App's owed reviews, as above, and the alerts for page speed
   * and request times that got worse with a release, and their quiet periods' retention (src/platform/alerts.ts
   * dailyAlerts).
   */
  async scheduled(event: { cron?: string } | null | undefined, env: Env, ctx: Ctx): Promise<void> {
    const db = env.DB;
    if (!db) return;
    if (event?.cron === SWEEP_CRON) {
      ctx.waitUntil(githubSweep(env).catch(() => undefined));
      // recordings' stories, made ahead of the dashboard so the Heatmap and the lists do not wait for them
      if (env.BUCKET) ctx.waitUntil(storySweep(db, env.BUCKET, new Date()).catch(() => undefined));
      return;
    }
    if (event?.cron === MONITOR_CRON) {
      // jobs whose check-in is late and uptime checks that are due (src/platform/monitors.ts), then their alerts
      const now = new Date();
      ctx.waitUntil(platformMinute(db, now, async (changes) => void (await monitorAlerts(env, changes, now))).catch(() => undefined));
      return;
    }
    if (event?.cron === REPORT_CRON) {
      // GenClass reports and P0 alerts by email (src/report-sweep.ts); nothing without the EMAIL binding
      ctx.waitUntil(reportSweep(env, new Date()).catch(() => undefined));
      return;
    }
    const now = new Date();
    // each sweep on its own: the GitHub App's tables may not exist yet on a database whose migration 0013 is not applied
    ctx.waitUntil(Promise.all([planRetention(db, now, env.BUCKET, stripeMode(env)), authRetention(db, now).catch(() => undefined), githubRetention(db, now).catch(() => undefined), suggestRetention(db, now).catch(() => undefined), reportRetention(db, now).catch(() => undefined), watchRetention(db, env.BUCKET, now).catch(() => undefined), platformRetention(db, env.BUCKET, now), githubSweep(env).catch(() => undefined), dailyAlerts(env, now).catch(() => undefined)]));
  },
};
