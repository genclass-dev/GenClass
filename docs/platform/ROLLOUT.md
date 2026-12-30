# Putting the platform live

For the person who deploys. Every command is run from `telemetry-worker/`, on a checkout of the merge commit. Nothing
here has been run against Cloudflare: the migrations and the old code beside the new tables were tested on SQLite and on
Cloudflare's local D1 only.

Three things to know first:

- **Go back by deploying the old commit, never with `wrangler rollback`.** A rollback changes the code but keeps the
  new every-minute cron, and the old code answers a cron it does not know with its whole daily clean-up, every minute.
  If it was used by mistake: check out the old commit and run `npx --yes wrangler@4 triggers deploy` at once.
- **The platform's migrations only make new tables and indexes.** The code that is live today ignores them, each file
  can be run again, and none depends on another. So they can stay when the code goes back. (`0052` is `main`'s: it adds
  one column to `accounts`, can stay too, and cannot be run a second time by hand.)
- **D1 holds 10 GB and no more**, and the same database holds accounts and billing. The platform stops itself at 7 GB
  (`src/platform/usage.ts`), so look at the size before starting.

## Before

1. Write down the commit that is live now, and the size of the database:
   `npx --yes wrangler@4 d1 info genclass-dashboard`. Above 3 GB, decide about a database of its own for the platform
   first.
2. `npx --yes wrangler@4 secret list` names `INTEGRATIONS_KEY` (it seals an app's Sentry address). No other secret is
   new. `ERROR_LIMIT` in `wrangler.toml` is a new rate limiter; it needs nothing set up.
3. The Cloudflare account is on Workers Paid: Free allows five crons an account and far fewer database queries a
   request.
4. All checks on the pull request are green.
5. `main`'s yearly prices (2026-12-29) go live with this deploy when they are not live already. They have two steps of
   their own before it: migration `0052_billing_interval.sql`, which step 3 below applies with the others, and the yearly
   price in Stripe (`telemetry-worker/README.md`, "Version 11"). Without that price, Checkout for a year of Solo Dev
   answers 503.

## The steps

| | do | then check | to go back |
|---|---|---|---|
| 1 | `npx --yes wrangler@4 d1 time-travel info genclass-dashboard` | write the bookmark down | nothing changed |
| 2 | `npx --yes wrangler@4 d1 migrations list genclass-dashboard --remote` | `0053` to `0062` are listed, and `0052_billing_interval.sql` too when `main`'s yearly prices are not live yet (see above); stop if there is any other | nothing changed |
| 3 | `npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote` | the first query below gives 29; a dashboard still opens; an app's events still count | leave the tables |
| 4 | `npx --yes wrangler@4 deploy --dry-run` | it builds; note the size | nothing changed |
| 5 | `npx --yes wrangler@4 deploy`, and in the same hour genclass-site's `/privacy` alone, saying what `PRIVACY.md` says since the merge | "After the deploy" below, all of it, within ten minutes; `/privacy` names errors, traces and logs | check out the old commit, `npx --yes wrangler@4 deploy`, and see that three crons are left |
| 6 | set `CLI_PLATFORM_FROM` in `wrangler.toml` to a time after step 5, in UTC and with its Z (`2027-01-05T14:00:00Z`), commit that to `main`, and deploy again from the commit | from the checkout, because the published command has no `issues` yet: in the app's folder, `node <checkout>/packages/cli/bin/genclass.mjs login` and then `... issues` answer; a terminal signed in before is asked to sign in again | empty the setting, commit, deploy |
| 7 | wait a day | "The first day" below | as step 5 |
| 8 | release the packages, in the order below; after the runtime, set `RUNTIME_ON_NPM` in `wrangler.toml` and `SNIPPET_RUNTIME` in `src/pages.ts` to its version, commit, and deploy the collector | `npm view <name> version`; the dashboard's setup names the new version | a published version stays; release a fix |
| 9 | the rest of genclass-site, after the list below | its pages | deploy the site's old commit |

Step 6 comes after step 5 because a terminal may only do what its approval page listed, and the page that lists the
platform goes live with step 5. Until the setting holds a time, no terminal can read the platform. It has to be a commit:
the next deploy from a clean `main` would empty it again, and with a local change in `wrangler.toml` git refuses to check
out the old commit, which is the way back.

### Before step 9, on genclass-site's branch

1. Bring it up to date with its own `main`.
2. Take `pip install genclass` out (`docs/monitoring`, two places): on PyPI that name is somebody else's package.
3. Take the Sentry and OpenTelemetry steps out of its setup pages: setting up uses GenClass's own packages only.
4. Set its `lib/` to the merge, build, and look at the pages that name the packages of step 8.

### The queries

`npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "..."`

- The new tables, 29 of them:
  `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('issues','issue_counts','issue_events','issue_overflow','traces','trace_parts','trace_links','trace_hours','logs','log_quota','metric_points','metric_buckets','metric_series','metric_usage','monitors','monitor_runs','releases','release_sessions','release_hours','sourcemaps','perf_hist','perf_causes','perf_releases','perf_keys','platform_settings','platform_alerts','session_state','platform_usage','platform_marks')`
- What each app wrote:
  `SELECT token, day, writes, bytes, level FROM platform_usage ORDER BY day DESC, bytes DESC LIMIT 20`
- What was announced: `SELECT rule, COUNT(*) FROM platform_alerts GROUP BY rule`
- Left over from apps that are gone, which should be 0:
  `SELECT COUNT(*) FROM monitors WHERE token NOT IN (SELECT token FROM projects)`

### After the deploy

- `https://genclass-telemetry.mehar-144.workers.dev/v1/health` answers.
- `curl -i -X OPTIONS https://genclass.dev/api/v1/ingest` gives 204 (the old code gives 404).
- Sign in, open a dashboard, open the plan page.
- An app whose Sentry SDK already reports still counts its errors, and `SELECT COUNT(*) FROM issues` grows without a
  wave of e-mails: the errors an app had before are copied first and announced to nobody
  (`test/platform-rollout.test.ts`).
- Four crons are listed for the worker.

### The first day

- `platform_alerts` holds a handful of rows, not one per app.
- No app has a `level` above 0 in `platform_usage`; the row `(no account)` is far under the budget.
- The database grew by less than 100 MB. An e-mail to support@genclass.dev comes from 4 GB on.

## Going back after a day or more

- The old code works with the new rows there. Nothing sweeps the platform's tables while it runs, and an app deleted
  then leaves its rows. The first daily run after going forward again deletes those of an app that has a job, an uptime
  check, a setting or a source map, or that sent something in the last three days; the rest go when their time is up
  (errors, releases and page speed after 90 days, the rest sooner).
- **Before going forward again, empty `CLI_PLATFORM_FROM`**, and set a new time after that deploy (step 6 again). The
  old approval page does not list the platform, and a terminal it approved in between would pass with the old time.
- What the new packages send is not kept while the old code is live.
- E-mails, Slack messages and webhook calls that went out, and errors passed on to an app's own Sentry, cannot be taken
  back.
- `d1 time-travel restore` replaces the whole database: the sign-ups and payments since the bookmark are lost with it.
  It is the last resort, not a way to undo a deploy.

## The packages, in this order

Each needs the collector live. Each name comes after the packages it names.

1. `@genclass/runtime`: the branch and `main` both say 1.0.0, so it needs a new version number.
2. `@genclass/node` 0.1.0: its first release, and there is no release workflow for it yet. Before it, or any other
   package for apps without a web page: such an app has to count as connected and its errors have to reach the overview
   ("Not built yet" in `STATUS.md`). Until then it shows "Waiting for the first event" while it reports.
3. The Python package: `genclass` on PyPI belongs to somebody else, so it needs another name first.
4. `genclass` and `@genclass/mcp`: both need new numbers; `npm run sync -w @genclass/mcp` first. The MCP release also
   takes the condition out of `SKILL.md` section 5 and names all the tools in the plugin's README (a test asks for it).

## Going live in parts

It does not have to go live at once. The tables can all be made on the first day (steps 1 to 3); what goes live after
that can be three deploys, each a week apart, the least to store first:

1. **Errors**: issues, source maps, the copy to an app's own Sentry, alerts for them. Apps that report errors today get
   this and nothing new has to be installed.
2. **Jobs, uptime and releases**: small and bounded per app, and the every-minute cron.
3. **Traces, logs, metrics and page speed**: nearly all of the storage and all of the volume. This is the part that is
   worth a database of its own.

The code is not split this way: today one list (`PLATFORM_STORES` in `src/platform/stores.ts`) starts every store for
every request. Leaving a store out of that list, and its views and routes with it, is what each part would be.
