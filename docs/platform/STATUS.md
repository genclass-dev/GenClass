# Platform build: status

The working record of the platform build (owner request, 2026-12-05: error monitoring, performance, tracing, logs,
metrics, check-ins, uptime, release health, alerting, server SDKs, Sentry and OpenTelemetry ingest, on top of what
GenClass already does). Updated as work lands. Branch `feat/platform-parity` in this repository and in genclass-site.

Nothing here is deployed or published. Deploys, migrations on the production database and package releases wait for
the owner.

## Rules this build changes (each needs the owner's sign-off at review)

| rule | before | after |
|---|---|---|
| AGENTS.md rule 14, PRIVACY.md | of a Sentry envelope only errors are read, kept as type, message, place and 30 frames | all platform records are read and kept as `telemetry-worker/src/platform/model.ts` cuts them down |
| AGENTS.md rule 8, TELEMETRY.md | the browser runtime sends decisions and counts, no page text | with a project key, the monitor chunk also sends errors with their stack, page-speed measurements and slow or failed requests, scrubbed; every opt-out still applies |
| AGENTS.md rule 13 | e-mail only for reports and their alerts | unchanged for e-mail; new alert kinds go to the app's forwarding destinations |
| AGENTS.md rule 12 | a terminal reads the dashboard, the account and recordings | new CLI routes for issues, traces and monitors need their own approval date |

Not changed, and binding: rule 1 (observe never changes a request: no header is added, the trace link is read from the
response), rule 2, rule 3 (nothing model-visible is touched), rule 5, rule 7, rule 9.

## Done

- [x] Record model and cleaners: `telemetry-worker/src/platform/model.ts`, `test/platform-model.test.ts`
- [x] Wire protocol: `docs/platform/PROTOCOL.md`

## In progress

(see the list below; moved up as each lands with its tests)

## To do

Collector
- [ ] Issues: grouping, lifecycle (open, resolved, ignored, regressed), sample events (`src/platform/issues.ts`, migration 0031)
- [ ] Traces: span store, timeline, bottleneck and repeated-query checks (`src/platform/traces.ts`, migration 0032)
- [ ] Logs and metrics (`src/platform/logs.ts`, `metrics.ts`, migration 0033)
- [ ] Monitors (check-ins, uptime) and release health (`src/platform/monitors.ts`, `releases.ts`, migration 0034)
- [ ] Source maps: upload, storage, symbolication (`src/platform/sourcemaps.ts`, `stack.ts`, migration 0035)
- [ ] Page speed: vitals and route latency with causes, regressions by release (`src/platform/perf.ts`, migration 0036)
- [ ] OTLP ingest, JSON and protobuf (`src/platform/otlp.ts`)
- [ ] Sentry envelope: every item kind, and the copy to the app's own Sentry project (`src/platform/sentry-items.ts`)
- [ ] Routes, storage wiring, retention, deletion (`src/platform/ingest.ts`, `api.ts`)
- [ ] Alert engine: new issue, regression, spike, missed job, site down (`src/platform/alerts.ts`)
- [ ] Dashboard: one inbox, issue page, trace timeline, page speed, monitors

SDKs
- [ ] Browser monitor chunk (`packages/runtime/src/monitor/`)
- [ ] `@genclass/node` (`packages/node/`)
- [ ] Python package (`sdks/python/`)

Tools
- [ ] MCP: production issues, traces and evidence for coding agents
- [ ] CLI: issues, traces, monitors, source maps, `migrate sentry`
- [ ] Local collector for end-to-end runs with real SDKs (`telemetry-worker/scripts/`)
- [ ] Benchmarks against the Sentry SDK (`bench/sentry/`)

Docs and site
- [ ] AGENTS.md, CONTRACT.md, PRIVACY.md, TELEMETRY.md, READMEs, CHANGELOGs
- [ ] genclass-site: comparison pages and docs, only for what is tested

## Not started, needs a decision first

- Wider runtime self-healing. New runtime actions are model outputs: adding one means a new situation tag and
  retraining (rule 3), and the audit of 2026-11-24 found the current actions do nothing measurable. Left alone until
  the owner decides.
- Adding a `traceparent` header to the app's requests from the browser. It changes requests (rule 1). The link is read
  from the response instead.
