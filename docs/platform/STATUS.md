# Platform build: status

The working record of the platform build (owner request, 2026-12-05: error monitoring, performance, tracing, logs,
metrics, check-ins, uptime, release health, alerting, server SDKs, Sentry and OpenTelemetry ingest, on top of what
GenClass already does). Updated as work lands. Branch `feat/platform-parity` in this repository (worktree
`.claude/worktrees/platform`) and in genclass-site.

Nothing here is deployed, pushed or published. Deploys, migrations 0031 to 0039 on the production database and
package releases wait for the owner.

## Continuation point

Last updated 2026-12-05. Next, in order:

1. Integrate wave 2 (account API, alerts, then the dashboard, CLI and MCP reads of the platform; "In progress"
   below), run the worker, CLI and MCP suites, commit.
2. `bench/sentry/server-overhead.mjs` on a quiet machine (`--repeats 3`, then `--rate 1000 --repeats 3`); numbers
   into `bench/sentry/README.md` and `docs/runtime/RESULTS.md`; commit `bench/sentry/`.
3. genclass-site (worktree `~/jev/genclass-site-platform`): the comparison and docs pages, only for what this file
   lists as done.
4. A whole review of the branch, then the owner's decisions below before any deploy.

## Rules this build changes (each needs the owner's sign-off at review)

| rule | before | after |
|---|---|---|
| AGENTS.md rule 14, PRIVACY.md | of a Sentry envelope only errors are read, kept as type, message, place and 30 frames | every platform record is read and kept as `telemetry-worker/src/platform/model.ts` cuts it down (rule 15); the `errors` table and its counters are unchanged |
| AGENTS.md rule 8, TELEMETRY.md | the browser runtime sends decisions and counts, no page text | with `monitor: true` (off by default) and a project key, the monitor chunk also sends errors with their stack, page-speed measurements and request spans, scrubbed; every opt-out still applies |
| AGENTS.md rule 13 | e-mail only for reports and their alerts | unchanged for e-mail; new alert kinds go to the app's forwarding destinations |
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
| Issues: grouping (fingerprints, frames, messages), states, regressions, samples, trends | `src/platform/issues.ts`, migration 0031 | `test/platform-issues.test.ts` |
| Traces: spans by trace, keep rule, hourly budget, links between traces, slow and repeated-query checks | `traces.ts`, 0032 | `test/platform-traces.test.ts` |
| Logs and metrics with quotas and caps | `logs.ts`, `metrics.ts`, 0033 | `test/platform-logs.test.ts`, `test/platform-metrics.test.ts` |
| Monitors: job check-ins (crontab, interval, margins, max runtime, time zones), missed and late runs, uptime checks | `monitors.ts`, 0034 | `test/platform-monitors.test.ts` |
| Releases and sessions; Sentry sessions counted once each by id (one-way digest, 3 days) | `releases.ts`, 0034, 0039 | `test/platform-releases.test.ts` |
| Source maps: upload, R2 storage, symbolication, unused for 90 days deleted | `sourcemaps.ts`, `stack.ts`, 0035 | `test/platform-sourcemaps.test.ts`, `test/platform-stack.test.ts` |
| Page speed: vitals and route latency histograms with causes, ratings, regressions by release | `perf.ts`, 0036 | `test/platform-perf.test.ts` |
| OTLP over HTTP, JSON and protobuf (traces, logs, metrics) | `otlp.ts`, `protobuf.ts` | `test/platform-otlp.test.ts`; `bench/otel/e2e.mjs` with the published OpenTelemetry Node SDK, both encodings |
| Sentry envelopes: event, transaction, span (v1 and v2), log, metrics, session(s), check-in; Sentry 11's streamed vitals | `sentry-items.ts` | `test/platform-sentry-items.test.ts`; `bench/sentry/e2e*.mjs` with the published SDKs |
| Copy of every Sentry envelope, unchanged, to the app's own Sentry project | `sentry-tee.ts` | `test/platform-sentry-tee.test.ts` |
| Ingest routes, the stores together, the minute and daily crons, deletion with the app | `ingest.ts`, `stores.ts`, `lifecycle.ts`, `collector.ts` | `test/platform-ingest.test.ts` |
| Local collector: the worker's code on `node:sqlite` for end-to-end runs | `telemetry-worker/scripts/local-collector.mjs` | used by every `bench/sentry` script |
| Browser monitor, opt-in (`monitor: true`): errors with stacks, page speed with causes, request spans linked to the server's trace through `Server-Timing`, sessions; +0.49 KB first load | `packages/runtime/src/monitor/` | `test/monitor.test.ts`; RESULTS.md section 30; `bench/sentry/e2e-browser.mjs` in Chromium |
| `@genclass/node`: errors, traces (http, fetch, databases, queues), logs, metrics, check-ins, sessions, four measured checks; no dependencies | `packages/node/`, workflow `sdk-node.yml` | its vitest suite; `bench/sentry/e2e.mjs` |
| `genclass` for Python: the same records; WSGI, ASGI, Django, DB-API, `logging`; standard library only | `sdks/python/`, workflow `sdk-python.yml` | `sdks/python/tests/` |
| Side-by-side checks with the published Sentry SDKs | `bench/sentry/e2e.mjs`, `e2e-browser.mjs`, `browser-size.mjs` | tables in `bench/sentry/README.md` |

Last full worker run: 78 files, 1,811 tests passed (before the Sentry 11 vitals fix, whose three suites pass).

## In progress

Wave 2 (a workflow of build and review agents, uncommitted in the worktree until it is reviewed):

- [ ] The account's reads of the platform: issues, traces, logs, metrics, monitors, releases, page speed, the Sentry
  copy's setting (`src/platform/api.ts`, `upstream.ts`, migration 0037)
- [ ] Alerts: new issue, regression, spike, failed or missed job, site down, to the app's forwarding destinations
  (`src/platform/alerts.ts`, migration 0038; `forward.ts`, `report.ts`)
- [ ] Dashboard views of the above (one inbox first: what is happening, what is breaking, what caused it, what
  GenClass fixed, what needs attention)
- [ ] `genclass` CLI and MCP tools for issues, traces and monitors (rule 12 approval date `CLI_PLATFORM_FROM`)

## To do

- [ ] Server overhead numbers (`bench/sentry/server-overhead.mjs`, written, not yet run on a quiet machine)
- [ ] `genclass migrate sentry`: point an app's Sentry DSN at GenClass with the copy to its own Sentry on, then compare
  what each shows for the same days
- [ ] genclass-site: comparison pages (Sentry, LogRocket, PostHog) and docs, only for what is done above
- [ ] TELEMETRY.md, CONTRACT.md and the CHANGELOGs for everything above; RESULTS.md for the server numbers

## Not built, and said so wherever GenClass is compared

- SDKs of GenClass's own for React Native, iOS, Android, Go, Java and .NET. Those apps can send through their Sentry
  SDK or an OpenTelemetry exporter today, and the collector maps both, but only the Sentry Node and browser SDKs and
  the OpenTelemetry Node SDK have been run end to end.
- Profiling (no profile is read: Sentry's profile items are counted as skipped).
- Session Replay of Sentry's kind (GenClass has its own Live Watch and recordings, `docs/runtime/LIVE-WATCH.md`).

## Differences from Sentry, measured (`bench/sentry/README.md`)

- GenClass's browser first load (101 to 110 KB gzipped) is larger than `@sentry/browser`'s (31 to 97 KB): it is the
  whole runtime, not error monitoring alone. The monitor adds 0.49 KB to it and 9.2 KB later.
- A page with an uncaught error: Sentry 11 sends the session as `unhandled` (counted errored); the GenClass monitor
  counts it crashed.
- `@genclass/node` counts a session per request; `@sentry/node` also counts the process's own.
- Sentry's `Dedupe` sends one copy of an error repeated back to back; `@genclass/node` sends each, at most 100 errors
  and 2,000 spans per send.
- A request answered 5xx is a handled `RequestFailed` issue in GenClass; its culprit is the message with its numbers
  evened out (`GET /api/fail answered 0`), cosmetic, kept for the older errors table's key.

## Owner decisions before deploy

- Workers Paid: one ingest request can make more D1 queries than Workers Free's 50 per invocation (an OTLP request
  with several resources is several batches, each running every store); Paid allows 1,000. On Free,
  `TRACES_PER_REQUEST` (traces.ts) goes from 50 to 45 and the other per-request limits need the same look.
- Uptime checks: `PROBES_MAX` is 20 requests a minute for all apps together; past that, checks run late. Raise it, or
  limit uptime checks per plan.
- Source maps: up to 32 MiB a map (decoded), 2,000 maps and 2 GiB per app, in R2.
- The Sentry copy reaches Sentry from GenClass's servers: Sentry sees GenClass's address and user agent, not the end
  user's, so Sentry's own IP-based fields (country, IP user) are empty for copied events.
- `CLI_PLATFORM_FROM`: set to the deploy date so that only CLI sessions approved after the approval page lists the
  platform routes can read them (rule 12).
- The monitor stays opt-in (`monitor: true`), so no existing app sends anything new until its developer asks.
- One meaning for a page with an uncaught error: the monitor counts that session crashed, while a Sentry SDK's
  `unhandled` session is stored as errored, so the same page gets two crash-free rates depending on the SDK. Either
  the monitor says errored (Sentry 11's reading: the page did not crash), or the model gains an `unhandled` outcome
  (a new value, rule 15) and both keep it.
- `forgetLogs` and `forgetMetrics` delete an app's rows in one statement each: fine for today's sizes; an app with
  millions of rows needs them in rounds like the daily sweep.
- Rule 15 and PRIVACY.md's new section "Errors, traces, logs and monitoring" (it replaces "Errors from apps with no
  web page" and widens what is kept of a Sentry SDK's data).

## Not started, needs a decision first

- Wider runtime self-healing. New runtime actions are model outputs: adding one means a new situation tag and
  retraining (rule 3), and the audit of 2026-11-24 found the current actions do nothing measurable. Left alone until
  the owner decides.
- Adding a `traceparent` header to the app's requests from the browser. It changes requests (rule 1). The link is read
  from the response instead.
