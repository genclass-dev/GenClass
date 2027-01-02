# AGENTS.md

Guide for coding agents working in GenClass-lib. The code is the source of truth; `docs/runtime/CONTRACT.md` is binding.

## What this repo is

`@genclass/runtime` (`packages/runtime/`) is a browser library that observes a web app (fetch/XHR/WebSocket/
EventSource, user actions, timers, stores, errors, causality), computes generic facts, and for salient situations
asks a small local model for a diagnosis and an action. By default (1.0.0) that is Reflex (`packages/runtime/src/reflex/`):
plain JavaScript, about 440,000 parameters, reads numbers and not text, answers in the caller's task. The text model
(`packages/runtime-model/`, ONNX in a Web Worker on WebGPU or WASM) loads only for the app's own questions, custom actions
and labels, with `model.engine: "text"`, or when Reflex cannot load. Decisions happen at the network boundary (the
`delivery` trigger); store writes are never held by default.
Default mode is `observe` (report only); `guard` is opt-in; `heal` is experimental. Without a model it only observes.

## Repo map

| path | what |
|---|---|
| `packages/runtime/` | the library: `src/` (incl. `auto.ts`, `cdn/`, `situation/`, `decide/`, `model/` (the text model: `start.ts` is the first-load stub, the rest loads on demand), `reflex/` (the default decisions: `start.ts` is the first-load stub, `index.ts` and `weights.ts` the two lazy files, `features.ts` the numbers it reads, `senses.ts` the list of its senses: `late.ts` overlapping answers and the actions on them, `press.ts` changes shown before they were saved, `second.ts` the second press of a control, `stream.ts` pushed messages, `writes.ts` failed writes), `devtools/`, `visual/` (measured visual checks: `start.ts` is the first-load stub, the rest is the lazy chunk), `analytics/` (interaction analytics, opt-in: `start.ts` stub, `index.ts` lazy chunk; `docs/runtime/ANALYTICS.md`), `monitor/` (error monitoring, page speed and traces, opt-in: `start.ts` stub, `index.ts` lazy chunk that sends
`genclass-ingest/1`; `docs/platform/PROTOCOL.md`), `watch/` (Live Watch and recordings, beta, opt-in: `start.ts` stub, `index.ts` the recorder, a lazy chunk, which also reads each page view's paint timings (FCP, LCP) from the browser's own entries; `docs/runtime/LIVE-WATCH.md`), `agent/` (`@genclass/runtime/agent`, the coding-agent link: recording, delivery schedules, the bridge link; its own entry, never in the first load; `docs/runtime/AGENT.md`)), `test/` (vitest; `test/install/`, `test/browser/`, `test/browser/visual/` (Playwright, the CI `visual-browser` job)), `bin/` (CLI: `init`, `remove`, `login`, `connect`, `whoami`, `logout`, `dashboard`, `scan`/`audit`, `fetch-model`, `info`), `CHANGELOG.md`, `TELEMETRY.md`, `INTERCEPTION.md` |
| `packages/runtime-model/` | the text model's data-only package (`files/` is gitignored, filled at release) and `MODEL_CARD.md` |
| `packages/node/` | `@genclass/node`: the Node.js SDK (errors, traces with W3C `traceparent` in and `Server-Timing` out, logs, metrics, check-ins, sessions) sending `genclass-ingest/1`; no dependencies; workflow `sdk-node.yml` |
| `sdks/apple/` | GenClass for iPhone, iPad, Mac, Apple TV and Vision apps, not released: `Sources/GenClassCore` (C: the crash handler, async-signal-safe only, writes to a file made beforehand), `Sources/GenClass` (Swift: start, freezes, `URLSession` failures, screens, sessions, sending `genclass-ingest/1`), `Sources/CrashSample` (the program the tests crash), `Example/` (a small iPhone app with its own local server). No dependencies, no third party. `npx genclass symbols` (`packages/cli/src/symbols.mjs`) sends a build's line numbers; `telemetry-worker/src/platform/sourcemaps.ts` `resolveNative` uses them. Needs a Mac with Xcode: `swift test --package-path sdks/apple`, `node sdks/apple/test/e2e.mjs`; not in CI |
| `sdks/android/` | GenClass for Android apps, not released: `genclass/` (the kit, plain Java, no dependency, starts itself from one manifest line: crashes, freezes, how Android ended the last run, OkHttp failures, screens, sessions, sending `genclass-ingest/1`), `harbor/` (a small Kotlin and Compose app with bugs, its release build renamed by R8). `npx genclass symbols` (`packages/cli/src/symbols-android.mjs`) sends a build's names from `mapping.txt`; `telemetry-worker/src/platform/r8.ts` puts them back. Needs a JDK of 17 or later and the Android SDK: `./gradlew :genclass:testDebugUnitTest`, and with an emulator running `node sdks/android/test/e2e.mjs`; not in CI |
| `sdks/python/` | `genclass` for Python (the same records, standard library only; WSGI, ASGI and Django middleware, DB-API and `logging` hooks); workflow `sdk-python.yml` |
| `docs/platform/` | the platform: `PROTOCOL.md` (`genclass-ingest/1`, the Sentry and OTLP mappings, retention), `API.md` (the read API: the four ways in, each resource, the plan rules, the errors), `STATUS.md` (what is done, what is not, the continuation point) |
| `sim/` | deterministic training-data simulator driving the real runtime (`SEPARABILITY.md`, `README.md`) |
| `realapps/` | 193 real apps run in headless Chromium with the real runtime: training rows and the never-worse sweep |
| `training/` | vocabulary pruning, curriculum (`curriculum/rt.py` mirrors the runtime's situation renderer), Azure training, ONNX export, `EVAL.md`; `reflex/` trains and calibrates Reflex and writes `src/reflex/weights.ts` |
| `demos/` | six demo apps with a chaos backend and Playwright trials; `bench/heal/` runs them per mode |
| `examples/` | small pages that each show one bug, without GenClass and with it: `node examples/serve.mjs`, nothing to install; `check.mjs` opens them in Chromium (workflow `examples.yml`). For people reading the README; never used for training or for a measured number |
| `packages/mcp/` | `@genclass/mcp`: the MCP server for coding agents (bridge on 127.0.0.1:47357, store, explore verdicts, replays, regression-test generation, 15 tools incl. `genclass_scan`, which runs the runtime CLI's `scan`, `genclass_sessions` / `genclass_heatmap` (`src/visits.ts`), which read recorded visits and the heatmap from the dashboard's private link, and `genclass_issues` / `genclass_issue` / `genclass_trace` / `genclass_performance` (`src/platform.ts`), which read the platform's errors, traces and page speed through the same link, GET only (`docs/platform/API.md`)); no runtime deps; `test/e2e/race.e2e.mjs` is the real-browser check (not in CI's main job). `plugin/` is the Claude Code plugin (also an Agent Plugins package); `server.json`, the plugin, `.claude-plugin/`, `.cursor-plugin/`, `gemini-extension.json`, `llms-install.md`, `docs/runtime/OVERVIEW.md` and the READMEs pin its version (`npm run sync -w @genclass/mcp` after a version bump; `test/manifests.test.ts` fails otherwise); `scripts/plugin-repo.mjs` assembles genclass-dev/genclass-plugin (the plugin at a repository root with its marketplace files and the released server vendored from npm under `server/`, which `.mcp.json` and the hook there run with `node` from `${CLAUDE_PLUGIN_ROOT}`, for the Claude directory's 50 MiB archive limit and its holds on `npx` launchers and lockfiles, Codex, Gemini CLI, `gh skill`; that repository re-syncs daily from main and is never edited by hand) |
| `packages/cli/` | `genclass` (`npx genclass`): the one way to set GenClass up, `genclass dashboard` (one app, whole, in the terminal) and `genclass suggest`. Plain ESM `.mjs` in `src/` (`main.mjs` names the command to the runtime CLI's modules, which it reuses from `packages/runtime/bin/lib`: sign-in, project detection, `init`; `state.mjs` reads the seven steps of a project from disk and from genclass.dev (account, runtime, dashboard, test workflow, GitHub App, coding agent, suggestions); `setup.mjs` and `actions.mjs` walk them, one Enter each, in a short view that `d` expands; `art.mjs` is the opening wordmark; `app.mjs` is `genclass dashboard`, which reads `GET /api/cli/app` (the dashboard's own numbers; a CLI session approved before the approval page said so is asked to sign in again); `views.mjs` is the rest of the dashboard from the same answer (`problems`, `analytics`, `events`, `health`, `agent`, `report`); `kinds.mjs` holds the dashboard page's own texts for each kind and its fix prompts (a test reads `telemetry-worker/src/pages.ts` and fails when a sentence differs); `fix.mjs` hands a problem to the person's coding agent with that prompt (it starts `claude`, `codex`, `cursor-agent`, `gemini` or `grok` on a key press, or copies or prints; GenClass changes no code); `site.mjs` is `genclass site <address>`, genclass.dev's site check (`POST /api/scan/crawl`, the scanner's only way in since 2026-11-17): only for a site the account has shown is its own (`GET /api/scan/verify`), an optional test account whose password goes in that POST body and nowhere else, the findings to the agent through `fix-page.mjs` `handOff`; `watch.mjs` is `genclass recordings`, `recording`, `live` and `heatmap` (an app's recorded visits as text, who is on the site now, clicks and FCP and LCP per page with the fix prompt handed off through `fix-page.mjs`; `GET /api/cli/watch...`, its own approval date `CLI_WATCH_FROM`); `sessions.mjs` is `genclass sessions` (every recorded visit read at once, kept on the machine) and `brief.mjs` is `genclass brief` (what goes wrong for visitors, the worst first, from those visits and the dashboard's problems, with the file and line `code.mjs` finds in the folder: read on the machine, never sent); `platform.mjs` is `genclass issues`, `issue`, `resolve` / `ignore` / `reopen`, `traces`, `trace`, `speed`, `logs`, `monitors`, `releases` and `sourcemaps` (the platform's reads, and for the app's owner an issue's status, uptime checks and source maps, over `/api/cli/platform/<resource>?app=<id>`, its own approval date `CLI_PLATFORM_FROM`; `sourcemaps upload` with `GENCLASS_SECRET_KEY` set posts to CI's `/api/platform/sourcemaps` instead); `migrate.mjs` is `genclass migrate sentry` (finds the app's Sentry SDKs and the variables their DSN comes from, says to save the app's own Sentry DSN on its page in the browser first, then, after a yes, points the DSN at GenClass with a marked block at the end of the .env files that set it; never edits code); `ask.mjs` is a question to genclass.dev's model; `manage.mjs` is the account's side (`apps`, `plan`, `team`, `connections`, `export`, `funnels`, `agent link`) over the routes a newer approval lists, with `session.mjs` saying why a call was refused and what to do next; `home.mjs` is the prompt the command stays open on after the walk (a command, or a sentence that is a question); `repo.mjs` keeps the command in the project (setup adds `genclass` as a dev dependency and a script with the project's own package manager, `remove` takes both out); `name.mjs` makes every screen say `genclass` once it is installed, `npx genclass` until then; `suggest/` measures the repository and the live site (`repo.mjs`, `site.mjs`), runs the catalog of checks (`checks.mjs`) and asks genclass.dev to order and explain what failed (`digest.mjs` is everything that is sent); `tui.mjs` is the look); `build.mjs` bundles it into one file with no dependencies (`dist/genclass.mjs`) with the runtime and MCP versions it installs; tests in `test/` (`server.test.ts` runs it against the collector in process). The server side is `telemetry-worker/src/cli.ts`, `suggest.ts` (rule 11) and `ask.ts` (rule 12). On npm as `genclass` since 2026-11-12, released by `release-cli.yml` on a `cli-v*` tag; it is the first install line the README names |
| `packages/wrapped/` | `@genclass/wrapped` (private): AI Wrapped, a year of AI use read on the person's own machine. `src/collect/` reads the AI tools' local files (23 tools and the ChatGPT and Claude exports; streaming, bounded memory, deduplicated, never a line of a message beyond the quotes the person may approve); `src/core/` makes the view (stats, characters, roasts, awards, estimates with ranges and sources, list-price bill, the share model `share.mjs` whose `buildPublic`/`validatePublic` whitelist is all a public link may hold, the cards); `src/web/` is the browser app genclass.dev/wrapped/me serves (the year arrives in the address fragment, never on a server); `src/server/shares.mjs` is the `/wrapped/s/{id}` links (R2, an edit token hash, revoke deletes all). `genclass wrapped` (`packages/cli/src/wrapped.mjs`) bundles the collectors and core; `build.mjs` builds the web app and the worker module genclass-site copies in (`site/scripts/wrapped.sh`). Tests: `(cd packages/wrapped && npx vitest run)`, run by `cli.yml` |
| `packages/sv/` | `@genclass/sv`: the Svelte CLI community add-on (`npx sv add @genclass`): adds the runtime, the `/auto` import first in `src/hooks.client` (never the devtools overlay) and (default) the telemetry opt-out meta in `src/app.html`, all with the `genclass:init` marker so `remove` undoes it; bundles `@sveltejs/sv-utils`, `sv` is a peer; `test/e2e/` runs sv's add-on harness (pnpm, Chromium); released by `release-sv.yml` on a `sv-v*` tag (not on npm yet), which also applies the packed add-on through the Svelte CLI npm serves |
| `packages/playwright/` | `@genclass/playwright`: the fixture (`src/fixture.ts`, `install.ts`, `page.ts`, `chaos.ts`, `races.ts`: puts the runtime's script-tag build on every `page` in observe mode with telemetry off, seeded chaos that holds matched fetch/XHR requests with `page.route` and `route.fallback()`, witnesses through the agent entry with every hold off, one `genclass-races/1` file per test in `test-results/genclass/`, with where the test is declared (`location`), which the GitHub App's inline comments use) and the reporter + pure summariser that read those files and write `genclass-report.md` for the PR; peer deps only (`@playwright/test`, `@genclass/runtime`); zero-edit mode (`src/register.ts`, `wrap.ts`, `worker.ts`, `run.ts`: the command `genclass-playwright-run` gives an unmodified suite the same instrumentation by wrapping public Playwright objects in the worker process; `docs/github-app/workflows/genclass.yml` is the one file a repository adds); `test/e2e/run.mjs` is the real-browser check of both (its own workflow) |
| `packages/nuxt/`, `packages/astro/` | `@genclass/nuxt` (a Nuxt module, `@nuxt/kit`, built with `@nuxt/module-builder`) and `@genclass/astro` (an Astro integration, `injectScript("page", ...)`): from options `{ mode, token?, telemetry?, devtools? }` they generate the runtime's own one line (`/auto` or `/auto/guard`) plus a `window.GENCLASS_CONFIG` module imported before it; browser only, nothing on the server; `@genclass/runtime` is a peer dependency. The generated code is pure (`src/source.ts`, `src/index.ts`) and the tests check it exactly, then build one fixture app. Workflow: `integrations.yml` (Node 24); released by `release-nuxt.yml` on a `nuxt-v*` tag and `release-astro.yml` on an `astro-v*` tag (neither is on npm yet), which also install the packed tarball next to the runtime npm serves |
| `docs/adoption/listings/` | how the framework packages and templates get listed (nuxt.com/modules entry and steps, astro.build/integrations, sveltesociety.dev, awesome-vue and Angular lists): research and draft entries; nothing is submitted from the repo |
| `bench/visual/` | the visual checks' bench (GitHub Actions only, `.github/workflows/visual-measure.yml`): false reports on the demos, templates, compat apps and about 40 public sites, recall on faults planted from the harness, cost; public sites are counted per check kind only, never named in the repo, its run logs or plain artifacts (per-site results only encrypted with the `VISUAL_BENCH_KEY` secret) |
| `bench/sentry/` | GenClass next to Sentry, measured on this machine only: `e2e.mjs` (the published `@sentry/node` and `@genclass/node` each into a local collector, what each kept), `e2e-browser.mjs` (the same in headless Chromium with `@sentry/browser` and the runtime's monitor), `server-overhead.mjs` (request time, CPU and memory under load), `browser-size.mjs` (bundle sizes); its own `package.json` pins the Sentry versions; `README.md` has the method and the numbers |
| `bench/stall/` | `request-stalled` on the demos (`run.ts`, local, headless Chromium): false reports on clean and chaos trials, recall on planted 60 s hangs; numbers in RESULTS.md section 23 |
| `bench/late-load/` | the lite install's cost (`run.mjs`, train VM, headless Chromium; README "Lite install"): the Angular starter built without GenClass, with the first-line import and with the late loader (a dynamic import, or the script tag), each visited at 4× CPU throttling: load metrics, long tasks, script time, download and what the runtime saw; numbers in RESULTS.md section 28 |
| `compat/`, `templates/` | framework compatibility matrix (`RESULTS.md`) and starter templates (react-vite, nextjs, vue-vite, sveltekit, astro, nuxt, react-router, angular; `compat/templates-check.mjs` builds and boots them in Chromium against the packed runtime, module and integration); evaluation only |
| `telemetry-worker/` | the diagnostics collector with the dashboards, accounts, plans (`billing/plans.json`, version 10 since 2026-12-04: Free, Solo Dev (id `team`), Startup (id `business`), Enterprise; what each plan gets comes from that file; `src/plans.ts`) and teams (`src/team.ts`) (Cloudflare Worker), and the GitHub App, genclass-dev[bot], in `src/github/` (webhook, reviews of pull requests from the race files their test runs upload, `@genclass` commands, the link between a repository and an app; off until its secrets are set; `github-app.manifest.json` is the app's permissions and events; tests `test/github*.test.ts` against a fake GitHub; `docs/github-app/`; rule 10), GenClass for Shopify in `src/shopify/` (the embedded admin pages, session tokens and token exchange, webhooks, the runtime mirror, the framed dashboard, the Live view and Cluks for the store with its Shopify guidance (`cluks.ts`, `cluks-ui.ts`, `live-ui.ts`, `guide.ts`); off until its two settings are set; migration 0042; tests `test/shopify*.test.ts` against a fake Shopify; `shopify-app/README.md`), Live Watch and recordings with the Heatmap (`src/watch.ts` ingest and reads, `src/watch-ui.ts` the two views, `src/watch-story.ts` a recording as a story, `src/watch-heat.ts` paint timings at ingest and the heatmap's answer, `src/heat-ui.ts` its view; migrations 0028 and 0029; `docs/runtime/LIVE-WATCH.md`), and the errors of apps with no web page, which their Sentry SDK sends when its DSN names the app's project key (`src/sentry.ts`, `POST /api/<number>/envelope/`, migration 0026, the dashboard's Errors; rule 14), and the platform (`src/platform/`: `model.ts` is the one place that decides what is kept, then ingest of `genclass-ingest/1`, Sentry envelopes and OTLP, the stores for issues, traces, logs, metrics, monitors, releases, page speed and source maps, the minute and daily crons, `api.ts` the account's reads (`docs/platform/API.md`), `alerts.ts`, `ui.ts` the dashboard's views of all of it, `upstream.ts` the copy of each Sentry envelope GenClass accepts to the app's own Sentry, a setting of the app's owner (`sentry-tee.ts` sends it); migrations 0053 to 0062; rule 15; `scripts/local-collector.mjs` runs the worker's own code on `node:sqlite` for the benches). genclass.dev itself (the site, its admin and the pitch deck) and the page check (`scan-worker/`) live in the private repo genclass-dev/genclass-site, which has this repo as its `lib/` submodule |
| `shopify-app/` | GenClass for Shopify's app configuration (`shopify.app.toml`: managed install, no scopes, webhooks, `[network_access]` genclass.dev only) and theme app extension (`extensions/genclass/`: the embed block that loads the runtime from the app metafield, and `assets/genclass.js`, which starts recordings and analytics after the shopper's consent); the app itself runs on the collector (`telemetry-worker/src/shopify/`); `README.md` has the owner's setup steps; not a workspace, deployed with the Shopify CLI |
| `research/` | earlier Jev research: extension, `jev_local` (Python encoder the training scripts import), benchmarks |
| `docs/adoption/` | listing drafts for directories and registries (`listings/mcp.md`): steps, fields and entries, nothing submitted |
| `docs/github-app/` | the GitHub App: `README.md` (users: setup, what the lines mean, commands, settings, what it reads and keeps), `SETUP.md` (the owner: registering it with `scripts/github-app-setup.mjs`, secrets, the migration, first run), `DESIGN.md` (why it is built this way, threats, what is not built), `workflows/` (two files users copy); the Marketplace listing draft is `docs/adoption/listings/github-marketplace.md` |
| `docs/runtime/` | `OVERVIEW.md` (the long page behind the short root README), `CONTRACT.md` (binding), `API.md`, `ARCHITECTURE.md`, `OPTIONS-SPEC.md`, `THREAT-MODEL.md`, `VISUAL.md` (measured visual checks: design), `ANALYTICS.md` (interaction analytics: design), **`RESULTS.md`** (every measured number) |
| `scripts/` | Azure VM helpers (`vm.sh`, `azvm.sh`, `launch_run.sh`); `internal/` is gitignored working notes |

## Build and test

Node ≥ 20. CI (`.github/workflows/ci.yml`, Node 22) runs, in order:

```bash
ONNXRUNTIME_NODE_INSTALL=skip npm ci --no-audit --no-fund
npm run typecheck -w @genclass/runtime        # tsc on src/ only; tests are never type-checked
npm run build -w @genclass/runtime            # tsup: ESM entries, the script-tag IIFE, the CDN worker
cd packages/runtime
NODE_OPTIONS=--expose-gc npx vitest run --exclude "test/browser/**" --exclude test/review-perf.test.ts
NODE_OPTIONS=--expose-gc npx vitest run test/review-perf.test.ts --retry=2   # timing budgets; reported, not blocking
```

`packages/mcp/` (`@genclass/mcp`) has its own workflow, `mcp.yml` (typecheck, build, vitest; then the e2e in Chromium):
`npm run typecheck -w @genclass/mcp && npm run build -w @genclass/mcp && (cd packages/mcp && npx vitest run)`; the e2e
needs both packages built: `node packages/mcp/test/e2e/race.e2e.mjs`.

`packages/playwright/` (`@genclass/playwright`, the fixture and the race-file reporter) has its own workflow,
`playwright-reporter.yml` (typecheck, build, vitest; then the fixture's e2e in Chromium; never blocks `ci.yml`):
`npm run typecheck -w @genclass/playwright && npm run build -w @genclass/playwright && (cd packages/playwright && npx vitest run)`;
the e2e needs the runtime built too: `node packages/playwright/test/e2e/run.mjs`.

`packages/cli/` (`genclass`, the one command) has its own workflow, `cli.yml` (never blocks `ci.yml`):
`npm run build -w genclass && (cd packages/cli && npx vitest run)`; the tests need no network (genclass.dev is the
collector in process or a stand-in, the model and the sites are stand-ins). Its sources are plain `.mjs` and are not
type-checked.

`packages/sv/` (`@genclass/sv`, the Svelte CLI add-on) has its own workflow, `sv-addon.yml` (never blocks `ci.yml`):
`npm run typecheck -w @genclass/sv && npm run build -w @genclass/sv && (cd packages/sv && npx vitest run --project unit)`;
the e2e (`npx vitest run --project e2e`) needs the runtime built, pnpm, Chromium and the network (npm, jsDelivr).

`packages/nuxt/` and `packages/astro/` share `integrations.yml` (Node 24: Nuxt 4.6 and Astro 7 want Node 22.23 or
24.15 and later; typecheck, build, vitest; the tests build one fixture app each, so build the runtime first):
`npm run build -w @genclass/runtime && npm run typecheck -w @genclass/nuxt && npm run build -w @genclass/nuxt && (cd packages/nuxt && npx vitest run)`,
the same for `@genclass/astro`. The templates that use them are checked by `compat/templates-check.mjs`, not in CI.

One test: `npx vitest run test/delivery.test.ts -t "<name>"`. The 14 skipped tests are model-parity tests that need
`GENCLASS_MODEL_DIR`. CI also runs the `visual-browser` job: the first-load size against the release line (`FIRST_LOAD_BASE`, release/0.3.0 until 0.3.0 is on main; `test/first-load-size.mjs`, fails at 0.6 KB
growth on the visual branch, 0.5 KB before the review, pending the owner's OK) and `npx playwright test --config test/browser/visual/playwright.config.ts` in Chromium. The visual bench
(`visual-measure.yml`) is a separate workflow: manual dispatch (and pushes to `bench/visual/` on the visual branch);
it loads public sites, so it does not run on pull requests. Not in CI, ask before running: the model Playwright suite (`npm run test:browser`), `test/smoke/smoke.sh`, the
install suite (`test/install/run-all.sh`), the sim and realapps generators, the demos' eval, training, anything on
Azure, `git push`, `npm publish`.

## Hard rules

1. **Never make a correct app worse.** Observe never holds, delays or changes anything. An action runs only when the
   policy gate (`src/decide/policy.ts`) clears and the top diagnosis is not `expected`; model missing, late or
   erroring means the passive action. Report FIR (false interventions on clean runs) next to every recall number.
   Exception (owner request, 2026-10-19; CONTRACT.md §16): the coding-agent link (`src/agent/`,
   `docs/runtime/AGENT.md` section 9) is a test harness a developer imports in development builds, inert on pages not
   served from their machine. With a schedule they or their agent set, it holds response deliveries (each at most its
   delay plus `maxHoldMs`, never changed); without one it holds only a page load's first responses until the bridge's
   hello (at most `helloTimeoutMs`, 600 ms); `hold: false` turns every hold off; protected requests are never held (unless `holdProtected`).
   Report explore results with the false-report rate on the correct variant next to the races found.
2. **No hardcoded bug patterns.** The runtime computes facts and triages (`runtime.ts` → `trigger`); it never maps a
   fact pattern to a diagnosis or action with an if/then. `situation/build.ts` → `builtinApplicable` only says
   whether an action *can* run. Exception (owner, 2026-10-13): visual checks in `src/visual/` are measured checks,
   labelled as such (deterministic measurements with documented thresholds, reported as kind `"check"`, never as a
   model finding); they never decide network actions and never feed situations, facts, the event log, the gate or
   the model. Their runtime fixes follow rule 1: opt-in, reversible, never in `observe`. Design:
   `docs/runtime/VISUAL.md`. One indirect path stays: their page reads run in idle slices of 8 ms, but a read that
   makes the browser lay out a very heavy page can still take 50 ms or more, and the runtime's `perf` observer records
   any such long task as a `perf` event the model can read (VISUAL.md section 1).
   Second exception (owner, 2026-12-26): in observe, a report about a delivered response waits for what the page does
   with it, and one the page wrote nothing from is lowered to the possible tier and says so (`lookAtAnswer`,
   CONTRACT.md section 8, `docs/runtime/STALE-REPORT-WAIT.md`). It can only lower a report, never make one, whatever
   the diagnosis (a write that comes after such a report is then triaged on its own, like any write, so the model may be
   asked about it); it decides no action and is no part of the facts or the text the model reads.
3. **Model-visible text is frozen** (tag `situation-v2.3`). Any change to `src/situation/*`, facts, question, action
   or diagnosis wording, `util.ts` formatting/redaction, op or event names means a new tag, regenerated data, an
   `rt.py` mirror and retraining. Do not make such a change without an explicit go-ahead; exact-text tests exist.
   The numbers Reflex reads (`src/reflex/features.ts` and what each sense adds in its `features()`, with the visitor's clock
   in `src/trace/acts.ts`) are its input in the same sense: a change there means training and calibrating it again
   (`training/reflex/`), and `weights.ts` is generated, never edited by hand.
4. **`sim/` and `demos/` authors never read each other's code.** `sim/` and `realapps/` never read or model `demos/`
   or `compat/`; demos and compat apps are never tuned to the model and contain
   nothing beyond a normal integration.
5. **Determinism.** Runtime code uses the injected `Clock` (`src/clock.ts`); never `Math.random`, `Date.now`,
   `performance.now` or the global `setTimeout`. IDs come from counters. Same inputs give byte-identical situations.
6. **`test/review-*.test.ts` are a contract.** Fix `src/`, never the test.
7. **Dependencies.** `onnxruntime-web` is the only runtime dependency; ask before adding one. Keep the committed root
   `package-lock.json` in sync. TypeScript strict, ESM only, `src/` uses no Node APIs (`types: []`).
8. **Telemetry** stays disclosed (console notice, `TELEMETRY.md`, both READMEs, CHANGELOG), sends no page text
   unless the app opts in, keeps every opt-out (`telemetry: false`, `?genclass=no-telemetry`, localStorage, GPC) and
   never feeds a decision. Widening what is sent needs the owner's OK. Owner, 2026-11-20: the `genclass` command's
   setup turns interaction analytics on (`init --analytics`, said before it writes; `setup --no-analytics` and
   `genclass analytics off` are the opt-outs and work on every plan); the runtime's own default stays off. Owner,
   2026-12-23: every way of setting an app up also turns Live Watch on (`init` and `connect` with the app's first
   token, the onboarding prompt, the Connect window, the script tags), said before it is written, with the privacy page
   named; `--no-watch` and `genclass live off` are the opt-outs. The runtime's own default stays off, so an update of the
   package never starts recording a site whose owner did not ask for it.
9. **Publish only through the release workflows**: `.github/workflows/release.yml` on a `v*` tag whose version
   equals `packages/runtime/package.json`; `.github/workflows/release-mcp.yml` on a `mcp-v*` tag for
   `@genclass/mcp` (its first version is published once by the owner from the workflow's tarball, because npm sets up
   trusted publishing from an existing package); `.github/workflows/release-cli.yml` on a `cli-v*` tag for `genclass`
   (0.1.0 was published that way by the owner on 2026-11-12); `release-playwright.yml` on a `playwright-v*` tag for
   `@genclass/playwright`; `release-nuxt.yml` on a `nuxt-v*` tag for `@genclass/nuxt`, `release-astro.yml` on an
   `astro-v*` tag for `@genclass/astro` and `release-sv.yml` on a `sv-v*` tag for `@genclass/sv` (none of the three is
   on npm yet: each first version is the owner's one publish from that workflow's tarball, as for `@genclass/mcp`).
   Never `npm publish` by hand otherwise. Never push without being asked.
10. **The GitHub App acts only where it is installed, and only from evidence** (`telemetry-worker/src/github/`,
   `docs/github-app/DESIGN.md`; with the app, 2026-11-09). No code path comments, opens an issue or opens a pull
   request on a repository without an installation, mentions a person, or contacts anyone; nothing in this repository
   finds maintainers or sends them anything (genclass-dev/GenClass#173). Every line the app writes comes from a race
   file or a linked app's aggregates, through the reporter's escaping: nothing is inferred from a diff, and a finding
   that is gone is "not flagged now", never "fixed". It has no contents permission and reads its settings from the
   default branch only. Asking GitHub for another permission, storing more than the ids, hashes and titles in
   `migrations/0013_github_app.sql`, or reading a private repository without a plan needs the owner's OK, like rule 8.
   The owner's decision of 2026-12-04 (plans.json version 10) gives private-repository reviews to Free too
   (entitlement `github_private` on every plan).

11. **`genclass suggest` reports measured checks, and sends a digest, never code** (`packages/cli/src/suggest/`,
   `telemetry-worker/src/suggest.ts`; owner request, 2026-11-12). Every line it prints about an app is a check's
   result on a fact measured on the person's machine or from their own site. The model on genclass.dev (the owner's
   OpenAI key, a Worker secret that no code prints, logs or returns) only orders the failed checks and words the
   reasons: the server drops any id that was not sent, so it cannot add a finding. What leaves the machine is the
   digest in `digest.mjs` (failed checks with at most three evidence lines each, and the app's name, framework,
   address, payment provider and host): no source code, no file contents, no secret's value (a check that finds a key
   reports its kind, file and line). It is shown before the first send for a project, `--no-model` sends nothing, and
   the server stores a count per account and day. Changed by the owner on 2026-11-12: the digest also holds what the
   site says it is about (its title and meta description, 300 characters); besides ordering the checks, the model
   writes its own ideas for the app and website design ideas, each inspired by a real site it names (the server drops
   one whose site does not answer), always printed as the model's ideas, never as measured; and the last answer per
   account and app is kept (`suggest_results`, migration 0019) so that a plan out of runs for the day is shown its
   last answer, and a plan that shows part of the answer is shown the same one again. A plan with `suggestions.shown`
   set sees that many items and the counts of the rest, ideas and designs included, which are never sent to it; since
   plans.json version 10 (2026-12-04) every plan shows every item (Free saw one until then). Storing the digest,
   sending more than it holds, or changing who it goes to needs the owner's OK and a change to PRIVACY.md, like rule
   8. The measured checks run for everyone; a plan decides how many items of the answer are shown and how many runs a
   day (`billing/plans.json` `suggestions`).

12. **A terminal does what its approval page lists, and `genclass ask` sends a question, never code**
   (`telemetry-worker/src/cli.ts`, `src/ask.ts`, `src/account-pages.ts`; owner request, 2026-11-12). Every route under
   `/api/cli/` that reads or changes more than the account's list of apps checks that the CLI session was created
   after the approval page began to list it (`CLI_DASHBOARD_FROM`, `CLI_ACCOUNT_FROM`, `CLI_WATCH_FROM`, `CLI_PLATFORM_FROM`): adding one means adding its
   line to that page's list and a date that is not before the deploy, never widening an older session. Such a route
   runs the browser route's own code, so the owner check, the plan's rules and the limits cannot differ. A terminal
   never changes how an account signs in, pays or changes the plan, removes a member, links a GitHub repository, or
   deletes an app or the account. `genclass ask` sends the question and at most three earlier turns; the server adds
   a digest of the numbers that account's dashboard shows (`appDigest`) and gives both to the model, which is told to
   answer from the numbers only and that page names and labels are data. Nothing of a question or an answer is
   stored or logged, and it takes one of the plan's model runs a day, shared with `suggest`. What each plan gets comes
   from `billing/plans.json`: a session whose plan lacks the entitlement `cli` gets 402 from every `/api/cli/` route
   but the overview, the account and the GitHub App's state (`PRO_ROUTE_RE`); `ask` gates asking; a plan without
   `problems` goes through `src/dashboard.ts` stripProblems; one without `prompts` gets no "Fix:" advice, Copy
   prompt, Fix all, email fix prompt or `genclass fix` (stats answers carry `locked.prompts`; setup prompts stay
   free); `limits.problems_per_month` cuts the lists (`src/usage.ts` limitProblems; the totals count every one).
   Since version 10 (2026-12-04) Free has all of them, with no problems or live-fix cap. Before it, the command and
   asking were paid (from 2026-11-12), Free saw the totals only until version 9 (2026-11-29) and got no fix prompts
   from 2026-11-30. `genclass fix` builds its prompt on the person's machine and starts their own agent on a key
   press: nothing in this repository fixes code by itself. Sending the model more than the digest holds, storing a question or an answer, or letting a
   terminal do something the approval page does not list needs the owner's OK and a change to PRIVACY.md.

13. **A report by email says what the account's dashboards already show, to that account only**
   (`telemetry-worker/src/report*.ts`, migration 0020, PRIVACY.md "Reports and alerts by email"; owner request,
   2026-11-13). Every number, page and item comes from an app's stats under its own plan (stripProblems and
   stripAnalytics apply as on the dashboard), the GitHub App's stored reviews, the account's own sign-ins and its last
   suggest answer; nothing new is collected for it and no IP address is stored or shown. Priorities are rules in
   `appItems`; the model only writes the summary, from `appDigest` and the listed items, never an email, account id,
   app key or the key. It goes only to the account's email, with one-click unsubscribe, at most 30 a day, an alert at
   most once a day per app and rule. Sending more, to anyone else, or collecting anything for it needs the owner's OK
   and a change to PRIVACY.md, like rule 8. The emails from Karan (`telemetry-worker/src/founder*.ts`, migration 0050;
   owner request, 2026-12-25) are a person's: plain text, at most four per new account, ended by a reply or one click,
   no price or plan in them, facts only from the account's own dashboards, off unless `FOUNDER_EMAILS_FROM` is set.
   Their texts are in his name, so a changed text needs his OK before the deploy.

14. **An app's errors are what its Sentry SDK sent, cut down before anything is stored**
   (`telemetry-worker/src/sentry.ts`, migration 0026, PRIVACY.md "Errors, traces, logs and monitoring"; owner request,
   2026-11-29). The runtime needs a web page; an app without one (a desktop app, a server, a script) names its project
   key in its Sentry SDK's DSN, and nothing arrives unless its developer did that. Only an event with an exception or
   a message is read. Of it only the type, the message (200 characters), the place, at most 30 frames (function,
   file, line), the level, whether it was caught, and the names of the platform, SDK, release and environment are
   kept: never the frames' local variables, source lines or `abs_path`, breadcrumbs, the user, the request, tags,
   extra data, contexts, the server's name or the modules, and no other item of an envelope. What is kept is text the
   app wrote, so addresses, query strings, secret-named settings, signed tokens, e-mail addresses and home
   directories' names are taken out of it on a best effort (`scrub`, `scrubName`, `filePath`; say "best effort", never "never", about what a
   pattern finds), and the work per event is bounded whatever the SDK sent (2,000 characters of a string, limits on
   every pattern's repeats, a run of slashes included, one start in a run of the characters a pattern reads, and no URL parser on a
   frame's address: a
   pattern that can go back and forth over its input must not be added, and a new one goes through the test that
   times whole envelopes of the worst strings found). They are kept in
   D1 only (never R2, so never the export, forwarding or the model's evaluation), for the app whose key it is; a key
   that is no app's keeps nothing, and only this route's batches are read for errors, never one posted to
   `/v1/events`. A kind of error is deleted 90 days after it was last seen, and the counters keyed
   by its type and place 90 days after their day, on every plan (a plan's longer history keeps the plain count only). They are a fact the app
   reported: never a detection, never counted as a problem, and their list comes with the `problems` entitlement like
   every problem list. Keeping more of an event, reading another kind of item, keeping errors longer or writing them
   anywhere else needs the owner's OK and a change to PRIVACY.md, like rule 8. Rule 15 widens this for the platform's
   stores; the `errors` table and its counters stay exactly as described here.

15. **The platform keeps what `src/platform/model.ts` keeps, and nothing else** (`telemetry-worker/src/platform/`,
   migrations 0053 to 0062, `docs/platform/PROTOCOL.md`, PRIVACY.md "Errors, traces, logs and monitoring"; owner
   request, 2026-12-05). Errors, spans, log lines, metrics, check-ins, sessions and page-speed measurements arrive
   from the runtime's monitor chunk, `@genclass/node`, the Python package, a Sentry SDK or an OpenTelemetry exporter,
   and every one of them goes through model.ts's cleaners before any store sees it: one place decides what is kept,
   and an adapter never stores what it read itself. Text the app wrote is scrubbed on a best effort as in rule 14;
   routes keep their shape (`:id`), database statements lose their values, span attributes are an allow-list
   (`SPAN_ATTRS`), breadcrumbs are kinds and labels, never page text or typed values. Never kept: local variables,
   source lines, bodies, headers, cookies, IP addresses, a user's identity. Every list and string has a limit and every
   pattern bounded repeats. Each store has a per-app cap and a retention sweep, and deletes an app's rows with the
   app. In the browser, the monitor chunk is lazy, runs only when the app set `monitor: true` (off by default), with
   telemetry on and a project key, never adds a header
   or changes a request (the trace link is read from the answer's `Server-Timing`), and never writes to the event log
   or anything the model reads (rules 1 and 3). Its measured checks (slow queries, repeated queries, freezes,
   regressions) are labelled measurements, never model findings (rule 2). Alerts (`alerts.ts`) carry a summary, never
   a stack or an error's message: to the app's Slack and webhook destinations when its plan has forwarding, and, for
   the rules that say something is broken, by e-mail to the account's own address at most once a day per app and rule
   (rule 13). Keeping a new field, a new kind of record or keeping anything longer needs the owner's OK and a change to
   PRIVACY.md and model.ts together.

## Conventions and definition of done

- Modules open with a `//` header stating role and invariants; JSDoc on exports; named exports; relative imports
  with `.js`; 2 spaces, double quotes. Never throw into the host app: hooks and callbacks run in `try/catch`.
- Install lines name the newest runtime release. `0.3.0` is stable (npm `latest` since 2026-12-05), so every command a
  user or agent copies says plain `@genclass/runtime` (`npm install`, `npx ... init`), script tags pin the exact
  version, templates and peer ranges resolve to it. If a later line ships as prereleases first, its commands name
  `@beta` until its stable release, which moves `latest` and `beta` to it and drops `@beta` everywhere in one change. Exception: what `@genclass/mcp` runs or prints names the exact runtime, `RUNTIME_VERSION` in `packages/mcp/src/clients.ts`, set by `npm run sync -w @genclass/mcp`.
- A command that sits inside a package under another name is always written with its package
  (`npx -p @genclass/playwright genclass-playwright-run`, `npx -y @genclass/mcp init`). `packages/runtime/test/npx-names.test.ts` reads every tracked
  file and fails on an npx, npm exec, dlx or bunx command whose package is not on its lists of ours and of known tools.
  It cannot read arguments kept in a variable (`spawn("npx", args)`), and in prose outside backticks it takes an
  unknown one-word tool with no flag after it for a verb: check those yourself.
- Tests: one `<area>.test.ts` per area; `test/helpers.ts` → `setup()` gives a fake clock, server and scripted decider
  (default `mode: "guard"`; pass `mode: undefined` for observe). Name the CONTRACT section in the `describe`.
- Done means: `tsc` clean, `tsup` builds, both vitest steps pass with new tests, no review test edited, no
  model-visible text changed; public-surface changes update `docs/runtime/API.md`, the JSDoc in `src/types.ts` and
  `packages/runtime/CHANGELOG.md`; new numbers go to `docs/runtime/RESULTS.md` with the FIR next to the recall; say
  which checks you could not run and why.
