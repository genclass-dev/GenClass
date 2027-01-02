# Platform build: status

The working record of the platform build (owner request, 2026-12-05: error monitoring, performance, tracing, logs,
metrics, check-ins, uptime, release health, alerting, server SDKs, Sentry and OpenTelemetry ingest, on top of what
GenClass already does). Updated as work lands. Branch `feat/platform-parity` in this repository (pull request
genclass-dev/GenClass#348) and in genclass-site (genclass-dev/genclass-site#169). On 2026-12-29 the local branch
`feat/platform-parity-refresh` brought this repository's half up to date with `main` (runtime 1.0.0, GenClass 1; last
merged at `6ed28a1a`) and was pushed to the pull request.

Nothing here is merged, deployed or published, and none of its migrations (0053 to 0062) has been applied anywhere.

## In short (2026-12-29)

**What GenClass does today, on `main`:** it runs in web pages. Errors of an app without a web page can only reach it
through that app's own Sentry SDK.

**The owner's rules for this build (2026-12-29):**

- It should work with every kind of app, and the product should become clearer, not more complicated, so that everyone
  can join.
- Setup uses GenClass's own code only: "NO we will not use sentry or any third party as part of our onboarding".

**How an app joins, by those rules:**

| app | GenClass's own code for it | state |
|---|---|---|
| web page | the runtime; `monitor: true` adds errors, page speed and traces | works in tests; a real browser run on 2026-12-06, not repeated since `main` was merged in |
| Node.js server | `@genclass/node` | works in tests, and in a real run into the collector on one machine; not published |
| Python server or script | the package in `sdks/python/` | works in tests, and in a real run into the collector on one machine; not published, needs a name |
| iPhone, iPad and Mac app | the kit in `sdks/apple/` | works in tests (a real program crashing on a Mac), and in an example app in the iPhone simulator, both into the collector on one machine; no physical device, no App Store build; not released |
| Android app | the kit in `sdks/android/` | works in tests, and in an example app's release build in the Android 17 emulator, renamed by R8, failing in 18 ways into the collector on one machine; no physical phone, no older Android, no Play Store build; not released |
| React Native, Flutter | needs GenClass's own SDK | not built |
| phone or desktop app that is a web page in a shell (Electron, Tauri, Capacitor) | the runtime, as in any web page | its safety rules already account for these (`docs/runtime/THREAT-MODEL.md`), but no run of a real one is recorded: to be tried |
| any other desktop app | needs GenClass's own SDK | not built |
| server in Go, Java, .NET or another language | needs GenClass's own SDK | not built |

The dashboard, the `genclass` command and `@genclass/mcp` read what those send: issues, traces, logs, metrics, scheduled
jobs, uptime checks, releases, page speed and source maps, with alerts by Slack, webhook and e-mail.

**Not said in public yet:** that GenClass works on mobile, on desktop or with every server. Its live fixing works in web
pages only; for every other app this branch reports, it fixes nothing.

**Our own SDKs need nobody else's code at run time** (checked 2026-12-29). `@genclass/node` has no `dependencies`, no peer or
optional ones, and imports only Node's own modules (`node:http` and the like). The Python package has `dependencies = []`
and imports only the standard library; its optional `genclass.django` file imports Django, inside an app that already
runs on Django.

**Python's name:** `genclass` on PyPI is an unrelated package by someone else (0.0.7, a class generator). The Python
package needs another name before it can be published.

## Continuation point

Last updated 2026-12-29. What is left, in order:

1. The owner reads this file, the diff of both branches and the decisions below, and decides each one.
2. Run what this Mac could not (see "Tested, and not tested"): the pull request's CI does most of it once the branch is
   pushed.
3. Then, in this order, nothing before the step above it: merge this branch; apply migrations 0053 to 0062; deploy the
   collector (step by step, with checks and the way back: `ROLLOUT.md`), then set `CLI_PLATFORM_FROM` in
   `telemetry-worker/wrangler.toml` and deploy again; release `@genclass/runtime` (the monitor), `@genclass/node` (first release, needs its npm trusted
   publishing set up like `@genclass/mcp`'s), the Python package (under a name that is free on PyPI), and only then the
   `genclass` CLI and `@genclass/mcp` (they name those packages; the MCP server's platform tools answer "not found" until
   the collector is deployed); bring
   genclass-site's branch up to date with its own `main` (not done here), correct its two `pip install genclass` lines
   (`docs/monitoring`) and take the Sentry and OpenTelemetry steps out of its setup pages (the list below), bump its `lib/` to the merge and build; deploy the site last, because its pages describe all of
   the above.
4. Not started, each needs a decision first: see the end of this file.

## The dashboard's menu waits for a design

The left menu and the product menus are `main`'s, unchanged. This branch's ten views (Inbox, Issues, Traces,
Performance, Logs, Metrics, Jobs and uptime, Releases, Source maps, Sentry) are built and tested, but no menu names them.
They wait for a simpler design, one list of problems for every kind of app, which the owner approves first. Do not add
menu items or screens before that.

Until then each view opens by its address on an app's dashboard: `#inbox`, `#pf-issues`, `#traces`, `#perf`, `#logs`,
`#metrics`, `#monitors`, `#releases`, `#sourcemaps`, `#sentry`. Alert e-mails and links between the views use the same
addresses. `telemetry-worker/src/platform/ui.ts` has the views, `telemetry-worker/src/pages.ts` the menu (`rail`, `menus`)
and the addresses (`VIEW`).

## Setup never names another maker's SDK

`genclass setup`, `init` and `connect`, and genclass.dev's Get started pages, never ask for Sentry or OpenTelemetry. The one
line that did, on a new app's dashboard ("Give its Sentry SDK this project's DSN"), left `main` with pull request
genclass-dev/GenClass#433 on 2026-12-29, and is gone here too.

**Changed on this branch (2026-12-29):** the lines an empty list shows told people to point a Sentry SDK or an
OpenTelemetry exporter at GenClass. They now name the runtime, `@genclass/node` and the Python package:
`telemetry-worker/src/platform/ui.ts`, `packages/cli/src/platform.mjs`, `packages/mcp/src/platform.ts`,
`packages/mcp/src/tools.ts`, and the READMEs of `packages/cli` and `packages/mcp`. So the command and the MCP server must be
released after those packages exist.

**Found and not changed, for the owner or the redesign:**

| where | what it says | from |
|---|---|---|
| `telemetry-worker/src/pages.ts` (Project Settings, API keys, "Sentry DSN") | the DSN to give the app's Sentry SDK | `main`, live; reworded here, because more is kept |
| `README.md` ("Error trackers and APM") | give the app's Sentry SDK the project's DSN | `main`, live; reworded here |
| `telemetry-worker/README.md` ("Errors from apps with no web page (Sentry SDKs)") | how to do it, for developers | `main` |
| genclass-site `main`: `site/src/pages/docs/error-tracking.html`, `compare/sentry.html`, `enterprise/security.html` | a server, desktop app or script sends its errors through its Sentry SDK | live today |
| `packages/cli/src/migrate.mjs`, with its lines in `cli.mjs`, `home.mjs` and `packages/cli/README.md` | `genclass migrate sentry`, for an app that has Sentry already | this branch |
| `telemetry-worker/src/platform/ui.ts` (the Sentry view, in no menu) | the DSN, the OpenTelemetry settings, the copy to the app's own Sentry | this branch |
| `packages/node/README.md` ("Already using OpenTelemetry?", "Already using Sentry?"), `sdks/python/README.md` ("Without this SDK") | how to point those at GenClass instead | this branch |
| `packages/cli/src/suggest/checks.mjs` (`genclass suggest`, an app with no error reporting) | "add the GenClass runtime, or add Sentry" | `main`, live |
| `docs/platform/PROTOCOL.md` section 6 | the formats the collector reads, for developers | this branch |
| genclass-site, this build's branch: `site/src/pages/docs/monitoring.html` (its introduction, "From Sentry or OpenTelemetry" and two answers), `compare/sentry.html` (its steps), `about.html`, `integrations.html`, `compare/logrocket.html`, `posthog.html`, `replay-io.html`, `datadog-rum.html`, `microsoft-clarity.html`, `site/public/llms.txt` | point a Sentry SDK or an OpenTelemetry exporter at GenClass, or that such apps are covered | this build's site half |

The code that reads what a Sentry SDK or an OpenTelemetry exporter sends is untouched. Whether it stays, for people who
already use those, is decision 11 below.

## Merging main in (2026-12-29)

- 250 commits of `main`, 27 files in conflict. Where both sides changed the same thing, `main`'s behaviour was kept, the
  dashboard's menu included.
- The ten migrations are 0053 to 0062. Nine of them were 0032 to 0040 first, and `main` had since used 0032 to 0034 (0035
  to 0040 stay unused) and gone on to 0051; they were then 0052 to 0061 until `main` took 0052 for its yearly prices, the
  same day. None was ever applied, so nothing else changes. Check `main`'s last number again right before merging.
- Found while merging, each fixed with a test:
  - The collector could have failed on start: a circle of imports (reports, sign-in, the platform's alerts, reports)
    left a function undefined. The alert rows' clean-up is now in its own file, `src/platform/alert-rows.ts`.
  - "Watch the recording" on an issue finds a recording by its id, also when it is past the list's first page.
  - `@genclass/mcp` had outgrown the plugin directory's 256 KiB limit for one file. It is built smaller now (261,162 of
    262,144 bytes after the third merge: about 1 KB to spare, so the next larger change to it needs room made first).
- Why the pull request's CI was red:
  - `@genclass/node`, a real fault: after a blocked event loop, the report could say `(none)` in place of the route. It
    depended on which of two timers ran first (21 of 40 blocks in a test with a 50 ms tick; none of 40 now).
  - Collector, a time limit: cleaning long texts took 7.6 s on GitHub's machine against a limit of 4 s. Two patterns were
    tried on texts they could never match. Skipping them there makes that part about 14 times faster, and 300,000 mixed
    texts came out the same as before.
- Found by a real run, not by a test: a Python app that set no service, release or environment reported each as the
  text "None", which made a release called "None". Fixed with a test.
- A second merge the same evening (`4650f203`), one conflict, in the runtime's changelog. `main` had learnt to turn the
  diagnostics off while a page runs (`GenClass.init({ telemetry: false })`), and the monitor would have gone on sending.
  It stops with them now and drops what it holds (`src/monitor/start.ts`, `test/telemetry-turned-off.test.ts`).
- A third merge the same evening (`540c5052`), two conflicts, both in text. `genclass issue` names Grok Build among the
  agents it can start, as `genclass fix` does on `main`.
- A fourth merge the same evening (`27dd9f40`), one conflict, in the comment at the top of `src/report.ts`. The new layout
  of the setup reminder is for scheduled reports only: the platform's alerts keep theirs.
- A fifth merge the same evening (`f833158c`), eight conflicts, all in documentation. `main` made the root README short and
  moved the long text to `docs/runtime/OVERVIEW.md`, where this branch's two passages (the monitor, Sentry SDKs of apps
  with no web page) are now. `genclass speed` takes `main`'s new period, `--range 180d`, and `main`'s new test of
  the samples in the docs (`docs-samples.test.ts`) reads `@genclass/node`'s README too.
- A sixth merge the same evening (`b1fa2f04`, yearly prices), one conflict in the billing page's script (both kept). `main`
  had taken migration number 0052, so this branch's ten moved up by one, and `ROLLOUT.md` says what the yearly prices need
  before a deploy.

## Tested, and not tested (2026-12-29, on one Mac, Node 22.23.4)

| checked | result |
|---|---|
| Collector tests | 2,623 passed, 2 skipped |
| Runtime tests, with the timing file | 3,354 passed, 17 skipped |
| `@genclass/mcp`, `genclass`, `@genclass/node` tests | 545, 450 and 134 passed |
| Python tests on 3.12, 3.13 and 3.15 | 147 passed on each |
| `@genclass/wrapped`, `playwright`, `sv` (unit), `nuxt`, `astro` tests (nothing changed in them) | 146, 342, 24, 8 and 10 passed |
| Type checks and builds of the runtime, MCP and Node packages | clean |
| Collector type check | one error, in `src/cluks.ts`: it needs a file that is generated at deploy; the same on `main` |
| All migrations in order, then errors from Node, Python and a Sentry envelope, an OpenTelemetry log line, the crons and the dashboard page | works (the real collector code, on this machine) |
| First load of the runtime with the monitor in it | +0.50 KB (`/auto`), +0.48 KB (main entry), under CI's 0.6 KB |

Not run, and why:

- Anything in a real browser (the runtime's visual and leaving-a-page suites, the MCP, Playwright and Svelte end-to-end
  runs, `bench/sentry/e2e-browser.mjs`): Chromium is not installed on this Mac. The monitor next to runtime 1.0.0 has
  therefore only been tested without a browser.
- `bench/sentry` and `bench/otel` with the published SDKs: last run on 2026-12-06.
- `@genclass/node` on Node 20 and 24, and Python 3.9 to 3.14: not on this Mac, but GitHub ran them on the pull request on
  2026-12-29 and they passed.
- Cloudflare itself: no deploy, not even a dry run, and no migration against a D1 database.

## Rules this build changes (each needs the owner's sign-off at review)

| rule | before | after |
|---|---|---|
| AGENTS.md rule 14, PRIVACY.md | of a Sentry envelope only errors are read, kept as type, message, place and 30 frames | every platform record is read and kept as `telemetry-worker/src/platform/model.ts` cuts it down (rule 15); the `errors` table and its counters are unchanged |
| AGENTS.md rule 14, PRIVACY.md | an envelope is never written anywhere but D1 | when the app's owner saves a Sentry DSN (in the browser, off by default), each envelope GenClass accepts is passed on unchanged to that Sentry project, once, with no retry; the DSN is sealed; it stops on a move or account deletion and is deleted with the app (`upstream.ts`, `sentry-tee.ts`) |
| AGENTS.md rule 8, TELEMETRY.md | the browser runtime sends decisions and counts, no page text | with `monitor: true` (off by default) and a project key, the monitor chunk also sends errors with their stack, page-speed measurements and request spans, scrubbed; every opt-out still applies |
| AGENTS.md rule 13, PRIVACY.md | e-mail alerts for reports' own rules | the platform's problem alerts (a new, returning or spiking error, a job that failed, missed or ran too long, a site down) also go by e-mail to the account's own address, at most once a day per app and rule; forwarding destinations (Slack, webhooks) get every alert kind, recoveries and page-speed regressions included; never a stack, a message, a key or an e-mail address (`alerts.ts`) |
| AGENTS.md rule 12 | a terminal reads the dashboard, the account and recordings | the platform's CLI routes have their own approval date (`CLI_PLATFORM_FROM`) |
| new AGENTS.md rule 15 | | the platform keeps what model.ts keeps and nothing else |

Not changed, and binding: rule 1 (observe never changes a request: no header is added, the trace link is read from the
response), rule 2 (the platform's checks are labelled measurements), rule 3 (nothing model-visible is touched), rule 5,
rule 7 (no new runtime dependency; the SDKs have none), rule 9.

## Done (committed, with tests)

| what | where | evidence |
|---|---|---|
| Record model and cleaners, the one place that decides what is kept | `telemetry-worker/src/platform/model.ts` | `test/platform-model.test.ts` |
| Ingest protocol `genclass-ingest/1`, Sentry and OTLP mappings, retention | `docs/platform/PROTOCOL.md` | |
| Issues: grouping (fingerprints, frames, messages), states, regressions, samples, trends | `src/platform/issues.ts`, migration 0053 | `test/platform-issues.test.ts` |
| Traces: spans by trace, keep rule, hourly budget, links between traces, slow and repeated-query checks | `traces.ts`, 0054 | `test/platform-traces.test.ts` |
| Logs and metrics with quotas and caps | `logs.ts`, `metrics.ts`, 0055 | `test/platform-logs.test.ts`, `test/platform-metrics.test.ts` |
| Monitors: job check-ins (crontab, interval, margins, max runtime, time zones), missed and late runs, uptime checks | `monitors.ts`, 0056 | `test/platform-monitors.test.ts` |
| Releases and sessions; Sentry sessions counted once each by id (one-way digest, 3 days) | `releases.ts`, 0056, 0061 | `test/platform-releases.test.ts` |
| Source maps: upload, R2 storage, symbolication, unused for 90 days deleted | `sourcemaps.ts`, `stack.ts`, 0057 | `test/platform-sourcemaps.test.ts`, `test/platform-stack.test.ts` |
| Page speed: vitals and route latency histograms with causes, ratings, regressions by release | `perf.ts`, 0058 | `test/platform-perf.test.ts` |
| OTLP over HTTP, JSON and protobuf (traces, logs, metrics) | `otlp.ts`, `protobuf.ts` | `test/platform-otlp.test.ts`; `bench/otel/e2e.mjs` with the published OpenTelemetry Node SDK, both encodings |
| Sentry envelopes: event, transaction, span (v1 and v2), log, metrics, session(s), check-in; Sentry 11's streamed vitals | `sentry-items.ts` | `test/platform-sentry-items.test.ts`; `bench/sentry/e2e*.mjs` with the published SDKs |
| Copy of each accepted Sentry envelope, unchanged, to the app's own Sentry project (owner's setting, sealed DSN, bound to the account that saved it) | `sentry-tee.ts`, `upstream.ts`, 0059 | `test/platform-sentry-tee.test.ts`, `test/platform-api.test.ts` |
| Ingest routes, the stores together, the minute and daily crons, deletion with the app (settings and alerts included), a move clears the old owner's DSN | `ingest.ts`, `stores.ts`, `lifecycle.ts`, `collector.ts`, `move.ts` | `test/platform-ingest.test.ts`, `test/move.test.ts` |
| The account's reads of the platform: overview (what is happening, breaking, what caused it, what was resolved, what needs attention), issues, traces, page speed, logs, metrics, monitors, releases, source maps, the Sentry copy; through the browser, the private link (read only), the CLI (`CLI_PLATFORM_FROM`) and CI writes (deploy marks, source maps) | `src/platform/api.ts`, `docs/platform/API.md` | `test/platform-api.test.ts` |
| Alerts: a new, returning or spiking error (fatal and error levels), a job failed, missed or timed out and its recovery, an uptime check down and up, a page-speed or request-time regression after a release; to Slack and webhooks, and problems by e-mail once a day per app and rule | `src/platform/alerts.ts`, 0060, `forward.ts`, `report.ts` | `test/platform-alerts.test.ts` |
| Dashboard views: Inbox, Issues (stack with source context, breadcrumbs, fix prompt), Traces (waterfall, checks), Performance, Logs, Metrics, Jobs and uptime, Releases, Source maps, Sentry; in no menu until their design is approved; recorded masked when GenClass records its own pages | `src/platform/ui.ts`, `pages.ts` | `test/platform-ui.test.ts` (happy-dom), `test/pages.test.ts` |
| `genclass` CLI: `issues`, `issue`, `resolve`/`ignore`/`reopen`, `traces`, `trace`, `speed`, `logs`, `monitors`, `releases`, `sourcemaps`, `migrate sentry` (and `remove` undoes it) | `packages/cli/src/platform.mjs`, `migrate.mjs` | `packages/cli/test/platform.test.ts`, `remove.test.ts` (against the collector in process) |
| `@genclass/mcp`: `genclass_issues`, `genclass_issue`, `genclass_trace`, `genclass_performance`, read only through the private link | `packages/mcp/src/platform.ts` | `packages/mcp/test/platform.test.ts` |
| Local collector: the worker's code on `node:sqlite` for end-to-end runs | `telemetry-worker/scripts/local-collector.mjs` | used by every `bench/sentry` script |
| Browser monitor, opt-in (`monitor: true`): errors with stacks, page speed with causes, request spans linked to the server's trace through `Server-Timing`, sessions; +0.50 KB first load | `packages/runtime/src/monitor/` | `test/monitor.test.ts`; RESULTS.md section 36; `bench/sentry/e2e-browser.mjs` in Chromium |
| `@genclass/node`: errors, traces (http, fetch, databases, queues), logs, metrics, check-ins, sessions, four measured checks; no dependencies; sends with `node:http(s)` on its own agent; default endpoint `https://genclass.dev/api` | `packages/node/`, workflow `sdk-node.yml` | its vitest suite (Node 20, 22, 24); `bench/sentry/e2e.mjs` |
| The Python package (`import genclass`, no name on PyPI yet): the same records; WSGI, ASGI, Django, DB-API, `logging`; standard library only; default endpoint `https://genclass.dev/api` | `sdks/python/`, workflow `sdk-python.yml` | `sdks/python/tests/` (its own tests only; no end-to-end run against a Sentry or OpenTelemetry Python SDK) |
| Side-by-side checks with the published Sentry SDKs | `bench/sentry/e2e.mjs`, `e2e-browser.mjs`, `browser-size.mjs`, `server-overhead.mjs` | tables in `bench/sentry/README.md` |

## Site and review

- genclass-site, branch `feat/platform-parity` (pull request #169): the Sentry, PostHog, LogRocket, Datadog RUM,
  Microsoft Clarity and Replay.io comparisons, the compare hub, `about`, `integrations` (a section for servers), the
  MCP guide, a new docs page `docs/monitoring`, the privacy page's new section and the claims ledger
  (`growth/claims-ledger.md`). Every comparison follows the owner's rule of 2026-12-06: GenClass's strengths first,
  described at the same level as the other product's, nothing claimed that the repository does not back.
- A review of the whole branch against `main` (correctness, privacy rules 8 and 13 to 15, the SDKs' safety inside the
  host app, docs against code) found 22 items; 17 held up. Each is fixed with a test, and each fix was reviewed again
  by someone who did not write it:
  - a job's or uptime check's recovery is still sent, once, after its failure's alert row was swept (30 days);
  - traces, log lines, metric points and source maps are swept every hour as well as daily (25 runs a day, also in
    `wrangler.selfhost.toml`), and one failing daily task no longer stops the others;
  - the private-name filter (identity, client address, headers, cookies, secrets) covers log attributes and metric
    tags from every source, not only Sentry's;
  - `@genclass/node`: an app whose own `uncaughtException` handler calls `process.exit` still gets its crash sent;
    a rejection the app's own listener takes is reported, and one it throws again is a crash;
  - Python: re-entrant locks, so a signal handler that logs cannot deadlock (checked with signal storms on Python 3.9
    to 3.14); `__wrapped__` on the DB-API proxies; a function-style `wsgi.file_wrapper` result is returned unchanged;
  - CLI: `migrate sentry` names only a variable that holds the DSN and reads Python's positional DSN; issue numbers
    follow the list's flag (`reopen 1 --resolved`); `sourcemaps upload --app` with `GENCLASS_SECRET_KEY` set exits 2
    (`key_decides_app`) instead of uploading to the key's app;
  - runtime monitor: a string the app throws, rejects with or reports is sent as `Non-Error value (string)`; only the
    browser's own message (a cross-origin `Script error.`) is sent as is;
  - docs: PRIVACY.md's trace attributes match `SPAN_ATTRS`; the SDKs' READMEs and CHANGELOGs say which options come
    from the environment (key, endpoint, service, release, environment).

## Not built yet (comparisons leave these out rather than say "no")

- SDKs of GenClass's own for React Native, Flutter, Windows and Linux desktop apps, Go, Java and .NET. Each needs one before such an
  app can join (the owner's rule of 2026-12-29: setup uses only GenClass's own code). The collector also reads what a
  Sentry SDK or an OpenTelemetry exporter sends; that is no way to join, and only the Sentry Node and browser SDKs and the
  OpenTelemetry Node SDK have been run end to end.
- For Apple apps: a run on a physical device, tvOS and visionOS builds, an App Store archive, the package's own
  repository (Swift packages install from a repository's root), and `npx genclass` adding the kit by itself.
- For Android apps: a run on a physical phone and on Android 6 to 16 (below 11 the system does not say how an app
  ended, so freezes it closed and memory that ran out are a guess there), names for an app's own C and C++ code, the
  package on Maven Central, and `npx genclass` adding the kit by itself.
- Profiling (no profile is read: Sentry's profile items are counted as skipped).
- Session Replay of Sentry's kind (GenClass has its own Live Watch and recordings, `docs/runtime/LIVE-WATCH.md`).
- OTLP over gRPC (HTTP only, JSON and protobuf).
- A `genclass releases deploy` command: CI marks a deploy with the dashboard's own `curl` line.

## Differences from Sentry, measured (`bench/sentry/README.md`)

- GenClass's browser first load (101 to 110 KB gzipped) is larger than `@sentry/browser`'s (31 to 97 KB): it is the
  whole runtime, not error monitoring alone. The monitor adds 0.50 KB to it and 9.2 KB later.
- A page with an uncaught error: Sentry 11 sends the session as `unhandled` (counted errored); the GenClass monitor
  counts it crashed.
- `@genclass/node` counts a session per request; `@sentry/node` also counts the process's own.
- Sentry's `Dedupe` sends one copy of an error repeated back to back; `@genclass/node` sends each, at most 100 errors
  and 2,000 spans per send.
- A request answered 5xx is a handled `RequestFailed` issue in GenClass (browser monitor only); its culprit is the
  message with its numbers evened out (`GET /api/fail answered 0`), cosmetic, kept for the older errors table's key.

- Server overhead (`docs/runtime/RESULTS.md` section 37; one Mac, not dedicated, medians of 5): as fast as the app
  answers, `@genclass/node` kept 70 to 82% of its throughput, `@sentry/node` 55% with errors only and 14 to 17% with
  tracing; at 1,000 requests a second its memory was 112 MB against 144 to 224 MB (71 with no SDK) and it started in
  about 60 ms against about 230 ms. CPU at that rate is within run-to-run noise of no SDK, except Sentry with tracing
  (about 3 times). Not measured: other machines, frameworks, a real network.

## Owner decisions before deploy

The main ones, in plain words:

1. **Does this ship?** It turns GenClass from "fixes bugs in web pages as they happen" into that plus error and
   performance monitoring for servers. It is a second product to run and support. Merging, applying the migrations,
   deploying and publishing each need a yes.
2. **Is it right to keep this much more?** Today, of an app without a web page, only its errors are kept. This would
   also keep how long its requests take, its log lines, metrics, jobs and uptime checks (the table "Rules this build
   changes", and PRIVACY.md).
3. **What is the Python package called?** `genclass` is taken on PyPI. For example `genclass-sdk`; whether a name is free
   has not been checked.
4. **Is Cloudflare on the paid Workers plan?** On the free one, some requests would go over its limit of database calls.
5. **Is a slightly bigger download fine for every app?** The runtime's first load grows by 0.50 KB also where the monitor
   is off, so the size test's limit went from 109.2 to 109.71 KB.
6. **Who may be watched by an uptime check?** As built, an account can point up to 10 checks per app at a site that is
   not its own. Either that is accepted, or the site must be proven first.
7. **Does CI get a key of its own?** Today it uses the secret of the app's private dashboard link.
8. **Alert e-mails.** A new error, a failed job or a site that is down is e-mailed at most once a day per app and kind,
   and only to an address its owner has confirmed (`main`'s rule since this branch was written). An account that never
   confirmed gets none; Slack and webhooks still work.
9. **One error in two places.** Since runtime 1.0.0 a page's own errors are in the dashboard's problem list. With the
   monitor on, the same error is also an issue. Keep both, or show it once.
10. **Which SDK is built next?** Every kind of app without one waits for it: React Native, iOS, Android, desktop, Go, Java,
    .NET. None is started.
11. **Does the Sentry and OpenTelemetry intake stay, for people who already use those?** It is no part of setup. If it
    stays: `migrate sentry`, the Sentry view, the copy to the app's own Sentry and the reading of both formats keep working
    for whoever looks for them. If it goes, all of that comes out, and what is live today for an app's Sentry errors
    needs an answer for the apps that use it.
12. **The lines that are live today.** Project Settings, `genclass suggest` and pages of the site still
    name the app's Sentry SDK (the table under "Setup never names another maker's SDK"). They go against the setup rule
    now, before any of this is merged.

The details, and the smaller ones:

- D1 queries: Cloudflare allows 1,000 per invocation on Workers Free and 10,000 on Paid, and a batch counts as one
  (its limits page, read 2026-12-29). No ingest request comes near either.
- The day's budget (`src/platform/usage.ts`): 5,000,000 rows and 250 MB per app and UTC day, the same on every plan, and
  one such budget for every app with no account together. At D1's price per row written an app that uses all of it
  costs about US$5 that day. A number per plan is the owner's to set. Traces are kept 14 days, so two apps that use all
  of it every day reach the size at which the platform keeps check-ins only (7 GB).
- A database of its own for the platform (`env.PLATFORM_DB`): the only thing that keeps the platform's queries from
  making sign-in and billing wait, since D1 runs one query at a time. It is a binding and a migrations folder before the
  first deploy, and a move of live data after it. Four statements join tables of both sides and would be split:
  `alert-rows.ts` (`platform_alerts` with `projects`), `lifecycle.ts` `forgetOrphans` (four small tables with `projects`), `alerts.ts` (`perf_releases` with `projects` and `integrations`)
  and `upstream.ts` (`platform_settings` with `projects`); three batches mix them (`api.ts` `daily`, `upstream.ts` and
  `issues.ts` `errors`), and `usage.ts` reads `projects` to tell whose budget it is.
- Uptime checks: `PROBES_MAX` is 20 requests a minute for all apps together; past that, checks run late. Raise it, or
  limit uptime checks per plan. Also: the hosts an app may check are those its runtime batches named, which anyone
  with the app's public key can send, so an account can point up to 10 checks per app at a site that is not its own
  (bounded by `PROBES_MAX`). Closing it needs proof that the site is the account's (the page check's
  `/api/scan/verify`).
- CI writes (deploy marks, source maps) take the app's 32-character secret, the private link's own secret, and skip a
  password or passkey lock on that link. A leaked link can upload source maps up to the caps. Decide whether CI gets a
  key of its own. "New agent link" replaces the secret, so CI must get the new one (the dashboard says so).
- Source maps: up to 32 MiB a map (decoded), 2,000 maps and 2 GiB per app, in R2.
- The Sentry copy reaches Sentry from GenClass's servers: Sentry sees GenClass's address and user agent, not the end
  user's, so what Sentry derives from the sender's address (country, IP user) is not the end user's for copied
  events. Each envelope is sent once with no retry.
- A team member sees whether the Sentry copy is on and to which host and project (masked); only the owner sets,
  changes or removes it. Say if team members should see nothing.
- `CLI_PLATFORM_FROM` (`wrangler.toml`) is empty, so no terminal reads the platform: it is set after the deploy, to a
  time from which the approval page lists the platform's routes (rule 12). `INTEGRATIONS_KEY` must be set (it seals the DSN).
- The monitor stays opt-in (`monitor: true`), so no existing app sends anything new until its developer asks.
- One meaning for a page with an uncaught error: the monitor counts that session crashed, while a Sentry SDK's
  `unhandled` session is stored as errored, so the same page gets two crash-free rates depending on the SDK. Either
  the monitor says errored (Sentry 11's reading: the page did not crash), or the model gains an `unhandled` outcome
  (a new value, rule 15) and both keep it.
- Alerts to Slack and webhooks: 20 an hour each for an app's errors, its jobs, the jobs it has not had for a day and
  its uptime checks, apart from each other and from detections (`forward.ts` `ALERTS_HOURLY`); more than 3 new errors in
  one request are one message. A job's first two messages of the hour always go; one job or check sends at most 5 an hour,
  and the fifth says so (a recovery after it is on the dashboard only). A job's or an uptime check's problem that nobody
  was told of is sent again after 1, 10 and 60 minutes while it lasts. An e-mail's subject names nothing that comes with
  the app's public key.
  Left: a made-up error or job can use up the day's one e-mail of its rule (rule 13), not the messages to Slack; an app
  whose old errors have a `fingerprint` of their own or more than 30 frames can be told of them as new on the first day;
  an owner who is signed out and opens an alert's link lands on the app, not on the error.
- Alerts: warnings never alert (fatal and error only); recoveries and page-speed regressions go to Slack and webhooks,
  never by e-mail (an alert e-mail's subject says P0); one e-mail per app and rule a day, so a second new error that
  day is forwarded but not e-mailed. The daily page-speed check looks at the 100 apps with the newest samples, and its
  first run after deploy alerts every regression of the last 30 days (up to 2 releases per app): seed or skip it.
- `forgetLogs` and `forgetMetrics` delete an app's rows in one statement each: fine for today's sizes; an app with
  millions of rows needs them in rounds like the daily sweep.
- The dashboard's platform views add about 23 KB gzipped inline to every dashboard page, in the menu or not; they can be split and loaded
  later like Live Watch's chunks.
- Sweeps: 25 runs a day delete up to 12.5 million log lines and 5 million traces and metric points. About 62 apps
  writing `LOG_QUOTA` every day (56 when what is past it is all errors), or 69 at `TRACE_BUDGET` all day, would
  outrun that. Following ingest instead means a
  time budget in place of the fixed `SWEEP_ROUNDS`.
- The private-name filter errs toward privacy: it also drops ordinary names such as `user_count`, `os.version`,
  `device.type`, `token_count` and `auth.method` from log attributes and metric tags, from every source. Narrowing it
  changes the Sentry path too.
- A recovery whose failure was never sent anywhere (no destination at the time) now goes to destinations added since,
  which never heard of the failure. Telling the two apart needs alert rows kept longer (rule 15).
- `@genclass/node`: an app that exits on a later turn (`setTimeout(() => process.exit(1), 0)`, an async logger's
  flush) can lose the batch being sent; the README says `await flush()` first. Under
  `--unhandled-rejections=strict` a rejection with a non-Error value can be reported twice. Rejections the app's own
  listener takes are now reported, each sent promptly with at most one request in flight.
- Python: the module-level locks (`_http`, `_hosts`, `_trace`'s scopes) are not made again after `fork`, as before
  this branch. `conn.__wrapped__` on a traced connection now returns the real connection one level down; an app that
  read `__wrapped__` through another library's proxy before gets that proxy.
- Rule 15, rule 13's widening, the Sentry copy and PRIVACY.md's new section "Errors, traces, logs and monitoring" (it
  replaces "Errors from apps with no web page" and widens what is kept of a Sentry SDK's data).

## Not started, needs a decision first

- Wider runtime self-healing. New runtime actions are model outputs: adding one means a new situation tag and
  retraining (rule 3), and the audit of 2026-11-24 found the current actions do nothing measurable. Left alone until
  the owner decides.
- Adding a `traceparent` header to the app's requests from the browser. It changes requests (rule 1). The link is read
  from the response instead.
- SDKs for other languages and mobile, profiling, and an end-to-end run of Sentry's and OpenTelemetry's Python SDKs.
