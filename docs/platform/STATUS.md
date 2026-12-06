# Platform build: status

The working record of the platform build (owner request, 2026-12-05: error monitoring, performance, tracing, logs,
metrics, check-ins, uptime, release health, alerting, server SDKs, Sentry and OpenTelemetry ingest, on top of what
GenClass already does). Updated as work lands. Branch `feat/platform-parity` in this repository (worktree
`.claude/worktrees/platform`) and in genclass-site (worktree `~/jev/genclass-site-platform`).

Nothing here is deployed or published (pull requests: genclass-dev/GenClass#348, genclass-dev/genclass-site#169). Deploys, migrations 0032 to 0040 on the production database and
package releases wait for the owner.

## Continuation point

Last updated 2026-12-06. What is left, in order:

1. The owner reads this file, the diff of both branches and the decisions below, and decides each one.
2. Then, in this order, nothing before the step above it: merge this branch; apply migrations 0032 to 0040; deploy the
   collector (set `CLI_PLATFORM_FROM` in `telemetry-worker/src/cli.ts` to that deploy's time first); release
   `@genclass/runtime` (the monitor), `@genclass/node` (first release, needs its npm trusted publishing set up like
   `@genclass/mcp`'s), `genclass` for Python (first release on PyPI), the `genclass` CLI and `@genclass/mcp` (its
   platform tools answer "not found" until the collector is deployed); bump genclass-site's `lib/` to the merge and
   build; deploy the site last, because its pages describe all of the above.
3. Not started, each needs a decision first: see the end of this file.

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
| Issues: grouping (fingerprints, frames, messages), states, regressions, samples, trends | `src/platform/issues.ts`, migration 0032 | `test/platform-issues.test.ts` |
| Traces: spans by trace, keep rule, hourly budget, links between traces, slow and repeated-query checks | `traces.ts`, 0033 | `test/platform-traces.test.ts` |
| Logs and metrics with quotas and caps | `logs.ts`, `metrics.ts`, 0034 | `test/platform-logs.test.ts`, `test/platform-metrics.test.ts` |
| Monitors: job check-ins (crontab, interval, margins, max runtime, time zones), missed and late runs, uptime checks | `monitors.ts`, 0035 | `test/platform-monitors.test.ts` |
| Releases and sessions; Sentry sessions counted once each by id (one-way digest, 3 days) | `releases.ts`, 0035, 0040 | `test/platform-releases.test.ts` |
| Source maps: upload, R2 storage, symbolication, unused for 90 days deleted | `sourcemaps.ts`, `stack.ts`, 0036 | `test/platform-sourcemaps.test.ts`, `test/platform-stack.test.ts` |
| Page speed: vitals and route latency histograms with causes, ratings, regressions by release | `perf.ts`, 0037 | `test/platform-perf.test.ts` |
| OTLP over HTTP, JSON and protobuf (traces, logs, metrics) | `otlp.ts`, `protobuf.ts` | `test/platform-otlp.test.ts`; `bench/otel/e2e.mjs` with the published OpenTelemetry Node SDK, both encodings |
| Sentry envelopes: event, transaction, span (v1 and v2), log, metrics, session(s), check-in; Sentry 11's streamed vitals | `sentry-items.ts` | `test/platform-sentry-items.test.ts`; `bench/sentry/e2e*.mjs` with the published SDKs |
| Copy of each accepted Sentry envelope, unchanged, to the app's own Sentry project (owner's setting, sealed DSN, bound to the account that saved it) | `sentry-tee.ts`, `upstream.ts`, 0038 | `test/platform-sentry-tee.test.ts`, `test/platform-api.test.ts` |
| Ingest routes, the stores together, the minute and daily crons, deletion with the app (settings and alerts included), a move clears the old owner's DSN | `ingest.ts`, `stores.ts`, `lifecycle.ts`, `collector.ts`, `move.ts` | `test/platform-ingest.test.ts`, `test/move.test.ts` |
| The account's reads of the platform: overview (what is happening, breaking, what caused it, what was resolved, what needs attention), issues, traces, page speed, logs, metrics, monitors, releases, source maps, the Sentry copy; through the browser, the private link (read only), the CLI (`CLI_PLATFORM_FROM`) and CI writes (deploy marks, source maps) | `src/platform/api.ts`, `docs/platform/API.md` | `test/platform-api.test.ts` |
| Alerts: a new, returning or spiking error (fatal and error levels), a job failed, missed or timed out and its recovery, an uptime check down and up, a page-speed or request-time regression after a release; to Slack and webhooks, and problems by e-mail once a day per app and rule | `src/platform/alerts.ts`, 0039, `forward.ts`, `report.ts` | `test/platform-alerts.test.ts` |
| Dashboard views: Inbox, Issues (stack with source context, breadcrumbs, fix prompt), Traces (waterfall, checks), Performance, Logs, Metrics, Jobs and uptime, Releases, Source maps, Sentry; recorded masked when GenClass records its own pages | `src/platform/ui.ts`, `pages.ts` | `test/platform-ui.test.ts` (happy-dom), `test/pages.test.ts` |
| `genclass` CLI: `issues`, `issue`, `resolve`/`ignore`/`reopen`, `traces`, `trace`, `speed`, `logs`, `monitors`, `releases`, `sourcemaps`, `migrate sentry` (and `remove` undoes it) | `packages/cli/src/platform.mjs`, `migrate.mjs` | `packages/cli/test/platform.test.ts`, `remove.test.ts` (against the collector in process) |
| `@genclass/mcp`: `genclass_issues`, `genclass_issue`, `genclass_trace`, `genclass_performance`, read only through the private link | `packages/mcp/src/platform.ts` | `packages/mcp/test/platform.test.ts` |
| Local collector: the worker's code on `node:sqlite` for end-to-end runs | `telemetry-worker/scripts/local-collector.mjs` | used by every `bench/sentry` script |
| Browser monitor, opt-in (`monitor: true`): errors with stacks, page speed with causes, request spans linked to the server's trace through `Server-Timing`, sessions; +0.49 KB first load | `packages/runtime/src/monitor/` | `test/monitor.test.ts`; RESULTS.md section 30; `bench/sentry/e2e-browser.mjs` in Chromium |
| `@genclass/node`: errors, traces (http, fetch, databases, queues), logs, metrics, check-ins, sessions, four measured checks; no dependencies; sends with `node:http(s)` on its own agent; default endpoint `https://genclass.dev/api` | `packages/node/`, workflow `sdk-node.yml` | its vitest suite (Node 20, 22, 24); `bench/sentry/e2e.mjs` |
| `genclass` for Python: the same records; WSGI, ASGI, Django, DB-API, `logging`; standard library only; default endpoint `https://genclass.dev/api` | `sdks/python/`, workflow `sdk-python.yml` | `sdks/python/tests/` (its own tests only; no end-to-end run against a Sentry or OpenTelemetry Python SDK) |
| Side-by-side checks with the published Sentry SDKs | `bench/sentry/e2e.mjs`, `e2e-browser.mjs`, `browser-size.mjs`, `server-overhead.mjs` | tables in `bench/sentry/README.md` |

Last full runs (2026-12-06, after merging main): worker 82 files, 1,937 tests; `@genclass/node` 133; Python 146 (3.14
and 3.9); `genclass` CLI 318; `@genclass/wrapped` 142; `@genclass/mcp` 370; runtime 1,417 (16 skipped); worker, node,
MCP and runtime type checks clean; the runtime builds.

## Site and review

- main merged in on 2026-12-06: main's `0031_google_picture.sql` took number 0031, so the platform's nine
  migrations are now 0032 to 0040 (none of them was ever applied anywhere, so nothing else changes).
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

- SDKs of GenClass's own for React Native, iOS, Android, Go, Java and .NET. Those apps can send through their Sentry
  SDK or an OpenTelemetry exporter today, and the collector maps both, but only the Sentry Node and browser SDKs and
  the OpenTelemetry Node SDK have been run end to end.
- Profiling (no profile is read: Sentry's profile items are counted as skipped).
- Session Replay of Sentry's kind (GenClass has its own Live Watch and recordings, `docs/runtime/LIVE-WATCH.md`).
- OTLP over gRPC (HTTP only, JSON and protobuf).
- A `genclass releases deploy` command: CI marks a deploy with the dashboard's own `curl` line.

## Differences from Sentry, measured (`bench/sentry/README.md`)

- GenClass's browser first load (101 to 110 KB gzipped) is larger than `@sentry/browser`'s (31 to 97 KB): it is the
  whole runtime, not error monitoring alone. The monitor adds 0.49 KB to it and 9.2 KB later.
- A page with an uncaught error: Sentry 11 sends the session as `unhandled` (counted errored); the GenClass monitor
  counts it crashed.
- `@genclass/node` counts a session per request; `@sentry/node` also counts the process's own.
- Sentry's `Dedupe` sends one copy of an error repeated back to back; `@genclass/node` sends each, at most 100 errors
  and 2,000 spans per send.
- A request answered 5xx is a handled `RequestFailed` issue in GenClass (browser monitor only); its culprit is the
  message with its numbers evened out (`GET /api/fail answered 0`), cosmetic, kept for the older errors table's key.

- Server overhead (`docs/runtime/RESULTS.md` section 31; one Mac, not dedicated, medians of 5): as fast as the app
  answers, `@genclass/node` kept 70 to 82% of its throughput, `@sentry/node` 55% with errors only and 14 to 17% with
  tracing; at 1,000 requests a second its memory was 112 MB against 144 to 224 MB (71 with no SDK) and it started in
  about 60 ms against about 230 ms. CPU at that rate is within run-to-run noise of no SDK, except Sentry with tracing
  (about 3 times). Not measured: other machines, frameworks, a real network.

## Owner decisions before deploy

- Workers Paid: one ingest request can make more D1 queries than Workers Free's 50 per invocation (an OTLP request
  with several resources is several batches, each running every store); Paid allows 1,000. On Free,
  `TRACES_PER_REQUEST` (traces.ts) goes from 50 to 45 and the other per-request limits need the same look.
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
- `CLI_PLATFORM_FROM`: set to the deploy date so that only CLI sessions approved after the approval page lists the
  platform routes can read them (rule 12). `INTEGRATIONS_KEY` must be set (it seals the DSN).
- The monitor stays opt-in (`monitor: true`), so no existing app sends anything new until its developer asks.
- One meaning for a page with an uncaught error: the monitor counts that session crashed, while a Sentry SDK's
  `unhandled` session is stored as errored, so the same page gets two crash-free rates depending on the SDK. Either
  the monitor says errored (Sentry 11's reading: the page did not crash), or the model gains an `unhandled` outcome
  (a new value, rule 15) and both keep it.
- Alerts: warnings never alert (fatal and error only); recoveries and page-speed regressions go to Slack and webhooks,
  never by e-mail (an alert e-mail's subject says P0); one e-mail per app and rule a day, so a second new error that
  day is forwarded but not e-mailed. The daily page-speed check looks at the 100 apps with the newest samples, and its
  first run after deploy alerts every regression of the last 30 days (up to 2 releases per app): seed or skip it.
- `forgetLogs` and `forgetMetrics` delete an app's rows in one statement each: fine for today's sizes; an app with
  millions of rows needs them in rounds like the daily sweep.
- The dashboard's platform views add about 23 KB gzipped inline to every dashboard page; they can be split and loaded
  later like Live Watch's chunks.
- Inbox is the second view of the rail; Project overview stays first so existing users land where they did.
- Sweeps: 25 runs a day delete up to 12.5 million log lines and 5 million traces and metric points. About 62 apps
  writing `LOG_QUOTA` every day, or 69 at `TRACE_BUDGET` all day, would outrun that. Following ingest instead means a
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
