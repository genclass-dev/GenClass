# genclass-telemetry (collector, per-app tokens, dashboards and accounts)

Cloudflare Worker that receives the default-on diagnostics batches from `@genclass/runtime` (see
[`packages/runtime/TELEMETRY.md`](../packages/runtime/TELEMETRY.md)) and stores them in R2, that gives every web app
a token and a private dashboard on genclass.dev, and that holds the optional accounts (Google, an email and a
password, or GitHub, with passkeys as extra security) which keep several apps in one place and let `npx @genclass/runtime@beta login` connect an app
([Accounts](#accounts)). There are four plans (`billing/plans.json` version 10, since 2026-12-04, when every plan
moved up one tier): Free, US$0 for one developer and up to 3 apps, with every problem and its fix prompt, the genclass
command, `genclass ask`, visitor analytics, forwarding, export, Live Watch, private repositories for the GitHub App and
90 days of history; Solo Dev (plan id `team`), US$25 a month or US$250 a year for one developer, up to 10 apps and 180 days, with 7
days free at the first Checkout; Startup (id `business`), US$79 a seat a month or US$790 a seat a year, 5 to 200 seats
([Teams](#teams)), any number of apps, a year of history and a custom model trained by GenClass, with no
trial; and Enterprise, Startup on agreed terms (a contract, invoices, self-hosting) ([Paid plans](#paid-plans)). What
was bought before 13 November 2026 keeps covering what it covered (migration 0021).

- **Deployed:** worker `genclass-telemetry`, account `144bd5f5270b51dbe7faf46227a154f0`.
  - `https://genclass-telemetry.mehar-144.workers.dev` (workers.dev). Runtime `0.2.1` and earlier send to this URL +
    `/v1/events`; from `0.2.2` the runtime's `DEFAULT_TELEMETRY_ENDPOINT` is `https://genclass.dev/api/v1/events` (the
    `genclass.dev/api/*` route below, same worker).
  - Zone routes on genclass.dev: `genclass.dev/start*`, `genclass.dev/dashboard*`, `genclass.dev/api/*`, and for
    accounts `genclass.dev/login*`, `/signup*`, `/logout*`, `/account*`, `/auth/*`. They run in front of the site
    (worker `genclass-site`, custom domain, owned by Mehar; this worker never changes it). Paths under these prefixes
    that this worker does not serve are handed to the site unchanged through the `SITE` service binding (a plain
    `fetch()` from a route to a custom-domain origin returns 522).
- **Storage:**
  - R2 bucket `genclass-telemetry`: one gzip JSON Lines object per accepted batch at
    `events/dt=YYYY-MM-DD/rt=<runtime version>/model=<model version|none>/<uuid>.jsonl.gz` (date = server UTC date).
    Each line is `{ sid, runtime, model, sent, receivedAt, country, event }`, plus `token` when the batch carried a
    well-formed one (known or not). Batches without a token are stored exactly as before.
  - D1 database `genclass-dashboard` (`694d7d16-8a47-4810-8e0d-e9c89533460a`): projects and dashboard counters (below).
- **Retention:** 90 days.
  - R2: lifecycle rule `expire-90d` (prefix `events/`, set 2026-10-09):
    `npx --yes wrangler@4 r2 bucket lifecycle add genclass-telemetry expire-90d events/ --expire-days 90`.
    Check it with `npx --yes wrangler@4 r2 bucket lifecycle list genclass-telemetry`.
  - D1: a daily Cron Trigger (`17 3 * * *`, `scheduled` in `src/index.ts`, `retention()` in `src/dashboard.ts`)
    deletes `daily` and `recent` rows older than 90 days, `hourly` rows older than 48 hours and `sessions` rows older
    than 2 days (and the `#` rows of days that are over, see [What one key can add](#what-one-key-can-add)). Projects themselves (token, name, hash of the secret) are kept until deleted. (A second trigger,
    `*/20 * * * *`, deletes recordings past their 30 days, makes the stories of new ones, and runs the GitHub App's owed
    reviews, see [The GitHub App](#the-github-app).)
  - Paid plans keep an app's daily counters, recent rows and export copies for a year instead
    ([Paid plans](#paid-plans)); nothing is ever kept shorter than the 90 days above.

## Architecture

```
browser (@genclass/runtime) --POST /v1/events {token?, ...}--> genclass-telemetry
                                                                 |-- R2: raw batch (always, as before)
                                                                 '-- token known? -> D1 counters (ctx.waitUntil, one db.batch)
genclass.dev/start            --> /start page --POST /api/projects--> D1 projects (token, sha256(secret))
genclass.dev/dashboard/<secret> --> dashboard page --GET /api/projects/<secret>?range=--> D1 counters
```

| file | what |
|---|---|
| `src/index.ts` | entry point: default export only (`fetch`, `scheduled`). The Workers runtime treats every named export of the main module as an entrypoint, so nothing else is exported here. |
| `src/collector.ts` | ingest (`POST /v1/events`), envelope validation (incl. optional `token`), routing for `/api/*`, `/start`, `/start/open-source`, `/dashboard*`; hands account paths to `src/auth.ts` |
| `src/dashboard.ts` | ids and hashing, project creation and lookup, token cache, aggregation of a batch into counters, stats for the dashboard, retention |
| `src/pages.ts` | HTML/CSS/JS for `/start`, `/start/open-source` and `/dashboard/<secret>`, and the shell and dashboard the account pages reuse (`/account/apps/<id>` is the dashboard in its account mode); the dashboard's views, its Connect dialog (Framework, API Keys, MCP, Analytics), the MCP view and the agent link box, Copy prompt and Copy as Markdown; inline, per-response CSP nonce, fonts from Google Fonts only |
| `src/cluks.ts`, `src/cluks-ui.ts`, `scripts/cluks-docs.mjs` | Cluks, the dashboard's helper ([Cluks](#cluks-the-dashboards-helper)): its route, the account's facts, the docs search and the checks on its actions; its button and panel on every signed-in Studio page; the docs cut into sections at build time (`generated/cluks-docs.ts`, not committed) |
| `src/impact.ts`, `src/evidence.ts`, `src/cluks-problems.ts` | which problems come first ([Which problems come first](#which-problems-come-first)): the group of every kind and check, what recordings show of each, Cluks's verdicts |
| `src/self.ts` | GenClass on its own pages: `handle()` passes every response through `selfPage()`, which adds the runtime's script tag (heal mode, visual fixes, Live Watch, GenClass's own app key `SELF_TOKEN`, and visitor analytics only for a visitor who may be counted without asking first, `selfCounts`) first in `<head>` and widens the page's Content-Security-Policy by the runtime's needs, on an allow-list of paths only (`WATCHED`: `/account`, `/account/get-started`, `/account/new`, `/account/apps/<id>`, `/account/github`, `/account/report`, `/dashboard/sample`). Never the sign-in pages, anything to do with paying, a page whose address is a secret (`/dashboard/<secret>`, `/start/<secret>`, move and invite links), `/unsubscribe` or the replay frame. What those pages show once or that works like a password is under `data-genclass-block` in the page's markup (`test/self.test.ts` renders the pages and reads them as the recorder does). Without `SELF_TOKEN` (every self-hosted collector) no page is changed. `SELF_ENDPOINT` names the ingest URL for a collector that is not genclass.dev (a local `wrangler dev` check). Whose visit: on the signed-in pages a second inline script (`selfPair`) posts the recording's id with the session cookie to `POST /api/account/self-watch`, which keeps it with the account (`watch_accounts`, migration 0030; `src/watch.ts` `pairRecording`), so genclass.dev's admin page can show how much each account uses the dashboard; deleted with the recording and with the account. |
| `src/studio.ts` | the Supabase Studio frame the dashboards and the organization pages use: the 48px header (organization and project switchers, Connect, Feedback, search, help, the account menu), the icon rail that widens on hover, product menus, the dialog and tabs, the command menu (Ctrl/Cmd K), Studio's dark tokens and icons; the copy helpers every page shares |
| `src/escape.ts` | `esc` and `embed`, for every page module |
| `src/help.ts` | where a person gets help, in one place: genclass.dev/help (linked next to Docs in the frame's menus and the account header), Discord and support@genclass.dev; `helpLine()`, the one line shown where a person can get stuck (an app waiting for its first visit, billing) and on no other view. Tests: `test/help.test.ts` |
| `src/names.mjs` | the one rule for names that came from an app's pages (a page's route, a kind's key, an element's or an error's words): cleaned and merged when read, cut and quoted for prompts, emails and notifications (THREAT-MODEL.md T5, forged names). Plain `.mjs`, because the `genclass` command bundles it (`packages/cli/src/kinds.mjs`); `shortPage` and `plainText` are also sent to the dashboard's page as their own source. Tests: `test/names.test.ts`, and `test/forged-names.test.ts` for every place such a name is shown |
| `src/auth.ts` | accounts: Google, email and password, GitHub, passkeys (sign-in, the passkey step, fresh confirmations), sessions, CSRF, the device flow, owned apps, their routes and their retention |
| `src/source.ts` | where a new account came from: the tag and the linking site's host (on an address as `?src=` and `?from=`, or the host of the Referer header), validated, kept by every redirect of a signed-out visitor to an entry page, carried through each way an account is made and written once with its row (`accounts.source`, `accounts.source_host`); nothing for a request with `Sec-GPC: 1`. `SOURCE_JS` is the browser side every page for a signed-out visitor runs |
| `src/link-lock.ts` | a private link protected by a password or a passkey: /start asks for one, the dashboard, setup page and their APIs (stats, status, funnels, wins) open only in a browser that unlocked it (a 30-day cookie, its SHA-256 in `link_sessions`), the unlock page, and Protect for an open link (`migrations/0012_link_locks.sql`). The agent endpoint stays open |
| `src/password.ts` | passwords: the PBKDF2 hash string, the rules for a new password, the schedule of the delay after wrong ones |
| `src/founder.ts`, `src/founder-email.ts`, `src/founder-routes.ts`, `scripts/founder-numbers.sql` | the first emails to a new account, from Karan ([Emails from Karan](#emails-from-karan)): who gets which and when, the texts, the page that stops them, mail to karan@, and the query that counts what they did |
| `scripts/password-hash.mjs` | for the owner: a hash string for a manual password reset ([Owner steps: a forgotten password](#owner-steps-a-forgotten-password)) |
| `src/locked.ts` | the locked private-link page, for a plan file whose plan leaves the dashboard out (none today; the tests run it on a fixture) |
| `src/webauthn.ts`, `src/cbor.ts` | WebAuthn verification with WebCrypto and a minimal CBOR decoder (no dependencies) |
| `src/account-pages.ts` | HTML for `/signup`, `/login`, `/login/forgot`, `/login/passkey`, `/login/device`, the locked private-link page and the account message pages (genclass.dev's look), and in the Studio frame `/account` (the organization's Projects and Account settings) and `/account/new` (Create a new project) |
| `src/http.ts` | shared JSON response and capped body reader |
| `../billing/plans.json` | the plans (prices, Stripe lookup keys, limits, entitlements, pricing-page lines); the site's build reads it too |
| `src/plans.ts` | plans from `plans.json`, what an account may use now (paid plan, grant or Free: `accountAccess`), the Free plan's limits, dashboard ranges per plan, the plan-aware retention sweep |
| `src/stripe.ts` | Stripe over `fetch`: Checkout, Billing Portal, cancellation, webhook signature and events, plan from a subscription |
| `src/billing.ts`, `src/billing-pages.ts` | the billing, forwarding, export and export-key routes; `/account/billing` and the app page's Forwarding and Export sections |
| `src/forward.ts`, `src/paid.ts` | forwarding to Sentry, PostHog, Datadog, Slack, Discord and webhooks (encrypted settings, dedupe, hourly cap); what runs after each stored batch |
| `src/share.ts`, `src/share-clip.ts`, `src/share-store.ts`, `src/share-ui.ts` | shared clips ([LIVE-WATCH.md](../docs/runtime/LIVE-WATCH.md) section 15): the routes and `/s/<id>`, what a clip leaves out, its rows and files, the Share panel and the public page |
| `src/export.ts` | the batch index, export copies, JSONL/CSV export pages and their sweep |
| `../scripts/stripe-setup.mjs` | for the owner: Stripe products, prices, webhook endpoint and Billing Portal from `plans.json` |
| `src/github/*` | the GitHub App, genclass-dev[bot] ([The GitHub App](#the-github-app)): `config.ts` (its secrets; off without them), `jwt.ts` and `api.ts` (authentication and the REST client), `http.ts` (the webhooks, the pages, Connect GitHub, linking), `handlers.ts` (the events and the review of a pull request), `evidence.ts`, `zip.ts` (race files from an artifact; the linked app's findings), `settings.ts`, `yaml.ts` (`.github/genclass.yml`), `routes.ts` (changed files to page routes), `review.ts` (every sentence it writes), `commands.ts`, `entitlement.ts`, `store.ts`, `pages.ts` |
| `src/shopify/*` | GenClass for Shopify ([GenClass for Shopify](#genclass-for-shopify)): `session.ts` (session tokens, token exchange and refresh, webhook signatures, sealing with `INTEGRATIONS_KEY`; off without `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET`), `admin.ts` (the Admin GraphQL calls), `store.ts` (the `shopify_shops` rows, the store's settings and the embed's configuration), `routes.ts` (the routes, the runtime mirror, the framed dashboard), `pages.ts` (the admin pages and the account-link page) |
| `test/shopify.test.ts`, `test/shopify-embed.test.ts` | GenClass for Shopify through the real handler against a fake Shopify, and the theme embed's consent script |
| `github-app.manifest.json`, `../scripts/github-app-setup.mjs` | the app's permissions, events and addresses as GitHub registers them, and the owner's one-time registration from that manifest |
| `test/github.test.ts`, `test/github-link.test.ts`, `test/github-review.test.ts`, `test/github-zip.test.ts`, `test/github-yaml.test.ts`, `test/github-setup.test.ts` | the GitHub App: signed deliveries through the real handler against a fake GitHub (`test/github-helpers.ts`), the migrations as below |
| `test/billing.test.ts`, `test/forward.test.ts`, `test/export.test.ts` | paid plans: Stripe mocked (`test/account-helpers.ts`), the rest as below |
| `migrations/*.sql` | D1 schema |
| `test/index.test.ts`, `test/dashboard.test.ts`, `test/auth.test.ts`, `test/locked.test.ts`, `test/plans.test.ts`, `test/pages.test.ts` | unit tests (R2 mocked; D1 = `node:sqlite` running the real migrations, `test/d1.ts`; passkeys from a software authenticator, `test/authenticator.mjs`; Google and GitHub mocked; the dashboard page's script rendered in happy-dom) |

## Endpoints

| route | behaviour |
|---|---|
| `POST /v1/events` (also `/api/v1/events`) | body `{ schema: "genclass-telemetry/1", sid, sent, runtime, model, token?, events: [{ t, ... }] }`; content-type `application/json` or `text/plain` (sendBeacon / no CORS preflight). 202 `{ ok, accepted }`; 400 bad shape/JSON; 413 over 256 KB; 415 other content type; 503 R2 failure. A missing, malformed (`^gc_[A-Za-z0-9]{22}$`) or unknown `token` never changes the response. |
| `OPTIONS /v1/events` | CORS preflight (`access-control-allow-origin: *`) |
| `GET /v1/watch/ok?t=<token>` (also `/api/v1/watch/ok`) | Live Watch (src/watch.ts, docs/runtime/LIVE-WATCH.md): `{ rec, live }`, whether the app's plan records a new visit this month and whether anyone watches it; 404 for an unknown token |
| `POST /v1/watch?t=&r=&s=&z=&d=&n=&c=&g=&dev=&w=&h=&u=&e=` (also `/api/v1/watch`) | one chunk of a recording, `text/plain` (gzip with `z=1`, plain JSON with `z=0`): a JSON array of events, at most 1 MB compressed, 8 MB plain, 5,000 events. Stored in R2 `watch/<token>/<rec>/<seq>.json.gz`; chunk 0 makes the `watch_recordings` row while the plan has recordings left (else 200 `{ rec: false }`, not stored); every 6th and the last update it from the query's summary. 202 `{ ok, rec, live }`; forwarded to the app's `WatchRoom` while someone watches (paid plans) |
| `GET /api/projects/<secret>/watch`, `/watch/<rec>?from=`, `/watch/live` (and `/api/account/projects/<id>/watch...` with the browser session) | the dashboard's Recordings and Live Watch: the plan's numbers and the recordings of 30 days, one recording's chunks 40 at a time, the live WebSocket (402 on a plan without Live Watch) |
| `GET /api/projects/<secret>/watch/<rec>?story=1`, `/watch/heat?days=1\|7\|30&route=&dev=` (and under `/api/account/projects/<id>`) | the Heatmap's reads (src/watch-heat.ts, src/watch-story.ts; LIVE-WATCH.md sections 10 to 12; the dashboard adds `&read=0` for an answer from the visits already read and calls `/watch/heat?part=read` to read the rest in the background; `storySweep` on the 20-minute cron makes stories ahead): one recording as a story, `{ schema: "genclass-story/1", recording, story, text }` (made once, kept in `watch_stories` until the recording changes), and the heatmap, `genclass-heat/1`: per page its visits, clicks and FCP, LCP and first byte at the 75th percentile with the shares of good and poor loads (from `watch_vitals`, written at ingest from the recorder's `T` events), one page's click points and most clicked elements, measured findings, and on a plan with the `prompts` entitlement what to do and a prompt (`locked.prompts` otherwise). `visits.pending` says how many recordings are still to be read: ask again. `problems` lists what visitors ran into (rage clicks, JavaScript errors, GenClass findings: what each was, its page, the visits, the newest visit and when in it), `?part=problems` gives that list alone (Overview and Health read it; only flagged recordings are read), and the Recordings list (`GET .../watch`) carries each flagged recording's `problems` and `problems_pending` (LIVE-WATCH.md section 14) |
| `GET /api/account/projects/<id>/cluks/insights`, `/cluks/problems?range=` | the browser session: Cluks's suggestions from recordings (src/cluks-insights.ts), and the problems the period's recordings show, `{ ok, visits, days, checkedAt, problems, more }`, each with its visits, who left or tried again, up to three moments and the verdict of the last run, `fix` only on a plan with `prompts` ([Which problems come first](#which-problems-come-first)) |
| `GET /dashboard-frame` | the empty document recordings are rebuilt in: no script source, no connect, form or frame source, no referrer |
| `GET /v1/health` | `{ ok: true, schema }` |
| `POST /api/<number>/envelope/` (an older SDK: `/api/<number>/store/`) | what a Sentry SDK sends when its DSN names an app's project key, for apps with no web page ([Errors from apps with no web page](#errors-from-apps-with-no-web-page-sentry-sdks)). The key comes from `X-Sentry-Auth` (`sentry_key=`), `?sentry_key=` or the envelope's own `dsn`; the number is not read. Body as the SDK compressed it (`gzip`, `deflate`, `br`), at most 1 MB as sent and 4 MB decoded. 200 `{ id }` (the event's id); 403 for a key that is no app's; 400 not an envelope; 413 too large; 415 an encoding that cannot be read (`zstd`); 429 with `Retry-After: 60` over a limit; 503 without the database. `OPTIONS` answers a browser's preflight |
| `POST /api/projects` | body `{ name? }` (JSON object or empty; name sanitised, at most 80 chars, default "Untitled app"). 201 `{ token, dashboardUrl, name, created }`, `dashboardUrl` = `https://genclass.dev/dashboard/<32 base62>`. CORS `*`, no credentials. 429 JSON when rate-limited, 400 bad JSON, 413 over 4 KB. |
| `POST /start` | not signed in: `{ name?, password }` or `{ name?, passkey: { id, credential } }` (JSON, or a form with name and password). Makes the app with its private link locked, sets the link's unlock cookie; 201 JSON `{ url, token, command }` or 303 to `/start/<secret>`. 400 with a sentence when the lock is missing or weak. Signed in: the app goes in the account |
| `POST /api/start/passkey` | `{ name? }`: WebAuthn registration options for the passkey of a link /start is about to make (same origin only) |
| `POST /api/link/<secret>/unlock` | `{ password }` or `{ passkey }` (after `POST .../unlock/passkey` for the options): sets the unlock cookie. Wrong passwords are spaced out as an account's (password.ts delayAfter). A form post goes back to the dashboard or setup page |
| `POST /api/link/<secret>/lock` | an open link only, once: `{ password }` or `{ passkey }` (after `POST .../lock/passkey`). 409 when it already has a lock |
| `GET /api/projects/<secret>?range=24h\|7d\|30d` | dashboard stats JSON (every plan includes the dashboard; a plan file that left it out would answer 402 `{ ok:false, error, locked:true }`) (default `7d`): `name, token, created, lastEvent, range, from, generated, totals, breakdowns{metric: [{key,count}]}` (top 25 each; 200 for `detect_issue`, `possible_issue` and `check_issue`), `distinct{metric: n}` (distinct keys before that cut, e.g. pages with a problem), `series` (24 hourly or 7/30 daily buckets: sessions, decisions, detections, acted, possible, checks, ix_views, ix_sessions), `typeSeries` and `checkSeries` (per bucket, detections by diagnosis and measured checks by kind), `recent` (last 50 detections/interventions in the window; possible ones are not listed). `totals` also has `latencyAvgMs`, `modelLoadAvgMs`, `failOpens`, `modelErrors`, `interventions`, `actionLimits`, `detectionsWithPage`, `possibleWithPage` and `checksWithPage`. Apps that turned on interaction analytics (runtime `interactions` events, [docs/runtime/ANALYTICS.md](../docs/runtime/ANALYTICS.md)) also get `ix_views`, `ix_engaged_ms`, `ix_click`, `ix_rage` and `ix_dead` totals and breakdowns (by route, or route TAB element key; `ix_scroll` by route TAB milestone; top 200 each), counted with their own per-batch budget; and per visit `ix_sessions`, `ix_ref`, `ix_utm_source`, `ix_utm_medium`, `ix_utm_campaign`, `ix_device`, `ix_browser`, `ix_os`, `ix_country`, `ix_returning`, plus `visits` (`sessions, pages, bounces, entry[], exit[]` over the visits that started in the period) and `funnels` (`[{ name, steps, counts }]`; docs/runtime/ANALYTICS.md section 3.1), and `wins` (the pages the owner confirmed, guesses to ask about, visits that reached them, the latest 10 of those and the latest of each kind, named sources (`wins` of one is null when some of its visits did not keep where they came from), `before` (the visits of the same length of time before, null when not known), `capped` (true when the period is longer than the 90 days visits are kept); null on a plan without visitor analytics) and `good` (what went well, in words to print as they are), both from `src/wins.ts`; with navigation paths (ANALYTICS.md section 11) also `ix_entry` and `ix_exit` (totals and by route), `ix_nav` and `ix_nav_ms` (from TAB to), `ix_arrive` (by `nav`, and route TAB `nav`), `ix_first` (route TAB element key), `ix_first_n` and `ix_first_ms` (by route) and `ix_path` (the first 5 routes of a page load, joined with ` > `). 404 `{ ok:false, error:"not found" }` for an unknown or malformed secret. Same-origin only (no CORS). |
| `PUT /api/projects/<secret>/funnels` | body `{ funnels: [{ name, steps }] }` (application/json, at most 4 KB): replaces the app's funnels (at most 5, 2 to 6 routes each; a step ending in `*` matches every route under it). 200 `{ ok, funnels }`, 400 with the reason, 403 for the sample. Account mode: `PUT /api/account/projects/<id>/funnels` with the browser session and the site's Origin |
| `PUT /api/projects/<secret>/wins` | body `{ wins: { pages: [{ kind, step, name? }], no: [step] } }` (application/json, at most 4 KB): replaces the pages that mean a win (at most 8; `kind` is `purchase`, `signup`, `form` or `key`; a step ending in `*` matches every route under it; a page whose name ends in a number or a code, such as `/order-confirmation-2`, or that is 100 characters or longer is refused, because visits keep it as `/:id` or cut short; an order's own page, such as `/orders/AbC123xyz`, is kept as `/orders/:id`) and the guesses the owner turned down (`no`). 200 `{ ok, wins }`, 400 with the reason, 403 for the sample or a plan without visitor analytics. Account mode: `PUT /api/account/projects/<id>/wins` with the browser session and the site's Origin |
| `GET /start` | "Get a token" page |
| `POST /api/sales` | genclass.dev's Contact sales form (`src/sales.ts`): `{ name, email, company, size?, need?, plan?, website }` (JSON, or a form, which goes on to /thanks). From genclass.dev only, 20 a minute per client (`AUTH_LIMIT`), 8 KB at most; the `website` honeypot is answered as a success and kept nowhere. The request is kept whole in R2 (`sales/<iso>-<id>.json`), emailed to plans.json `contact` from report@genclass.dev with the asker as reply-to, and `NOTIFY_WEBHOOK` gets a notice with the id and team size only |
| `GET /unsubscribe`, `POST /unsubscribe` | the unsubscribe page for email a person at GenClass writes by hand, linked from their signature (`src/unsubscribe.ts`): a form with one field. A post (the form, or JSON `{ email }`) saves the address, lower case, in `unsubscribes` (migration 0024) and shows "You are unsubscribed"; the answer is the same for an address already there. No sign-in. Nothing is sent to the typed address, and no account or report setting changes (reports have their own signed link, `/api/report/unsubscribe`). An address on the list is not sent "Confirm your email address" when somebody signs up with it, nor at an account's slot; only that account's button sends it one, once in 30 days (`src/report-confirm.ts`); to take one off at its owner's request, delete its row. A new address sends one notice to `UNSUBSCRIBE_NOTIFY` through the `EMAIL` binding, at most 50 a day. `AUTH_LIMIT` per network; 400 for something that is not an address, 503 with a contact when the table is missing |
| `GET /start/open-source` | "Use GenClass without an account": the open-source parts only (the runtime, the agent link, the MCP server and the local page check, all Apache-2.0), with no account and no token to paste: the runtime's anonymous diagnostics stay on and `init` makes the app's free dashboard link (it sends the package name, nothing else, and keeps the link in `.genclass.local`); for teams that cannot sign up for a hosted dashboard. Choices (Guard and Heal, both off by default: observe, which only reports; both ticked: the heal mode, `mode: "heal"`, `data-mode="heal"`, `init --mode heal`; Findings in our own logs: the `console-json` sink; Serve the model ourselves: `fetch-model`; Nothing sent to genclass.dev: `telemetry: false`, `data-telemetry="off"` and `init --no-telemetry`, so no token and no dashboard link either, for teams that may send nothing; Deploy when done) rewrite one copied prompt (`openSourcePrompt`, run from its own source in the page, as `installPrompt` is); the page sends no request. Linked from `/start` and under the sign-in ways on `/login` and `/signup` |
| `POST /api/projects/<secret>/agent` | the MCP server's log of the closed loop, mirrored, when the developer sets `GENCLASS_REPORT` for `@genclass/mcp` (docs/runtime/AGENT.md section 4.5): `{ schema: "genclass-agent/1", events: [{ t: "found" \| "explain" \| "armed" \| "replay" \| "test" \| "explore" \| "cleared", at, id?, kind?, route?, reproduced?, runs?, races?, what? }] }`, at most 50 events and 16 KB a request, rate limited per token (`SESSION_LIMIT`). Every accepted event is one row of `agent_log` (at most 500 per app, the oldest go first; unknown types are dropped); the ones about a finding also update `agent_reports` (kind, normalised route, found, explained, last replay and verdict, how many replays reproduced it, tested, proven: a replay that stops reproducing after one that did). 90 days; the stats carry them as `agent` (`findings`, `counts`, `stages`: found, explained, reproduced, fixed, closed, open, continued; `log`, the last 50) and the dashboard's Closed-loop development view shows them. The sample and unknown secrets 404; other methods 405. Ids, kinds, routes, verdicts, counts and times only, never page text |
| `GET /dashboard/<secret>` | the dashboard (for an app with no account too: it is on Free), in the Supabase Studio frame (`src/studio.ts`), in views the rail switches between: Project overview (the name and status, the summary, four stats, the problems chart, usage cards per hour or day, Get connected, the problems that need attention with a Copy prompt each and Fix them all, and Getting started until the first event), Problems (what stops visitors first, then what slows them, the cosmetic ones folded under one line; each kind with its pages, what recordings show, its fix and a Copy prompt for a coding agent; Fix them all copies one prompt for every kind and the dev page's checks, in which the agent says what to do on the page and waits for the loads itself), Pages and Actions, Activity, Visitors (without interaction data, under the copy-prompt button, the runtime analytics need, `ANALYTICS_RUNTIME` 0.3.0-beta.1, with the install line and the app's older versions from the `runtime` breakdown; the Connect dialog says the same), Health, MCP (the @genclass/mcp setup per coding agent, with GENCLASS_DASHBOARD set to the agent link, a Copy prompt, the tools, the JSON address), Closed loop (Closed-loop development: Fig. 3, every issue's path, found, reproduced, fix proven, closed, or round again, with the period's counts from the agent's reports; Table 15, the agent's log mirrored from `@genclass/mcp`; Fig. 6, the app's problems and what the agent does with each), Integrations (forwarding, account mode) and Project Settings (general, the key, agent access; Export in account mode). Problems, Visitors and Project Settings have Studio's product menu. The header's Connect opens the Connect dialog (also `#connect`); its Framework tab's prompt (`installPrompt`: the runtime, or the script tags of a site with no build step, the state in one atom per response, the agent link, the MCP server) follows the choices above it, Guard (and Heal, both off by default: observe, which only reports; both ticked: the heal mode, `mode: "heal"`, `data-mode="heal"` and `init --mode heal`; guard alone is guard), Badge on the live site, Connect my coding agent to production (makes the agent link, or names a private link) and Deploy when done, by running `installPrompt`'s own source in the page; the hash names the view (`#found`, `#recent-s`, `#mcp`); every data view copies as Markdown; and without the script every section shows. On a private link the page's own address is the agent link. With a plan file that left the dashboard out, the locked page (sign in, add the app to the account, see the plans; `src/locked.ts`). On a plan without the `prompts` entitlement (Free, and so every private link of an app with no account, since 2026-11-30) the stats carry `locked.prompts`: each problem shows what it means and its pages, with an "Unlock the fix" link in place of its Fix line and Copy prompt, Fix them all is hidden, Copy as Markdown has no Fix lines, the Closed loop's per-kind steps give way to one generic reproduce step, and a banner names the plan; the tour's sample keeps the app's lock. 404 page for an unknown secret; `GET /dashboard` redirects to `/start`. `/dashboard/sample` stays open |

Rate limits on batches: `LIMIT`, 1200 per 60 s per client IP (a ceiling for offices and campuses behind one address;
since runtime 0.2.2 a page stops sending after 3 failed requests in a row, so a low per-IP limit would silence every
page behind a shared NAT), and `SESSION_LIMIT`, 30 per 60 s per `sid` (one page sends about 6 a minute). Over either
gives 429 and nothing is stored; a failing limiter lets the batch through. The IP is never stored.

Rate limits on project creation: the Workers Rate Limiting binding `CREATE_LIMITER` (10 per 60 s per client, keyed by
a SHA-256 of `cf-connecting-ip`; the IP is never stored; the binding is per location and eventually consistent, so it
is approximate) plus a global ceiling of 60 new projects per minute checked in D1.

Limits on the sites Cyber Safe reads (`src/cyber-detect.ts`, `src/cyber.ts`; [docs/runtime/SCANNING.md](../docs/runtime/SCANNING.md)):
`CYBER_LIMIT`, 10 reads of one site per 60 s across all users (keyed by a SHA-256 of the host without a leading
`www.`; over it the public check answers 429 with `retry-after: 60` and a project's check skips the site with a
`note`; a missing or failing binding lets the read through); and per check, the vars `CYBER_MAX_REQUESTS` (16, redirect hops included), `CYBER_MAX_SCRIPTS` (6),
`CYBER_CONCURRENCY` (3) and `CYBER_GAP_MS` (200), unset meaning those defaults. A check stops asking when the site
answers 429 or 503, sends `Retry-After`, times out twice in a row or answers much slower than at first, and says so in
`note` (answers are timed to their headers, against the home page's own answer). A project's check with a `note` is
answered but never saved over the project's report: only the stack is saved, the report and `report_at` stay, and a
report older than the stack is not served as fresh. A government site, typed or reached by a redirect, is never asked:
the public check answers 400 "GenClass does not check government websites."; a script on one, or a redirect of a
script to one, is not asked and is counted in `skipped` ("skipped: government site (n)").

Page and stats responses send `cache-control: no-store`, `referrer-policy: no-referrer`, `x-robots-tag: noindex`,
and the pages a strict CSP (`default-src 'none'`, scripts and styles only with the response's nonce,
`connect-src 'self'`, `frame-ancestors 'none'`). All dynamic text is inserted with `textContent`.

Limits: 256 KB body, 500 events per batch, `sid` 8-64 chars `[A-Za-z0-9_-]`, every event an object with a string `t`.
Unknown top-level fields are dropped. Event objects are stored in R2 as sent (the client defines them).

### What one key can add

A project key is public, and the sender chooses the routes, function names, error types, page-load ids and visit ids
in a batch. The rate limits above are per address and per `sid`, so they do not bound what one app adds to D1, which
also holds the accounts. `src/rows.ts` does, per app and UTC day, whatever is sent:

| rows | at most | past it |
|---|---|---|
| different keys of a metric in `daily` | 1,000 by page, function, or kind and page (2,000 `check_issue`); of pairs, of which a site has several a page: 12,000 steps (`ix_nav`, `ix_nav_ms`), 8,000 clicks and paths (`ix_click`, `ix_path`), 6,000 first elements (`ix_first`), 4,000 `ix_scroll` and `ix_arrive`, 3,000 `ix_rage` and `ix_dead`; 500 `ix_ref` and `error_issue`; 300 `host` and `ix_utm_*`; 200 for words the runtime chooses (triggers, diagnoses, versions, `error_type`) | counted under the key `(other)`, so a metric's sum stays right. Totals (key `''`) and closed sets (device, browser, country, latency) have no limit |
| the same in `hourly`, per hour | 500 (1,000 `check_issue`); 2,500 steps and clicks, 2,000 paths, first elements, `ix_scroll` and `ix_arrive`, 1,000 `ix_rage` and `ix_dead`; 200, 100 and 100 | the same |
| `sessions` (page-load state, at most 8 KB each) | 50,000 new ones a day, and 65,536 rows the app's further page loads share | a new page load is counted as before, in the shared row its id falls on; it takes the place of the page load that had it |
| `visits` | 40,000 a day, a row counting once per 256 bytes of page names | a new visit is counted (`ix_unkept`; the dashboard's Visits is right) and has no row: entry and exit pages, bounces, pages per visit and funnels are of the visits that have one, and the page says how many that is |
| `event_batches` (the export) | 1 | nothing: the app's batches are listed from R2 ([Export](#export)) |
| `watch_vitals` (paint timings) | 400 a recording, and 5 for each recording the plan has a month, at most 50,000 (Free 25,000), ten times what a heatmap reads | the page view is missing from the heatmap's timings; the recording is kept |
| `agent_reports`, `agent_log`, `recent`, `errors` | the newest 1,000, 500, 500 and 200 in all | the oldest go |

- **A key that is there always goes on counting.** As many places as the app had keys the day before, up to half of
  the limit (a quarter for steps, clicks, first elements and paths), are kept for those keys, so a flood of made-up
  pages does not take the places of the app's own. An app that had none the day before has the whole limit.
- **A key takes a place per 256 bytes of its text**, so the limits bound the bytes too. No key is taken apart by a
  character a sender can send, and a NUL in one is replaced: SQLite's text functions stop there.
- **Why these numbers.** A large site has a few hundred normalised routes; the dashboard lists at most 200 keys of a
  metric, and a page that belongs in that list is among a day's first ones. A made-up shop of 400 pages with 5,000 page
  views in its busiest hours and 104,000 a day has 9,300 different steps, 4,400 clicks and 1,600 first elements a day,
  and at most 2,240 of one kind in an hour: all of them fit. Its 16,300 different paths do not (most were taken once):
  the first 8,000 of a day are listed by name, the rest is under `(other)`.
- **Who is near a limit:**
  `SELECT token, SUM(count) AS places FROM daily WHERE day = '2026-12-23' AND metric = '#keys' GROUP BY token ORDER BY places DESC LIMIT 20`.
- **Past the limits** counts stay right and lists lose detail: made-up names can push real ones down a list, pages first
  seen later that day count under `(other)`, later visits are not in entry and exit pages, bounces and funnels, and a
  page load may lose what only its next summary says. No key is removed, and one the day already has goes on counting: a
  dashboard is a diagnostic view, not an audit record. The limits are per app, not for the collector as a whole.
- **How it is counted.** How many places a metric's keys take is itself a row of the same table (metric `#keys`, key:
  the metric; `#new`: those of keys the day before did not have), and how many rows of a kind an app added today
  another one (metric `#rows` in `daily`), so no batch counts a day's keys. For the counters and the paint timings the
  check is in the insert, in one transaction: batches at the same moment cannot pass a limit. For the other rows it is
  read just before, so the batches in flight at that moment can pass it by their own rows. On the day (and in the hour)
  this was deployed a metric could take one more limit on top of the keys it already had. The `#` rows are never in an
  answer, and go when the day after theirs is over.
- **Reading.** The stats go through at most 500,000 counter rows at once. For an app with more in its period (an
  ordinary one has, over a year), they read one metric at a time by the primary key, to the same totals, lists and
  counts. Only a metric with more than 20,000 keys in one day, which nothing but a flood before these limits left, is
  read in part: `partial` names it, the page says so, and its totals are still exact. D1 answers with at most 500 keys
  a metric, whatever is stored.

## Tokens and secrets

- **Token** `gc_` + 22 base62 (about 131 bits) from `crypto.getRandomValues` (rejection-sampled, unbiased). Public: it
  ships in the app's code and only attributes data to the app.
- **Dashboard secret** 32 base62 (about 190 bits). Private; shown once at creation. D1 stores only its SHA-256 hex
  (`projects.secret_hash`), and lookups go by that hash. There is no recovery: a lost link means a new token.
- Token lookups during ingest are cached in memory per isolate (5 min for known tokens, 30 s for unknown ones).

## D1 schema (`migrations/`)

| table | columns | notes |
|---|---|---|
| `projects` | `token` PK, `secret_hash` UNIQUE, `name`, `created`, `last_event`; from 0003 `id` (16 hex, UNIQUE), `account_id` (nullable), `first_event` | one row per app; `account_id` is null for an app known only by its secret link |
| `daily` | `token, day (YYYY-MM-DD), metric, key, count` PK(token, day, metric, key) | counters per UTC day; `key` is the breakdown value, `''` for totals, `(other)` for keys past the day's limit; metrics `#keys`, `#new` and `#rows` count the rows themselves ([What one key can add](#what-one-key-can-add)) |
| `hourly` | `token, hour (YYYY-MM-DDTHH), metric, key, count` | same counters per UTC hour, kept 48 h (the 24 h view) |
| `recent` | `id, token, t, route, fn, trigger, diagnosis, action, ran, confidence, mode, executed, acted, kind` | last 500 detections / acted decisions per token; never situation text |
| `sessions` | `sid_hash, token, day, counts` | per page load (SHA-256 of token + sid): JSON state of its exact totals (below), at most 8 KB, kept 2 days after its last batch. `<token>:<n>`: a row page loads past the day's limit share, the `id` in it saying whose it is |
| `errors` (0026) | `token, type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen` PK(token, type, place) | per kind of error an app sent through a Sentry SDK (its type and place): the latest one's message and frames, cut down by `src/sentry.ts`; at most 200 kinds per app, 90 days after a kind was last seen |

Metrics (`daily.metric`/`hourly.metric`; `key` in brackets):

| from event | metrics |
|---|---|
| `session` | `sessions`\*, `host` [hostname], `page_route` [route], `runtime` [version], `model_version` [version], `mode` [effectiveMode], `model_kind` [local/custom/off], `webgpu_available` [yes/no], `visual_setting` [off/local/on] and `visual_fix` (runtime 0.3.0-beta.5: the measured visual checks' coverage) |
| `model` | `model_state` [state], `model_ready`, `backend` [webgpu/wasm], `model_load_ms_sum` / `model_load_ms_n`, `model_from_cache`, `model_load_failed` |
| `decision` | `decisions`\*, `trigger`\*, `route`, `fn`, `diagnosis`\*, `decision_mode`, `executed`, `acted`\*, `acted_action` [ran], `fn_acted`, `latency_ms_sum` / `latency_ms_n`, `latency_bucket` |
| `detect` | `detections`\*, `detect_diagnosis`\*, `detect_trigger`, `detect_route`, `detect_issue` [diagnosis, tab, route], `fn_detect` (route/fn from the decision in the same batch). With `tier: "possible"` (runtime 0.3.0) instead: `possible`\*, `possible_diagnosis`\* (exact from the events; the summary has no per-diagnosis count for the tier), `possible_route`, `possible_issue` [diagnosis, tab, route], `possible_fn` |
| `action` | `action_outcome`\* [applied/failed/undone], `intervention` [action, applied only] |
| `veto`, `breaker`, `model-error` | `vetoes`\*, `breaker_trips`\*, `model_error_events` [code] |
| `error` (from a Sentry SDK, `src/sentry.ts`) | `errors`, `error_type` [type], `error_issue` [type, tab, place]; never part of `detections` |
| `summary` only | `fail_open` [reason:trigger], `model_errors` [code], `action_limits` [kind], `hidden_skipped` and `model_dropped` (`runtime.model.hiddenSkipped`, `.dropped`), `telemetry_dropped`, `records_sampled_out`, `records_capped` (`telemetry.dropped`, `.decisionsSampledOut`, `.decisionsCapped`); the measured visual checks (runtime 0.3.0-beta.5, docs/runtime/VISUAL.md section 10; never detections): `checks`, `check_kind` [kind], `check_issue` [kind, tab, route] (`counts.checks`, `.checksByRoute`), `check_fix` [applied/undone] (`counts.fixes`), `check_loads` (page loads whose checks ran), `check_tier` [full/light], `check_partial`, `check_ms` (`runtime.visual`) |

\* **Exact totals.** These metrics, and the `summary`-only ones, count each page load once, however its batches arrive.
A page load's `summary` carries them cumulatively (`counts.decisions`, `.acted`, `.detections`, `.byTrigger`,
`.byDiagnosis`, `.detectionsByDiagnosis`, `.possibleDetections`, `.actionsOk` / `.actionsFailed` / `.undos`, `.vetoes`, `.breakerTrips`);
until its first summary arrives, and for any field a client's summary lacks, its events count them one by one. The
`sessions` row holds, per metric and key, what the counters already got for that page load (the high-water mark), the
seq of the newest summary applied (and per metric the newest one that carried it), and the event seq ranges already
counted (at most 16; the closest ones are merged). A batch adds the difference between the larger of two lower bounds
(what was counted plus its events not yet counted or covered by a summary; its newest summary plus its events after
that summary) and the high-water mark. A repeated batch, a split flush in any order, an older summary arriving late,
and a client that samples or caps its decision records (its summary still counts every decision and detection) are
therefore counted once. When two batches of one page load are processed at the same time, the exact counters and the
state are written in one transaction guarded by the state's revision (`$.rev`); the batch that loses re-reads the state
and retries that part (event counters are written once). A row in the previous format, or a page load quiet for more
than 2 days (its row swept), or one that lost a shared row, starts a baseline: its next summary is not counted, only what follows it. Routes,
functions, `detect_route` / `detect_issue` and recent rows come from the events that arrived; `totals.detectionsWithPage`
says how many detections came with a page.

**Possible issues** (lower confidence) are the runtime's own tier, not something the worker derives: from 0.3.0 a
page in observe mode (by default; `InitOptions.detect` changes it) reports a decision whose top diagnosis is not
`expected` and whose confidence is under the report gate but at or over the eager profile's report value (from the
model's meta) as a `detect` event with `tier: "possible"`, and counts it in `summary.counts.possibleDetections`, apart
from `counts.detections`. The worker counts those events, and that summary field, in the `possible*` metrics only,
never in `detections` or `detect_diagnosis`. A `detect` event without a tier (every runtime before 0.3.0, and likely
detections from 0.3.0) or with any other value is a detection. Decision records under the report gate without a
`detect` event (guard and heal, `policy.thresholds.report`, `detect: "likely"`, older runtimes) are in no tier, as they
were in no console line. The client never samples or caps detect events or the records of decisions whose top
diagnosis is not `expected` (only a browser-side drop loses one, and the summary still counts it), so the tier is not a
sample. The runtime side of the tier is on `wave2/detect-observe`; until it is merged into the runtime that is
released, no client sends `tier` and the tier stays empty.

**Sampled metrics.** The decision-record metrics without a \* (`route`, `fn`, `decision_mode`, `executed`,
`acted_action`, `fn_acted`, `latency_*`) come from the records that arrived. From 0.3.0 the client sends a
`decisionSample` share (default 1 in 4) of routine records, at most `maxDecisions` (200) per page load, and every other
record, so these lean towards non-routine decisions and their counts are of records, not decisions. The session event
carries no sampling settings (rule 8), so the worker cannot reweight them; the page labels them as records.

Each batch is aggregated in one `db.batch()` (`src/rows.ts` addCounters: one upsert `count = count + excluded.count` for
the event counters and one for the exact ones, in `daily` and in `hourly`, however many there are; at most 300 distinct
event counters and 300 exact ones per batch, keys past that under `(other)`) after one `SELECT` of its page load's state
and the day's row counts (both again, for the exact part only, when another batch of the same page load wrote first). Aggregation runs in `ctx.waitUntil` after the
202 and its failures are swallowed, so D1 can never break ingest. `ctx.waitUntil` also holds ingest itself from its first
line, so a client that goes away mid-request (a browser being shut down) cancels neither the R2 write nor the counting.

## Dev and Vibe Coder

The account, sign-in, GitHub and Cyber Safe pages have genclass.dev's switch (`src/mode.ts`), kept in the browser as
`gc-mode` and shared with the site; `?mode=vibe` and `?mode=dev` set it, so a link can. Dev is the default and is the
page as it always was, dark until the reader picks light. Vibe Coder is always light and says the same with fewer words
(`src/vibe-ui.ts`), and "Show me everything" goes back to Dev. **An app's dashboard has no switch and one look**, whatever
was picked elsewhere (`noMode` in `src/studio.ts`; the owner, 2026-12-23).
In markup, `data-dev` hides in Vibe Coder, `data-vibe` hides in Dev and `data-both` keeps a view in both. The mode only
chooses what is shown: nothing is counted, allowed or sent differently. The Shopify app's pages and `/admin` have no
switch. Get started's glass panes over a painting are `src/glass.ts`, on that page only.

## Privacy invariants

The worker never stores or logs the client IP, user agent, cookies or any other request header. The only server
additions are `receivedAt` (ISO time) and `country` (Cloudflare's two-letter `request.cf.country`; null if absent).
The dashboard store holds counters, hostnames, routes, function names, labels and versions, never situation text,
session ids (only a hash, for 2 days) or the dashboard secret (only its hash). For an app with interaction analytics it
also holds one row per visit for 90 days (`visits`): a hash of its id, its times, its routes in order, where it came
from, its country and whether the browser had been there before. Workers observability/logs are disabled
in `wrangler.toml`. Tests assert that headers, the city and the situation text never reach the stores. One exception,
only for an app that turned on Live Watch: a recording's row keeps Cloudflare's city for the request next to the
country (src/watch.ts, `cityOf`; never the IP, region, postal code or coordinates).

One part of the dashboard store holds text an app wrote: the errors an app with no web page sends through a Sentry
SDK ([below](#errors-from-apps-with-no-web-page-sentry-sdks)). Of each, only the type, the message (200
characters), the place and at most 30 stack frames are kept, in D1 only, with addresses, query strings, secret-named
settings, e-mail addresses and home directories' names taken out on a best effort. The frames' local variables,
source lines and `abs_path`, the user, the request, breadcrumbs, tags, extra data, contexts, the server's name and the
module list are dropped before anything is stored, and `test/sentry.test.ts` asserts that none of them reaches a
table.

Accounts add only what [Accounts](#accounts) lists: an email (as typed, or as Google returned it) and whether Google
verified it, a password's PBKDF2 hash string and its wrong-password counter, hashes of the device cookies of browsers
where a password was right, passkey public keys, the Google `sub` and profile picture address and the GitHub id and login when used, session
records (hashes, times, a label), which apps an account owns, and where a new account came from (`accounts.source`, a
tag from the entry page's `?src=` or `utm_source`, or `cli`, and `accounts.source_host`, the linking site's host from
`?from=` or, when the address has none, from the host of the request's Referer header; `src/source.ts`: written once
when the row is made, never for an account that exists, neither for a request with `Sec-GPC: 1`, shown to no user).
A password is never stored or logged in readable
form; Google and GitHub access tokens are used once during sign-in and never stored; the client IP is only a hashed
rate-limit key.

## Accounts

Optional for the runtime and for collection: `/start`, secret dashboard links and ingest keep working without
one. An account keeps several apps in one place, holds its plan, and lets the CLI (`npx @genclass/runtime@beta login`, in `packages/runtime/bin/lib/login.mjs`
and `account.mjs`, from `@genclass/runtime` 0.3.0) connect an app without copying keys around. Code: `src/auth.ts`
(routes and rules), `src/password.ts` (passwords), `src/webauthn.ts` + `src/cbor.ts` (passkeys),
`src/account-pages.ts` (pages); tests in
`test/auth.test.ts`, which also runs the CLI's own request functions (`account.mjs`) against this router: a change
on either side that breaks the other fails CI.

### Ways to sign in

`/signup` and `/login` are one page (owner, 2026-11-05) with Sign in or Create account picked at the top, switched in
place. In this order: "Continue with GitHub" and "Continue with Google" (each when its secrets are set), one passkey
button (Sign in with a passkey, or Create account with a passkey), then an email and a password (always, so the site
always has a way in). Under it, "Create a dashboard without an account" goes to `/start`. A passkey sign-up makes an
account with no email (`POST /api/auth/passkey/register/options` without a session, then `.../verify`); a passkey can
also be added on `/account` (Security); once the account has one, every password, Google or GitHub sign-in also asks
for it ([The passkey step](#the-passkey-step)).

- **Email and password** ([Passwords](#passwords)), no owner setup. Sign-up: `POST /api/auth/password/signup`; the
  email, trimmed and lowercased, is the username (unique among passwords, never verified: confirming it for reports,
  [Confirming an address](#confirming-an-address), is not a proof of who made the account) and the account's email. Sign-in: `POST /api/auth/password/login`, a session at once or the passkey step.
  `/login` links to `/login/forgot`, which says to write to mehar@genclass.dev from the address the account signs in
  with ([Owner steps: a forgotten password](#owner-steps-a-forgotten-password)).
- **Passkeys (WebAuthn)**, no owner setup. Signed out, `POST /api/auth/passkey/register/options` starts a passkey
  sign-up (a new account id as the user handle; the account and its passkey are stored together at verify, with a
  session that has just used a passkey); signed in, it adds a passkey. The verify step refuses a sign-up challenge
  stored before 2026-10-15, when passkey sign-up was first removed. Sign in with a passkey (the passkey button on
  `/login`, Use a passkey on the device page): a discoverable-credential prompt, no email.
  Verification is done here with WebCrypto: attestation `none` (any `fmt`
  is accepted and its statement is not verified), ES256 (-7) and RS256 (-257, at least 2048 bits), and checks on
  the clientDataJSON type, a single-use challenge stored for 5 minutes, the exact origin, `crossOrigin`, the RP ID
  hash, user presence, user verification (required), the attested credential id, and the sign counter (a counter
  that does not increase is refused; authenticators that always send 0 are fine).
- **Google** (OpenID Connect authorization code flow, PKCE S256, confidential client), the first button on
  `/login` and `/signup`, shown only when the Worker secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` exist.
  `GET /auth/google` stores state, nonce, the PKCE verifier, where to go next and (for Link) the account and session
  that started it in a single-use `challenges` row (kind `oauth:google`, 10 minutes); one cookie
  (`gc_oauth_google`, HttpOnly, Secure, SameSite=Lax, Path=/auth/google, 10 minutes) holds only that row's random
  id, so a cookie planted from elsewhere cannot name an account to link. It redirects to Google with
  `scope=openid email profile` and `prompt=select_account`. The callback refuses a missing or mismatched state (constant-time) and an `error`
  parameter, exchanges the code with the client secret and the verifier, and takes the `id_token` from that direct
  TLS response: OIDC Core 3.1.3.7 lets a confidential client skip the signature check there, and the claims are
  still checked (`iss` is `https://accounts.google.com` or `accounts.google.com`, `aud` is the client id, `exp` is in
  the future, `nonce` matches). `sub` is the identity (`accounts.google_sub` UNIQUE). The cookie is cleared on every
  outcome.
- **GitHub** (OAuth web flow), shown only when `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` exist: `/auth/github`
  (the same server-side state, cookie `gc_oauth_github`, 10 minutes), GitHub, `/auth/github/callback` (state check,
  code exchange, `GET https://api.github.com/user` for `id` and `login`; no scope is requested and no email is
  kept). Starting either flow signed out is rate limited (`AUTH_LIMIT`), since each start stores a row.

### The passkey step

Once an account has a passkey, "Require a passkey at sign-in" is on (it is not a separate switch: it is on exactly
while the account has a passkey, and `/account` says which). A correct password, or a Google or GitHub sign-in, of such
an account grants no session: the password route (its JSON answer `{ ok, next: "/login/passkey" }`) or the callback
stores a single-use `challenges` row (kind `mfa`: the account, where to go next, which way in;
5 minutes, `MFA_MS`), sets `__Host-gc_mfa` (HttpOnly, Secure, SameSite=Lax, Path=/, 5 minutes; `gc_mfa` on plain-HTTP
localhost) holding only that row's id, and redirects to `/login/passkey`. That page asks for one of the account's
passkeys: `POST /api/auth/passkey/mfa/options` (our Origin; WebAuthn request options with `allowCredentials` = that
account's passkeys, a single-use challenge bound to the step) and `POST /api/auth/passkey/mfa/verify` (our Origin;
the assertion must be of that account's passkey, with the checks of a passkey sign-in). Only then is the step's row
consumed and the web session created, marked as proven with a passkey (`auth_sessions.passkey_at`), and the browser
goes on to the `next` the sign-in started with. The pending step is never a session: `/api/me`, `/account` and the
device approval treat it as signed out. The CLI's device flow rides on the web session (`/login/device` approves only
with a session), so `npx @genclass/runtime@beta login` gets the same step. The email-collision choice
(`POST /api/auth/pending`) also goes through the step when the identity's account appeared meanwhile and has a
passkey.

Adding a passkey to an account that already has one, and removing a passkey, need a passkey assertion in this browser
session within the last 5 minutes (`FRESH_MS`): a passkey sign-in, the passkey step, or `POST
/api/auth/passkey/confirm/options` + `/confirm/verify` (browser session and our Origin), which the account page runs
when the server answers `{ confirm: true }`. So a stolen session cookie can neither add its own passkey nor remove
the owner's. Removing the last passkey turns the step off (an account with a password, Google or GitHub; a passkey-only
account keeps at least one). Several passkeys are allowed. Lost every passkey: email mehar@genclass.dev (the page says
so); the owner can delete the account's `credentials` rows after checking who is asking.

**Linking rule.** A Google or GitHub identity is attached to an existing account only when that account is signed in
and chooses Link Google or Link GitHub on `/account` (`/auth/<provider>?link=1`; the callback checks that the same
account and the same session that started the Link are signed in). Never because emails match: emails typed at sign-up are unverified, so matching would let
someone register a victim's address first and later receive the victim's Google sign-in. A first Google sign-in whose
email another account already uses lands on a page that says so and offers two choices: sign in to that account with
its passkey and link Google there, or create a separate account (`POST /api/auth/pending`, the identity waits for 10
minutes in a single-use row named by the `gc_pending` cookie).

### Passwords

- **Storage** (`passwords`, one row per account): the username (`email`, UNIQUE) and a versioned string
  `$pbkdf2-sha256$v=1$i=600000,l=100000$<salt>$<hash>`: PBKDF2-HMAC-SHA256 through WebCrypto, 600,000 iterations, a
  16-byte random salt per password, a 32-byte output, both base64url without padding, the password NFC-normalised.
  Cloudflare Workers refuse a WebCrypto PBKDF2 call over 100,000 iterations (workerd's
  `DEFAULT_MAX_PBKDF2_ITERATIONS`), so the 600,000 are six chained calls: link 1 is PBKDF2(password, salt, 100,000),
  each next link is PBKDF2(previous output, salt, 100,000). A guess costs the full 600,000 iterations in sequence, as
  one call of 600,000 would; with `i` = `l` the string is plain PBKDF2. Checking reads `v`, `i`, `l` and the salt from
  the string and compares the 32 bytes in constant time, so stored strings keep working when the defaults rise; a
  correct password stored with less work than today's is re-hashed at that sign-in. One hash costs about 80 ms of CPU
  (Node on an M-series Mac; Workers' BoringSSL is similar), well inside Workers Paid's CPU limit.
- **Rules** (NIST SP 800-63B): 10 to 256 characters, counted as code points after NFC; no composition rules; refused
  when it is on a small embedded list of common passwords (case-insensitive), one character repeated, or the email.
- **Same answer:** an email without a password and a wrong password give the same 400 ("that email and password do
  not match an account; ...") after the same work (a check against `DUMMY_HASH`). Sign-up must refuse an email that
  already has a password (409, "an account already signs in with this email"), which says that much and nothing about
  how that account signs in; the delay below shows the same for an email it slows down.
- **The delay, never a lockout** (`src/password.ts` delayAfter). Each check of a password for an account is counted
  before it is made, in one conditional UPDATE (so parallel guesses cannot all slip in): none for the first 4 wrong
  passwords in a row, then 30 s after the 5th, doubling (1, 2, 4, 8 minutes) to 15 minutes; while it runs no password
  for that account is checked, the right one included (429 with `retry-after` and the wait in words). The count
  starts again after a day without a wrong password, and a correct password clears it. A guesser gets about 4 tries an
  hour after the first few. To keep a stranger from holding the owner out, a browser where that account's password
  was right before skips the account's delay: the device cookie `__Host-gc_device` (`gc_device` on plain-HTTP
  localhost; 32 random bytes, HttpOnly, Secure, SameSite=Lax, Path=/, 400 days), stored only as a SHA-256 hash in
  `password_devices` with the account, rotated at every correct password. Such a browser has its own budget of 5
  wrong passwords in a row; after that it is treated like any other until a correct password. A password change
  forgets every browser of the account; the daily sweep drops rows unused for 400 days. `AUTH_LIMIT` (per IP and
  route) applies on top.
- **Change or add** (`POST /api/auth/password`, browser session and our Origin; Security on `/account`). Change:
  `{ current, password }` (a wrong current password counts toward the delay), or `{ password }` after a passkey in this
  session within 5 minutes (else 403 `{ confirm: true }`, which the page answers with a passkey prompt). It ends every
  other session, browsers and terminals, and every trusted browser, then trusts this one. Add, for an account that
  signs in with Google, GitHub or a passkey: `{ email?, password }`, the email defaulting to the account's (a GitHub
  account has none: the typed one becomes its email too); 409 when another account signs in with that email; an
  account with a passkey needs a passkey in the last 5 minutes first (like adding a second passkey).
- **Forgotten password.** No email sender exists, so `/login/forgot` says to write from the account's address and the
  owner resets it by hand ([Owner steps: a forgotten password](#owner-steps-a-forgotten-password)). The hook for an
  emailed reset is `resetSender()` in `src/auth.ts` (null today) and `storeNewPassword()`, which a reset page would
  call; the comment there lists the route and the challenge row it needs.

### Sessions and request rules

- Web sessions: cookie `__Host-gc_session` (no Domain, so no other genclass.dev host can set or overwrite it), 32
  random bytes as base64url, HttpOnly, Secure, SameSite=Lax, Path=/, 30 days; for a plain-HTTP localhost origin in
  development it is `gc_session` without Secure. CLI sessions: bearer tokens `gcs_` + 32 random bytes, 90 days.
  Both are stored as SHA-256 hashes in `auth_sessions`, listed on `/account` and revocable there (one at a time, or
  "Sign out everywhere else"); a cookie is never accepted as a bearer token or the reverse. `POST /logout` revokes
  the web session, and removing a passkey revokes every other session of the account. `auth_sessions.passkey_at` is
  when the session last proved a passkey (sign-in, the passkey step, a confirmation).
- What a CLI session (bearer) may do is what the CLI needs and the approval page says: `GET /api/me`,
  `GET /api/account/projects`, `POST /api/account/projects`, `POST /api/account/projects/claim` and
  `DELETE /api/account/sessions/current`. Stats, other sessions, passkeys, private links and deleting the
  account answer 403 to a bearer token.
- CSRF: every state-changing request authenticated by the cookie must send `Origin` equal to `AUTH_ORIGIN` (403
  otherwise); the passkey endpoints require it even without a session. The JSON endpoints the pages call require
  `Content-Type: application/json` (415 otherwise). Bearer requests carry no ambient credentials and need no Origin.
  No account endpoint sends CORS headers.
- Rate limits: binding `AUTH_LIMIT` (namespace `7302`, 20 per 60 s), keyed by a SHA-256 of the route and the client
  IP, on sign-up, sign-in options, password sign-in and the current password of a change, starting Google or GitHub sign-in, device code creation, code lookups on
  `/login/device`, device approval and device token polling. A limited poll answers `slow_down` (interval 10)
  before any database read, for unknown device codes too. Account app creation also uses `CREATE_LIMITER` (per
  account) and a global ceiling of 60 apps created in accounts a minute, separate from the 60 a minute for anonymous
  `/api/projects`, so neither can use up the other.
- `/login/device` looks a code up only for a signed-in visitor: signed out, every well-formed code gets the same
  sign-in page, so the page cannot be used to find live codes. `client_name` is kept and shown only when it is
  `genclass-runtime <version>`; anything else shows as "Unknown client".

### Routes

| route | auth | behaviour |
|---|---|---|
| `GET /signup`, `GET /login` | - | the pages (`?next=` only to `/account...` or `/login/device...`); a signed-in visitor is redirected. GitHub, Google (each when its secrets are set), the email and password form, then a small Use a passkey. `?src=<tag>` (or `utm_source`) and `?from=<host>` (without it, the host of the Referer header when that is another site) are validated (`src/source.ts`) and carried by the buttons, the tabs and the form to the account a sign-up makes |
| `GET /login/forgot` | - | what to do about a forgotten password (no email reset yet); `?src=` and `?from=` go back to the sign-in page with Back to sign in |
| `POST /api/auth/password/signup` | Origin | `{ email, password, next?, src?, from? }` → `{ ok, account, next }` + session and device cookies; 400 with the rule a password breaks, 409 for an email that already signs in |
| `POST /api/auth/password/login` | Origin | `{ email, password, next? }` → `{ ok, next }` + session (or `next: "/login/passkey"` and the step's cookie for an account with a passkey) + device cookie; 400 for a wrong password or an unknown email (one answer), 429 while the account's delay runs |
| `POST /api/auth/password` | cookie + Origin | change (`{ current, password }`, or `{ password }` after a fresh passkey) or add (`{ email?, password }`) the account's password → `{ ok, changed \| added }`; 403 `{ confirm: true }` when a passkey must answer first; 403 for a bearer token |
| `GET /login/passkey` | `__Host-gc_mfa` | the passkey step after a password, Google or GitHub for an account with a passkey; 400 page when the step expired or is missing |
| `POST /logout` | cookie + Origin | revokes the session, clears the cookie, 303 to `/login?signed_out=1` |
| `GET /account` | cookie | the organization's Projects page in the Studio frame (302 to `/login?next=/account` without one): a search box, New project, a card per project (its key, its status, Copy key, Turn off its private link), Import a dashboard from a private link (and "Your plan has no dashboard" with See plans, for a plan file that left it out); `#settings`: Account settings, with Security (sign-in methods, "Require a passkey at sign-in", Add a passkey), sessions and Delete account. `?claim=1` returns to a locked private link this tab kept |
| `GET /account/new` | cookie | Create a new project (Studio's form: the organization, the project's name, what it comes with); it posts to `POST /api/account/projects` and opens the new project with its Connect dialog (302 to `/login?next=/account/new` without a session). `?name=` fills in the name, through sign-in (the page check's Fix it with GenClass names the checked site) |
| `GET /account/apps/<id>` | cookie | an owned app's dashboard (the project switcher lists the account's projects; the Connect dialog has the terminal's login); for a plan without the dashboard (none today), the locked page (the key, the Connect section, See plans, no stats); 404 for an app of another account |
| `GET /login/device?code=ABCD-EFGH` | cookie optional | signed in: the code and the request, Approve and Deny; signed out: the code and the ways to sign in, whether or not the code is live |
| `GET /auth/google`, `GET /auth/google/callback` | - | Google sign-in (404 page when not configured); `?link=1` needs a session |
| `GET /auth/github`, `GET /auth/github/callback` | - | GitHub sign-in, same rules |
| `POST /api/auth/passkey/register/options` | Origin (+ cookie to add) | `{}` (a sign-up may send `{ next?, src?, from? }`): signed in, the account adds a passkey (403 `{ confirm: true }` when the account has one and this session has not proved a passkey in 5 minutes); signed out, a passkey sign-up (rate-limited like the password sign-up) → `{ id, publicKey }` (WebAuthn creation options, binary fields base64url). Its verify answers a sign-up with the session cookie and `next: "/account?welcome=1"` |
| `POST /api/auth/passkey/register/verify` | cookie + Origin | `{ id, credential: { id, rawId, type, response: { clientDataJSON, attestationObject, transports } } }` → `{ ok, account }` (the passkey is added; no new session) |
| `POST /api/auth/passkey/login/options` | Origin | `{}` → `{ id, publicKey }` (empty `allowCredentials`) |
| `POST /api/auth/passkey/login/verify` | Origin | `{ id, credential: { ..., response: { clientDataJSON, authenticatorData, signature, userHandle } } }` → `{ ok, account }` + session |
| `POST /api/auth/passkey/mfa/options`, `/mfa/verify` | Origin + `__Host-gc_mfa` | the passkey step: options for that account's passkeys; verify → `{ ok, next, account }` + session, the step used up |
| `POST /api/auth/passkey/confirm/options`, `/confirm/verify` | cookie + Origin | prove a passkey again in this session (adding or removing a passkey); verify → `{ ok }` and `passkey_at` = now |
| `POST /api/auth/pending` | Origin + `gc_pending` | create the separate account a Google sign-in asked about (or, if that identity has an account by now, sign in to it: `{ next: "/login/passkey" }` when it has a passkey) |
| `POST /api/device/code` | - | `{ client_name? }` (the CLI sends `genclass-runtime <version>`, the only form shown on the approval page and kept as the session's label) → 200 `{ device_code, user_code: "ABCD-EFGH", verification_uri: "https://genclass.dev/login/device", verification_uri_complete: ".../login/device?code=ABCD-EFGH", expires_in: 600, interval: 5 }` |
| `POST /api/device/token` | - | `{ device_code }` (JSON or a form) → 200 `{ access_token: "gcs_...", token_type: "Bearer", expires_in: 7776000, account: { id, email, github_login } }` or 400 `{ error: authorization_pending \| slow_down (with the new interval) \| expired_token \| access_denied \| invalid_request, error_description }` |
| `POST /api/device/approve` | cookie + Origin | `{ user_code, approve: true \| false }` → `{ ok, status }`; 404 for an unknown, expired or used code |
| `GET /api/me` | bearer or cookie | `{ account: { id, email, github_login }, projects: [project] }` |
| `GET /api/account/projects` | bearer or cookie | `{ projects: [project] }` (the Connect dialog polls this every 5 s) |
| `POST /api/account/projects` | bearer, or cookie + Origin | `{ name }` → 201 `{ project }`; at most 200 apps per account |
| `POST /api/account/projects/claim` | bearer, or cookie + Origin | `{ dashboard_url }` or `{ secret }` → 200 `{ project }`: the secret-link app joins the account and its link keeps working; 409 when another account owns it or the account holds 200 apps, 404 for an unknown link |
| `GET /api/account/projects/<id>/stats?range=` | cookie | the dashboard stats (same shape as `/api/projects/<secret>`), owned apps only; 402 `{ locked: true, upgrade_url }` for a plan without the dashboard (none today); 403 for a bearer token |
| `POST /api/account/projects/<id>/link` | cookie + Origin | a new private dashboard link for an owned app, the MCP view's agent link (what @genclass/mcp reads as `GENCLASS_DASHBOARD`): 201 `{ dashboardUrl }`, shown once (only its hash is stored, so any earlier link stops working); 403 for a bearer token, 404 for an app of another account |
| `DELETE /api/account/projects/<id>/link` | cookie + Origin | turn off the app's private dashboard link (its hash is replaced by one nobody holds); 204 |
| `PATCH /api/account/projects/<id>` | cookie + Origin | `{ name }`: rename an owned app (what Cluks proposes, below); only the name changes; 200 `{ project }`, 400 without a name, 404 for an app of another account (a team's member included), 403 for a bearer token |
| `DELETE /api/account/projects/<id>` | cookie + Origin | `{ confirm: "delete" }`: delete an owned app (Project Settings, Delete project) with its stats, visits, firsts and round numbers, the agent's reports and log, its integrations and export copies; its key stops counting at once and its links stop working; 204, 400 without the confirm, 404 for an app of another account, 403 for a bearer token |
| `DELETE /api/account/sessions/current` | bearer (CLI logout) or cookie + Origin | 204 |
| `DELETE /api/account/sessions/<id>` | cookie + Origin | revoke one of this account's sessions; 204, 404 otherwise (403 for a bearer token) |
| `DELETE /api/account/sessions/others` | cookie + Origin | revoke every session of the account except this one; 204 |
| `DELETE /api/account/credentials/<id>` | cookie + Origin | remove a passkey and end every other session; 409 when it is the last way to sign in; 403 `{ confirm: true }` unless this session proved a passkey in the last 5 minutes |
| `DELETE /api/account` | cookie + Origin | `{ confirm: "delete" }`: delete the account, its passkeys, sessions and pending codes; apps created in it are deleted with their stats, apps with a private link leave the account and keep working; 204 |

A `project` is `{ id, name, token, dashboard_url, created, last_event, first_event }`; `id` is 16 hex, `dashboard_url`
is `https://genclass.dev/account/apps/<id>`. User codes use 20 consonants (no vowels, no look-alikes) and accept any
case or separator; device codes last 10 minutes and are used once; polling faster than the interval (1 s of slack)
answers `slow_down` and adds 5 s to the interval.

### Migration 0003 (`migrations/0003_accounts.sql`)

Additive and safe on the production database: new tables `accounts`, `credentials`, `auth_sessions` (named so
because `sessions` already holds the summary counters), `challenges` and `device_codes`, three nullable columns on
`projects` (`account_id`, `id`, `first_event`) and `private_link` (INTEGER, default 1: every existing project has
a private link; an app created in an account gets 0, and turning a link off sets 0). It gives every existing
project an `id` (`lower(hex(randomblob(8)))`) and a UNIQUE index on it, and a `first_event` for projects that
already had traffic (their earliest detection still in `recent`, else their `last_event`: it can be later than the
real first batch, never the first batch after the deploy); no existing value changes. Rows the old code inserts
between the migration and the deploy get an id when they are claimed. `test/auth.test.ts` runs it on a database
populated the old way. Apply it before deploying the code that reads it:

```sh
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote
npx --yes wrangler@4 deploy
```

The daily cron also deletes expired challenges and device codes and expired or revoked sessions.

### Settings

| name | kind | default | what |
|---|---|---|---|
| `AUTH_ORIGIN` | var | `https://genclass.dev` | expected `Origin`, WebAuthn origin, OAuth redirect URIs, cookie `Secure` |
| `AUTH_RP_ID` | var | `genclass.dev` | WebAuthn RP ID |
| `RUNTIME_ON_NPM` | var (wrangler.toml) | `0.3.0-beta.5` | the newest `@genclass/runtime` on npm, on any dist-tag; below `0.3.0-beta.0` the Connect dialog, `/start` and private dashboards say first that keys and `login` are not published yet. Set it with `src/pages.ts` `SNIPPET_RUNTIME` to every release once release.yml has published it and jsDelivr serves it, then deploy; at `0.3.0` also set `RUNTIME_PKG` (the snippets pin the script tag to `SNIPPET_RUNTIME` and name the `@beta` dist-tag in their commands while it is a prerelease) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secret | unset | Google sign-in, the first way in; both needed. An email and a password are offered either way |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | secret | unset | GitHub sign-in; both needed |

Production needs no other vars (the defaults are production). For local development see `.dev.vars.example`.

### Owner steps: Google sign-in

Until these secrets exist, `/signup` and `/login` offer the email and password form (and GitHub, once its secrets
exist); once they do, "Continue with Google" leads. Accounts made with the old passkey sign-up keep signing in with it.

In the Google Cloud console, project of your choice, open **Google Auth Platform**:

1. **Branding**: app name `GenClass`, a user support email, app home page `https://genclass.dev`, privacy policy
   `https://genclass.dev/privacy`, terms of service `https://genclass.dev/terms`, authorized domain `genclass.dev`,
   and a developer contact email.
2. **Audience**: user type External, then publish the app (In production). `openid`, `email` and `profile` are
   non-sensitive scopes, so there is no sensitive-scope review; Google may still ask to verify the brand (app name,
   domain) before the consent screen shows them. Until it is published, only listed test users can sign in.
3. **Data Access**: scopes `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile` only.
4. **Clients**: create a client of type Web application, authorized JavaScript origin `https://genclass.dev`,
   authorized redirect URI `https://genclass.dev/auth/google/callback`.
5. In `telemetry-worker`: `npx wrangler secret put GOOGLE_CLIENT_ID` and `npx wrangler secret put GOOGLE_CLIENT_SECRET`
   (paste the values when asked). `secret put` redeploys the current version with the secret, so once this
   accounts code is deployed the Google button appears on the next request.

### Owner steps: GitHub sign-in

1. In the `genclass-dev` organization: Settings, Developer settings, OAuth Apps, New OAuth App. Application name
   `GenClass`, homepage URL `https://genclass.dev`, authorization callback URL
   `https://genclass.dev/auth/github/callback`. Device flow can stay off (the CLI signs in through genclass.dev).
2. Generate a client secret, then in `telemetry-worker`: `npx wrangler secret put GITHUB_CLIENT_ID` and
   `npx wrangler secret put GITHUB_CLIENT_SECRET`.

### Migration 0006 (`migrations/0006_trials_passkey_step.sql`)

Additive: `accounts.trial_started_at`, `accounts.trial_ends_at` (the trial GenClass had until 2026-10-19; unused
since), `accounts.comp_until` (GenClass's own grant, today of Enterprise; NULL, set only by hand) and `auth_sessions.passkey_at` (when the session last proved a
passkey; NULL for every existing session). No existing value changes. The code reads these columns, so apply it before
deploying:

```sh
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote
npx --yes wrangler@4 deploy
```

### Migration 0007 (`migrations/0007_passwords.sql`)

Additive: new tables `passwords` (one per account: `email` UNIQUE, `hash`, `created`, `updated`, `last_used`, and the
delay's `failed`, `failed_at`, `next_try`) and `password_devices` (`hash` of a device cookie and `account_id` as the
key, `created`, `last_used`, `failed`; indexes on `account_id` and `last_used`). No existing row or column changes;
existing accounts have no password until they add one on `/account`. `test/auth.test.ts` runs it on a database with
accounts and sessions made before it. The code reads these tables, so apply it before deploying:

```sh
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote
npx --yes wrangler@4 deploy
```

### Live Watch: migration 0028, the room, the bucket rule (owner steps)

Live Watch (docs/runtime/LIVE-WATCH.md) needs, in this order, before or with the collector deploy that has it:

1. `CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`
   (migration 0028, `watch_recordings`; it only creates a table and two indexes).
2. `npx --yes wrangler@4 deploy`: its `[[migrations]]` tag `v1-watch-room` creates the `WatchRoom` Durable Object class
   for the `WATCH` binding (SQLite-backed, nothing stored in it).
3. An R2 lifecycle rule that expires `watch/` after 30 days, next to the collector's own sweep:
   `npx --yes wrangler@4 r2 bucket lifecycle add genclass-telemetry watch-30d watch/ --expire-days 30`.

Without the binding, recordings work and Live Watch says it is not set up. The runtime that records is
0.3.0-beta.8 and later.

### Recordings kept 30 days: migration 0046 (owner steps)

Until this change the daily run deleted at most 200 recordings a day for all apps together, in no order, so above that
volume recordings stayed longer than the 30 days PRIVACY.md promises. Now `recordingSweep` (`src/watch.ts`) deletes the
oldest first, every 20 minutes (about 210 a run, 15,000 a day) and in the daily run (about 500), and no list, read or
story answers for a recording past its 30 days. Before or with the deploy that has it:

1. `CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`
   (migration 0046: one index on `watch_recordings`, so the sweep finds the oldest without reading the table; the
   sweep works without it, slower). The number 0045 belongs to another change.
2. `npx --yes wrangler@4 deploy`. What is past its days is gone within hours: count it before and after with
   `SELECT COUNT(*) FROM watch_recordings WHERE last_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')`.

### Event codes: migration 0051 (owner steps)

One code per hackathon, used by everyone there: each account that redeems it at `/account/event` gets the event's plan
(Solo Dev) for its days (90) with no card and no subscription, then is on Free again (`src/event-codes.ts`). A code
ends by itself, on its `closes` day and after `max_uses` people, and `UPDATE event_codes SET off = 1 WHERE code = ?`
stops it at once. An account that already pays is refused, a higher or longer grant is left as it is, and a grant from
a code has the plan's own limits (`accounts.comp_own_limits`), where one given by hand has none.

1. `CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`,
   **before** the deploy: every plan check reads `accounts.comp_own_limits`, so without the column they all fail. The
   numbers 0048 to 0050 belong to other changes.
2. `npx --yes wrangler@4 deploy`.
3. For each event, a line of a CSV (`name,event,closes,max_uses`) through `scripts/event-codes.mjs`, which prints the
   INSERTs to run with `d1 execute --remote --file`. The codes are in that file and nowhere in this repository.

How each code did (redeemed, connected an app, still sending data 30 days later, paying):
`npx --yes wrangler@4 d1 execute genclass-dashboard --remote --file telemetry-worker/scripts/event-report.sql`. Daily
counts are deleted after the plan's days of history, so read it within three months of the event.

### The Heatmap: migration 0029 (owner steps)

The Heatmap (docs/runtime/LIVE-WATCH.md sections 10 to 13) needs, before or with the collector deploy that has it:

1. `CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`
   (migration 0029, `watch_vitals` and `watch_stories`; it only creates two tables and an index).
2. `CLI_WATCH_FROM` in `src/cli.ts` set to the deploy's time or later (rule 12: a terminal approved before the
   approval page listed recordings must sign in again), then `npx --yes wrangler@4 deploy`.
3. A runtime release with the recorder's paint timings, and `HEAT_RUNTIME` in `src/watch-heat.ts` naming it
   (0.3.0-beta.11 as written). Recordings from an older runtime still give clicks and stories; the view says the
   timings need the newer one.

Without the migration the recordings and Live Watch work as before (ingest ignores the missing table), and the
Heatmap says it could not be loaded until the migration is applied.

### Whose visit on GenClass's own dashboard: migration 0030 (owner steps)

genclass.dev's signed-in pages record into GenClass's own app (`src/self.ts`). To keep which account a recording
belongs to, before or with the collector deploy that has it:

1. PRIVACY.md "GenClass on genclass.dev's own pages" and the site's `/privacy` (`#dashboard-pages`, genclass-site
   #140) say so; the site's page goes live with the deploy, not before it and not after.
2. `CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`
   (migration 0030, `watch_accounts`; it only creates a table and an index).
3. `npx --yes wrangler@4 deploy`.

Without the migration nothing breaks: the page's POST answers 204 and keeps nothing, and the admin page says it has
no data. A link to one recording is `/account/apps/<id>?rec=<recording>#recordings`.

### Where a new account came from: migration 0041 (owner steps)

`accounts.source` and `accounts.source_host` (both TEXT, NULL for every account made before), read by genclass.dev's
admin page only. `/signup`, `/login` and `/start` read `?src=` (or `utm_source`; `src` wins) and `?from=`; a tag is
lower-cased and must match `^[a-z0-9][a-z0-9._-]{0,39}$`, a host `^[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$` with a dot
and no number as its last label (an IP address is never kept), anything else is dropped. The values travel like `next`:
in the Google and GitHub buttons' links and their server-side state, in the page's JSON to the password and passkey
sign-up, in the row of a sign-up that waits for a choice, in the row of the GitHub App's Continue with GitHub
(`/github/connect`). `recordSource` writes them right after each of the three places that insert an account, and only
into empty columns; a sign-up whose `next` is `/login/device` (the `genclass` command) and has no tag gets `cli`. Tests:
`test/signup-source.test.ts`, and `test/github-link.test.ts` for Continue with GitHub.

Three more rules keep a visitor's values on the way to an entry page (`src/source.ts`):

- **Redirects.** Every redirect of a signed-out visitor to `/login`, `/signup` or `/start` goes through one helper
  (`entryRedirect` in `src/auth.ts`; `/dashboard` uses `withSource`) and keeps `src` and `from`: the account pages
  (`/account`, `/account/get-started`, `/account/new`, `/account/apps/<id>`, `/account/github`, `/account/report`,
  `/account/appsumo`, an invite or a move link), `/account/billing` (the site's plan buttons link to
  `/account/billing?plan=...&start=1`) and `/account/trial`. A Google or GitHub sign-in that is cancelled goes back to
  `/login?error=...` with what its flow kept, and so does Try again on a sign-in that did not finish. Forgot? and Back
  to sign in carry them to `/login/forgot` and back.
- **The Referer header.** When an address has no `from`, `querySource` uses the host of the request's Referer header
  if it passes the host rule and is not one of GenClass's own (`genclass.dev`, any name under it, the host the request
  came to). So a link on another site straight to `/signup`, or to a page that redirects there, is counted. Not on a
  return from Google or GitHub (an address with `error`), where the Referer is the provider. A redirect of this
  worker answers `Referrer-Policy: no-referrer`, so the host must be read where the redirect is made.
- **The browser side.** `SOURCE_JS` runs first in the inline script of every page a signed-out visitor gets (`shell`
  in `src/pages.ts`, `studioPage` in `src/studio.ts` when nobody is signed in, `/cyber-safe`), under the page's nonce.
  It is the rule the public site's script follows, on the same `sessionStorage` key (`gc.src`,
  `{"t": tag or null, "h": host or null}`), because both run under genclass.dev in one tab: a value that is set is
  never replaced, a null is filled by the first page view that has one; then every link whose path is `/signup`,
  `/start`, `/login` or `/account/billing`, and this worker's own `/auth/google`, `/auth/github` and
  `/github/connect`, gets `src=` and `from=`. Nothing is kept or added with Global Privacy Control on or with
  `localStorage` `genclass.telemetry` set to `off`. The sign-up page's script sends what the tab keeps when its own
  address carries nothing. The server cannot see the `localStorage` setting: a tag on the address of an entry page
  itself is still read for such a browser.

In this order:

1. PRIVACY.md "Accounts on genclass.dev" says so; the site's `/privacy` should say the same before its links carry
   the two values.
2. `npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote` (migration 0041; it only adds two nullable
   columns). 0035 to 0040 are unused (the platform's migrations are 0053 to 0062), and 0023 is left for
   `feat/partner-api`.
3. `npx --yes wrangler@4 deploy` (the collector), then the site.

Without the migration nothing breaks: the write fails quietly, the account is made and no source is kept.

### Migration 0010 (`migrations/0010_visits_funnels.sql`)

Additive: a new table `visits` (one row per visit of an app with interaction analytics on: a hash of the token and
the runtime's visit id as the key, `token`, `started`, `updated`, `entry`, `exit`, `pages`, `routes`; indexes on
`(token, started)` and `started`) and a nullable column `projects.funnels` (the app's funnels as JSON). No existing row
or column changes. Migration 0047 (`migrations/0047_good_news.sql`), additive too, adds `source`, `country` and `again`
to `visits`, `projects.wins` (the pages that mean a win, as JSON) and the table `milestones` (the firsts and round
numbers an app reached). The code writes and reads all of them, so apply them before deploying (without 0047 nothing is
counted of a batch that carries a visit, its problems included):

```sh
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote
npx --yes wrangler@4 deploy
```

### Owner steps: a forgotten password

GenClass cannot email a reset link yet, so `/login/forgot` asks the person to write to mehar@genclass.dev from the
address they sign in with. A typed address is no proof of who made the account, also when its mailbox confirmed it for
reports, so check that the mail really comes from it (the message's
DKIM/SPF results in the mail client, and a reply to that address that they answer) before changing anything. An
account with a passkey needs no help: after signing in with the passkey, Security, Change password takes a new password
without the current one. Otherwise set a temporary password, send it to that address, and ask them to change it on
`/account`:

```sh
read -rs PW && printf '%s' "$PW" | node telemetry-worker/scripts/password-hash.mjs; unset PW   # prints $pbkdf2-sha256$...
E=<their email, lowercased>; H='<the printed string>'
npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "
  UPDATE passwords SET hash = '$H', updated = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), failed = 0, failed_at = NULL, next_try = NULL WHERE email = '$E';
  DELETE FROM password_devices WHERE account_id = (SELECT account_id FROM passwords WHERE email = '$E');
  UPDATE auth_sessions SET revoked = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked IS NULL AND account_id = (SELECT account_id FROM passwords WHERE email = '$E');"
```

The account's passkey step still applies after the temporary password, if it has a passkey.

### Live checks of accounts

Accounts are production data too. A check against genclass.dev signs up with an address at `example.com`, names its
apps `... (throwaway, delete me)`, and deletes everything afterwards with Delete account on `/account` (which also
deletes the apps created in it), or by hand:

```sh
A=<account id>
npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "
  DELETE FROM credentials WHERE account_id = '$A'; DELETE FROM auth_sessions WHERE account_id = '$A';
  DELETE FROM passwords WHERE account_id = '$A'; DELETE FROM password_devices WHERE account_id = '$A';
  UPDATE projects SET account_id = NULL WHERE account_id = '$A'; DELETE FROM accounts WHERE id = '$A';"
```

(then delete its throwaway projects with "Delete a project" below).

## Paid plans

**Version 10 (2026-12-04, the owner: "keep pro limits on everything for the Free as well, and get loads of users",
then "Make the Solo Dev limits to be the startup limits, and make the startup be the enterprise"): the plans in
force.** Every plan moved up one tier; prices, seats and trials did not change, and existing subscriptions keep their
price and get their plan's new limits. The version paragraphs after this one are history where they differ.

| | Free | Solo Dev (`team`) | Startup (`business`) | Enterprise (a grant) |
|---|---|---|---|---|
| price | US$0 | US$25 a month or US$250 a year, one developer, 7 days free at the first Checkout | US$79 a seat a month or US$790 a year, 5 to 200 seats, no trial | by agreement, no Checkout |
| apps per account (`limits.apps`) | 3 | 10 | any number (the 200-app abuse cap stays) | any number |
| history shown (`limits.history_days`) | 90 days | 180 days | a year | a year |
| recordings a month per app | 5,000 | 20,000 | no limit | no limit |
| model runs a day (`suggestions.per_day`), every item shown | 30 | 60 | 100 | 100 |
| live fixes, problems listed | no limit | no limit | no limit | no limit |
| entitlements | all but `custom_model` | all but `custom_model` | all | all |

- **The genclass command on every plan** (entitlement `cli`): `src/cli.ts` cliVia gives a CLI session the command
  when its plan has `cli`, so Free no longer gets 402 `needs_pro`. A plan file without the key leaves it off, and the
  version 5 gate below applies. `GET /api/billing/pro` answers by the same rule (`src/billing.ts` proVia), so the page
  check's whole report comes with any signed-in genclass.dev account.
- **Apps past their plan's apps stay locked.** The oldest are covered first (`src/plans.ts` coverage, accessIn); a
  later app is locked (`free_projects` past Free's 3, `pro_apps` past a paid plan's) until a plan covers it: no
  dashboard, and its plan page names the plan that covers it. It is still collected and counted. An app the plan
  covers has nothing to choose: neither the website nor the command stops on its plan page.
- **Apps with no account** (private links from `/start` or the CLI's `init`) are on Free (`NO_ACCESS`).
- **Private repositories on Free.** Every plan has `github_private`: the owner's decision of 2026-12-04 is the OK
  AGENTS.md rule 10 asks for. An installation still needs a GenClass account managing it
  ([The GitHub App](#the-github-app)).
- **Startup has `custom_model`**: a paid Startup purchase records a `custom_requests` row and sends the owner the
  `custom_purchase` notice, as Individual's did.
- **Kept:** daily counters, recent rows and stored batches 90 days for every app, a year for the apps of accounts on a
  plan with more history (Solo Dev and up, a grant) and for 30 days after a paid period ends, and for a Shopify store on
  Scale or Custom (or a pilot of one) while it has that plan; a store on Grow sees and keeps 90 days (`src/plans.ts`
  longRetention).

**Private prices.** The Worker secret `PLANS_PRIVATE` can give a plan more prices than `billing/plans.json` (same
JSON shape as the plan's own price, with the countries each applies to; `src/plans.ts` usePrivatePlans), and
`scripts/stripe-setup.mjs` reads the same JSON from `GENCLASS_PLANS_PRIVATE`. It is never committed. Checkout sells the
price for the country Cloudflare reports for the request and records it on the session (metadata `genclass_price`); an
open Checkout page for another price is closed and a new one made. Without the secret every buyer gets the plan's own
price. A price on its own product (`stripe_product`) keeps the Billing Portal's seat changes, which allow one monthly
price per product.

**Version 11 (2026-12-29, the owner's call: "an annual offer on all the genclass pricing, and have it be the
default").** Solo Dev has a yearly price, US$250 (`genclass_team_yearly`, two months free, Startup's rule), so every plan
sold on Stripe has both, and every screen that sells one opens on Yearly with one Monthly / Yearly switch: the billing
page, an app's plan page and the Shopify app's Plan page (`src/plans.ts` shownInterval, `src/billing-pages.ts`
billSwitch). `?interval=monthly` opens it on Monthly. No other price changed, and a subscription stays on the price it
was bought at. `POST /api/billing/checkout` buys what the page showed; a request with no `interval` still buys a month,
because the pages that sent none quoted the month's price. `?start=1` opens Checkout by itself only when the link also
names the interval, for the same reason. How an account is billed is kept in `accounts.billing_interval`, so the page
says "$250 / year" to someone who pays that. The offer to stay is never made on a yearly plan: 15% off for 6 months
would run out before the next yearly payment. A country whose twelve monthly payments cost no more than the year's
price is shown the monthly price only (`yearlyCents`). Before the collector's deploy: apply migration 0052
(`migrations/0052_billing_interval.sql`, one added column), and make the yearly price in Stripe with
`scripts/stripe-setup.mjs` (US$250 a year on the product Solo Dev's own monthly price is on, lookup key
`genclass_team_yearly`, metadata genclass=1 and genclass_plan=team). Until that price exists, Checkout for a year of
Solo Dev answers 503.

**Version 7 (2026-11-24, the owner's call: "four plans for real").** Every plan is flat for the account
(`per_seat` false): Pro (id `team`, kept so every Pro subscription stays Pro) US$25 a month for one developer
(`limits.seats` 1) and 3 apps; Business (id `business`) US$79 a month, no seat limit, 10 apps, 180 days; both start
with 7 days free (3 until 2026-11-24), once per account. Existing subscriptions keep their price, and a version 5 subscription that paid for
more than one developer keeps those seats (`seatsOf`, `accounts.seats`). A grant has no seat limit, and an app's own
subscription from version 4 still holds the whole team.

**Version 8 (2026-11-29, the owner's call: "remove the 7 day free trial from business, and have seat pricing that goes
to 4 figures").** Business is sold per seat (`per_seat` true): US$79 a seat a month (`genclass_business_monthly`, the
same Stripe price as version 7, now bought by quantity) or US$790 a seat a year (`genclass_business_yearly`, two months
free; `yearly_saving_percent` 17 is what the pricing page says). The buyer picks 5 to 200 seats (`limits.min_seats`,
`src/plans.ts` MAX_SEATS) on genclass.dev/pricing or the billing page, and Checkout and the Billing Portal keep the
quantity in that range (13 seats pass US$1,000 a month). Business has no trial (`trial_days` left out); Pro keeps its 7
days. The billing page reads `?plan=business&seats=N&interval=yearly` from the pricing page and keeps it through the
sign-in. A Business subscription bought flat before version 8 is quantity 1 on the monthly price and reads as one
seat: GenClass tells the buyer, then sets its quantity to 5 by hand. At deploy time, before the collector: create the
yearly price (`scripts/stripe-setup.mjs`, or the same price by hand: product `genclass_business`, US$790 a year,
lookup key `genclass_business_yearly`, metadata genclass=1 and genclass_plan=business) and allow quantity changes of
both Business prices (5 to 200) in GenClass's portal configuration.

**Version 5 (2026-11-13, the owner's calls; what follows below is the history it replaces where they differ).**
Pro (id `team`) is bought for the account again, not per app, and per developer: `per_seat` true, the
subscription's quantity is how many developers (US$15 each a month then, US$50 since 2026-11-16), and it covers up to 3 apps (`limits.apps`)
whatever the number of developers, oldest first (`src/plans.ts` coverage, accessIn). An app past them is locked
`pro_apps`: its plan page says more apps come with Enterprise, by email (a mailto button, no purchase). A
subscription bought per project under version 4 still covers its own app (never locked) and gives the account
Pro. Free covered one app (`free_projects` past it; 3 since version 10). Every new app of an account opened its plan
page once, a paying account's too: "Continue with Pro" (`POST /api/billing/projects/<id>/continue` writes `plan_chosen`). Pro's
7-day trial (card up front, once per account) starts on the account's first Checkout (`src/billing.ts` trialFor).
**Cancelling is on GenClass's own pages** (the owner, 2026-11-18), not in Stripe's portal, whose configuration has
cancelling switched off (`scripts/stripe-setup.mjs`). "Cancel plan" on the billing page (or on the plan page of an
app with a subscription of its own) opens up to three popups: a warning that the subscription will end, one offer to
stay (15% off for 6 months, the coupon `genclass_stay_15`; never more than that, once per customer, never on top of
another discount such as a promotion code's free months, never on a yearly plan: `src/stripe.ts` retentionOffer), and a last confirmation.
A cancel ends the plan that day (the owner, 2026-11-18), a trial and a monthly plan alike: a trial is charged nothing
(the owner, 2026-11-15), and a discount or a promotion code's free months end with it. **A yearly plan that is paid for
runs to the end of its year** (the owner, 2026-12-29): the cancel sets `cancel_at_period_end`, so it does not renew, and
it can be resumed until then; one refunded for a fresh renewal, or whose payment is overdue, ends that day (`src/stripe.ts`
runsOut, `src/billing.ts` cancelPlan). A cancel within 3 days of a
renewal (the charge at the end of the trial and each month's after it, never the charge that starts a subscription)
gives that payment back to the card in full (`src/stripe.ts` refundableOnCancel; the owner, 2026-11-18); any later,
nothing is refunded for the days left. A plan set to end later, that way or by hand in the Stripe dashboard, can
be resumed until then ("Resume plan"). The owner gets `plan_cancelled`
and `retention_offer_taken` notices. A trial set to cancel any other way (by hand in the Stripe dashboard) is still
ended at once by the webhook (`src/stripe.ts` trialCancelled).
**Until version 10 the genclass command was Pro's** (the owner's "let's make the entire CLI paid"): a CLI session of
an account with no plan (paid, trialing, a grant) and no active place in a paying team got 402 `needs_pro` from every
`/api/cli` route but the overview, the account and the GitHub App's state, which carry `cli` (`src/cli.ts` cliPaid,
`PRO_ROUTE_RE`). A plan without the entitlement `cli` still does. Nothing is locked for a browser session, where
nothing is sold to the account (no Stripe key, a test key and an account not listed) or with PLAN_GATES open. Free's
list until version 10 (the owner: "1 app connection, limited dashboard, open-source basics", and "keep them free"):
one app, its problems for 7 days, up to 5,000 a month, without how to fix them (since plans.json version 9,
2026-11-29 and 30; the totals only before), the open-source runtime and model, the coding-agent loop, self-hosting,
the GitHub App on public repositories, the page check, 50 live fixes a month (100 before version 9). A new account's
first screen (`/account` with no app, on Free, where Pro is sold) was Pro's trial: "Start your 7-day free trial"
large (the account's Checkout, `/account/billing?plan=team&start=1`, now `/account/billing/start?plan=solo-dev`) and a tiny "Skip" on to its first app (the
owner: "our entire goal is for them to put their credit cards in"). On an app's plan page Free was the same tiny
"Skip", and the reason popup still came before it. Both show the plan on offer small and short (the owner: "a tad bit
zoomed in and there's too much written"): the name, the price, the first 5 lines of the plan (`plans.ts` pitchLines,
without "Everything in Free" and the trial's own line) and the rest folded under "N more"; a just-added app's page
has one line under its heading, and the month's live fixes show once there are some.

What was bought before version 5 keeps what it covered (the Terms; migration 0021, applied before the worker that
reads it is deployed: `npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`). A subscription bought per
app under version 4 keeps its app covered, the app is not counted in Pro's 3, and its team keeps every member (no seat
count). An account subscription paying when 0021 is applied keeps covering as many apps as the account had then
(`accounts.apps_kept`) until that subscription ends or another replaces it (the webhook clears it). Every app a paid
plan or a grant covered then counts as chosen (`projects.plan_chosen`), so it opens its dashboard as before instead of
"Choose a plan". A paid Pro under GenClass's grant of Pro keeps the grant's room (every app, no seat limit). A Free
account kept one app, its oldest (the owner's call), from 13 November 2026 until version 10 gave Free 3.

The plans live in [`billing/plans.json`](../billing/plans.json). Version 3 (2026-11-11, the owner: "cut back on
the free features"; one thing stayed free, finding, seeing and fixing the problems) set them out as below; this list
is history, and version 10 above is what applies:

- **Free** (US$0): the open-source runtime and its on-device model with every mode, the `@genclass/mcp` server for
  coding agents on the developer's machine, the GitHub App on public repositories, and the dashboard's problems (what
  GenClass found, where, what it did) for one person: 3 apps in an account (`limits.apps`; apps an account already
  has stay) and the last 7 days shown (`limits.history_days`). No visitor analytics, forwarding, export or members:
  the dashboard and the API say which plan has them and where the plans are (403 with `upgrade_url`; the stats carry
  `locked.analytics`). What is collected and kept does not change with the plan: every app's batches are stored and
  counted, visitor analytics included, and kept 90 days, so an upgrade shows what was counted before it.
- **Pro** (named Team until 2026-11-12; plan id `team`; US$15 a project a month, `per_project` since 2026-11-12, US$15 a seat on 2026-11-11; a 7-day trial (`trial_days`; 3 days until 2026-11-24) for an account's first subscription, card up front, `src/billing.ts` trialFor; lookup key
  `genclass_team_monthly`, tax code `txcd_10103001`, software as a service, business use; standard Checkout, not
  Managed Payments, with the "Add promotion code" field): everything in Free, 90 days shown, unlimited live fixes,
  visitor analytics, forwarding, export, the GitHub App on private repositories (`github_private`) and any number of
  members ([Teams](#teams)). Each app has its own subscription of quantity 1, bought on its plan page
  (`/account/billing?project=<id>`), its metadata naming the app (`genclass_project`); the webhook writes it to that
  app's row (`src/stripe.ts` applyProjectSubscription, migration 0016). A subscription of the whole account from
  before (per seat) keeps covering every app of its account, and a grant of a plan sold per project was copied onto
  the apps the account had. Free covers an account's first 3 apps and 100 problems fixed live a month for each
  (`src/usage.ts`; past it ingest's reply tells the runtime to observe only until the month ends); a 4th app on
  Free is locked until it has a plan. Promotion codes are made in the Stripe dashboard (Product catalog, Coupons).
- **Free from 2026-11-12 to plans.json version 9** (the owner's "limit free fully"): the totals only. Since version 9
  (2026-11-29, the owner: "unlimited bugs detection per month for free users, but the fixing is capped at 50 fixes a
  month") Free has the `problems` entitlement and nothing is stripped; the rest of this item is what a plan without it
  gets. From 2026-11-30 (the owner: "make it so free shows 5000 errors only") until version 10, Free's lists showed up
  to 5,000 problems a month per app (`limits.problems_per_month`: detections, measured check findings and Sentry SDK errors in a UTC
  month, from the daily counters). Past it, `src/usage.ts` limitProblems sends the stats through `src/dashboard.ts` holdProblems: the
  problem breakdowns count only the days before the one that took the month past, that day's and later kind bars keep
  their height with one kind, the latest events from that day are left out, and `locked.limit` `{ limit, used, held,
  from, resets, plan, upgrade_url, trial_days, price }` drives the dashboard's banner, the `genclass dashboard` box and
  the email's "counted, not listed" line. Ingest, the totals and the series are unchanged; a paid plan lists every one.
  From 2026-11-30 (the owner: "free doesn't get problem fixes with prompts, they just get the problem") until version
  10, Free lacked the `prompts` entitlement; a plan without it still gets what follows. Its stats answers carry `locked.prompts` `{ plan, upgrade_url, trial_days, price }`
  (src/dashboard.ts lockPrompts); the page script then shows each problem without its "Fix:" line, Copy prompt and Fix
  all (an "Unlock the fix" link instead) under a banner, the email's Free items lose their prompts (`promptsHidden`,
  with one "comes with Solo Dev" line), and `genclass fix` shows the plan box. Setup prompts stay free. Stats answers for an app without the `problems` entitlement go through `src/dashboard.ts` stripProblems (the browser's dashboard, `/api/cli/app` and private links): every breakdown but visitor analytics', the latest events and the per-kind chart are left out, and `locked.problems` `{ plan, upgrade_url, trial_days, price }` says where Pro starts; the dashboard page shows one banner with the trial button instead of empty lists. Until version 10 an own app on Free with no choice made opened its plan page first.
- **Enterprise** (no price: agreed by email with the contact address): everything in Team, a year of history, a
  custom model (`custom_model`: a person from GenClass trains a model on the app's traffic, bug reports or labelled
  examples and ships it as private model files), and
  GenClass's models run in GenClass's cloud for the buyer's apps, and closed-loop development as a service (the MCP
  server, collector and dashboard run for the buyer's developers, hosted by GenClass or inside their network), on
  terms agreed together. It has no Stripe product;
  an account gets it from GenClass's own grant (below).

Solo Dev (`team`) and Startup (`business`) are the plans sold on Stripe Checkout. Individual (US$29 a month, lookup key `genclass_individual_monthly`, a year
of history and a custom model a person trained for the buyer) was sold from 2026-10-19 to 2026-10-22; an account still
stored on `individual` reads as Free, and its data keeps the 30 days of grace after its paid period ends. Its Stripe
product and prices stay GenClass's own (`billing/plans.json` `retired_plans`, `src/plans.ts` ownedPrice): a
subscription to it is cancelled when its account is deleted, opens Manage billing, shows on the billing page as still
billing (or as cancelled, once it is), and sends the owner a `retired_plan_billing` notice each time a payment of it
clears (`invoice.paid`: its start and each renewal), but gives no plan. Its
custom model is in Enterprise now. The Stripe code and `scripts/stripe-setup.mjs` sell any plan given a monthly price
above 0; the tests run the parts Team does not reach (a plan that is not per seat, a custom model's purchase) on
Individual's plans file (`test/fixtures/plans-individual.json`, `test/one-paid.test.ts` and
`test/stripe-setup.test.ts`).

Each plan has its limits (`apps`, `history_days`, `seats`, `min_seats`, `live_fixes_per_month`,
`problems_per_month`, `recordings_per_month`), entitlements (`dashboard`, `forwarding`, `export`, `analytics`,
`custom_model`, `github_private`, `problems`, `ask`, `prompts`, `live_watch`, `cli`), its `suggestions`, whether it is sold per seat (`per_seat`), Stripe lookup keys (a yearly price can be added later), product tax code (`stripe_tax_code`) and
whether it is sold through Stripe Managed Payments (`managed_payments`: no plan is). `grant_plan` names the plan the
grant gives. Change a price or a limit there; `src/plans.ts` imports the file and `scripts/stripe-setup.mjs` makes
Stripe match it for the plans priced above 0. Nothing in `src/` names a plan but Free and the grant's: every check reads
an entitlement or a limit, so the pages say which plans include something from the file. Until 2026-10-19 the plans
were Free without a dashboard, Pro (US$99, the dashboard) and Custom (US$599, a model trained for the buyer), with a 7-day
trial of Pro; the tests keep that file as a fixture (`test/fixtures/plans-two-paid.json`, loaded with `vi.mock`), so
the code that only two paid plans or a locked dashboard reach (switches, duplicates, Managed Payments, the locked
pages) stays tested. `test/plans.test.ts` checks the real file.

GenClass bills through a Stripe account of its own, "GenClass, Inc." (`acct_1UbrVURxjlQiodf9`, United States), since
2026-11-28; before that through "GenClass" (`acct_1UQIFDKdAcQCxrpH`, Canada). The worker and the setup script touch only
objects they can prove are GenClass's ("Stripe object ownership" below).

**Moving to another Stripe account** (how the move to GenClass, Inc. was done): copy the customers in the old
account's Dashboard (Customers, Copy customers; the new account accepts), which keeps customer ids and metadata, so
`accounts.stripe_customer_id` still holds, and gives payment methods new ids. Only then run `scripts/stripe-setup.mjs`
with the new key and put that key on the worker: a Checkout for a customer the key cannot find makes a fresh customer
and resets the account to Free (`ensureCustomer`). Recreate each live subscription on the new account with the same
price lookup key and metadata, the copied payment method, `billing_cycle_anchor` at the old period end and
`proration_behavior: none`. Stripe then makes no first invoice, so the webhook takes the new subscription for an
unpaid second one: point the row (`accounts.subscription_id`, or `projects.subscription_id` for a per-project one) at
the new id where it still names the old one, then update the new subscription's metadata so
`customer.subscription.updated` writes the row. Last, disable the old account's webhook endpoint and cancel the old
subscriptions at once, with no proration and no final invoice.

An account's plan is `accounts.plan`, written only by the Stripe webhook from the subscription as Stripe has it. A
price names a plan only when it is provably GenClass's: a lookup key starting with `genclass_` and a product whose
`genclass_plan` metadata names the plan. After a price change the old price is archived with the lookup key
`genclass_<plan>_monthly_retired_<price id>` and its subscribers stay on it, on the same product, so they keep their
plan. `active` and `trialing` give the plan; `past_due` keeps it for 14 days from when GenClass first saw the
subscription past due (`accounts.past_due_since`), then the account is on Free, whatever the Stripe account's retry
settings; `unpaid` and anything else is Free. Entitlements follow the plan. A `pro` or `custom` plan from before
2026-10-19, or an `individual` one from before 2026-10-22, counts as Free.

The key's prefix sets the mode. With a live key (`sk_live_`) a plan priced above 0 is on sale (Solo Dev and Startup). With a test key (`sk_test_`) only
the accounts listed in `STRIPE_TEST_ACCOUNTS` can buy and nobody else sees a button, so a test pass can run on the
production worker. The Free plan applies whatever the key. `accounts.stripe_mode` records which mode the Stripe ids
belong to: a plan bought in test mode counts only while the key is a test key (it is Free once the key is live, and
that account's next purchase gets a new live customer). A live plan always counts, whatever the key.

What each plan gets is the table under version 10 above. A grant of Enterprise gets `custom_model` on request by
email (no purchase, so no `custom_requests` row) and keeps data a year while the grant runs.

Apps without an account (private links, from `/start` or the CLI's `init`) are on Free (`NO_ACCESS`): collected,
kept 90 days, and their link opens the dashboard under Free's rules. They have no export and no forwarding, since
nobody can set them up (`src/paid.ts` afterBatch). A Shopify store's app is the exception: it has the plan the store
bought in Shopify.

### Teams

`src/team.ts` (data) and `src/team-routes.ts` (routes); tables `team_members` and `team_invites` (migration 0014).

- **Who is in.** A team is an account and the accounts it added as members. How many people an account holds comes
  from its plan (`src/plans.ts` accessOf, `seats`): Free 1; Solo Dev (Pro until 2026-11-29) 1 since version 7; Startup (Business until 2026-11-29) the seats it pays for since version 8 (no limit in version 7); before it, Pro (per developer since version 5) the seats its
  subscription pays for (`accounts.seats`, the subscription item's quantity, written by the webhook with the plan;
  `test/team.test.ts` runs it on `test/fixtures/plans-v3-seats.json`), and no limit while they are not known (a
  subscription bought per project under version 4 included the whole team; a row whose seats the webhook has not
  written yet); with one seat the owner is told to add seats in Manage billing; a plan GenClass grants (a paid plan
  under a grant of the same plan too), and every account on a server with `PLAN_GATES = "open"`, no limit. A member
  works under its team's plan in the genclass command (`src/cli.ts` workingAccess: suggestions, `ask`, the plan it
  names; `cli.via` is `"team"`). An app such a member adds goes into the team's account (`src/team.ts` appHome), so
  the team's plan covers it and the owner sees it. The owner is the first seat, then members in
  the order they joined. A member beyond the seats (fewer seats, or the plan ended) keeps the row and loses the
  access until there is a seat again: no billing change removes anyone.
- **What a member can do.** Open the dashboards and read the stats of the owner's apps, shown with the owner's plan
  (`src/auth.ts` readableProject, used by `GET /account/apps/<id>`, `GET /api/account/projects/<id>/stats` and the
  app lists, where such an app carries `shared: true`). Nothing else: every write, the private link, funnels,
  forwarding, export, billing and the team itself go through `ownedProject` or the owner's session. A member's own
  apps, plan and billing are untouched.
- **Invite links.** `POST /api/team/invites` gives `https://genclass.dev/account/join/<code>` once; only the SHA-256
  of the code is stored. Single use, 7 days, swept daily. No email is sent: the owner passes the link on. Members and
  unused invites together never pass the seats when an invite is made, and a join checks the seats again. The page
  asks the signed-in visitor before anything is written, and says whose team it is only to a signed-in visitor.
- **Seats or apps.** The buyer picks the quantity on `/account/billing` (apps for Team, starting at the apps the
  account owns; 1 to 200; more by email), Checkout shows it and lets them change it, and later they change it in the
  Billing Portal: GenClass's portal configuration allows a quantity update for the per-seat and per-app products only (`scripts/stripe-setup.mjs` seatUpdate; run the script again after
  this change so the configuration has it), charged or credited at once.

| route | behaviour |
|---|---|
| `GET /api/team` | browser session: `{ plan, seats, used, members, invites, memberships }` (`seats` null: no limit; `memberships`: the teams this account is in) |
| `POST /api/team/invites` | browser session and `Origin`: `{ id, url, expires }`, 201; 403 with `upgrade_url` on a plan for one person, 409 when every seat is taken |
| `DELETE /api/team/invites/<id>` | browser session and `Origin`: revoke an invite link |
| `DELETE /api/team/members/<account id>` | browser session and `Origin`: the owner removes a member |
| `DELETE /api/team/memberships/<account id>` | browser session and `Origin`: a member leaves that owner's team |
| `POST /api/team/join` | `{ code }`, browser session and `Origin`: join; 404 for a link that is used, revoked or expired, 409 for one's own link or a team with no seat left |
| `GET /account/join/<code>` | the invite page, through sign-in when signed out |

A CLI token is refused on all of them. Making an invite and joining take `AUTH_LIMIT`'s budget per account.

### Moving a project to another account (`src/move.ts`, migration 0027)

The owner names the other account by its ID (Account settings, "Account ID"); GenClass emails that account's
address a single-use link (7 days, only its SHA-256 stored, `project_moves`), and the project moves when that
account, signed in, accepts. The asker sees the address masked (`m***@daybot.ca`). What moves is the project's
`account_id`, so its key, data, dashboards and settings come along and the site changes nothing; its private link
is turned off, its integrations removed and a linked GitHub repository unlinked; the old owner gets an email. A
project with its own subscription does not move. Without the `EMAIL` binding a request answers 503.

| route | behaviour |
|---|---|
| `GET /api/account/projects/<id>/move` | browser session, the project's owner: `{ pending: { to, expires } \| null }` |
| `POST /api/account/projects/<id>/move` | `{ to: "<account id>" }`, browser session and `Origin`, the owner: 201 `{ pending }` and the email; 400 for a malformed or own ID, 404 for an unknown account or one without an address, 409 for a project paying for itself, 502 when the email fails (nothing kept), 503 without `EMAIL` |
| `DELETE /api/account/projects/<id>/move` | browser session and `Origin`, the owner: cancel the request |
| `GET /account/move/<code>` | the emailed link: sign-in first, then the page with Accept and Decline (403 for another account, with one button that posts `/logout?next=/account/move/<code>` so the sign-in comes back to the link; 404 for a used, cancelled or expired link) |
| `POST /api/account/moves/accept` | `{ code }`, browser session and `Origin`, the account named: the move; 200 `{ next }`, 409 when the project changed hands |
| `POST /api/account/moves/decline` | `{ code }`, browser session and `Origin`, the account named |

A CLI token is refused on all of them. Asking and answering take `AUTH_LIMIT`'s budget per account.

### Grants (Team, Enterprise) and no trial

- **Grant** (`comp_until`): the plan `accounts.comp_plan` names (`team` or `enterprise`; empty: `billing/plans.json`
  `grant_plan`, Enterprise) until that time, with no seat count, set only by hand, to the end of the agreement:

  ```sh
  # the account by email; 9999-12-31 means until revoked
  npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "UPDATE accounts SET comp_until = '9999-12-31T00:00:00.000Z' WHERE email = 'mehar@daybot.ca'"
  # revoke it
  npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "UPDATE accounts SET comp_until = NULL WHERE email = 'mehar@daybot.ca'"
  ```

  When an account has both a paid plan and a grant, the plan listed later in `billing/plans.json` applies (the paid
  one when they are the same; `src/plans.ts` accessOf), so an Enterprise grant covers an account that also pays for
  a plan (cancel that subscription in Stripe if the agreement replaces it). The collector caches each app's plan
  for a minute, so a hand-made change reaches forwarding and export within one.
- **No trial of GenClass's own.** GenClass dropped the 7-day trial of Pro it ran itself on 2026-10-19, when the
  dashboard became free: `POST /api/billing/trial` answers 410 and `GET /account/trial` (genclass.dev's pricing page
  linked it until then) leads to `/account`. The trial since version 3 is Stripe's, at a plan's first Checkout, card
  up front, once per account (`trial_days`: Solo Dev's 7; `src/billing.ts` trialFor). The columns the old trial used stay (migrations 0006
  and 0008: `trial_started_at`, `trial_ends_at`, `trial_check_failures`, `trial_check_failed_at`) and nothing reads or
  writes them. A subscription in Stripe's `trialing` status (one made by hand in the Stripe dashboard) counts like an
  active one once it has a saved payment method (`src/stripe.ts` `cardOnFile`); a trial from before whose card failed
  the $1 check (`genclass_card_check=failed`) is never applied.
- **Offer links** (2026-12-01): `https://genclass.dev/account/billing?plan=solo-dev&offer=<code>` gives the plan's
  first Checkout the offer's days free instead of its `trial_days` (one trial per account still, card up front). The
  link survives the sign-in, and an unknown, expired or other-plan code is simply the plan's own trial. Each offer is
  in `billing/plans.json` `offers` under the SHA-256 of its code, so the code itself never lands in this repository:

  ```sh
  code="month-$(node -e 'process.stdout.write(require("crypto").randomBytes(8).toString("base64url"))')"
  printf %s "$code" | shasum -a 256   # the key in plans.json offers: { "plan": "team", "trial_days": 14, "until": null }
  ```

  `until` (an ISO time) ends it; removing the entry ends it at the next deploy. Days are 1 to 90 (`src/plans.ts` offerFor).

### How a paid plan is sold

This is how Individual was sold (2026-10-19 to 2026-10-22) and how the worker sells any plan `billing/plans.json`
prices above 0 (Solo Dev and Startup in version 10).

A flat monthly price paid up front on Stripe Checkout, for the account's own GenClass customer, with flexible
billing mode (`subscription_data[billing_mode][type]=flexible`) and a payment method always collected. Stripe's
implementation planner recommended this set-up for the account; the reasons and the documentation behind each point
are in "Stripe documentation notes" below.

**Embedded Checkout (2026-12-16, the owner: people left at Stripe's full page).** With the Worker secret
`STRIPE_PUBLISHABLE_KEY` set (`npx wrangler secret put STRIPE_PUBLISHABLE_KEY`: the `pk_live_` key for an `sk_live_`
secret key, `pk_test_` for a test key; any other is ignored), Checkout is Stripe's Embedded Checkout on genclass.dev's
own page, `/account/billing/start?plan=<plan>` (a heading such as "Start your 7-day free trial", the days from
`billing/plans.json`, the price after it in one line, and Stripe's form). The session is the same one as before, with
`ui_mode=embedded` (the name under the pinned API version, `2025-06-30.basil`; Stripe.js is loaded from
`js.stripe.com/basil/stripe.js` to match) and a `return_url` to
`/account/billing/return?session_id={CHECKOUT_SESSION_ID}` in place of `success_url` and `cancel_url`. The return page
reads the session (GenClass's own, this account's): a trial just started shows a short page with one way on, whose
button waits until the webhook has written the plan; a session still open (a payment that did not go through) opens the
same checkout again; anything else goes where Stripe's page went back to (the plan page, which waits for the webhook).
Only that page carries Stripe's Content-Security-Policy sources (Stripe's list for Embedded Checkout, Stripe.js and
Link) and `Cross-Origin-Opener-Policy: same-origin-allow-popups`; every other page keeps the strict one. When a browser
cannot show the form (js.stripe.com is blocked or silent for 10 seconds, or Stripe refuses the key), the page asks for
the same checkout with `hosted: true` and goes to Stripe's own page; the embedded session is closed first, so only one
can be paid. A link under the form does the same by hand, for a failure that shows only inside Stripe's frame. Every
link that starts a checkout (`/account/billing?plan=<plan>&start=1`, the genclass command's `checkout_url`, Get started,
the plan pages' buttons) opens this page while the key is set. Without the key, or for a plan sold through Managed
Payments, nothing links to this page and the checkout is what it was: the plan page opens Stripe's own page
(`src/stripe.ts` checkoutHref; the start page, opened by its address, sends the buyer on to Stripe's page too).
An account GenClass gave a plan (by hand or with an event code) is never offered or sold that plan or a smaller one.
Next to the form a trial's terms are spelled out: its length, the price after it, the day of the first charge and that
it is cancelled in the dashboard.
The page is billed as its address says: yearly with `&interval=yearly` (what Get started, the sidebar and the genclass
command link to, wherever the plan has a yearly price), else monthly; a small link under the terms opens the same
checkout billed the other way ("Or $25 a month"). A `?start=1` link that names no interval opens the plan page, on
yearly, and one click starts it.

**Trial reminder.** Three days before a trial ends Stripe sends `customer.subscription.trial_will_end`, and the worker
emails the account when it ends (the day and the time, in UTC), the day to cancel before (one that starts before the
end in every time zone, so nobody who goes by it is charged), what is charged then (the subscription's own price and
quantity) and its billing page, where it is cancelled (`src/trial-email.ts`). It goes only to an address `mailOf` calls
confirmed. An account made with GitHub or a passkey has no address, and the one on its Stripe customer is what the
buyer typed on Stripe's form, which nobody confirmed (`mailOfTyped`), so such an account gets no reminder yet; the log
says so. An email that could not be sent, or an address whose state could not be read, answers Stripe 500, and its
retry sends it. Two deliveries of the event at once send one email: `billing_events` holds `<event id>:sending` for 5
minutes. California's automatic renewal law asks for such a notice before a trial longer than 31 days turns paid;
GenClass's are shorter, and get it all the same. The webhook endpoint must have that event: `scripts/stripe-setup.mjs`
adds it when run again (it sets the endpoint's events to `WEBHOOK_EVENTS`), or add it by hand in the Stripe Dashboard
(Developers, Webhooks, the GenClass endpoint).

**Standard Checkout, GenClass the seller.** Managed Payments takes only fully automated digital products, and
Individual is a person training a model for the buyer, so no plan uses it (`managed_payments` false; `MANAGED_PAYMENTS`
stays `"off"`). The worker keeps the Managed Payments path for a plan marked `managed_payments` (Pro was, until
2026-10-19): with `MANAGED_PAYMENTS = "on"` that plan's Checkout Session carries `managed_payments[enabled]=true`,
Stripe sells it through Link as the merchant of record (Link's Checkout page, receipts and statement name; Stripe
collects the tax, handles fraud and disputes and may refund within 60 days; 3.5% of each payment on top of Stripe's
fees), and nothing Managed Payments refuses is sent. Stripe Tax's threshold monitoring tells the owner when sales reach
a registration threshold. Individual's Checkout collects no tax (no `automatic_tax`); once the owner registers
somewhere, turning automatic tax on is a small change in `checkoutSession` (`src/stripe.ts`).

**Tax codes** (set on the products by `scripts/stripe-setup.mjs` from `billing/plans.json`):

| plan | code | why |
|---|---|---|
| Individual (retired 2026-10-22) | `txcd_10203001` Downloadable Software, custom, business use | Individual's deliverable is a model trained for one buyer that their runtime downloads; `txcd_20060000` Professional Services is the other candidate. Not eligible for Managed Payments. The owner's accountant has the last word |

**A plan is granted once Stripe has the money.** Stripe can make a subscription `active` while its first payment is
still processing (a bank debit can take days). So a subscription the account has not been granted yet counts only
when its latest invoice is paid, or asks for nothing; until then the webhook changes nothing. The endpoint takes
`invoice.paid` for this: when the payment clears, the worker reads the invoice's subscription id (nothing else of the
invoice, which carries the buyer's name, email and address), fetches the subscription again and grants the plan. A
purchase of a plan with a custom model (Individual) is recorded on that same event.

**Switching between paid plans** (Solo Dev and Startup; the tests also run it on the fixture) is a new Checkout for the other plan, never a price change in the
portal: a Managed Payments subscription can only hold eligible products and only authorises Managed Payments to charge
the card, so it cannot take another plan's price (and Checkout is the one path either way). The billing page's Switch
button posts to `/api/billing/checkout`, which opens a Checkout whose subscription carries `genclass_switch_from=<the
current subscription>`. When the new subscription's first payment has cleared, the webhook:

1. writes the new plan to the account, so the account is never without one;
2. refunds the unused part of the old plan to the payment method that paid it: a refund on the payment intent (or
   charge) of the old subscription's latest paid invoice, of that invoice's total times the share of its paid period
   left (counted from the current hour). It is made once: the refund carries `genclass_refund=switch:<old
   subscription>` in its metadata and an idempotency key, and a retry finds it. No balance credit: a Managed Payments
   plan's invoices are issued through Link and the others' by GenClass, so a credit on the customer's balance could be
   stranded, or pay the other issuer's invoice;
3. cancels the old subscription at once, with no proration and no final invoice (Stripe's defaults);
4. tells the owner (`plan_switch`, with the refund, or why there was none: a refusal, such as a payment Stripe or Link
   support already refunded, is reported and not retried).

The account is billed for both only until step 3 (a failure answers 500 and Stripe's retry finishes the job). If the
new payment never clears (it fails, or the subscription expires unpaid), the old plan stays and nothing is refunded or
cancelled. Every refund of a GenClass customer's charge reaches the owner as `charge_refunded`, so a double refund
shows. An accidental second purchase that is not a switch (two tabs paid, an old Checkout page completed later) keeps
the higher plan (the one listed later in `billing/plans.json`, then the newest) and refunds the other's latest payment
in full, then cancels it; the owner gets `duplicate_subscription`. GenClass's portal configuration offers no plan
switch.

### Stripe documentation notes

Read on 2026-10-13 with Stripe's documentation tools (and stripe.com/pricing for the fee). Each point says what GenClass
does about it.

- **Turning it on.** Set `managed_payments[enabled]=true` when creating the Checkout Session, in `subscription` or
  `payment` mode; Managed Payments must be enabled in the dashboard (Settings, Managed Payments, after accepting its
  terms) and needs API version `2025-03-31.basil` or later.
  [update-checkout](https://docs.stripe.com/payments/managed-payments/update-checkout). The changelog lists the
  parameter under `2026-02-25.preview`
  ([changelog](https://docs.stripe.com/changelog/clover/2026-02-25/managed-payments)); the integration guide's
  `2025-03-31.basil` is what the integration guide asks for, but until a test-mode checkout of an eligible plan with
  `MANAGED_PAYMENTS = "on"` has gone through with the pinned `2025-06-30.basil` (and `billing_mode` flexible beside
  it), the var stays `"off"` (a refusal would show as "Stripe: ..." on the billing page).
- **Not allowed with it (subscription mode):** `adaptive_pricing`, `automatic_tax`, `tax_id_collection`,
  `subscription_data.default_tax_rates`, `payment_method_configuration`, `payment_method_types`,
  `customer_update[name]`, `customer_update[address]`, `shipping_address_collection`, `shipping_options`,
  `subscription_data.application_fee_percent`, `.on_behalf_of`, `.transfer_data`, `subscription_data.invoice_settings`,
  `invoice_creation`. An existing `customer` is allowed and gets the name and billing address from Checkout.
  [update-checkout](https://docs.stripe.com/payments/managed-payments/update-checkout). GenClass sends none of the
  refused ones; `customer_creation` and `customer_email` are not sent either (`customer_creation` exists only in
  `payment` and `setup` mode: [API reference](https://docs.stripe.com/api/checkout/sessions/create)).
- **Which subscriptions.** Only new subscriptions bought through a Managed Payments Checkout Session; existing ones are
  not eligible ([update-checkout](https://docs.stripe.com/payments/managed-payments/update-checkout)), and creating a
  subscription outside Checkout or Payment Links is not supported
  ([overview](https://docs.stripe.com/payments/managed-payments)). Subscription items added later must be of eligible
  product categories ([changelog, 2026-04-22](https://docs.stripe.com/payments/managed-payments/changelog)), and a
  Managed Payments purchase authorises only Managed Payments to charge the payment method
  ([update-checkout](https://docs.stripe.com/payments/managed-payments/update-checkout), "Customer authorization").
  Hence the switch by new Checkout above.
- **Eligible products.** Fully automated digital products sold directly, with an eligible product tax code;
  professional services and services with human involvement are not
  ([eligibility](https://docs.stripe.com/payments/managed-payments/eligibility), which lists `txcd_10103001` among
  the eligible codes; Canada is a supported business location). Individual stays on standard Checkout.
- **Changing and cancelling.** Buyers manage Managed Payments orders on link.com (cancel or update subscriptions,
  payment methods, billing address); the Customer Portal can be offered too; `subscription.default_payment_method`
  cannot be changed through the API for these subscriptions, only by the buyer in the portal
  ([how it works](https://docs.stripe.com/payments/managed-payments/how-it-works)). GenClass's portal keeps card,
  invoices, email and tax id; cancelling is on GenClass's own billing page (the plan ends that day, a paid yearly one with its year,
  refunded within 3 days of a renewal: `src/billing.ts` cancelPlan). Cancelling with `prorate` and `invoice_now` would put the credit
  for unused time on the customer's balance for future invoices; both default to false
  ([cancel](https://docs.stripe.com/billing/subscriptions/cancel)), and GenClass sends neither: it refunds the unused
  time to the card instead (a refund can be partial and goes to the payment method charged:
  [refunds](https://docs.stripe.com/api/refunds/create); an invoice's payment intent comes from
  [invoice payments](https://docs.stripe.com/api/invoice-payment/list) in API `2025-03-31.basil` and later).
- **Events.** No event types of its own for subscriptions: the usual `customer.subscription.*` (and
  `checkout.session.*`) events ([set-up](https://docs.stripe.com/payments/managed-payments/set-up)); the Subscription
  object gains a `managed_payments` field
  ([changelog](https://docs.stripe.com/changelog/clover/2026-02-25/managed-payments)). A subscription can be `active`
  while its first payment is still processing, so the plan waits for `invoice.paid`
  ([subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks)). A buyer's data deletion request cancels their Managed Payments subscriptions and erases their data from the
  customer ([how it works](https://docs.stripe.com/payments/managed-payments/how-it-works)): the webhook accepts the end
  of the subscription recorded for an account even when the customer's metadata is gone, since ending a plan only takes
  entitlements away.
- **What the buyer sees.** Link as merchant of record, receipts and invoices from Link, statements reading
  `LINK.COM* <descriptor>`, Link support, refunds by Stripe within 60 days in some cases, refunds without approval
  after 48 hours without an answer, disputes handled by Stripe
  ([how it works](https://docs.stripe.com/payments/managed-payments/how-it-works)).
- **Fee.** "3.5% per successful Managed Payments transaction in addition to Payments fees"
  ([pricing](https://stripe.com/pricing)).
- **Flexible billing mode.** `subscription_data.billing_mode[type]=flexible` on a Checkout Session; it needs API
  version `2025-06-30.basil` or later, and before `2025-09-30.clover` the default is `classic`
  ([billing mode](https://docs.stripe.com/billing/subscriptions/billing-mode)). It is not on Managed Payments' list of
  refused parameters, so every plan uses it, and the worker's pinned version moved from `2025-03-31.basil` to
  `2025-06-30.basil`: monthly releases within a major release add no breaking changes
  ([versioning](https://docs.stripe.com/api-versions)). With flexible mode a cancellation at period end sets `cancel_at`
  rather than `cancel_at_period_end` ([compare](https://docs.stripe.com/billing/subscriptions/billing-mode/compare));
  the worker reads both.
- **Tax for Individual.** Stripe Tax threshold monitoring ([monitoring](https://docs.stripe.com/tax/monitoring)); the codes
  are in the [tax code list](https://docs.stripe.com/tax/tax-codes).

### Routes

| route | behaviour |
|---|---|
| `POST /api/billing/checkout` | `{ plan: "<id>", quantity? }` (a plan priced above 0: `team`; `quantity` (or `seats`, read the same) 1 to 200 for a plan sold by quantity becomes the subscription's quantity, which the buyer can change on Stripe's page: the apps for Team, default the apps the account owns, or the seats of a per-seat plan, default 1; Checkout takes promotion codes; Enterprise has no Checkout), browser session and our `Origin` (403 otherwise, also for a CLI token). Creates the account's own Stripe customer once (email, description `GenClass account`, metadata `genclass=1` and `genclass_account`); never looks one up by email. A stored customer is checked first (`GET /v1/customers/<id>`): its metadata must name the account, and every subscription on it must be GenClass's, else 409 with the contact address, nothing opened, and a `shared_customer` notice ("Stripe object ownership" below). Then it asks Stripe, not the database, whether that customer already has a GenClass subscription: one on this plan is a 409, one whose last payment failed (`past_due`, `unpaid`) is a 409 pointing to Manage billing, two at once (a switch still going through) or a paused one is a 409, and an active one on another paid plan is a switch: after the same invoice check as Manage billing, `{ url, switch: true }` of a Checkout for the new plan whose session and subscription carry `genclass_switch_from=<the current subscription>` (success URL `...?done=1&to=<plan>`). Otherwise `{ url }` of a Checkout Session in subscription mode for that customer and the plan's lookup key (metadata `genclass=1`, `genclass_account`, `genclass_plan`; the subscription gets `genclass` and `genclass_account` and flexible billing mode; `client_reference_id` = account id; success `https://genclass.dev/account/billing?done=1`), with `managed_payments[enabled]=true` for a plan marked `managed_payments` (none today) when `MANAGED_PAYMENTS` is `on`. GenClass's open Checkout page of the account for the same plan (and the same switch) is reused, its other open pages are closed first, and any other open page is left alone. With `STRIPE_PUBLISHABLE_KEY` set the answer holds `client_secret` for the embedded form in place of `url`; `hosted: true` asks for Stripe's own page all the same. A plan GenClass gave the account, or a smaller one, is a 409. 503 unless the account can buy (above). |
| `POST /api/billing/portal` | browser session and `Origin`; `{ url }` of a Billing Portal session (card, email and tax id, invoices; no plan switch, which is a new Checkout) on GenClass's own portal configuration: the one whose id `STRIPE_PORTAL_CONFIGURATION` (live) or `STRIPE_PORTAL_CONFIGURATION_TEST` (test) names, fetched by that id and checked (metadata `genclass=1`, active, not the default; cached 10 minutes), never the account's default one: without it, 503 ("run scripts/stripe-setup.mjs"). The portal acts on everything on the customer, so first the customer must be the account's (metadata), every subscription on it GenClass's, and each of its latest 100 invoices for a GenClass subscription; otherwise 409 with the contact address, no session, and a `shared_customer` notice. 409 before a first purchase, and when Stripe no longer has the customer (the stored ids are then cleared). |
| `GET /api/billing/pro` | browser session or the genclass command's token; `{ ok, pro, via, trial_days }`: `pro` with the account's own plan, its trial, GenClass's grant or a plan with the entitlement `cli` (every plan since version 10, Free too) (`via: "plan"`), a seat on a paying team (`"team"`), or where nothing is sold (`"open"`), the same answer as the command's own gate; `trial_days` the days free its first paid plan would start with (null with one or none left). The page check (genclass-scan) asks it over its `ACCOUNTS` service binding for each report it shows: the whole report comes with any signed-in genclass.dev account since version 10 (it was Pro's from 2026-11-15). 401 when not signed in. A Checkout with `next` (`/scan?url=...`, the page check's "Start 7 days free") returns there: success `/account/billing?done=1&next=...` (the plan page waits for the payment, then goes to the report), cancel to the report; `GET /account/billing?next=...` keeps it through the sign-in and sends an account that has Pro straight back. |
| `GET /api/billing/cancel[?project=<id>]` | browser session: what the cancel popups say, `{ ok, plan, trial, ends, until, refund, discount, offer }` (`until`: the day a paid yearly plan goes on to, null when the plan would end that day; `trial`: nothing was charged; `ends`: the day the paid month or year runs to; `refund`: the last payment as text when a cancel now gives it back, else null; `discount`: a discount or free months end with it; `offer`: `{ percent_off, months }` or null); nothing changes |
| `POST /api/billing/cancel/offer` | browser session and `Origin`, `{ project_id? }`: the person stays and the offer's coupon goes on the subscription; 409 when it cannot have it |
| `POST /api/billing/cancel` | browser session and `Origin`, `{ project_id? }`: the plan ends that day, trial or paid; a cancel within 3 days of a renewal is refunded first; `{ ok, ended: true, ends: null, refunded }`. A paid yearly plan runs to the end of its year instead: `{ ok, ended: false, ends, refunded: null }` |
| `POST /api/billing/resume` | browser session and `Origin`, `{ project_id? }`: a plan set to end goes on |
| `POST /api/billing/webhook` | Stripe only. The raw body must carry a valid `Stripe-Signature` (HMAC-SHA256 of `t.body`, any `v1`, within 5 minutes) under `STRIPE_WEBHOOK_SECRET` with a live key or `STRIPE_WEBHOOK_SECRET_TEST` with a test key; else 400. An event signed with the other mode's secret, or whose `livemode` is not the key's mode, is answered 200 and ignored (a test endpoint left over after going live). Handles `customer.subscription.created`, `.updated`, `.deleted` and `.trial_will_end`, `invoice.paid`, `charge.refunded` and `charge.dispute.created`, and subscribes to nothing else: they arrive for the whole Stripe account, so first, with no Stripe call, the customer must be in `accounts.stripe_customer_id`, and the subscription must look like GenClass's (the one recorded for the account, metadata `genclass=1` on it or copied onto the invoice, or a `genclass_` lookup key on a price). `.trial_will_end` (three days before a trial ends) emails the account the day, what the subscription's price charges then and the billing page link, and changes no plan (`src/trial-email.ts`; nothing for a trial set to end, to an address that is not confirmed, or without the `EMAIL` binding; a failed send answers 500 so Stripe retries). From an invoice only its subscription id is read; a refund or dispute of a GenClass customer's charge sends the owner `charge_refunded` or `charge_disputed` (ids and amounts; a dispute names no customer, so its charge is read first). Then it fetches the subscription (its prices' products, its customer and its latest invoice expanded), which must be provably GenClass's (every price a `genclass_` lookup key on a `genclass_plan` product, or the subscription already recorded for the account) and the account's (its customer's `genclass_account` names the account), and writes the plan, status, `past_due_since`, period end (when it ended, for one cancelled at once), cancel flag and mode. A subscription the account has not been granted yet is written only once its latest invoice is paid (or asks for nothing), never on `active` alone; another subscription than the account's current one never overwrites a live plan unless it was chosen as below. When a subscription starts billing (`created`, `updated` with a status change, or `invoice.paid`), if the customer has two GenClass subscriptions that bill and are paid for (a switch, or two tabs paid), the account keeps one (a switch's new plan; otherwise a live one, then the plan listed later in `billing/plans.json`, then the newest): it is written to the account first, then each other one is refunded to its payment method (a switch's old plan: its unused time; a duplicate: its latest payment in full; once, by the metadata `genclass_refund`) and cancelled at once with no proration, and `NOTIFY_WEBHOOK` gets `plan_switch` or `duplicate_subscription` with the refunds. A new subscription that is never paid (`incomplete`, `incomplete_expired`, or `active` with its invoice unpaid) changes nothing. The end of the subscription recorded for the account is applied even when its customer's metadata is gone (Stripe erasing a buyer's data on request). A purchase of a plan with `custom_model` (Individual) is recorded (`custom_requests`, `NOTIFY_WEBHOOK`, naming the plan) only when Stripe reports that plan's price paid: the subscription's latest invoice is paid and has a positive line on it (a first invoice, a switch included, seen on `invoice.paid` or the subscription's own events). Every other event (another business's subscriptions, in a shared account) is answered 200, logged as `stripe webhook: <type> <id> ignored: <reason>`, not stored, and nothing about it is fetched. The ids of events about GenClass customers are kept 30 days (`billing_events`), so a redelivery changes nothing; a failure answers 500 and Stripe retries. |
| `GET /api/billing` | browser session: `{ plan, subscription_status, current_period_end, cancel_at_period_end, on_sale, access, seats }` (`on_sale`: a plan is sold and this account can buy it); `access` is `paid`, `comp` (GenClass's grant), `open` (this server's `PLAN_GATES`) or null (Free); `seats`: the people the account holds, null for no limit |
| `POST /api/billing/trial` | 410: the trial GenClass ran itself ended on 2026-10-19; a plan's trial starts at Checkout ([Grants and no trial](#grants-team-enterprise-and-no-trial)) |
| `GET /account/trial` | `/account`, through `/signup` when signed out (genclass.dev's pricing page linked here until 2026-10-19) |
| `GET /account/billing?project=<id>` | one app's plan page (`billing/plans.json` version 5, changed by version 10): for an app its plan covers, Free included since version 10, the plan's card (its name, price, first 5 lines and "N more") with "Continue with <plan>"; otherwise the plan on offer with Start your 7-day free trial (the account's Checkout, coming back here) and, before version 10, a very small "Skip" under it (Free, after the reason popup; it read "Try for free (limited)" until 2026-11-13). An app past what the account's plan covers (Free: 3 apps, the oldest first; Solo Dev: 10) gets no Skip and names the plan that covers it; the app's live fixes this month show once there are some. `&from=cli` (the genclass command's plan step, which waits for the choice; the choice goes on to the app's dashboard), `&new=1` (an app just added on the website, which goes on to its setup), `&start=1` (opens the Checkout at once). `?plan=pro` (links name a plan in lower case, `plans.ts` planParam; its id, `team`, still works) without a project opens the plan page of the account's first app on Free. |
| `POST /api/billing/projects/<id>/free` | `{ reason, note? }`, browser session and our `Origin`: Free chosen for one app on its plan page, after the popup "What's stopping you from paying?" (`reason` one of `FREE_REASONS` in `src/billing.ts`: price, trying, approval, feature, unsure, other; `note` at most 500 characters). Keeps the answer (`plan_feedback`, migration 0017), writes `projects.plan_chosen` (which `GET /api/cli/overview` reports as `plan_chosen`) and tells the owner (`NOTIFY_WEBHOOK`, kind `free_chosen`). 400 without a reason, 409 for an app past the ones Free covers, 404 for another account's app. Until version 10, an own app on Free with no choice (where a plan is sold) was sent to its plan page first; since then an app Free covers has nothing to choose. |
| `GET /account/billing/start?plan=<plan>` | the checkout on genclass.dev (Embedded Checkout, above); `&seats=`, `&interval=yearly`, `&offer=`, `&project=` and `&next=` as the plan page takes them. Signed out: the sign-in, then back here. A plan the account already has, or nothing to buy: the plan page |
| `GET /account/billing/return?session_id=<id>` | where the embedded form comes back to: a trial just started, the same checkout again (still open), or the plan page |
| `GET /account/billing` | the plan, its renewal or end date, the plans side by side (Free, Solo Dev, Startup and Enterprise), the seats box and Upgrade (and Switch, with two paid plans) buttons, the Team section (members, invite links, the teams the account is in) and Manage billing (only to an account that can buy), Talk to us (a mailto link) for Enterprise, and which plan is sold through Link (Managed Payments; none today). With no plan sold it shows no Upgrade button, no "billed monthly" and no Stripe footer. `?plan=<id>` (a pricing page button) survives the sign-in redirect and highlights and focuses that plan's button. Back from Checkout (`?done=1`) while the plan still reads Free, or back from a switch (`?done=1&to=<plan>`) while the plan is still the old one, it shows no buttons and waits for the webhook. |
| `GET /api/account/projects/<id>/integrations` | browser session: the app's forwarding destinations, masked |
| `PUT /api/account/projects/<id>/integrations/<kind>` | browser session and `Origin`, a plan with forwarding (every plan since version 10; else 403 with `upgrade_url`), `INTEGRATIONS_KEY` set (503 otherwise). `kind` is `sentry` `{dsn}` (a `sentry.io` host), `posthog` `{key, host}`, `datadog` `{api_key, site}`, `slack` `{url}` or `webhook` `{url}` (https, public host name, default port, not genclass.dev or workers.dev); a new webhook gets a signing secret, returned once as `secret` |
| `PATCH`, `DELETE` same path; `POST .../<kind>/test` | turn a destination on or off (`{enabled}`), remove it, or send it one test record (502 with the reason when it fails). A test record counts against the app's 60 records an hour (429 when they are used up) |
| `GET /api/account/projects/<id>/events?from&to&format&limit&cursor` | export (every plan since version 10; else 403 with `upgrade_url`): an export key (`Authorization: Bearer gce_...`) or the browser session; a CLI token is refused. `from`/`to` take a date or an ISO time (default the last 7 days; `from` is moved up to the plan's history), `format` `jsonl` (default) or `csv`, `limit` 1 to 200 batches. The next page's cursor is in `x-genclass-next-cursor` and `Link: rel="next"`. 120 pages a minute per account (`EXPORT_LIMIT`; 429 with `retry-after: 60`) |
| `GET`, `POST /api/account/export-keys`; `DELETE .../<id>` | browser session: list, create (a plan with export, at most 10; the key is shown once, only its SHA-256 is stored) and revoke export keys |

Checkout, the portal, Send test and new export keys share `AUTH_LIMIT`'s 20 a minute per account and route (keyed by a
hash of the route and the account id), so one account cannot use up GenClass's Stripe API budget or post through Send
test at request rate.

### Migrations 0004 and 0005 (`migrations/0004_billing.sql`, `migrations/0005_billing_past_due.sql`)

Additive. `accounts` gains `plan` (default `'free'`), `stripe_customer_id`, `subscription_id`, `subscription_status`,
`current_period_end`, `cancel_at_period_end` and `stripe_mode`. New tables: `billing_events` (ids of the Stripe events handled for GenClass customers),
`custom_requests` (one row per paid subscription of a plan with a custom model, Individual (Custom before 2026-10-19), with its mode: the owner starts the training work from it),
`integrations` (forwarding destinations, AES-GCM ciphertext only), `forward_log` (dedupe and the hourly cap, kept 2
hours), `event_batches` (the days an app in an account has stored batches for its export; until the change of
[Export](#export) one row per batch) and `export_keys` (hashes only).
0005 adds `accounts.past_due_since`: when GenClass first saw the subscription `past_due` (NULL in any other status).
The webhook, and the daily sweep for accounts no event arrives for, put an account on Free once that is more than 14
days ago, or when the subscription is `unpaid`.

### Stripe object ownership

The worker and the setup script change nothing in Stripe that is not GenClass's, read no more than they have to, and
act on nothing else, in live and test mode. The rules hold on any Stripe account, as a defence in depth against
objects made by hand in the dashboard or a customer mixed up with something else.

What GenClass creates in the account, in each mode, and nothing else:

| object | how GenClass recognises it | made by |
|---|---|---|
| a product per plan priced above 0 (Solo Dev and Startup). From plans GenClass no longer sells (`billing/plans.json` `retired_plans`): GenClass Individual (id `genclass_individual`, sold until 2026-10-22; archive it), and GenClass Pro and GenClass Custom (`genclass_pro`, `genclass_custom`, before 2026-10-19, test mode only). The script leaves them alone; the worker still counts their subscriptions as GenClass's (cancelled with the account, Manage billing opens) but gives them no plan | metadata `genclass_plan` (the plan id) and `genclass=1`; statement descriptor `GENCLASS`; tax code `txcd_10203001` | `scripts/stripe-setup.mjs` |
| its price (none today; `genclass_individual_monthly`, US$29 a month, until 2026-10-22); after a price change, the archived old price keeps `genclass_<plan>_monthly_retired_<price id>` | a lookup key starting with `genclass_`, on a product with `genclass_plan`; metadata `genclass=1`, `genclass_plan` | the script |
| 1 webhook endpoint, `https://genclass.dev/api/billing/webhook` | that URL and the description `GenClass billing` (metadata `genclass=1`); only `customer.subscription.created`, `.updated`, `.deleted`, `.trial_will_end`, `invoice.paid`, `charge.refunded`, `charge.dispute.created` | the script |
| 1 Billing Portal configuration | metadata `genclass=1`; never the default; headline "Manage your GenClass plan"; no plan switch; its id in `STRIPE_PORTAL_CONFIGURATION` (live) or `STRIPE_PORTAL_CONFIGURATION_TEST` | the script |
| customers, one per GenClass account that buys | description `GenClass account`, metadata `genclass=1` and `genclass_account=<account id>`; the id in `accounts.stripe_customer_id`, which nothing else writes | the worker (checkout) |
| Checkout Sessions, Billing Portal sessions | Checkout: subscription mode, a GenClass customer, metadata `genclass=1`, `genclass_account`, `genclass_plan` (and `genclass_switch_from` for a switch); portal: GenClass's configuration | the worker |
| subscriptions, and their invoices, payments and charges | subscriptions: metadata `genclass=1`, `genclass_account`, GenClass prices, a GenClass customer; the rest: that customer | Stripe, from GenClass's Checkout and portal |

What reaches GenClass, and what it reads:

- The webhook endpoint subscribes to `customer.subscription.created`, `.updated`, `.deleted`, `.trial_will_end`, `invoice.paid`,
  `charge.refunded` and `charge.dispute.created` only, and Stripe sends them for the whole account, so another
  business's events of those types arrive too. A subscription carries ids, its status, dates and amounts, and whatever
  description and metadata its business sets; an invoice, charge or dispute also carries the buyer's name, email or
  address. The worker parses the event, looks the customer id up in `accounts.stripe_customer_id`, and drops it: no
  Stripe call (except a dispute's charge, read for its customer id alone, since a dispute names none), nothing stored,
  one log line with the event type and id (worker logs are not kept: observability is off, so only a live
  `wrangler tail` shows them). Of GenClass's own invoices, charges and disputes it reads ids and amounts only.
  GenClass takes no Checkout or customer event.
- The worker reads from Stripe: its prices by `genclass_` lookup key; its portal configuration by id; and, for a
  customer in `accounts.stripe_customer_id` only, that customer, its subscriptions, its open Checkout pages, its
  latest 100 invoices (before a portal session) and a subscription it got an event for that looks like GenClass's,
  with the subscription's latest invoice. If another business's objects were put on a GenClass customer, the customer's
  subscription and invoice lists show them when the buyer opens checkout or Manage billing; the worker then opens
  nothing (below). Their own events are not fetched or stored.
- The setup script reads products by id (or a search on `metadata['genclass_plan']`), prices by `genclass_` lookup
  key, the list of webhook endpoints and the list of non-default portal configurations (Stripe has no search for
  either; it uses only its own, and changes no other). It lists no customers, products or prices.

What GenClass never does there:

- List products or prices. The script edits or archives only GenClass's own products and prices, and stops, changing
  nothing, at a product with a GenClass id but no `genclass_plan`, or a GenClass lookup key on another product's
  price. The worker sells a price only when its product is GenClass's (otherwise checkout answers 503).
- Look up or reuse a customer by email, or start a Checkout with `customer_email`. Each GenClass customer is new, with
  the buyer's email (Stripe sends the receipts there).
- Open a Stripe page for, or start a Checkout on, a customer that is not provably its own, or that holds anything
  else. Before a Billing Portal session (Manage billing) or a switch's Checkout the stored customer must have
  metadata `genclass=1` and `genclass_account` naming the account, every subscription on it (any status) must be
  GenClass's, and each of its latest 100 invoices must be for one of them; checkout checks the customer and its
  subscriptions. Otherwise the route answers 409 with the contact address, opens nothing, and `NOTIFY_WEBHOOK` gets a
  `shared_customer` notice with the account and customer ids. The portal would otherwise let the buyer cancel the
  other subscription, change the card that pays it, and read its invoices under GenClass's headline. The portal
  configuration lets a buyer change only the email and tax id of their GenClass customer, never an address.
- Put money on a customer's balance (which pays that customer's next invoice, whoever sends it). A switch's old plan
  and a duplicate subscription are refunded to the payment method that paid them, and cancelled with no proration.
- Act on another Checkout Session, subscription or invoice. The webhook checks the event's customer against GenClass's
  database before any Stripe call. Account deletion cancels only GenClass subscriptions that Stripe lists on the
  account's checked GenClass customer, never a subscription by its recorded id alone; if the stored customer is not
  GenClass's while a plan is recorded, deletion stops with a 409 and the contact address. Only GenClass's own open
  Checkout pages are closed.
- Edit or delete another webhook endpoint. The script finds its own by exact URL and description, and stops if any
  other endpoint uses GenClass's URL. `--new-webhook` deletes only GenClass's endpoint.
- Read or change the account's default portal configuration. The worker fetches only the
  configuration its setting names, and refuses it (503) unless it carries `genclass=1`, is active and is not the
  default; it never falls back to the default. The script never makes its configuration the default.
- Change an account-wide setting.

Database check before the first Stripe key: Rows written by the code before these checks (which took a customer from any Checkout's
   `client_reference_id`), or for another Stripe account, could name a customer that is not GenClass's. Nothing was
   ever on sale, so before the worker gets its first Stripe key of GenClass's account
   `npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "SELECT COUNT(*) AS n FROM accounts WHERE stripe_customer_id IS NOT NULL OR subscription_id IS NOT NULL"`
   must print 0. If not, clear those ids first (still before any key):
   `npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "UPDATE accounts SET plan = 'free', stripe_customer_id = NULL, subscription_id = NULL, subscription_status = NULL, past_due_since = NULL, current_period_end = NULL, cancel_at_period_end = 0, stripe_mode = NULL"`.

### Migrations 0048 and 0049 (shared clips, Discord)

0048 (`migrations/0048_shares.sql`) is additive: the table `shares`. 0049 (`migrations/0049_forward_discord.sql`) makes
`integrations` again, because SQLite cannot change a `CHECK` in place: every row is copied into the new table, then the
old one is dropped, in one transaction. Take a copy first, outside the repository (it holds customers' settings,
encrypted), and apply both before deploying:

```sh
npx --yes wrangler@4 d1 migrations list genclass-dashboard --remote   # apply runs every file listed here
npx --yes wrangler@4 d1 export genclass-dashboard --remote --table integrations --output ~/integrations-before-0049.sql
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote
npx --yes wrangler@4 deploy
```

### Forwarding

After a batch from an app in an account whose plan includes forwarding (every plan), each new likely detection (`detect` without
`tier: "possible"`) goes to every enabled destination of that app: the diagnosis, confidence, trigger, page route,
runtime and model versions, the time and a link to the app's dashboard. Never page text. Sentry gets an event through
the envelope endpoint of the DSN, PostHog a `genclass detection` capture (no person profiles), Datadog a log through
`http-intake.logs.<site>/api/v2/logs`, Slack and Discord one message, a webhook a JSON POST with
`x-genclass-signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`. The same diagnosis on the same route is sent once
per UTC hour, at most 60 records per app per hour (test records included; the platform's alerts have hourly shares of
their own, `ALERTS_HOURLY`) and 20 per batch. It all runs in
`waitUntil`; a failure is written to the destination's `last_error` and the collector still answers 202. Settings are
encrypted with `INTEGRATIONS_KEY` (AES-GCM, the app id and kind as additional data); without that secret nothing can be
saved or sent.

### Export

Every batch from an app whose account's plan includes export (every plan since version 10; not locked apps nor apps
known only by a private link) gets an object under `export/<token>/t=<time received>/`: a copy, `<uuid>.jsonl.gz`, when
the plan keeps more than 90 days, else an empty one, `ref/<the rest of the batch's name>`, which says which object under
`events/` it is. An export lists that prefix, in order of time, and streams the lines of those batches (each line is
checked against the app's token and its extra keys, `app_keys`), so it covers the batches received while the account's plan included export: for an
account on Free before version 10, from the day version 10 was deployed. That is one more R2 write per batch than for an
app without export. D1 has one `event_batches` row an app and day (key `export/<token>/t=<day>`), never one per batch, so
the table does not grow with the number of batches
([What one key can add](#what-one-key-can-add)). Batches received before that have a row each, with their key, and an
export reads both. The prefix needs its own R2 lifecycle rule of 366 days (owner step 2 below), since `events/` expires
after 90 days. The daily sweep deletes what is under `export/` for an app that is not on a plan with more history once
it is 90 days old, names included, and everyone's past the longest plan's history: by the days' rows, at most 40,000
objects of one app's day and 300,000 in all a day (the rest the day after), and any index row older than 367 days in one
statement (R2's rule has removed its objects by then). Deleting an app deletes its prefix at once, up to 40,000 objects;
when there are more, a row with key `export/<token>/` stays and the sweep goes on with them.

### Settings

| name | kind | what |
|---|---|---|
| `STRIPE_SECRET_KEY` | secret | `sk_live_...`: paid plans on sale. `sk_test_...`: only `STRIPE_TEST_ACCOUNTS` can buy. Without it the buttons are hidden and checkout answers 503; the Free plan applies with or without it |
| `STRIPE_WEBHOOK_SECRET` | secret | the live webhook endpoint's signing secret (`whsec_...`); `scripts/stripe-setup.mjs` with a live key stores it |
| `STRIPE_WEBHOOK_SECRET_TEST` | secret | the test endpoint's signing secret; the script with a test key stores it, so a test run never replaces the live one |
| `STRIPE_PORTAL_CONFIGURATION` | secret (an id, not secret) | GenClass's live Billing Portal configuration (`bpc_...`); the script with a live key stores it. The portal answers 503 without it, or when it does not name a configuration with metadata `genclass=1` that is active and not the default |
| `STRIPE_PORTAL_CONFIGURATION_TEST` | secret (an id) | the same for test mode; the script with a test key stores it |
| `STRIPE_TEST_ACCOUNTS` | secret | emails or account ids, comma-separated, that can buy while the key is a test key |
| `MANAGED_PAYMENTS` | var (`wrangler.toml`) | `"off"` there, and unset counts as off: every plan is sold on standard Checkout. `"on"` (or `true`, `1`, `yes`): the Checkout of a plan marked `managed_payments` in `billing/plans.json` uses Stripe Managed Payments (none is today) |
| `INTEGRATIONS_KEY` | secret | 32 random bytes, base64; encrypts forwarding settings. Set it once: another key makes saved settings unreadable (owners then save them again) |
| `NOTIFY_WEBHOOK` | secret, optional | an https URL that gets `{ text, content, event, mode, at, ... }`: `custom_purchase` (`request_id`, `account_id`, `subscription_id`) when a paid plan with a custom model is paid (Individual until 2026-10-22), `plan_switch` after every switch and `duplicate_subscription` after an accidental second purchase (`kept`, `cancelled`, and `refunds`: each with the refund id and amount, or a `note` saying why nothing was refunded), `charge_refunded` and `charge_disputed` (`charge`, `dispute`, `amount`, `currency`) for a GenClass customer's charge, `shared_customer` (`account_id`, `customer`) when checkout or Manage billing found something that is not GenClass's on the account's Stripe customer and opened nothing, `retired_plan_billing` (`account_id`, `subscription_id`, `lookup_key`) each time a payment of a subscription to a plan GenClass no longer sells clears (`invoice.paid`; the account reads as Free: cancel and refund it). Ids only: the buyer's email stays in `custom_requests`. `text` suits Slack, `content` Discord; test-mode notices start with `[Stripe test mode, no real money]`. `model_ceiling` (`limit`, `calls`, `ceiling`, `day`): the first time a day that the model calls, or one share of them, are used up ([What the model can cost](#what-the-model-can-cost)) |
| `EXPORT_LIMIT` | rate limit binding | export pages per account per minute (120) |

An Individual buyer's email, for the notice above:
`npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "SELECT email, created, mode FROM custom_requests WHERE id = '<request_id>'"`.

### Owner steps for Team (plans.json version 3), in order

All of it was run on 2026-11-11 and Team has been on sale since then (kept as the record, and as the order for a
new collector). Each step is the owner's, and the Stripe ones need a yes of their own:

1. `npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote` (0014: `accounts.seats`,
   `accounts.comp_plan`, `team_members`, `team_invites`). Before the deploy: the new worker reads both columns for
   every plan check.
2. Optional, once, before the deploy: keep the accounts that exist today on Team until a date, so nobody loses a
   view overnight. It changes only accounts with no grant running:
   `npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "UPDATE accounts SET comp_until = '2027-02-01T00:00:00.000Z', comp_plan = 'team' WHERE comp_until IS NULL OR comp_until < '2026-11-11'"`.
3. Stripe, test mode then live, as in the steps below: `node scripts/stripe-setup.mjs --dry-run`, then without
   `--dry-run`. It makes the product GenClass Team (`genclass_team`), its price (`genclass_team_monthly`, US$15 a
   month) and rewrites the portal configuration so seats can be changed there. Buy one seat in test mode, add a
   seat in the portal, invite a second account, cancel.
   In GenClass's sandbox (`acct_1UQIHU4239nVJvut`, test mode) the product, the price
   (`price_1Uan7H4239nVJvutbbTCz755`) and two portal configurations already exist, made by hand through Stripe's
   API on 2026-11-11 with the script's own parameters: Stripe took the quantity update, and made the first
   configuration the account's default (the account had none), so the second, `bpc_1Uan8D4239nVJvut5P17xZnQ`, is
   the one the script finds and the worker can open. A Checkout Session with the worker's Team parameters (3 seats,
   adjustable) was accepted there too. The script reports all of it as unchanged and adds the webhook endpoint and
   the worker's settings.
   In the live account of the time (`acct_1UQIFDKdAcQCxrpH`, billing until 2026-11-28) the same was made the same way on 2026-11-11, on the owner's yes:
   the product `genclass_team`, the price `price_1UaoDhKdAcQCxrpHINiYv5uX` and two portal configurations, of which
   `bpc_1UaoDyKdAcQCxrpH3NEpehi1` is the one that is not the default. The owner then ran the script with the
   live key: it reported the product and the price as unchanged, made the webhook endpoint
   (`we_1UaomaKdAcQCxrpHQPhM5PW3`) and stored `STRIPE_WEBHOOK_SECRET`, `STRIPE_PORTAL_CONFIGURATION` and then
   `STRIPE_SECRET_KEY` on the worker. A live Checkout page for one seat opened from `/account/billing`; no payment
   has been made yet, so the webhook and the portal are still unproven in live mode.
4. `npx --yes wrangler@4 deploy`. From then: Free shows 7 days and no visitor analytics, export or forwarding; a
   fourth app is refused; the GitHub App needs Team for private repositories (`GITHUB_APP_PRIVATE_REPOS = "plan"`
   in `wrangler.toml`). With a live `STRIPE_SECRET_KEY` Team is on sale to everyone; with a test key only to
   `STRIPE_TEST_ACCOUNTS`.
5. genclass-site: bump `lib/`, rebuild and deploy, so the pricing page shows the three plans. The terms and the
   privacy page there need the Team plan and teams added (this repository's PRIVACY.md has them).
6. GitHub Marketplace: the listing's Free plan says what it covers; change it to public repositories.

### Owner steps, in order

These were written for Individual and apply to any plan `billing/plans.json` prices above 0 (where they name
Individual, read that plan; for Team see the steps above first). Retiring
Individual, in order:

1. Deploy the worker (`npx --yes wrangler@4 deploy`), then bump genclass-site's `lib/` submodule to the same commit and
   deploy the site, so the pricing page stops offering Individual (its button linked `/account/billing?plan=individual`,
   which now shows Free and Enterprise only). Drop any Individual mention in the site's own copy (pricing, terms,
   privacy).
2. In the Stripe dashboard (live, and test if used): expire any open Checkout Session for Individual (Payments,
   Checkout sessions; they expire by themselves after 24 hours), archive the `genclass_individual` product and its
   price, and cancel and refund every Individual subscription (filter Subscriptions by the product; a
   `retired_plan_billing` notice also names one each time a payment of it clears). The worker keeps counting them as GenClass's, so their accounts can still cancel in Manage billing and a
   deleted account's subscription is cancelled.

For GenClass's own Stripe account ("GenClass, Inc."), dashboard first, in test mode and then live (each setting below has a
test-mode and a live copy unless the dashboard says it is shared):

1. **Activate the account** (Settings, Business): business details, the bank account for payouts, the public business
   name (GenClass) and statement descriptor (GENCLASS), and the support email and phone. Managed Payments sends its
   escalations to that support email; answer within 48 hours, or Stripe may refund the buyer without asking.
2. **Checkout settings** (Settings, Checkout): optionally add GenClass's terms (`https://genclass.dev/terms`) and
   privacy policy (`https://genclass.dev/privacy`). Managed Payments is not needed: no plan uses it.
3. **Revenue recovery** (Billing, Revenue recovery): Smart Retries on; failed-payment emails on (and the expiring-card
   ones); when all retries for a payment fail, **cancel the subscription**. The worker's 14-day past-due limit stays
   as a backstop.
4. **Receipts** (Settings, Customer emails): successful payments on, refunds on.
5. **Branding** (Settings, Branding): icon, logo, colours, for Checkout, the customer portal, receipts and invoices.
6. **Stripe Tax** (Settings, Tax): the head office address. Turn on threshold monitoring (Tax, Registrations) so the
   owner hears when Individual's sales, which GenClass sells itself, reach a registration threshold. No registration
   and no automatic tax are needed to start.
7. In `telemetry-worker/`: `npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`, then the export
   copies' lifecycle rule:
   `npx --yes wrangler@4 r2 bucket lifecycle add genclass-telemetry expire-export-366d export/ --expire-days 366`.
8. `openssl rand -base64 32 | npx --yes wrangler@4 secret put INTEGRATIONS_KEY` (once), and optionally
   `npx --yes wrangler@4 secret put NOTIFY_WEBHOOK` (a Slack or Discord incoming webhook URL for Individual purchases and
   billing notices, since worker logs are not kept).
9. `npx --yes wrangler@4 deploy`. Nothing is on sale yet (no Stripe key); the dashboard's problems are free for everyone already.
10. Before any Stripe key: the database check ("Stripe object ownership") must print 0.
11. **Test mode**, on the production worker: `npx --yes wrangler@4 secret put STRIPE_TEST_ACCOUNTS` with your own
    account's email, then from the repo root `STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-setup.mjs` (signed in
    to wrangler; a test key of GenClass's account; `--dry-run` first, which only reads and says what it would do). It
    creates GenClass Individual with its tax code and monthly price, the test webhook endpoint
    `https://genclass.dev/api/billing/webhook` "GenClass billing" (its secret goes straight into
    `STRIPE_WEBHOOK_SECRET_TEST`, never printed) and GenClass's own Billing Portal configuration (no plan switch; its id
    goes into `STRIPE_PORTAL_CONFIGURATION_TEST`). Running it again changes only what differs. Then
    `npx --yes wrangler@4 secret put STRIPE_SECRET_KEY` with the test key. Only your account can buy.
12. **The test card**: on `https://genclass.dev/account/billing` (only `STRIPE_TEST_ACCOUNTS` can buy while the key
    is a test key) choose Upgrade to the plan on sale (it read Upgrade to Individual) and pay with `4242 4242 4242 4242`, any future expiry date and any CVC.
    Confirm that Stripe accepted the Checkout Session with `subscription_data[billing_mode][type]=flexible` and
    `payment_method_collection=always` (Developers, Logs: the `POST /v1/checkout/sessions` request answered 200, and
    the subscription shows billing mode flexible). The page shows Individual within a minute, and a `custom_requests`
    row with mode `test` and a test-mode `custom_purchase` notice appear. Then Manage billing (card, invoices) and
    cancel. Developers, Webhooks shows no failed deliveries. Enterprise shows Talk to us, a mailto link, and no
    Checkout.
13. Before going live, clear the test records (once the key is live they no longer count, but this keeps the tables
    clean):
    `npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "UPDATE accounts SET plan = 'free', stripe_customer_id = NULL, subscription_id = NULL, subscription_status = NULL, past_due_since = NULL, current_period_end = NULL, cancel_at_period_end = 0, stripe_mode = NULL WHERE stripe_mode = 'test'; DELETE FROM custom_requests WHERE mode = 'test';"`
14. **Live**: steps 2 to 6 in live mode if the dashboard keeps them per mode, then
    `STRIPE_SECRET_KEY=sk_live_... node scripts/stripe-setup.mjs` (`--dry-run` first; live products, prices, webhook
    endpoint and `STRIPE_WEBHOOK_SECRET`, portal configuration and `STRIPE_PORTAL_CONFIGURATION`), then
    `npx --yes wrangler@4 secret put STRIPE_SECRET_KEY` with the live key. Individual is on sale. Optionally remove `STRIPE_TEST_ACCOUNTS` (`npx --yes wrangler@4 secret delete STRIPE_TEST_ACCOUNTS`);
    events from the test endpoint are answered 200 and ignored, or delete GenClass's endpoint ("GenClass billing") in
    Stripe's test mode.

## The GitHub App

genclass-dev[bot] reviews a pull request from the race files its own test run uploaded (`@genclass/playwright`'s
fixture), and, for a repository linked to an app, from that app's aggregates here. What it is for, every setting and
what it reads and keeps: [`docs/github-app/README.md`](../docs/github-app/README.md). Why it is built this way and
what it defends against: [`DESIGN.md`](../docs/github-app/DESIGN.md). Registering and running it:
[`SETUP.md`](../docs/github-app/SETUP.md). It is off, and nothing else on the worker changes, until `GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_WEBHOOK_SECRET` are set.

### Routes

| route | behaviour |
|---|---|
| `POST /api/github/webhook` | GitHub only. `X-Hub-Signature-256` must be the HMAC-SHA256 of the exact body under the app's secret (401 otherwise, before anything is parsed); at most 3 MB; `X-GitHub-Delivery` is claimed in `github_deliveries` (a repeat answers `{ ok, duplicate: true }`). 202 `{ ok, queued: true }` at once, the work in `ctx.waitUntil`, with a deadline of 20 seconds from the moment the delivery arrived (the platform stops work 30 seconds after the response). A job that fails or runs out of time forgets its delivery, so Redeliver runs it; one that ended marks it done; one the platform stopped can be redelivered a minute later. Events: `installation`, `installation_repositories`, `pull_request`, `workflow_run`, `check_run`, `issue_comment`, `ping`; anything else is acknowledged and ignored. 503 while the app is not set up |
| `POST /api/github/marketplace` | GitHub only: the Marketplace listing's webhook (`marketplace_purchase`), signed with `GITHUB_MARKETPLACE_WEBHOOK_SECRET` (default: the app's; set it to a value of its own once the listing exists). The app's webhook ignores plan events and this one ignores everything else. A delivery sent as `application/x-www-form-urlencoded` is taken after the same signature check, and only when the body is exactly one `payload` field (400 otherwise) |
| `GET /github` | the app's public page (the one page of this worker that may be indexed): what it does, what it may read and write, what it keeps, the plans |
| `GET /github/install` | 302 to `https://github.com/apps/<slug>/installations/new` |
| `GET /github/setup` | where GitHub sends someone after installing: what the app does and cannot do in five lines, the one step left, and "Continue with GitHub" (`/github/connect`). Static: its address is not trusted (GitHub warns that `installation_id` there can be made up) |
| `GET /github/connect`, `GET /github/callback` | GitHub's OAuth for the app, with a state kept in `challenges` (kind `oauth:ghapp`, single use). From a browser session the state is bound to the session. From a browser that is not signed in ("Continue with GitHub") it is bound to the browser by the cookie that names its row, the start is rate limited (`AUTH_LIMIT`), and GitHub's answer to who the person is signs them in as GitHub sign-in does: to the account with that GitHub identity, or a new one (which keeps the `?src=` and `?from=` the start's address carried, `src/source.ts`); an account with a passkey gets the passkey step first. The callback asks GitHub who the person is and which installations of this app and which repositories they can reach, records the installations, keeps the answer 30 minutes (kind `ghapp:grant`) and drops the token |
| `GET /account/github`, `GET /api/account/github` | browser session: the installations, the repositories GitHub confirmed, what the app is doing on each (`evidence`: race files were read; `prs` and `last`: the pull requests it wrote on; `branch`: the default branch, for the button that opens the workflow file's editor), which of the account's apps each is linked to, and the links to the account's apps on repositories GitHub's answer does not list (`linked`: no answer in the last 30 minutes, or no access any more; a private one without its name) |
| `POST /api/account/github/repos/<repo id>` | browser session + Origin; `{ project_id?: string \| null, paused?: boolean }`. 403 unless the 30-minute answer says the person can push to that repository, except `{ "project_id": null }` alone from the account that owns the linked app, which needs neither that answer nor push access (it takes the link away and changes nothing else); 404 unless the app is in their account |

### What a review does

On `pull_request` (opened, reopened, synchronize, ready_for_review), on a `workflow_run` that completed on a pull
request's head commit with an artifact whose name starts with the `artifact` setting (or, for a pull request whose
check or comment says it waits for the test run, as the last of the commit's runs to finish), on
`@genclass-dev review`, on Re-run of its own check and from the sweep, `reviewPull` (src/github/handlers.ts):
takes the pull request's lease (`github_prs.lease`, 35 seconds; a second event sets `pending` on the live lease and
the holder goes round once more) and marks the row `due` until the review ends, counts the review against the pull
request's hour (30), asks GitHub for the pull request (a webhook's copy is never trusted), reads the settings file
from the default branch (cached two minutes per isolate; when it cannot be fetched the job fails, nothing is cached
and the defaults are not used), and stops there for a pull request a setting leaves out.
Until race files were read for the repository once (`github_repo_facts.evidence`), a pull request without them gets
nothing: one request says whether a workflow run of the commit has finished, and if none has the review ends there,
counted against no hour (on an installation for selected repositories the first such review writes one skipped check
that says what the app reads, once per repository). Otherwise it counts the review against the installation's hour
(`github_usage`, 120; 90 for reviews started by pushes, 60 for pull requests by authors from outside the repository),
lists the head commit's workflow runs and their artifacts, downloads at most
6 artifacts of 4 MB (GitHub's redirect is followed without credentials), unzips in memory under caps, validates each
`.json` as `genclass-races/1`, summarises with the reporter's own code, folds the result into the pull request's
findings (`github_prs.state`), and writes what changed: the check run on that commit, the summary comment (edited in
place), a review with inline comments for new reproducible findings whose test line the diff shows. Body hashes in
the state keep an unchanged result from being written again, and only a review that wrote something counts toward the
pull request's total (400). It makes 5 requests to GitHub for a pull request with no test run yet (the token, the
pull request, the settings file, the commit's runs, the check); with an artifact, the requests that read it come on
top (src/github/evidence.ts).

A check is never left in progress without something certain to finish it. Under `check.fail_on` the check waits in
progress for the commit's test run, and the row records that before the check exists. A pause, a setting that leaves
the pull request out, a newer commit, a closed pull request and the pull request's limit of 400 finish it at once
with the reason; an hourly limit keeps it in progress with the reason, which names the limit that was reached (120
for the installation, 90 for reviews pushes start, 60 for authors from outside the repository, 30 for the pull
request). A first read that left some race files unread (`CiEvidence.incomplete`: an artifact that could not be
downloaded, one that has expired) and does not fail the check keeps it in progress too, with the note. `githubSweep`
reviews pull requests that have been `due` for more than an hour: one whose job failed or was stopped by the
platform, one an hourly limit left out, and one whose wait no event ended. It runs on a cron trigger of its own,
`*/20 * * * *` (`SWEEP_CRON`; `scheduled` in src/index.ts runs only the sweep for it), and with the daily trigger
after the retention sweeps. One run looks at 20 pull requests at most and ends at the first failure that is not
GitHub's answer.

A private repository is reviewed only when `GITHUB_APP_PRIVATE_REPOS` is `open`, the managing account's plan has
`github_private`, or the GitHub account has a paid Marketplace plan (src/github/entitlement.ts); otherwise nothing of
it is read and the repository gets one neutral check that says so, once (`github_repo_facts.plan_notice`).

### Tables (migrations 0013 and 0018)

| table | columns | notes |
|---|---|---|
| `github_installations` | `id` PK (GitHub's), `account_id`, `account_login`, `account_type`, `selection` (`all`, `selected`, or `unknown` until GitHub was asked), `owner` (accounts.id or NULL), `suspended`, `created`, `updated` | deleted with everything below on uninstall |
| `github_repos` | `repo_id` PK, `installation_id`, `full_name`, `private`, `project_id`, `linked_by`, `linked`, `paused`, `updated` | only repositories that are linked or paused |
| `github_repo_facts` | `repo_id` PK, `installation_id`, `evidence`, `intro`, `plan_notice` (each the time it happened, or NULL), `issue_turn` (until when a pull request has the turn to open an issue there, a minute at most), `updated` | what was done once for a repository; not swept, deleted with the installation or the repository |
| `github_prs` | (`repo_id`, `number`) PK, `installation_id`, `head_sha`, `comment_id`, `check_run_id`, `state` (JSON: findings' fingerprints, groups, titles, seeds, statuses; body hashes; the commit a check waits on), `paused`, `issue` (the issue `issues: merge` opened), `reviews`, `lease`, `pending`, `due`, `hour`, `hour_reviews`, `closed`, `updated` | 30 days after closing, 180 at most |
| `github_deliveries` | `id` PK, `event`, `received`, `done` | 7 days |
| `github_usage` | (`installation_id`, `hour`) PK, `reviews`, `outside` | 2 days |
| `github_marketplace` | `account_id` PK (GitHub's), `login`, `plan_id`, `plan_name`, `monthly_cents`, `unit_count`, `free_trial_ends`, `pending`, `updated` | deleted on `cancelled` |
| `github_install_days` (0018) | (`day`, `own`) PK, `installs`, `uninstalls` | counts per UTC day, kept; no installation, account or repository in it |

`github_install_days` is the only thing that outlives an uninstall, and it is two numbers: an installation counts as
an install the first time its row is made (its `created` event, the first other event of one whose `created` never
arrived, or Connect GitHub) and as an uninstall when its row is deleted, each in the row's own transaction, so a
delivery handled twice counts once. `own` is 1 for an installation on one of `GITHUB_APP_OWN_ACCOUNTS`: the operator's
own installs are counted in a row of their own. Counting starts when 0018 is applied (installations already there are
not counted as installs); until then installs and uninstalls go through without a count.

Never stored: code, diffs, file contents, race files, tokens. Installation tokens are asked for one repository at a
time and cached in memory until 5 minutes before they expire.

### Settings

| name | kind | what |
|---|---|---|
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET` | secrets | the app; all three or it is off |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | secrets | Connect GitHub; without them repositories cannot be linked |
| `GITHUB_MARKETPLACE_WEBHOOK_SECRET` | secret | the listing's webhook. Set it to a value of its own once the listing exists; unset, that endpoint accepts the app's webhook secret |
| `OPENAI_API_KEY` | secret | `genclass suggest`: the key of the model that writes the plan ([The genclass command](#the-genclass-command)). Without it the plan is ordered by the checks' own weights |
| `SUGGEST_MODEL` | var | the model asked (default `gpt-6.2-sol`) |
| `MODEL_CALLS_PER_DAY` | var | the most calls that key pays for in a UTC day, for everything that asks a model together (default 1,000; `0` asks none): [What the model can cost](#what-the-model-can-cost) |
| `APPSUMO_CODE_SECRET` | secret | AppSumo codes (`src/appsumo.ts`): every code is signed with it, and `/account/appsumo` redeems one (one code per account: Solo Dev for life, with Solo Dev's limits; it was "two codes give Business" on 2026-11-24 only). `scripts/appsumo-codes.mjs` makes the CSV AppSumo takes with the same secret; without it every code is refused |
| `GITHUB_APP_SLUG` | var | the app's URL name (`genclass`): its bot is `<slug>[bot]` and its commands start with `@<slug>` |
| `GITHUB_APP_PRIVATE_REPOS` | var | `plan` (default) or `open` |
| `GITHUB_APP_WORKFLOW_LINK` | var | `on`: the check with no race files, and `/github/setup`, link to GitHub's new-file editor with `docs/github-app/workflows/genclass.yml` filled in. Anything else: off |
| `GITHUB_APP_OWN_ACCOUNTS` | var | the operator's own GitHub accounts, separated by commas. Only chooses which daily count an install or uninstall adds to (`github_install_days.own`). Unset: none |
| `GITHUB_API_URL`, `GITHUB_WEB_URL` | vars | a GitHub Enterprise Server (untested) |

## GenClass for Shopify

A store installs the Shopify app (`../shopify-app/`), presses Turn on GenClass and Save in its theme editor, and has
every GenClass feature inside its admin. The app runs here, at `genclass.dev/shopify`; the store's GenClass app is an
ordinary project with no account (the Free plan, which has everything). What a
merchant sees, the owner's setup steps and the listing notes: [`shopify-app/README.md`](../shopify-app/README.md). It is
off (503), and nothing else on the worker changes, until `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` are set; the
runtime mirror answers either way. Migration 0042 adds `shopify_shops`: one row per store, the private dashboard link
and Shopify's tokens sealed with `INTEGRATIONS_KEY` (AES-GCM, bound to the store and the field).

### Routes

| route | behaviour |
|---|---|
| `GET /shopify`, `/shopify/live`, `/shopify/dashboard`, `/shopify/settings` | the embedded admin pages (`/shopify/live`: the store's Live Watch screens, framed from `/dashboard/<secret>?embed=shopify&focus=watch`, with Cluks docked beside them walking the owner through its suggestions from recordings and playing their example visits in place; `src/shopify/live-ui.ts`). Shopify's session token (`id_token`, HS256 under the client secret, `aud` the client id, `dest` a `*.myshopify.com` store, `iss` exactly `<dest>/admin`) names the store. The first open exchanges it for an expiring offline token, makes the store's app (named after the store), seals the link and writes the embed's configuration to the app metafield `genclass.config`. Without a token: a store's top-level open goes to its admin, an embedded one to `/shopify/bounce`, anything else gets the landing page. CSP `frame-ancestors https://<shop> https://admin.shopify.com` |
| `GET /shopify/bounce` | App Bridge's page that fetches a fresh token and reloads the page it came from (`shopify-reload`) |
| `GET /shopify/auth/callback` | 302 to the store's admin app (managed install needs no OAuth; the address is in the app's configuration) |
| `GET /shopify/api/state`, `GET /shopify/api/products`, `PUT /shopify/api/settings`, `POST /shopify/api/security` | `Authorization: Bearer <session token>` (401 with `X-Shopify-Retry-Invalid-Session-Request: 1` otherwise): the first and last visit; the store's products from the Admin API (`read_products`, `src/shopify/products.ts`) with the page loads and problems GenClass counted on each product's page this week, never stored; the store's settings (saved and written to the metafield at once); the security check of the store's own domain (`routeCyber`) |
| `GET`/`POST /shopify/api/cluks`, `GET /shopify/api/cluks/insights` | the same bearer: Cluks for the store (`src/shopify/cluks.ts`): its facts are the store's only, its instructions add Shopify's terms (`src/shopify/guide.ts`), its proposals are cards checked here (settings, a dashboard view or one of the store's recordings, an address on the store's own admin, a note to copy), 40 questions a store and day; on the Live view it also reads the recording that is playing. The suggestions from recordings (`insightsFor`, src/cluks-insights.ts) with Shopify's rules for a store, each with at most two example visits and the moment to open them at |
| `POST /shopify/webhooks` | Shopify only: `X-Shopify-Hmac-Sha256` over the exact body (401 otherwise, and for a body that is not a JSON object). `app/uninstalled` forgets the tokens and the link; `shop/redact` deletes the row and, when no account holds the app, the app and its data; `customers/data_request` and `customers/redact` have nothing to act on |
| `GET /shopify/cdn/npm/<package>@<version>/<file>` | a cached mirror of jsDelivr for the pinned runtime, model and ONNX Runtime files only, so the app declares one origin in `[network_access]` |
| `GET /dashboard/<secret>?embed=shopify` | the store's own dashboard, framable by that store's admin only (a store that uninstalled, or any other app's link, keeps `frame-ancestors 'none'`); links leaving it open a new tab; links to GenClass's own site are hidden and refused (`OUTSIDE`: its pages sell plans, and an App Store app charges through Shopify only), so is everything meant for a coding agent (`CODE_ONLY`), and a store with no visit yet sees the Shopify setup (`shopSetup`) |

## The genclass command

The `genclass` command (`packages/cli`, `npx genclass`) is the one way to set GenClass up: sign in, add the runtime,
check pull requests, connect a coding agent, and `genclass suggest`. It uses the account routes above (the device
sign-in, `/api/me`, `/api/account/projects`) and four of its own (`src/cli.ts`; the client is
`packages/cli/src/api.mjs`, and `packages/cli/test/server.test.ts` runs it against this worker in process):

| Route | |
|---|---|
| `GET /api/cli/overview` | CLI session or browser session: the account, its plan `{ id, name }`, its apps, `suggestions: { per_day, shown, used_today, model }`, where the GitHub App's install and connect pages are, and `cli`: `{ paid: true }`, or `{ paid: false, plan, price, trial_days, checkout_url }` (the account's checkout, `?plan=team&start=1`) for an account whose plan lacks the entitlement `cli` (none since version 10). Every other route below but `/api/cli/account` and `/api/cli/github` answers such a CLI session `402 { ok: false, needs_pro: true, error, ...cli }` (`PRO_ROUTE_RE`; the command was Pro's from version 5 until version 10) |
| `GET /api/cli/github?repo=owner/name` | CLI session or browser session: what the GitHub App is doing on that repository (`known`, `installed`, `evidence`, `prs`, `last`, `private`, `needs_plan`, `paused`). GitHub is asked nothing: the answer comes from what GitHub told this account in the last 30 minutes (Connect GitHub, or Continue with GitHub after installing). Without such an answer: `known: false` and `connect_url` |
| `POST /api/cli/suggest` | CLI session only. The body is a digest of the checks that failed on an app (`src/suggest.ts` `readDigest`: at most 60 checks, each an id, area, title, weight and at most 3 evidence lines of 160 characters, plus the app's name, framework, address, payment provider and host; at most 64 KB; anything else is dropped). The answer is the plan: `items` in order, each `{ id, why, step, prompt }`, `locked_ids` for the items the account's plan does not show, `source` (`model` or `checks`), `remaining_today`. Since 2026-11-12 (the owner's call): the digest's `app` also has `about` (the site's title and description, 300 characters); the model also writes `ideas` (up to 20, its own, never shown as measured) and `designs` (up to 4, each `{ title, inspired_by, why, prompt }` with a real site the server checks answers over HTTPS, and a complete prompt for a coding agent); the answer is kept per account and app (`suggest_results`, migration 0019, the app keyed by a hash of its address or name). A plan that shows part of it (`suggestions.shown` set: Free's was 1 until version 10; no plan's since) gets the kept answer again on later runs (`cached_at`, no new model run), its first items, the rest as `locked`/`locked_ids`, and `ideas_locked`/`designs_locked` as counts with `ideas` and `designs` empty; `upgrade_plan` `{ name, price, trial_days }` and `upgrade_url` say which plan shows them. A plan with `shown` null gets everything |
| `GET /api/cli/app?id=<app id>&range=7d` | CLI session or browser session: one app's dashboard as data, for `genclass dashboard` and the views beside it (`problems`, `analytics`, `events`, `health`, `agent`, `report`, `fix`). It is what `/api/account/projects/<id>/stats` answers (same plan rules: the ranges a plan shows, visitor analytics left out without them, `402` when the plan has no dashboard), with the 50 most recent findings, `dashboard_url` and `recorded` (how many problems that are not cosmetic only the app's recordings show in the period, a number; left out on a plan without problems). The app is the account's own or one of a team it is in; anything else is `404`. A CLI session reads it only if it was created at or after `CLI_DASHBOARD_FROM` (`src/cli.ts`), when the approval page began to say "show your apps' dashboards"; an older one gets `403` with `reauth: true`, and the command asks the person to sign in again. `/api/account/projects/<id>/stats` stays browser only |
| `GET /api/cli/account` | CLI session approved at or after `CLI_ACCOUNT_FROM` (`src/cli.ts`; the approval page lists what the routes from here down do; an older session gets `403` with `reauth: true`, a browser session `403`). The plan `{ id, name, price, summary }`, why the account has it (`access`), `limits`, what is `used`, what the plan `includes`, the subscription's state, the team (members, open invites, memberships) and, on Free, the plan it can start (`offer`). Nothing about how the account signs in or pays |
| `POST /api/cli/team/invite` | the same session: a single-use invite link for the account's team, shown once (`src/team.ts createInvite`: the seats, the limits and the errors of `POST /api/team/invites`) |
| `GET /api/cli/connections?id=<app id>` | the same session, the app's owner: `{ forwarding, integrations: [{ kind, enabled, summary, last_sent, last_error }], kinds, private_link, plan, upgrade_url }`. Settings come back masked, as on the dashboard |
| `PUT`, `PATCH`, `DELETE /api/cli/connections/<kind>?id=<app id>`, `POST .../<kind>/test?id=` | the same session, the app's owner: set up, turn on or off, remove a forwarding destination, or send one test record. The code is the dashboard's own (`src/billing.ts integrationsFor`): the plan's rule, the encryption, the hourly cap and the limits are the same |
| `GET /api/cli/events?id=<app id>&from&to&format&cursor&limit` | the same session, the app's owner: one page of the app's stored events (`src/billing.ts exportFor`: the export's plan rule, history, formats, cursor header and per-minute limit) |
| `PUT /api/cli/funnels?id=<app id>` | the same session, the app's owner: the app's funnels, whole (`src/dashboard.ts putFunnels`; a plan with visitor analytics) |
| `POST /api/cli/link?id=<app id>` | the same session, the app's owner: a new private dashboard link, shown once; it replaces any earlier one (`src/auth.ts makeLinkFor`) |
| `GET /api/cli/watch?id=<app id>`, `/api/cli/watch/story?id=&rec=<recording>`, `/api/cli/watch/heat?id=&days=&route=&dev=` | CLI session approved at or after `CLI_WATCH_FROM` (the approval page's line "show your apps' recordings as text"; an older session gets `403` with `reauth: true`), the app's owner or a team member: the recordings list with who is on the site now, one recording as a story, the heatmap, each the dashboard route's own answer (`watchApi`) plus `dashboard_url`. Never a recording's chunks, the live socket or a delete. For `genclass recordings`, `recording`, `live`, `heatmap` |
| `POST /api/cli/ask` | the same session. `{ id, range?, question, history? }` (a question of at most 600 characters, at most three earlier `{ q, a }` turns, 16 KB; anything else is dropped). The server reads the app's stats under the dashboard's plan rules, sends the question and a digest of them to the model (`src/ask.ts appDigest`: names, page paths and counts; visitor numbers only with the plan that has them; never a key, an email or an id) and answers `{ answer, why, range, remaining_today, per_day, upgrade_url }`; `answer` is null with `why` `no-model`, `limit`, `busy` (the server's own day of model calls is used up; the run is given back) or `failed`. One model run of the account's day is taken (the count `suggest` uses); neither the question nor the answer is stored or logged. An app whose plan lacks `ask` (Free from 2026-11-12 until version 10; no plan since) gets 403 `{ locked: true, needs_plan: true, plan, upgrade_url, trial_days, price }` and takes no model run |

What decides the answer:

- **The model.** With the secret `OPENAI_API_KEY`, the digest is sent to the model named by `SUGGEST_MODEL`
  (default `gpt-6.2-sol`) with a fixed instruction and a strict JSON
  schema. When the key has no model of that name (the API answers `model_not_found`), the worker reads the key's
  model list and asks the newest model it has of the same family and tier instead (`gpt-6.2-sol` → `gpt-6.1-sol`),
  and the log names the models and the one it asked; a name with no sibling gets no stand-in. The configured name
  is tried again by the next isolate, so a key that gains it starts using it. The model orders and explains: only ids the request named come back, each once, cut to length and cleaned
  of control characters, and ids it leaves out follow in weight order. Without the key, when the day's runs are used
  up, or when the model fails, is slow (40 seconds) or answers something else, the plan is the checks by their own
  weights and `source` is `checks`. The route never fails because of the model.
- **The plan's numbers** (`billing/plans.json` `suggestions`): `per_day`, model runs an account has a UTC day (Free
  30, Solo Dev 60, Startup and Enterprise 100 since version 10), and `shown`, how many items of the plan come back in
  full (all, on every plan since version 10).
  The checks themselves run on the person's machine and are free for everyone.
- **The server's day** ([What the model can cost](#what-the-model-can-cost)). When its model calls are used up, the plan
  is the checks by their own weights too, and the account's run is given back.
- **What is stored: a count.** `suggest_usage` (migration 0015) holds runs per account and day, for 3 days (the daily
  sweep deletes a day's rows on the fourth day after it, so none is older than 5 days), the same
  runs under a hash of what shows who the account is (`person:<hash>`, which stays the 3 days when the account is
  deleted), and the server's own counts beside them under names that start with `server:`. Nothing
  of a digest or an answer is stored or logged; the key is never returned or logged. On a database without the
  table there is no count, so no model run, and the route still answers.

### Migration 0015 (`migrations/0015_suggest_usage.sql`)

One new table, `suggest_usage`. Additive; apply it before or after the deploy:
`npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`. Then set the key, as a secret, from your own
terminal: `npx --yes wrangler@4 secret put OPENAI_API_KEY`.

### What the model can cost

One key, `OPENAI_API_KEY`, pays for every model call. An account is one form with any address, so limits per account do
not add up to a limit; `MODEL_CALLS_PER_DAY` (`src/model-budget.ts`) is the one for the whole server. Every request to
the model's API is made in `src/suggest.ts` `postModel`, which claims it first: a second try with a stand-in model is a
second call, and a count that cannot be read or written means no call. `test/model-budget.test.ts` fails when a request
to a model's API appears anywhere else in `src/`.

The most one call can cost on `gpt-6.2-sol` ($10 a million tokens out, $2 a million in, as of 2026-12-23; about 4
characters a token, as in ordinary English, and every call filling its output limit, which few do):

| log tag | what asks | output limit | about, in | at most |
|---|---|---|---|---|
| `suggest` | `genclass suggest` | 24,000 | 11,500 | $0.26 |
| `cluks-insights` | the suggestions from recordings, asked for or made ahead by the 20-minute cron, with the check of the recorded problems in the same call | 14,000 | 17,000 | $0.17 |
| `cluks-shopify` | Cluks in the Shopify app | 6,000 | 10,000 | $0.08 |
| `cluks` | Cluks on the dashboard | 4,000 | 9,000 | $0.06 |
| `report` | the summary of a report by email | 4,000 | 3,500 | $0.05 |
| `ask` | `genclass ask` | 2,000 | 10,000 | $0.04 |

So the default, **1,000 calls a UTC day, is about $263 a day in ordinary English**, and only if every call were a
`suggest` that fills its limit. Digits, rare characters and other scripts take more tokens than that for the same text,
up to one a byte. So a request over 96,000 bytes is not sent (`MAX_REQUEST_BYTES`; what can be left out, the last of the
recordings' stories and of a report's apps, is left out first), and **a day never costs more than $432**, whatever
anyone sends: 1,000 times 24,000 tokens out and 96,000 in. If the model or its prices change, these sums change too.

| who | part of the day's calls | at the default |
|---|---|---|
| accounts and stores whose plan somebody pays for or GenClass gave | everything that is left, and always at least 20% | 200 to 1,000 |
| accounts on Free, or on an event code's days, with a verified email, Google or GitHub | at most 35% | 350 |
| accounts on Free that have shown none of these | at most 15% | 150 |
| Shopify stores on the free plan or a test charge | at most 10% | 100 |
| the background: suggestions made ahead and report summaries | at most 20%, of which Free accounts and free stores at most 15%, and unverified accounts at most 10% | 200, 150 and 100 |

Anyone can make as many Free accounts as they have addresses, and a Google account costs nothing either, so only what
costs money has no share. Deleting an account and making it again starts no new day: its runs are also counted under a
hash of the day and its Google id, GitHub id or verified email (`src/suggest.ts` `runKeys`, `person:<hash>`), and that
row stays the 3 days when the account goes. The hash has no secret in it: whoever can read the database and has the id or
the address, or guesses it, can work it out. An address nobody checked is not counted, because anyone can type another
person's.

- **Past the ceiling, or a share, nothing breaks.** `suggest` answers with the checks' own order, `ask` and Cluks say the
  model is busy today (`why: "busy"`) and the question is not counted, the suggestions from recordings stay the last ones
  kept, and a report goes out without its summary. It starts again at midnight UTC.
- **To see a day** (the first row is all calls, the others are the shares; kept 3 days):
  `npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "SELECT day, account_id, runs FROM suggest_usage WHERE account_id LIKE 'server:model-calls%' ORDER BY day DESC, account_id"`.
- **The notice.** The first call that the ceiling, or a share, turns away on a day posts one `model_ceiling` notice to
  `NOTIFY_WEBHOOK`, when that is set, with the limit's name and its number and nothing about who asked.
- **To change it**, edit `MODEL_CALLS_PER_DAY` in `wrangler.toml` and deploy. It counts calls, not dollars, and only this
  worker's: a budget on the key's project at OpenAI is the only limit on the bill itself.

## Cluks, the dashboard's helper

Cluks (the owner's request, 2026-11-30) is the "Ask Cluks" button at the bottom right of every signed-in Studio page
(`src/cluks-ui.ts`, put in by `src/studio.ts` when the page has an organization and a person; a private link has
none). It answers questions about GenClass and the person's own account, and sets up a few actions for them to approve.

| Route | |
|---|---|
| `GET /api/cluks` | cookie: `{ ok, ready }`; `ready` is false without `OPENAI_API_KEY`, and the panel says Cluks is not set up on this server |
| `POST /api/cluks` | cookie + Origin: `{ question, history?, page? }` (a question of at most 800 characters, at most 10 earlier `{ role, content }` messages of 1,500, the page's path and open part; 24 KB). Answers `{ ok, ready, reply, actions, off_topic }`, or `reply: null` with `why` `not-set-up`, `limit`, `busy` or `failed`. 401 signed out, 403 for a bearer token or another Origin, 429 past the account's per-minute budget |

- **What the model gets** (`accountFacts`): the plan and its status from the sidebar's own words (`glance`), the
  subscription's status and dates (no Stripe id), the plans on sale with the visitor's price, the account's apps and
  the team apps it may read (`accountProjects`, at most 25) with their last 7 days' totals under each app's plan
  (none for an app its plan does not cover), the open app's dashboard digest when the page is one of its apps
  (`src/ask.ts appDigest`, after `stripProblems` and without analytics where the plan leaves them out), the team
  (masked addresses), the report settings and open move requests (masked). Never an app's key, a private link, a full
  email address or an account id. The page's path is sent only when it is one of the dashboard's own (no move or
  invite code), and an app page's only when the account may read that app. Then the docs: `scripts/cluks-docs.mjs`
  cuts `docs/runtime/*.md` (not OVERVIEW.md, which repeats them), the runtime's README and TELEMETRY.md, PRIVACY.md and FAQ.md into sections with a word
  index before Wrangler bundles (`[build]` in `wrangler.toml`), and `searchDocs` (BM25) takes the best 6, at most
  9,000 characters. The dashboard's map (`PLACES`) is in the instructions.
- **Actions are proposals.** The model may call `create_app`, `rename_app`, `make_agent_link`, `start_move`,
  `set_email_reports`, `open_page` and `not_about_genclass`. `actionsFrom` checks each (an app the account owns for a
  change, a cleaned name, a move only to an account ID the person typed, a known place) and returns cards; nothing on
  the server runs one. Approve in the panel sends the card's request to the dashboard's own route
  (`POST /api/account/projects`, `PATCH /api/account/projects/<id>`, `POST .../link`, `POST .../move`,
  `POST /api/account/report`), only when its kind, method and address match the panel's fixed list, with the
  person's session, so every check of that route applies. No purchase, plan change, deletion or sign-in change.
- **GenClass only.** When the model calls `not_about_genclass`, the answer is `OFF_TOPIC` and no action.
- **Limits.** `AUTH_LIMIT`'s budget per account (`overBudget` bucket `cluks`), `CLUKS_PER_DAY` (40) questions per
  account and UTC day (counted in `suggest_usage` under `cluks:<account id>`, deleted with the account and after 3
  days, and under `cluks:person:<hash>`, which stays the 3 days), the server's own calls a day (`why: "busy"`, the question not counted;
  [What the model can cost](#what-the-model-can-cost)), the sizes above, and `max_output_tokens` 4,000. Token counts and
  costs are never stored or shown.
- **The suggestions from recordings** (`src/cluks-insights.ts`) are kept per app: made again after a day, or on request
  once they are an hour old. A run takes the same `AUTH_LIMIT` budget (bucket `insights`) and one of `INSIGHTS_PER_DAY`
  (40) runs per account and UTC day over all its apps (`insights:<account id>` and `insights:person:<hash>`; a store has its own 40). One run
  at a time per app: a run holds it for 45 seconds and renews that while it works (`insights-run:<app key>`), so two
  people pressing at once make one call, and a run that is cut off, because its reader left and the half minute that
  `waitUntil` gives it was over, frees the app in under a minute. Whoever asks meanwhile reads that Cluks is going
  through the recordings now. After a run that failed the app waits until 12 minutes from its start
  (`insights-wait:<app key>`), so a failure is not repeated by every page that opens. Past any of these the last suggestions come back (`stale: true`), or a sentence
  when there are none; never an error page. The cron tries an app three times a day at most, the least tried first.
- **The model** is the one `genclass ask` and `suggest` use (`SUGGEST_MODEL`, default `gpt-6.2-sol`, OpenAI's
  recommended starting point for most API work as of 2026-11-30), through `src/suggest.ts` (`modelResponse`), the only
  place the key is read. Nothing asked or answered is stored or logged.
- **Owner steps:** the key is the existing `OPENAI_API_KEY` secret (`npx --yes wrangler@4 secret put OPENAI_API_KEY`
  from `telemetry-worker/`); for `wrangler dev`, the same line in `telemetry-worker/.dev.vars`. No migration.

## Which problems come first

The owner's request: customers said most errors GenClass shows are cosmetic. The totals and charts count
what they always did; the order, the grouping and the evidence changed.

- **Groups** (`src/impact.ts`): one table puts every kind and check in "breaks", "slows" or "cosmetic", by what it does
  to a visitor. `test/impact.test.ts` fails when a kind in `KINDS` or `CHECK_KINDS` has none.
- **Urgent** (`src/impact.ts` `urgent`, one rule for the email's critical items, the dashboard and the command): a
  request sent twice, clashing or failing on a page that takes money; one that failed 3 times or more; a blank page; a
  page that stopped taking clicks, 3 times or more. Within "breaks" these come right after what Cluks saw stop someone,
  and To fix moves above the numbers. The status keeps its own rule (the share of page loads).
- **Evidence** (`src/evidence.ts`, no model): from the stories of the period's recordings (at most 400), each
  JavaScript error, finding, rage click and dead click with the visits that met it, out of those recorded; whether
  they left within 30 seconds, tried the same thing again or went on; and up to three moments to watch. The measured
  checks (layout, images, fonts) are not in recordings, so they have none.
- **Cluks's check** (`src/cluks-problems.ts`): the daily run for the suggestions gets up to 8 of these as well and
  answers real, cosmetic or unclear for each, in the same model call and the same row of `cluks_insights` (no
  migration). "Real" without a recording it was shown becomes "unclear", a sentence with a number the evidence lacks
  is dropped, and nothing says "Checked by Cluks" without a verdict. One older than 7 days is not shown.
- **The status and the hourly email:** cosmetic checks alone make an app Minor issues, never Needs attention, however
  often they are seen, and an hour in which only they were seen sends no hourly report. Problems only the recordings
  show make an app Minor issues too: they are in no total. So do 5 rage clicks or more with nothing else found.
- **Where:** To fix (on the overview, next to Going well), Problems and the fix-all prompt
  (`src/pages.ts`), and the email report. The private link
  and the Shopify dashboard have the order and no evidence. `/account/apps/<id>?rec=<id>&at=<ms>#recordings` opens a
  recording at a moment.

## Extra keys (two apps merged into one)

When an onboarding left one person with two apps for one site (one with the data, one with the plan), they are merged
into one app and the key of the app that goes away keeps working: `app_keys` (migration 0022) maps that key to the
remaining app's own key, and a batch that carries it is aggregated, exported and forwarded under the app's key
(`src/dashboard.ts` `canonicalToken`; the raw batch in R2 keeps the key the page sent). An app's own key always wins;
deleting the app deletes its extra keys. Both apps have to be in one account: a deleted app's key stops counting on
another account's app. No route writes the table; add a key by hand:

```bash
CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 execute genclass-dashboard --remote \
  --command "INSERT INTO app_keys (token, project_token, created) VALUES ('<old gc_ key>', (SELECT token FROM projects WHERE id = '<app id>'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
```

A worker keeps a key's answer in memory for up to 5 minutes (30 seconds for an unknown key), so a new extra key counts
within 30 seconds.

## Errors from apps with no web page (Sentry SDKs)

`@genclass/runtime` runs inside a web page. A desktop app (PySide, Electron's main process, Swift), a server, a
script or a mobile app has none, so there is nothing for it to attach to. Such an app sends its errors through the
Sentry SDK for its language, with a DSN that names the app's GenClass project key. Nothing else changes in the app:

```python
import sentry_sdk

sentry_sdk.init(dsn="https://gc_YourProjectKey0123456789@genclass.dev/1")
```

The DSN is on the app's dashboard, under Project Settings, API keys. The key (`gc_` + 22 characters) stands where
Sentry's public key does; the number at the end is not read (SDKs refuse a DSN without one). An app that already
uses Sentry changes this one line.

What happens to what the SDK sends (`src/sentry.ts`, `collector.ts` `sentryIngest`):

- **Read:** `event` items that carry an exception or a message: an error nothing caught (on the main thread or in
  another one), `capture_exception`, `capture_message`, and a logged error where the SDK sends it as an event
  (sentry-python 3 does that only with `LoggingIntegration(event_level=logging.ERROR)`; version 2 did by default).
  These go to the `errors` table described here (rule 14). The platform (rule 15, [Platform](#platform)) also reads
  events, transactions and spans, sessions, logs, metrics and check-ins from the same envelope through
  `src/platform/sentry-items.ts`, as `src/platform/model.ts` cuts them down; replays, profiles, attachments and
  client reports are skipped. The SDK still gets its 200.
- **Kept, per error:** the exception's type (the last of a chain of causes), its message (200 characters), the place
  (the app's own innermost frame, `function (file)`; for a message, its text before values were filled in), at most
  30 frames (function, file, line, whether the SDK marked it as the app's own), the level, whether it was caught, and
  the names of the platform, SDK, release and environment.
- **Never kept, whatever the SDK sent:** `vars` (local variables), `context_line` / `pre_context` / `post_context`
  (source lines), `abs_path`, `breadcrumbs`, `user`, `request`, `tags`, `extra`, `contexts`, `server_name`, `modules`.
- **Scrubbed, on a best effort:** what is kept is text the app wrote, so the forms that most often hold something
  private are taken out of it.
  - A message (`scrub`): an address with a scheme, or a host with a path, becomes `<url>`; a query string
    `?<query>`; what a secret-named setting is set to `[redacted]`, whole, whatever its length (`token=`,
    `api_key:`, `Authorization: Bearer`, `accessToken=`, `AWS_SECRET_ACCESS_KEY=`, `"password": "..."`, `Cookie:`);
    a signed token (a JWT) with no name in front of it `[redacted]`, whole; an e-mail address (also with `%40`)
    `<email>`; the path up to the name in a home directory `~`: `/Users/<name>` and `/home/<name>` at a path's root
    or under a mount (`/mnt/c`, `/Volumes/<name>`, `/var`, `/usr`, `/export`, `/data`), written as these are (also
    with the slashes escaped as JSON may write them, `\/home\/<name>`), and `C:\Users\<name>` or `D:\home\<name>`
    in any case, with single or doubled backslashes, forward or mixed slashes, or on a network share
    (`\\server\Users\<name>`). A route such as `/users/123` and a folder such as `/app/users/` are not home
    directories and stay.
  - A name (`scrubName`: the type, a function, the release, the environment, the platform, the SDK): addresses and
    home directories only, so a version such as `app@2.1.0.dev1` stays what it is.
  - A frame's file (`filePath`): a relative path, which is what an SDK normally sends, keeps its last six parts. An
    absolute one keeps its last four: with `~` for its home directory; else without its drive or network share
    and the folder under it (`D:\Marco\app` is kept as `app`), or without its volume's or mount's name
    (`/Volumes/<name>`, `/mnt/<name>`, `/media/<user>/<name>`; the folder under that is kept); a path on the
    system's own disk (`/app/routes/index.js`, what Node sends) as it is, so two files with one name stay two
    places. A query is cut from any path, and a fragment after a file's ending. An address (any scheme but `file:`
    and a bundler's; a `blob:` of one, and one with no scheme, `//cdn.example.com/app.js`) keeps its path only (never the host, the query or the
    fragment), with the folders that name one thing as `:id`; a page's own address (an inline script, a web view's
    `capacitor://` page) is kept as `(page)`. An address is taken apart by hand, never by the URL parser, whose time
    grows with the square of a long host's length. A bundler's path (`webpack:`, `webpack-internal:`, `turbopack:`,
    `rollup:`, `ng:`; `webpack:///./src/store/index`) is read as the project's own, with no file ending needed,
    unless it is a file's whole path; a `file:` address may name a drive where its host would stand
    (`file://D:/...`, `file:///C|/...`); and a dev server's path to a file outside the project (Vite's
    `/@fs/Users/<name>/...`) as that file's path.
  - Each of the three is applied until a pass changes nothing (six passes at most; ordinary text takes one), so
    what the route made reads the same when the dashboard's code checks it again, and the place always names the
    file as the stack does.
  - No pattern finds everything, and some take out more than they should. Known misses: a secret with a comma, a
    semicolon or an ampersand in it keeps what follows that character; a home directory written in another case
    than its system's (`/users/marco`), behind a compiler's flag (`-I/Users/marco`), under a mount not listed
    above (`/nfs/home`, `/cygdrive/c/Users`) or on a share written with forward slashes (`//server/home/<name>`); a
    name in a folder on the system's own disk (`/data/marco/x.py`) or under a volume (`/Volumes/Ext/Marco/`); a host
    with a path whose last label is a file's ending. Known overreach: the word after `token:` or
    `password:` in an ordinary sentence ("Unexpected token: punc"), a route under `/home/`, a name shaped like a
    host with a path (`com.example.app/...`, a Go package's path), which costs that message a word or the place of a
    logged message some detail, nothing else. Whoever holds a project key can also write anything into these
    fields on purpose; nothing kept is shown outside that app's own dashboard.
- **Bounded work:** an SDK does not cut an exception's text, so the first 2,000 characters of any string are looked
  at, every pattern's repeats have a limit (a run of slashes too) and a pattern starts once in a run of the
  characters it reads, an event's JSON is parsed only up to 1 MB (Sentry's own limit; a larger one is passed over:
  an SDK that sends a very large local variable loses that error, though it gets its 200) and one event at a time,
  and only header lines are parsed before the key is known to be an app's. Measured on the development Mac (Node
  25): the slowest string found by three searches over repeated pieces (two of them a reviewer's) takes under 2 ms,
  and an envelope of 10 events with 30 frames each, every field that string, 80 to 130 ms for the route and the
  dashboard's code together. Two inputs took 2 s before they were fixed: a run of 2,000 slashes (now 15 ms) and a
  web address whose host is 2,000 characters that are not ASCII (now 2 ms). `test/sentry.test.ts` times those
  envelopes.
- **Where:** D1 only (`dashboard.ts` `aggregate`): the counters `errors`, `error_type` and `error_issue`, and one row
  per kind of error (its type and place) in `errors` with the latest one's message and frames. Nothing is written to
  R2, so errors are not in the export, are never forwarded, and are never read for the model's evaluation. Only this
  route's batches are read for errors: an `error` event in a batch posted to `/v1/events` is passed over like any
  event the dashboard does not know (that batch goes to R2 as sent, as every batch does).
- **Whose:** the app whose project key the DSN names (an [extra key](#extra-keys-two-apps-merged-into-one) counts as
  its app's). A key that is no app's gets 403 and nothing is kept. A database that fails during that lookup, for
  the app's own key or an extra one, gets 503 with `Retry-After`, never 403, and the failure is not remembered.
- **Twice:** an envelope sent again is counted once (the event's id is the batch's page-load id). Two copies handled
  at the same moment can both be counted, as with any batch's plain counters.
- **Limits:** 1 MB as sent, 4 MB decoded (checked while decoding), 100 items and 10 events an envelope; `LIMIT` per
  client address, then `SESSION_LIMIT` (30 per 60 s) per app and address, keyed by a hash. Over either: 429 with
  `Retry-After: 60`, which an SDK obeys, so an app stuck in an error loop stops sending for a minute at a time.
  Envelopes that are skipped (transactions, sessions) count toward the address's ceiling too: an app that sends more
  than 20 a second from one address is told to back off, errors included, so keep tracing off or sampled.
- **How long:** a kind of error 90 days after it was last seen, on every plan, and with its app or account. The
  counters keyed by its text (`error_type`, `error_issue`) are deleted 90 days after their day on every plan too:
  a plan's longer history keeps only the plain count of errors a day, which holds no text. A key stays known to
  other isolates for up to 5 minutes after its app is deleted; what arrives then, counters included, is deleted by
  the next daily sweep (the state that tells a resend apart holds the event's hashed id and no text). An app keeps its latest 200 kinds, and a project key
  is public, so someone who has it can push real ones out with made-up ones (as with the latest detections). The
  counters keyed by a type or a place have [the limits of every counter](#what-one-key-can-add): 200 types and 500
  kinds a day, the rest under `(other)`; a listed kind whose count is in there shows 1.
- **Compression:** `gzip`, `deflate` and `br` are decoded with `DecompressionStream` (sentry-python sends Brotli when
  that package is installed, gzip otherwise; workerd 1.20261127.1 decodes both). `zstd` is refused with 415.

The dashboard lists them under Errors, on the overview and in Problems: one card per kind with how many in the
period, the latest message, the place and the stack. They are a fact the app reported, never a model finding, so they
are never counted as problems or detections. Like every list of problems, the cards come with the `problems`
entitlement (every plan); a plan without it sees how many there were. `GET /api/projects/<secret>` and the account's stats carry them as
`errors` (the kinds seen in the period, the latest first, at most 50) and `totals.errors`.

Not there: grouping by anything but type and place, more than the latest message and stack per kind, alerts,
source maps and native symbols (a minified or native stack is listed as sent), the `genclass` command's views and the
email reports.

Checked with the SDK itself on 2026-11-29: `sentry-sdk` 3.0.1 on Python 3.12, with only its DSN pointed at this
worker under `wrangler dev` (workerd 1.20261127.1). Its eight uploads (gzip, the SDK's choice without the `brotli`
package) were all answered 200 and the seven events in them listed: an error nothing caught on the main thread and
one in a worker thread, `capture_exception`, `capture_message`, and, with the logging integration's `event_level`
set, two `logger.error` lines as one kind and a `logger.exception`; the eighth upload, a `log` item, was skipped.
The SDK had attached local variables, source lines, absolute paths, the machine's name, `sys.argv` and the module
list; none of them was in the local database afterwards, nor any object in R2. Not run: the SDK with the `brotli`
package installed (Brotli bodies were checked with Node's encoder), an SDK for another language, and a Qt event loop.
An independent review before the merge found the first version's patterns slow on long text and its scrubbing
missing common forms (Windows paths as Python quotes them, home directories off the root, hosts without a scheme);
`test/sentry.test.ts` now holds each of those cases, a time bound, and the check that scrubbing twice changes nothing.

## The platform: errors, traces, logs and monitoring

`src/platform/` (AGENTS.md rule 15; PRIVACY.md "Errors, traces, logs and monitoring"). `model.ts` is the one place
that decides what is kept of a record; every way in goes through it before a store sees anything.

**Ingest routes.** genclass.dev sends only `/api/*` (and the page paths in `wrangler.toml`) to this worker, so the
addresses an app uses there are the ones under `/api/`.

| route | what | code |
|---|---|---|
| `POST /api/v1/ingest` (also `/v1/ingest`) | `genclass-ingest/1`: the runtime's monitor chunk, `@genclass/node`, the Python package | `ingest.ts` `INGEST_PATH` |
| `POST /api/v1/otlp/v1/traces`, `/logs`, `/metrics` (also at the root, under `/api/`, `/otlp/` and `/api/otlp/`) | OTLP over HTTP, protobuf or JSON; `OTEL_EXPORTER_OTLP_ENDPOINT=https://genclass.dev/api/v1/otlp` | `ingest.ts` `OTLP_PATH`, `otlp.ts` |
| `POST /api/<number>/envelope/` and `/store/` | a Sentry SDK whose DSN names the app's project key; also passed on unchanged to the app's own Sentry when its owner saved a DSN | `collector.ts` `sentryIngest`, `sentry-items.ts`, `upstream.ts`, `sentry-tee.ts` |

The formats and what is kept: `docs/platform/PROTOCOL.md`. The reads (the account, a private link, the `genclass`
command from `CLI_PLATFORM_FROM`, CI with the app's secret key): `docs/platform/API.md` and `api.ts`. The
dashboard's views of it all: `ui.ts`. Alerts: `alerts.ts`.

**Migrations** (apply them in order with `wrangler d1 migrations apply`, as above):

| migration | tables | written by |
|---|---|---|
| `0053_issues.sql` | `issues`, `issue_counts`, `issue_events`, `issue_overflow` | `issues.ts` |
| `0054_traces.sql` | `traces`, `trace_parts`, `trace_links`, `trace_hours` | `traces.ts` |
| `0055_logs_metrics.sql` | `logs`, `log_quota`, `metric_points`, `metric_buckets`, `metric_series`, `metric_usage` | `logs.ts`, `metrics.ts` |
| `0056_monitors_releases.sql` | `monitors`, `monitor_runs`, `releases`, `release_sessions`, `release_hours` | `monitors.ts`, `releases.ts` |
| `0057_sourcemaps.sql` | `sourcemaps` (the maps themselves are in R2 under `sourcemaps/<token>/`) | `sourcemaps.ts` |
| `0058_perf.sql` | `perf_hist`, `perf_causes`, `perf_releases`, `perf_keys` | `perf.ts` |
| `0059_platform_settings.sql` | `platform_settings`: the app's Sentry DSN, sealed with `INTEGRATIONS_KEY`, and the one-time copy of `errors` | `upstream.ts` |
| `0060_platform_alerts.sql` | `platform_alerts`: each alert's quiet period | `alerts.ts` |
| `0061_session_state.sql` | `session_state`: a Sentry session id's digest, 3 days | `releases.ts` |
| `0062_platform_usage.sql` | `platform_usage`: what each app wrote today (a day and five numbers), 3 days | `usage.ts` |

**Crons** (`wrangler.toml` `crons`, `src/index.ts`):

- Every minute (`* * * * *`, `lifecycle.ts` `MONITOR_CRON`): `platformMinute` checks jobs whose check-in is late,
  runs that never ended and uptime checks that are due (`monitors.ts` `sweepMonitors`), then `alerts.ts`
  `monitorAlerts` sends what changed.
- Every hour (`7 * * * *`, with `reportSweep`): `platformSweeps` deletes traces, log lines, metric points and unused
  source maps past their retention. Each of these sweeps deletes at most a fixed number of rows per call across every
  app (`SWEEP_ROUNDS` calls per run), so one daily run could fall behind what apps may write; 25 runs a day can delete
  12.5 million log lines and 5 million traces and metric point rows. `wrangler.selfhost.toml` has this trigger too; a
  collector whose `crons` list drops it runs them daily only, at most 500,000 log lines and 200,000 traces and metric
  point rows a day.
- Daily (`17 3 * * *`, with the rest of the daily work): `platformRetention` deletes each store's rows past their
  retention (`lifecycle.ts` `KEEP_DAYS`), `platformSweeps` included, and `alerts.ts` `dailyAlerts` sends the
  page-speed and request-time regressions, then deletes `platform_alerts` rows past their quiet periods (a job's or an
  uptime check's 30 days after its last change; its recovery is still told once when it comes later). Every task of
  the daily run goes to its end; the run fails afterwards when one of them failed.

Deleting an app runs `lifecycle.ts` `forgetPlatform`: every store's rows, its source maps, its settings row and its
alert rows.

**On this machine.** `node telemetry-worker/scripts/local-collector.mjs [--port 8787] [--name "My app"]` serves the
worker's own code (bundled with esbuild, as Wrangler bundles it) on 127.0.0.1, with `node:sqlite` in place of D1
(every migration applied in order) and memory in place of R2. It creates one app and prints one JSON line with its
port, origin, project key, secret, dashboard address and Sentry DSN; nothing leaves the machine and nothing is kept
after it exits. The benches (`bench/sentry/`, `bench/otel/`) and the SDKs' end-to-end runs use it; as a module,
`startLocalCollector()` also gives `sql()`, the R2 stand-in's objects and `tick(cron)` to run the scheduled handler.

## Reports by email

A GenClass report about an account's apps goes to the account's email, once that address is confirmed
([Confirming an address](#confirming-an-address)), on the schedule it chooses, and an alert goes
out as soon as the hourly run sees a critical (P0) problem (the owner's request, 2026-11-13). `src/report.ts` builds
it (data, priority rules, the model's summary, signed links, sending), `src/report-email.ts` renders it (subject, HTML,
text), `src/report-sweep.ts` is the hourly run, `src/report-routes.ts` the pages and the settings API.

- **Schedule.** `accounts.report_every`: `hourly`, `daily` (the default, NULL), `weekly` (Mondays), `monthly` (the
  1st) or `off`; daily, weekly and monthly go at 13:00 UTC. The cron `7 * * * *` runs `reportSweep`: an account with
  no `report_next` gets its next slot and nothing is sent that run; a due one is claimed (report_next moved on in one
  statement) and sent. An hourly report is sent only when something critical or important is listed (not from recordings alone), or the last
  hour had a problem. A report with nothing measured in it (no app has sent data yet and every item is a setup step,
  "add your first app" or "no page has reported yet", or a new browser sign-in) is a setup reminder, and reminders
  taper off: the first always goes,
  then at most two more, at least 60 hours apart, within eight days of the account's last setup step (the account or
  its newest app was made); on the daily schedule that is the 1st, 4th and 7th day. After that nothing is sent until
  an app sends data or another app is added (`setupOnly`, `setupReminderDue`); the slot keeps moving, so the report
  starts by itself. Before 2026-12-11 the reminder went every day for as long as the account existed, and the same
  email every day to someone who has not set up is what inboxes learn to file as spam. Alerts, "Send me one now" and
  the preview are not reminders and are not held; neither is an important account event before any data (a terminal
  signed in, a passkey added, the password changed), which is a report and goes on its day. A reminder has its own
  layout (`src/report-email.ts`, "the setup reminder"): its subject is the step ("Add your first app to GenClass",
  "Connect Shop to GenClass"), then one button, the steps, what is found and what went well in the report's own words, in a
  panel labelled as an example and not the reader's data, a line that says it is sent at most three times, and a footer
  with "Stop these emails". No date, no schedule to choose, no security section: a new browser sign-in is one line. Period: hourly and daily the last 24 hours, weekly 7 days, monthly
  30, cut to what the app's plan shows.
- **What is in it, in order.** The model's summary (src/suggest.ts modelText; an hourly report asks at most
  every 6 hours), critical and important items with a prompt for a coding agent each (not for an app on a plan
  without the `prompts` entitlement, Free from 2026-11-30 until version 10: its items keep what, where and how often, lose the prompt,
  and one line says which plan has them; setup items and the "stopped sending data" check keep theirs, and the model
  is told to say no fix when no app on the account has them), the apps' numbers against the
  period before, the pull requests the GitHub App reviewed on linked repositories, visitors (a plan with visitor analytics), security and
  unusual activity (new terminals, passkeys and password changes on the account; request storms, odd behaviour and
  traffic that tripled; no IP addresses, none are stored), setup (no data yet, no data for 3 days, the model failing
  to load, an app past its plan's apps, GitHub not connected), worth a look, the last `genclass suggest` answer, and
  "Upgrade your website design" (measured contrast and layout checks, the suggest answer's designs with their prompts,
  and three sites to learn from that day, one of them 3D, `SHOWCASE`). A locked app (past its plan's apps) gets its
  setup item only. Until version 10 an app on Free got its totals, its setup items and the P0 rules on its hours
  (silent, spike), and the email had Pro's box with the trial.
- **Priorities** are rules in `appItems`, tested in `test/report.test.ts`: P0 a failing endpoint 3 times, a duplicate,
  race or failure on a payment page (checkout, pay, billing, cart, order, subscribe, invoice), a blank page, a page that
  stopped taking clicks or scrolling (3 times), an app silent for 6 hours after 36 page loads spread over at least 12 of the 18 hours before,
  problems in the last two hours at least 10 and 4 times the usual; P1 the app's own bugs (duplicate, stale,
  conflict, broken state), a failing endpoint, visible checks (invisible text, controls out of reach, covered
  dialogs, stalled requests, broken images, template text), rage clicks, setup items, and a JavaScript error in
  recordings that two visits met or after which one left or tried again; P2 the rest. No model adds an item or makes
  one critical; a problem Cluks saw stop a visitor in a recording is at least P1.
- **Order and the cosmetic line** (`test/report-useful.test.ts`): inside a priority, what Cluks saw stop a visitor,
  then what breaks, then what slows. An item from recordings says what visitors met, how many left, and opens the
  recording there. Cosmetic checks share one line with their names and counts and are in no count of the subject or
  the headline. A web address in an error's message is cut to its path, and the summary's model never gets the
  message. What only recordings show never sends an hourly report by itself.
- **Names from the site.** Pages, kinds and elements come through `src/names.mjs`: anyone with an app's public key can
  send one. The subject and an alert's headline name the problem and never a page (`Item.bare`), a page is a path of a
  few words (at most 60 characters) or "(unusual page name)", and each prompt lists its pages under a line that says they are data
  (`test/forged-names.test.ts`).
- **Alerts.** After the reports, the run reads the 24-hour stats of up to 60 apps that sent something in the last 30
  hours and emails each account its P0 items that no email told it about in the last day (`report_alerts`, per app
  and rule). An account whose report went out in that run gets no alert; a report marks its P0 items as told.
- **Firsts and round numbers** (`src/milestones.ts`): the first purchase, the first visit from ChatGPT, then 10, 100
  and 1,000, each told once and at most one email an account a day, to accounts with alerts on whose reports are not
  off. A report that goes out marks the ones it shows as told; what it had no room for is told on its own. A first is
  dated by its visit, and one found more than 48 hours late is not told. Of several steps of one count only the highest
  is named.
- **Limits.** At most 30 emails an account a day (`report_sends`), 5 test reports a day ("Send me one now"), 25
  reports a run, 4 built at once.
- **Links.** The email's links to change how often, to unsubscribe (`List-Unsubscribe` with one-click
  `List-Unsubscribe-Post`) and to open a prompt (`/account/report/prompt`, Copy, Open in Claude Code or Codex) carry
  an HMAC from a key derived from `INTEGRATIONS_KEY`. Without that secret there are no such links: the email says to
  change it on the account page and the prompts are only in the email's text.
- **Sending.** The `[[send_email]]` binding `EMAIL`, allowed to send only as report@genclass.dev (genclass.dev is
  onboarded: `npx --yes wrangler@4 email sending list`); replies go to mehar@genclass.dev. `wrangler dev` simulates
  it. A self-hosted collector has no such binding and sends nothing.

### Confirming an address

`src/report-confirm.ts` (migration 0045, tests `test/report-confirm.test.ts`). Anyone can sign up with anyone's
address, and before migration 0045 that person then got the reports, alerts and reminders of the stranger's account, whose
app names the stranger wrote. Now a typed address gets one kind of email until its mailbox says yes.

- **One gate.** `mailOf` answers whether an account's address may be written to: `ok` when Google vouched for it
  (`email_verified`) or its mailbox confirmed it (`report_address` equals the address), else `unconfirmed`, `stopped`,
  `blocked`, `none` or `unknown`. `sendReport` asks it right before every send (reports, alerts, setup reminders, "Send
  me one now"), `src/move.ts` before both of its emails and `src/stripe.ts` before a trial's reminder; the hourly run also leaves such accounts out of its queue,
  so they take no place in it. A new sender must ask it too. Not gated, because they do not write to an account:
  `src/unsubscribe.ts` and `src/sales.ts` write to GenClass's own inboxes. Receipts are Stripe's.
- **The email.** One of two fixed texts: no app or account name, and not the address. "Confirm your email address for
  GenClass" when the address is typed or the button is pressed; "GenClass reports are paused until you confirm your
  email address" at a slot, for an account that may have had reports until then. Sent by itself once per account: at
  sign-up, when a password brings an account its first address, or at an older account's next slot in place of its report
  (under the 25 a run; weekly and monthly ones on the first day at 13:00 UTC). One that could not be sent, or that met
  the mailbox's limit at a slot, is tried again at a slot of a later day: one try a UTC day, 3 in all (`CONFIRM_TRIES`),
  counted under the account's own key. After that the button on `/account` and `/account/report` sends it.
- **One mailbox.** `mailboxOf` writes the known ways to one mailbox the same: capitals, a +tag, Gmail's dots and
  googlemail.com, Proton's dots, hyphens, underscores and other domains, Fastmail's anything@name.fastmail.com. It
  cannot know that a whole domain is one mailbox (a catch-all). Every comparison goes by `mailboxHash`, kept in
  `accounts.report_mailbox` and `unsubscribes.mailbox`; the hourly run fills it, 100 rows of each a run, and a reader
  works it out itself for a row without it.
- **Limits** (`report_confirm_sends`). 3 a UTC day per account and per mailbox, 6 per mailbox in 30 days. For a domain that
  is not in the list of large mail providers (`PROVIDERS`), 10 a day and 60 in 30 days: this is what bounds a catch-all.
  A confirmed one is taken off the domain's count, so a company whose people confirm never meets it; a stranger who signs up
  with ten made-up addresses of a company can still use up its day, and its people are then told to try tomorrow. The
  one question of an older account at its slot does not count for the domain. An email that is refused by one limit
  counts for none of the mailbox and the domain, and neither does one that failed; the account's own count keeps the
  failed ones and a slot's refused ones, as its tries.
- **The unsubscribe page.** An address in `unsubscribes` is not asked by GenClass itself: its page says "We will not write
  to you again". That page does not stop reports, so an older account whose address is on the list would lose them with
  no way back: the account's button sends its mailbox the question, once in 30 days whichever account asks.
- **The link** (`/account/report/confirm`) holds the account, when it was made, a hash of the address and the mailbox's hash,
  signed together: another address voids it, and it confirms for 7 days. A GET changes nothing, since mail scanners open
  links; the page's buttons post. "This wasn't me" has no end and needs no account: signing up with somebody's address and
  deleting the account leaves that person their button. The signature is only ever in that email, never in an answer to a
  signed-in session.
- **It is about email only.** Confirming never sets `email_verified`, and sign-in and linking never read it. Otherwise a
  stranger could sign up as a victim, have the victim press Confirm, and share the account with the victim's later
  Google sign-in.
- **A stop holds.** An unsubscribe or "Never" from an email's link sets `report_stopped`: a session, and the token its
  own preview shows it, get 409; only a confirmation from an email sent after the stop starts the emails again. This is
  so for a Google address too. "Never" chosen on `/account/report` is the account's own and can be taken back there.
- **"This wasn't me"** keeps `mailboxHash` in `report_blocks`: no account with that mailbox is written to again, the
  person's own account with Google included. So the page names that account before the button and after it, and `/account`
  says at the top why nothing comes. To lift one at the person's own request, print the hash and delete that row (their
  account then says "stopped", and they confirm from the link its button sends):
  `node -e 'const e=process.argv[1];console.log(require("node:crypto").createHash("sha256").update("genclass-mailbox:"+e).digest("hex"))' <mailbox>`,
  where `<mailbox>` is what `mailboxOf` makes of the address: in lower case without a +tag; for Gmail also without dots, at
  gmail.com; for Proton without dots, hyphens and underscores, at proton.me.
- **Without `INTEGRATIONS_KEY`** no link can be signed, so a typed address is never written to (503 on the button).

| route | who | what |
|---|---|---|
| `GET /account/report` | browser session | how often, alerts, Send me one now, Preview |
| `GET /account/report/preview` | browser session | the email as HTML (nothing sent, no summary) |
| `GET`, `POST /api/account/report` | browser session (+ Origin) | `{ every, alerts }` |
| `POST /api/account/report/test` | browser session + Origin | sends this account's report now; 409 until the address is confirmed |
| `POST /api/account/report/confirm` | browser session + Origin | sends "confirm your address" again |
| `GET /account/report/confirm?a=&i=&d=&m=&t=` | that email's signature | Confirm this address, and This wasn't me; a GET changes nothing |
| `POST /api/report/confirm`, `POST /api/report/not-me` | that email's signature | the link's `{ a, i, d, m, t }`, a form or JSON; not-me also when the account is gone |
| `GET /account/report/email?a=&t=[&every=]` | the email's token | the same choice and Save; a GET changes nothing |
| `POST /api/report/settings` | the email's token | `{ a, t, every, alerts }`, or `{ a, t, again }` for a new confirmation email; a form or JSON |
| `POST /api/report/unsubscribe?a=&t=` | the email's token | one click: reports and alerts off (a GET opens the page) |
| `GET /account/report/prompt?q=&s=` | the prompt's signature | the prompt, Copy, Open in Claude Code or Codex |
| `GET /account/from-karan?a=&t=` | the token in Karan's emails | the page that stops them ([Emails from Karan](#emails-from-karan)): one button |
| `POST /api/founder/stop?a=&t=` | that token | one click: no more of them; reports go on |

A terminal's session is refused on all of them.

### Migration 0020 (`migrations/0020_reports.sql`)

Five columns on `accounts` (`report_every`, `report_next`, `report_sent`, `report_alerts` default 1, `report_model`)
and two tables (`report_alerts`, `report_sends`). Additive. Apply it before the deploy:
`CLOUDFLARE_ACCOUNT_ID=144bd5f5270b51dbe7faf46227a154f0 npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`.
Until it is applied the routes answer "reports are unavailable" and the hourly run sends nothing. The first run after
the deploy gives every account with an email its next 13:00 UTC; the first reports go out then.

### Migration 0045 (`migrations/0045_report_confirm.sql`)

Four columns on `accounts` (`report_address`, `report_asked`, `report_stopped`, `report_mailbox`), one on `unsubscribes`
(`mailbox`) and two tables (`report_confirm_sends`, kept 31 days, and `report_blocks`, kept for good). Additive. Apply it before the deploy, with
the command above. Until it is applied everything is sent as before it, to unconfirmed addresses too. After it, accounts
with a typed address get the confirmation email at their next slot in place of a report, 25 an hour. Their alerts stop at
the deploy, up to a day before that email. The migration can stay after a rollback of the worker, but the older code
writes to unconfirmed addresses again, those of people who were told that nothing is sent before they confirm: fix
forward instead.

### Emails from Karan

The first emails a new account gets are from a person: Karan, at karan@genclass.dev, plain text, written so that somebody
answers (owner request, 2026-12-25). `src/founder-email.ts` has the texts, `src/founder.ts` who gets which and when,
`src/founder-routes.ts` the page that stops them; `reportSweep` runs them last, once an hour.

| email | when | what it says |
|---|---|---|
| welcome | 20 minutes to 8 days after signing up | who he is, why GenClass exists, what are you building |
| stuck | 2 days later, no page has reported | the next step for that account: no app yet, an app, or an app whose code has GenClass in it |
| live | 3 days after the first page reported | page loads, the problem that stands out, and one thing they have not used (`genclass fix`, live fixing, recordings) |
| story | 7 days after "live" | how GenClass learned what a bug is |

- **Who.** Accounts made at or after `FOUNDER_EMAILS_FROM`, with a confirmed address (GitHub accounts have none), reports
  not off, not on genclass.dev/unsubscribe, and one account per mailbox. A Shopify store's owner gets no "stuck" and no
  terminal command.
- **How often.** Four at most, two days apart or more, 14:00 to 22:00 UTC, none in an hour that already sent the account a
  report, none after 45 days. In exchange these accounts get no setup reminder from report@.
- **What ends them.** A reply, the link in the last line (`List-Unsubscribe` one-click too), or reports turned off.
- **Replies.** `email()` in `src/index.ts` forwards mail to karan@ to `FOUNDER_INBOX` first, then notes the time of the
  reply. Its text is never stored. Out-of-office answers and list mail are not replies.
- **Numbers.** `scripts/founder-numbers.sql`: welcomed, replied, stopped, apps added and first data within 14 days, and
  paying, for the accounts since the emails and the 12 weeks before. The command is at its top.

On since 2026-12-26 at 05:00 UTC, for accounts made from then on. How they were turned on, in this order:

1. Migration 0050, before the deploy: `npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`. And
   genclass.dev's own `/privacy` says what PRIVACY.md says, since names are kept from the start date on.
2. Two secrets, never lines in this public repository: `npx --yes wrangler@4 secret put FOUNDER_ADDRESS`, the company's
   postal address on one line, for the last lines of every email (without it they would go out with no address), and
   `npx --yes wrangler@4 secret put FOUNDER_INBOX`, his own inbox, which must be a verified Email Routing destination.
3. With a deploy that has `email()` live and `FOUNDER_INBOX` set, point the Email Routing rule for karan@genclass.dev at
   this worker (`genclass-telemetry`), and send it a test. Earlier it would lose or refuse his mail. Until it is done
   replies reach him as before, but are not counted and do not end the emails.
4. Last, `FOUNDER_EMAILS_FROM` in `wrangler.toml`, the moment they begin, and deploy. That turns them on.

To stop them all, take `FOUNDER_EMAILS_FROM` out and deploy. The routing rule and the migration can stay.

### Migration 0050 (`migrations/0050_founder_emails.sql`)

`accounts.first_name` and the table `founder_emails` (one row per account and email, reply or stop; deleted with the
account). Additive. Until it is applied no email is sent and no name is kept; everything else works. Applied while
`FOUNDER_EMAILS_FROM` is unset, it stays empty: a first name is kept only for an account that gets the emails.

## Self-host the collector (private mode)

Telemetry sent to genclass.dev passes through GenClass: the maintainers can read every batch (README of the runtime,
TELEMETRY.md). An app that wants its diagnostics and dashboards to stay with it runs this same worker on its own
Cloudflare account instead. Nothing then reaches GenClass: pages send to the app's own collector, which keeps the
batches in the app's own R2 bucket and the dashboards in its own D1 database. Nothing is locked there:
`wrangler.selfhost.toml` sets `PLAN_GATES = "open"`, which gives every account the grant plan (visitor analytics,
export, forwarding, a year of history, members without a seat count, private repositories for the GitHub App). Leave
it out and the plans of `billing/plans.json` apply, with every account on Free.

[`wrangler.selfhost.toml`](wrangler.selfhost.toml) is the configuration for it: no genclass.dev routes, no site
binding, and the worker's own origin for dashboard links, cookies and passkeys. From `telemetry-worker/`, on any
Cloudflare account (the free Workers plan is enough to start; R2 and D1 have free tiers):

```sh
npx --yes wrangler@4 login
npx --yes wrangler@4 r2 bucket create genclass-telemetry
npx --yes wrangler@4 r2 bucket lifecycle add genclass-telemetry expire-events-90d events/ --expire-days 90
npx --yes wrangler@4 d1 create genclass-dashboard        # paste the database_id into wrangler.selfhost.toml
# set AUTH_ORIGIN, AUTH_RP_ID and DASHBOARD_ORIGIN in wrangler.selfhost.toml to the worker's URL
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote -c wrangler.selfhost.toml
npx --yes wrangler@4 deploy -c wrangler.selfhost.toml
curl https://genclass-collector.<your-subdomain>.workers.dev/v1/health
```

Then open `https://<your worker>/start`: it gives an app a token and a private dashboard link, and its snippets
already send to your worker. A collector whose origin is not genclass.dev names its own endpoint in every snippet it
shows (`src/pages.ts` ownEndpoint), through `GenClass.init` or `window.GENCLASS_CONFIG` (a meta tag may only name
same-origin URLs), and leaves out `npx @genclass/runtime@beta init` and `login`, which make their token at genclass.dev. In
an app wired by hand:

```ts
GenClass.init({ token: "gc_...", telemetry: { endpoint: "https://<your worker>/v1/events" } });
```

```html
<script>window.GENCLASS_CONFIG = { telemetry: { endpoint: "https://<your worker>/v1/events" } };</script>
<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0" data-token="gc_..."></script>
```

Accounts work on it as on genclass.dev (an email and a password, and passkeys; Google and GitHub with your own OAuth
clients, "Google sign-in" and "GitHub sign-in" above), and so do export and forwarding (`INTEGRATIONS_KEY`, "Owner
steps"). Updating is a `git pull` and the same `deploy` (new migrations first). `test/selfhost.test.ts` keeps the
configuration in step with `wrangler.toml` and the snippets pointed at the collector itself.

## Develop / deploy

```sh
cd telemetry-worker
../node_modules/.bin/vitest run --root .                              # unit tests (Node 22.5+ for node:sqlite)
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote  # new migrations first
npx --yes wrangler@4 deploy                                           # worker, routes, cron (wrangler login to the account above)
curl https://genclass-telemetry.mehar-144.workers.dev/v1/health
```

Local:

```sh
cd telemetry-worker
cp .dev.vars.example .dev.vars                                         # AUTH_ORIGIN, AUTH_RP_ID, DASHBOARD_ORIGIN for localhost
npx --yes wrangler@4 d1 migrations apply genclass-dashboard --local
npx --yes wrangler@4 dev --local --local-upstream localhost:8787
```

then open `http://localhost:8787/start` or `http://localhost:8787/signup`. `--local-upstream localhost:8787` matters:
without it wrangler rewrites each request's URL and `Origin` header to the first zone route (`http://genclass.dev`),
so every account write fails the Origin check with 403. `.dev.vars` (git-ignored) sets `AUTH_ORIGIN=http://localhost:8787`
and `AUTH_RP_ID=localhost`: passkeys work on `http://localhost` (browsers treat it as a secure context), and session
cookies drop `Secure` only on a plain-HTTP localhost origin. Google and GitHub need their own development OAuth
clients there (callback `http://localhost:8787/auth/<provider>/callback`); without them only passkeys are offered.

The CLI talks to this local worker with `GENCLASS_HOST=http://localhost:8787` (exactly `AUTH_ORIGIN`: the CLI only
opens a sign-in link and only shows a dashboard link that is on the host it talks to), for example
`GENCLASS_HOST=http://localhost:8787 node packages/runtime/bin/genclass-runtime.mjs login --no-browser`, then open
the printed link, sign up with a passkey and approve the code. The credentials file holds one session, marked with
its host, so this replaces a genclass.dev session saved on the same machine (sign out of that first, or set
`XDG_CONFIG_HOME` to a scratch directory for the local run); `logout` with the same `GENCLASS_HOST` ends it.

There is no `wrangler r2 object list`; list keys with the Cloudflare API
(`GET /client/v4/accounts/<id>/r2/buckets/genclass-telemetry/objects?prefix=events/`) or the dashboard, then
`npx --yes wrangler@4 r2 object get "genclass-telemetry/<key>" --remote --file out.gz`.

### Delete a project

With the token (`gc_...`), or find it by name with
`npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "SELECT token, name, created FROM projects WHERE name = 'My app'"`:

```sh
T=gc_XXXXXXXXXXXXXXXXXXXXXX
npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command "
  DELETE FROM daily WHERE token = '$T'; DELETE FROM hourly WHERE token = '$T';
  DELETE FROM recent WHERE token = '$T'; DELETE FROM sessions WHERE token = '$T';
  DELETE FROM errors WHERE token = '$T'; DELETE FROM visits WHERE token = '$T';
  DELETE FROM milestones WHERE project_id = (SELECT id FROM projects WHERE token = '$T');
  DELETE FROM integrations WHERE project_id = (SELECT id FROM projects WHERE token = '$T');
  DELETE FROM event_batches WHERE token = '$T';
  DELETE FROM projects WHERE token = '$T';"
```

What the platform keeps for the app (migrations 0053 to 0062: issues, traces, logs, metrics, monitors, releases, page
speed, settings) goes with the next daily run, which deletes it for every key that is no project's any more
(`src/platform/lifecycle.ts` forgetOrphans); its uptime checks stop then too, so when they must stop at once, delete the
app from its page instead, or run `DELETE FROM monitors WHERE token = '$T'` with the rest.

The dashboard link then returns 404 and later batches with that token are stored in R2 only (the in-memory token cache
may keep aggregating for up to 5 minutes). Raw R2 objects under `events/` expire after 90 days; an app whose plan
includes export (every plan since version 10) also has copies, or the names of its batches, under `export/<token>/`, deleted with
`npx --yes wrangler@4 r2 object delete "genclass-telemetry/<key>" --remote` for each key the Cloudflare API lists under
that prefix.

### Test data and live checks

Every batch sent to the deployed worker lands in the same R2 bucket and D1 database as real data, and real data is
what the model is evaluated and trained on. A check against production therefore:

- sends session events whose `host` ends in `.invalid` (reserved, RFC 6761), such as `livecheck.invalid`. The admin
  dashboard (`site/src/admin.js`, `TEST_HOST`) already counts `*.invalid`, `localhost`, `*.local`, `*.test` and private
  addresses as test traffic and leaves them out of its numbers unless `?test=1`;
- sets the envelope's `runtime` to `0.0.0-check`, never a released version, so its R2 objects land under
  `events/dt=<day>/rt=0.0.0-check/...`, apart from real data (any training or evaluation pull skips `rt=0.0.0-*`
  and the `TEST_HOST` hosts);
- names a project it creates `... (throwaway, delete me)`, deletes it right after (above), and is listed below until
  it is gone.

Synthetic data still in production:

| when (UTC) | what | where | to delete |
|---|---|---|---|
| 2026-10-13, 05:55 to 05:56 | the `wave1/projects` collector check: project "wave1-projects live check (throwaway, delete me)", token `gc_E6MwmUvD7vB5lbPCjPubXP`, and two synthetic batches labelled runtime `0.2.1` / model `0.2.0`, host `wave1-check.invalid`, each with one made-up detection (its dashboard read back 2 sessions, 2 decisions, 2 detections) | D1 `genclass-dashboard`: the `projects`, `daily`, `hourly`, `recent` and `sessions` rows of that token; R2: 2 objects under `events/dt=2026-10-13/rt=0.2.1/model=0.2.0/`, mixed with real `0.2.1` data | D1: "Delete a project" above with `T=gc_E6MwmUvD7vB5lbPCjPubXP`. R2: list that prefix with the Cloudflare API, fetch the objects created 05:55 to 05:57, and delete the two whose lines carry that token (`npx --yes wrangler@4 r2 object delete "genclass-telemetry/<key>" --remote`). The admin dashboard already treats `wave1-check.invalid` as test traffic, but lists the project until its D1 row is gone. |
