// Worker entry point. Only the default export and the Durable Object class live here: the Workers runtime treats every
// named export of the main module as an entrypoint, so the collector and dashboard code (and their constants) live in
// collector.ts.
import { insightSweep } from "./cluks-insights.js";
import { installRetention } from "./installs.js";
import { authRetention } from "./auth.js";
import { handle, reply, type Env } from "./collector.js";
import { githubSweep, SWEEP_CRON } from "./github/handlers.js";
import { githubRetention } from "./github/store.js";
import { suggestRetention } from "./suggest.js";
import { planRetention, stripeMode } from "./plans.js";
import { founderInbox, type IncomingEmail } from "./founder.js";
import { REPORT_CRON } from "./report.js";
import { reportRetention, reportSweep } from "./report-sweep.js";
import { recordingSweep, watchRetention } from "./watch.js";
import { storySweep } from "./watch-heat.js";
import { shareSweep } from "./share-store.js";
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
  /** Mail to karan@genclass.dev, once its Email Routing rule names this worker: on to his inbox (src/founder.ts). */
  email(message: IncomingEmail, env: Env): Promise<void> {
    return founderInbox(message, env, new Date());
  },
  /**
   * Three cron triggers (wrangler.toml `crons`), told apart by the trigger's own expression (`event.cron`).
   *
   * At 7 minutes past every hour (REPORT_CRON): GenClass reports that are due and P0 alerts (src/report-sweep.ts).
   *
   * Every 20 minutes (SWEEP_CRON): the GitHub App's owed reviews (src/github/handlers.ts githubSweep), which is what
   * finishes a check that an unfinished job left in progress, a share of the recordings past their 30 days
   * (src/watch.ts recordingSweep: the daily run alone could not keep up with what the plans record), and the stories of
   * recordings that ended or went quiet (src/watch-heat.ts storySweep), so the Heatmap and the lists find them made.
   *
   * Daily, and for any other trigger (a collector whose configuration has only the daily one): delete dashboard rows,
   * export copies and their index past each plan's retention (src/plans.ts; R2's lifecycle rules expire events/ after
   * 90 days and export/ after a year), and expired sign-in challenges, device codes and sessions, what the GitHub
   * App no longer needs (handled delivery ids, closed pull requests' rows), installs of apps that are gone and shared
   * clips whose link ended (src/share-store.ts). Then the GitHub App's owed reviews, as
   * above.
   */
  async scheduled(event: { cron?: string } | null | undefined, env: Env, ctx: Ctx): Promise<void> {
    const db = env.DB;
    if (!db) return;
    if (event?.cron === SWEEP_CRON) {
      const bucket = env.BUCKET;
      const reviews = githubSweep(env).catch(() => undefined);
      ctx.waitUntil(reviews);
      // recordings past their 30 days, the oldest first (src/watch.ts recordingSweep)
      const old = bucket ? recordingSweep(db, bucket, new Date()).catch(() => undefined) : undefined;
      if (old) ctx.waitUntil(old);
      // recordings' stories, made ahead of the dashboard so the Heatmap and the lists do not wait for them. After the two
      // above: it computes the most, and past its limit Cloudflare stops the whole run
      if (bucket) ctx.waitUntil(Promise.all([reviews, old]).then(() => storySweep(db, bucket, new Date())).catch(() => undefined));
      // Cluks's suggestions from recordings, made ahead for the accounts that have them (src/cluks-insights.ts)
      ctx.waitUntil(insightSweep(env, (u, i) => fetch(u, i), new Date()).catch(() => 0));
      return;
    }
    if (event?.cron === REPORT_CRON) {
      // GenClass reports and P0 alerts by email (src/report-sweep.ts); nothing without the EMAIL binding
      ctx.waitUntil(reportSweep(env, new Date()).catch(() => undefined));
      return;
    }
    const now = new Date();
    // each sweep on its own: the GitHub App's tables may not exist yet on a database whose migration 0013 is not applied
    ctx.waitUntil(Promise.all([planRetention(db, now, env.BUCKET, stripeMode(env)), authRetention(db, now).catch(() => undefined), githubRetention(db, now).catch(() => undefined), suggestRetention(db, now).catch(() => undefined), reportRetention(db, now).catch(() => undefined), watchRetention(db, env.BUCKET, now).catch(() => undefined), shareSweep(db, env.BUCKET, now).catch(() => undefined), githubSweep(env).catch(() => undefined), installRetention(db)]));
  },
};
