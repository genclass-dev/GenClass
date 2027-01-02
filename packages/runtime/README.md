# @genclass/runtime

[![npm](https://img.shields.io/npm/v/@genclass/runtime/latest?label=npm)](https://www.npmjs.com/package/@genclass/runtime)
[![npm beta](https://img.shields.io/npm/v/@genclass/runtime/beta?label=beta)](https://www.npmjs.com/package/@genclass/runtime?activeTab=versions)
[![CI](https://github.com/genclass-dev/GenClass/actions/workflows/ci.yml/badge.svg)](https://github.com/genclass-dev/GenClass/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/genclass-dev/GenClass/blob/main/LICENSE)

### Finds bugs in your web app as they happen, and fixes what it is sure of live once you turn fixing on.

GenClass Runtime (`@genclass/runtime`) is an open-source (Apache-2.0) browser library that reports race conditions in
web apps while they happen: stale responses that land over newer data, duplicate requests such as double submits,
inconsistent state and failure storms. A small model runs on the user's device, in plain JavaScript, and answers at
once, and each report comes with its evidence. By default it only reports (`observe`): it never holds, delays or changes a
request, a response or a state write. The opt-in `guard` mode can prevent a few of these failures, and `heal` is
experimental.

It is for front-end apps in React, Next.js, Vue, SvelteKit, Angular, Solid or plain HTML, and for the timing bugs
tests rarely catch: a slow response landing after a fast one, a button clicked twice, a save racing an edit, an
endpoint that starts failing at 2 a.m. Stale responses are reported for state it can see
([which](#automatic-state-discovery)).

**It needs a web page.** It runs in web apps and sites on computers and phones, and in web apps packaged with Capacitor,
Tauri or Electron ([one setting to know](#web-apps-packaged-for-phones-and-desktops)). During server rendering and in Node, `/auto`
installs nothing. A native mobile or desktop app, a server or a script has no page, and
GenClass's own SDKs for those are not released yet.

[Docs](https://genclass.dev/docs) · [Questions](https://github.com/genclass-dev/GenClass/blob/main/FAQ.md) ·
[Measured results](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md) ·
[API](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md) ·
[Changelog](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/CHANGELOG.md) ·
[Discord](https://discord.gg/KyKbg6HR76)

## Quick start

```bash
npx @genclass/runtime init
```

It finds your framework, shows the diff, then adds one import. Once you approve the diff, `init` also creates your
app's free dashboard at genclass.dev and sends it your `package.json` `name`; `--no-token`, `--no-telemetry` and
`--dry-run` create no dashboard and never contact genclass.dev, and `--token` uses the app you name
([Your dashboard](#your-dashboard)). Once its changes are written into an app with a token, `init` tells genclass.dev
it is installed (the token, the framework it found, its version and the mode; `--no-network` sends nothing), so that
app's dashboard asks for the live site: pages on localhost send nothing. With a new app `init` also turns on
[Live Watch](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md#live-watch-and-recordings-beta),
which records visits, page text included, for your dashboard; it says so first, and `--no-watch` leaves it out.

Or by hand:

```bash
npm install @genclass/runtime
```

```ts
import "@genclass/runtime/auto"; // first line of your entry file (Next.js 15.3+: instrumentation-client.ts)
```

(Next.js builds that should ship without it: [only in some builds](#only-in-some-builds-nextjs).)

Or with no build step, first in `<head>`:

```html
<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0"></script>
```

That is the whole setup. Open the page: the browser's console says `[GenClass] Model ready (GenClass 1). Mode: observe.`
Network traffic, user actions, errors and timing are observed, and so is your app's state:
React component state, Redux and Redux Toolkit stores, and Zustand stores with `devtools` are found automatically
([Automatic state discovery](#automatic-state-discovery)). Pinia, Svelte stores, signals and a plain HTML page's DOM
are not: there, GenClass 1 can name a stale response only when the page shows it, and registering your store helps
(double submits need no state).

**Versions:** this README describes `1.0.0`. From `1.0.0` the
built-in decisions, GenClass 1 (called Reflex in the code and the options), are the default; the text model `@genclass/runtime-model@0.2.0`, which decides everything up
to `0.3.6`, loads only when it is needed ([Model quality](#model-quality)). `1.0.0` is the
stable release, npm's `latest` since 2026-12-27 (the releases before it are `0.3.0`, 2026-12-05, to `0.3.6`, after `0.3.0-beta.0` to
`beta.11`; the `beta` dist-tag points at `0.3.0`). The older `0.2.x` has no token, dashboard, interaction analytics, visual checks or agent link
and ignores those options without a word (a TypeScript app gets a type error for `analytics` and `token`), and its CLI
has no `login`, `dashboard`, `scan` or `--sink`: upgrade with `npx @genclass/runtime init`. Pin the script tag: the
unversioned URL serves `latest`, and the CDN cache may serve an older release. A feature marked
with a beta number (`0.3.0-beta.2`, say) is not in the betas before it.

> **Anonymous diagnostics are on by default** on public hosts: GenClass's decisions and counts, no text from your
> page, sent to the GenClass maintainers to improve the model. Off on `localhost` and other local hosts from `0.2.2`
> (`0.1.0-beta.3` to `0.2.1` send from them too). Opt out for everybody with
> `npx @genclass/runtime init --no-telemetry` when `init` set GenClass up, or with `telemetry: false` in the options
> GenClass starts with; for one browser with `localStorage["genclass.telemetry"] = "off"`; for one page load with
> `?genclass=no-telemetry`. Browsers sending Global Privacy
> Control are never collected.
> Details: [Privacy and telemetry](#privacy-and-telemetry) and [TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md).

## Contents

[At a glance](#at-a-glance) · [Modes](#modes) ·
[What it looks for](#what-it-looks-for) · [Safety and cost](#safety-and-cost-measured) ·
[Model quality](#model-quality) · [Costs](#costs) · [Privacy and telemetry](#privacy-and-telemetry) ·
[Known limitations](#known-limitations) · [Install](#install) ·
[Lite install](#lite-install-after-the-page-has-loaded) ·
[For AI coding agents](#for-ai-coding-agents-installing-genclass) · [Audit a page](#audit-a-page) ·
[Your coding agent](#your-coding-agent-replay-and-explore) ·
[protect()](#function-specific-protect) · [Your dashboard](#your-dashboard) ·
[Automatic state discovery](#automatic-state-discovery) · [State it can protect](#state-it-can-protect) ·
[Visual and CSS checks](#visual-and-css-checks) · [Observability](#observability) ·
[Configuration](#configuration) · [Performance](#performance) ·
[Content-Security-Policy and self-hosting](#content-security-policy-and-self-hosting)

## What it looks like

When the model flags something, the console gets one plain-English line per detection or intervention, followed by a
collapsed group with the evidence. Here a typeahead's slow response for "rea" lands after the response for "reac".
This is real output (format unchanged since `0.1.0-beta.0`; the text model, q8 on WASM, in Node) in the default observe
mode. The
response reaches the app at once, exactly as without GenClass, and the decision is made in the background:

```
[GenClass] Model ready (genclass-runtime-r17, wasm, q8, 0.43s). Mode: observe.
[GenClass] Flagged a stale response: search.results was written twice by other operations since its operation (#6)
started (version 1 → 3), last 0.69s ago by GET /api/search?q=reac (#8), which started 0.09s after #6, from a later
user action (#7). (stale, 0.96)
```

With GenClass 1 (`1.0.0`) the first line reads `[GenClass] Model ready (GenClass 1). Mode: observe.`: it needs no worker,
because a decision takes about 0.2 ms (the first ones on a page a few milliseconds).

The same run in guard mode (captured with text model 0.1.0; how often model 0.2.0 acts: [Model quality](#model-quality)).
The results for "reac" stayed:

```
[GenClass] Prevented a stale response: search.results was written twice by other operations since its operation (#6)
started (version 1 → 3), last 0.69s ago by GET /api/search?q=reac (#8), which started 0.09s after #6, from a later
user action (#7). Delivered the response to GET /api/search?q=rea (#6) and dropped the state changes it makes over
newer data (search.results). (stale, 0.97; discard 0.98)
```

## At a glance

| | |
|---|---|
| Default | `observe`: reports only; never holds, delays or changes a request, response or state write |
| Opt-in | `guard`: drop a stale response's writes, reuse a duplicate's result, defer, back off. `heal` (experimental): also retry, serve cached, block, hedge, roll back, resync |
| Detects and acts, GenClass 1 (default from `1.0.0`, `balanced`, held-out moments of apps built with real libraries) | names 53% of the problems rightly, right 88% of the time, 1.2 false names in 100 visits; takes 32% of the possible improvement in `guard` and 55% in `heal`; false interventions 0.08% and 0.47% |
| Detects, text model (observe, `balanced`, held-out real apps, scored offline) | 75% of duplicate submits, 30% of stale overwrites (`situation-v2.3` slice; 21% on `situation-v2`), 6% of broken state, with the right diagnosis; report gate fitted to keep false detections at or below 2% (real apps) / 3% (simulated) of clean decisions, met on held-out test (exact rate not published) |
| Acts, text model (guard, `balanced`) | on 7.8% of clear simulated and 7.5% of actionable real-app cases where acting would help; false interventions 0.13% (held-out simulated), 0.00% (held-out real apps) |
| First-load JavaScript | 109.2 KB gzip with `/auto`, 99.3 KB with `GenClass.init()` ([Performance](#performance)) |
| Model (GenClass 1, `1.0.0`) | about 440,000 parameters in two files of the package, about 0.7 MB (0.4 MB compressed), loaded after start; answers in the same task, in about 0.2 ms; no worker, no WebAssembly, no download from another host |
| Text model (only when needed from `1.0.0`: [Costs](#costs)) | 10.2 MB (q8: WASM, and WebGPU without `shader-f16`) or 13.6 MB (fp16: WebGPU with `shader-f16`), downloaded once (at idle up to `0.3.6`, on demand from `1.0.0`) and cached; about 180 ms per decision on one WASM thread (estimated in Node, not in a browser); not loaded on devices reporting 2 GB of memory or less, or on Save-Data |
| Memory | text model: +190 to 280 MB in the renderer while it is loaded (one pilot app, `0.1.0-beta.3`); GenClass 1: +16 MB (the text model +138 MB on the same empty page) |
| Runs in | web pages: any framework or plain HTML, computers and phones, webviews; not native apps or servers |
| Browsers | measured in Chromium; Firefox, WebKit and a macOS webview had one narrow test each ([Known limitations](#known-limitations)) |
| Data sent | anonymous diagnostics without page text, on by default on public hosts, off on local hosts; `telemetry: false` turns them off |
| License | Apache-2.0, the model package too |

Sources: [RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#current-numbers-in-one-place)
§1, §2, §10, §11 and §17, and the
[model card](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime-model/MODEL_CARD.md).

## Modes

| mode | what it does | non-passive actions |
|---|---|---|
| `observe` (**default**) | Finds and reports what it sees and what it would have done. Never holds a request or a response, never runs an action. | none |
| `guard` (opt-in) | Also prevents failures with minimal guard-tier actions: `discard`, `defer`, `coalesce`, `delay` (not with GenClass 1) and, with GenClass 1, `skip` (drop a stale response's writes, reuse a duplicate's result, back off, keep a double click from counting twice). Only when the model's gain gate says acting beats doing nothing by the profile's margin and the top diagnosis is not `expected` ([model card](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime-model/MODEL_CARD.md) of the text model). | guard tier |
| `heal` (**experimental**) | Also recovers: `retry`, `serve_cached`, `block`, `hedge`, `rollback`, `resync` and, with GenClass 1, `again` ([what each does](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#triggers-and-actions)), plus your own actions. The guard-tier actions may need a lower margin here than in guard (`gate.guardInHeal`, `1.0.0`): you chose heal, so you accept more risk. | guard + heal tier |

`GenClass.init()` with no `mode`, `/auto` and the script tag without `data-mode` observe only (`0.1.0-alpha.0` and
`0.1.0-beta.1` defaulted to `guard`). Pass `mode: "guard"` or `init --mode guard` to let it act.

**Detections in observe (`0.3.0`).** A detection is *likely* when the model's top diagnosis is not `expected` and its
probability reaches the report gate (0.90 at `balanced` with model 0.2.0; GenClass 1 has a value per trigger,
`rt.gates(trigger).report`): one console line with its evidence. Observe
also reports *possible* detections, from the `eager` report value (0.70 with model 0.2.0) up to the gate: on
`console.debug`, counted
apart (`summary().possibleDetections`) and sent in the anonymous diagnostics as `detect` events with `tier: "possible"`.
`rt.on("detect")` and `report` get them only when you set `detect: "possible"` explicitly, sinks only with
`possible: true`; `detect: "likely"` turns them off. What goes wrong while the model loads is let through at once and
reported once the model is there, in every mode (`1.0.0`; at most 32 wait, and nothing is done about them later). With
the text model, situations of a hidden tab are decided when it is visible again, at the possible tier at most; GenClass 1
decides them at once (`1.0.0`)
([RESULTS.md §11](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#11-observe-mode-detection-in-030-the-possible-tier-and-deferred-situations)).
In `1.0.0`, a report about a response waits for what your page does with it: when the page writes nothing from it, as
a correct page does with an old answer, and is not seen to show it, it is a possible one that says so (`decision.wroteNothing`), whatever its
probability.

**Uncaught errors (`1.0.0`).** An error nobody caught, a promise rejection nobody handles and what you give to
`rt.reportError()` are reported as the facts they are, in every mode and also before the model is there: what, where,
and the request and the click before it. No model is asked and nothing is done about them. The same error gives one
line a minute with its count, a page at most 20. Errors your own handler or an error boundary takes, rejections
handled a moment later, aborted requests, "Script error." without details, ResizeObserver notices and browser
extensions give none. What looks like a secret is left out of the text; a person's name in a sentence of your app's
own is not recognised (`redact`). A sink gets them with `kinds: ["error"]` only; they are not part of the anonymous
diagnostics ([API](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#reports-explain-and-undo)).

### How eager should it be?

Once you opt into `guard` or `heal`, GenClass only acts when the model is confident enough. You choose how confident:

```ts
import { GenClass } from "@genclass/runtime";

GenClass.init({ aggressiveness: "cautious" }); // "cautious" | "balanced" (default) | "eager", or a number 0 to 1
GenClass.runtime?.setAggressiveness("eager");  // change it later (the devtools have a selector too)
```

`cautious` acts less often; `eager` fixes more at a higher risk of acting when it did not need to (numbers under
[Model quality](#model-quality)). In observe, aggressiveness only moves the report gate: 0.95 / 0.90 / 0.70 for
cautious / balanced / eager with the text model, and a value per trigger with GenClass 1. The thresholds ship with the model
(in GenClass 1's weights file, in the text model's `meta.json`), fitted on held-out dev data.
`policy.thresholds` overrides them (with a gain gate, which both models have, `guard` and `heal` are margins in cost
units, not probabilities); `rt.gates(trigger)` shows what is in force. A margin you set replaces every margin of that
tier, also where the model's own says never to act.

**Limits and switches.** Actions are limited to 60 per minute, 10 per minute on the same subject and 200 per session
(`policy.actionLimits`). `?genclass=off` (or `localStorage.genclass = "off"`) installs nothing. `GenClass.init()`
never throws, and outside a browser it returns a runtime with no observers and no model; for tests, use
`createRuntime(options)`.

## What it looks for

Actions other than flagging need `guard` or `heal`:

| situation | example | what GenClass can do |
|---|---|---|
| Stale response | an old search response lands after a newer one | deliver it but drop its writes over newer data, or defer it (guard); from `1.0.0` also without visible state: give the app the newer answer again (guard) |
| Race / conflict | a server echo would overwrite what the user just typed | drop the stale part, defer (guard) |
| Duplicate | a double click sends the same order twice | keep the second press from the page (`skip`, guard, with GenClass 1), or, with the text model, reuse the first response (`coalesce`, guard; [its limits](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#triggers-and-actions)) |
| Inconsistent state | the cart total no longer equals the sum of the lines | roll back or resync (heal) |
| Failure pattern | an endpoint fails 5 times in a row | serve the last good response (heal) |
| Transient failure | a one-off 503 | retry (heal) |
| Slow or flooding | 8× slower than usual; a render loop hammering an API | hedge (heal), delay (guard, not with GenClass 1) |
| Unusual behaviour | an operation writes different fields than it usually does | flag; roll back (heal) |
| Your own question | "is now a good moment to start the upload?" | `rt.ask()` / `rt.decide()` |

The runtime decides at ten **triggers**: `delivery` (a response or WebSocket/EventSource message is about to reach
the app), `request`, `failure`, `stall`, `mutation` (a salient store write no delivery decision covered),
`inconsistency` (a learned relation such as `total == sum(items[*].price × qty)` broke), `transition` (an operation
wrote different fields than usual), `error`, `press` (`1.0.0`, with GenClass 1: the same control pressed again within
0.3 s) and `ask` (your own question, always asked). By default the others reach
the model only when salient; the rest is a cheap fact computation. The model gives a diagnosis (`expected`, `stale`,
`conflict`, `duplicate`, `inconsistent`, `failing`, `slow`, `overload`, `unusual` or `transient`) and picks an
action. The runtime has no list of known bugs: triage picks the situations, the model decides. Every trigger's actions:
[API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#triggers-and-actions).

**Delivery decisions.** In guard and heal, GenClass decides about responses *at the network boundary*, before the app
sees them (observe decides in the background), and never holds or reorders the app's store writes. A delivery is
salient only when a field it is predicted to write already holds **newer applied data**, or it would **revert a
pending local change** or **replace text the user typed**; from `1.0.0`, with GenClass 1, also when another request of its
endpoint or a write overlapped it and no state GenClass can see explains it. The text model then reads facts such as
these (GenClass 1 reads about 350 numbers and yes/no facts about the same moment, no names and no text, so renaming a
variable or an endpoint cannot change a decision, and it cannot tell an order from an add-to-cart by its name; only at a second
press it is told whether the button's words mean one order or one more):

```
The response has search.results = 1 item ["rea-1"]: neither the current value 1 item ["react-1"], nor the value when #4 started.
The response to GET /api/search?q=rea (#4) arrived after 1.80s (200); the app has not seen it yet.
This request comes from user typed "rea" into input "Search" (#3), started 1.80s ago.
```

**Slow is `stall`, not `delivery`.** A delivery decision is about a response overwriting newer, pending or typed
state, never about how long it took: a response with no such conflict is delivered without a model call however slow
it was (unless `triage: "always"` or a standing question with `always` asks). A slow request is asked about through
`stall`, against latency baselines learned per page load and never stored: once 5 requests with the same signature
(method and path pattern, such as `POST /api/sessions/:id/offer`) have succeeded in this page load, each later one
becomes a stall when it is in flight longer than the largest of 4× their median, 2× their p95 and 0.5 s, so a 6 s
request after five 70 ms ones is asked about after 0.5 s. Slow successes stay in the window: below 20 samples the
slowest sets the p95, so after one slow request, later ones are held to at least twice its time. Without a baseline, a
request becomes a stall only after 10 s in flight. A 4 s call made once per page load, or a 6 s call before its
signature's fifth success, therefore gets no stall decision.

Clean in-order typeahead and autosave make no model calls and hold nothing. The model does not catch logic that is
consistently wrong, CSS or security bugs, and it never rewrites your code; some visual and CSS bugs are covered by
[measured checks](#visual-and-css-checks). Opt-in flow expectations (`learn: { expectations: true }`)
report a usual step that did not happen; off by default until their false-report rate is measured
([EXPECTATIONS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/EXPECTATIONS.md)).

<a id="why-its-an-easy-yes-measured"></a>

## Safety and cost (measured)

These hold for the runtime; whether the model's decisions are good is under [Model quality](#model-quality).

- **It is not expected to make a working app worse.** Decisions about responses happen at the network boundary, which
  looks like ordinary latency to your app, and the default never holds or reorders your app's own store writes. With a
  model that never intervenes (heal mode, compared against observe mode), GenClass changed the outcome in **0 of 396**
  clean runs across **66 real apps in 23 frameworks** (including 14 open-source RealWorld front-ends), 6 seeds each
  (runtime as of `0.1.0-alpha.1`; not re-run since). The check compares final page text (inputs and alerts excluded) and
  server state, not request timing, store contents or observe against no GenClass. With network chaos, 3 of 198 runs
  differed: a request held about 25 ms changed the simulated network's draws
  ([RESULTS.md §4](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#4-never-make-a-correct-app-worse-runtime-design-comparison)).
- **Every mode, on seven idiomatic apps** (runtime commit `d04eff3`, the 0.1.0-beta.4 code: the matrix has not run
  0.2.0's other changes or anything since; model 0.2.0 at `balanced`, 2026-10-10). The
  [compatibility matrix](https://github.com/genclass-dev/GenClass/blob/main/compat/RESULTS.md) (six frameworks,
  React, Next.js, Vue, SvelteKit, Angular and Solid, and plain HTML; 15 data layers; 10 seeds per cell) found 0 bugs
  introduced in 3,510 runs with GenClass and 0 actions in 1,760 guard and heal runs on correct apps. Observe left page
  and server state identical to the run without GenClass in every cell but one, an app's own timing race (SWR's
  optimistic rollback) that came out right with GenClass, with no action taken: observe holds nothing, but its
  main-thread work is not zero. Observe reported 49 false findings in 880 correct-app runs, all in one polling and
  fan-out scenario.
- **Normal traffic costs little.** The model is consulted only for salient situations ([Performance](#performance)).
- **The model runs in the browser**: no inference server, no API key, and decisions
  never wait on the network.
- **You can see what it did, and undo it.** Every detection and action gets one console line with its evidence;
  `rt.explain(id)` shows the situation in words (what the text model reads); discards and rollbacks can be undone.

## Model quality

**GenClass 1**, the default from `1.0.0`: a network of about 440,000 parameters that reads about 350 numbers and yes/no facts
about the moment. `balanced`, on 2,764 held-out decisions of apps built with real libraries and 4,843 of simulated ones:

| | improvement taken, real | simulated | false interventions, real | simulated |
|---|---|---|---|---|
| `guard` | 32% | 20% | 0.08% | 0.06% |
| `heal` | 55% | 62% | 0.47% | 1.13% |

It names 53% of the problems rightly in real apps and 57% in simulated ones; when it names one, the diagnosis is right 88% and 91% of
the time. It is good at second presses and failed requests. It names slow requests well but can do little about them. It is weak at late answers, writes over newer data and broken state.
All profiles: [RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md).

**The text model**, the only model up to `0.3.6`; from `1.0.0` it answers `rt.ask()`, standing questions, custom actions
and labels of your own, or everything with `model: { engine: "text" }`. Every number in the rest of this section, in the
matrix above and in the demos below is the text model's. It is `genclass-runtime-r17` 2.0.0-rc4t
(`@genclass/runtime-model@0.2.0`, training run `r17-v2dT`): an
encoder of 8.1M parameters plus 0.7M of heads, trained on simulated apps and on real apps driven in headless
Chromium. It ships a gain gate with one fitted profile per aggressiveness level. FIR, the false-intervention rate, is
the share of cases where doing nothing was best but the gate fired anyway. Held-out test,
[RESULTS.md §1](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#1-model-stages-compared-held-out-simulated-apps):

| profile | guard FIR | guard recall (clear / real) | heal FIR | heal recall (clear / real) | report threshold | detected (duplicate / stale / broken) |
|---|---|---|---|---|---|---|
| `cautious` | 0.005% | 2.4% / 1.4% | 0.26% | 3.7% / 3.8% | 0.95 | 72% / 28% / 0% |
| **`balanced` (default)** | 0.13% | 7.8% / 7.5% | 0.59% | 7.1% / 10.4% | 0.90 | 75% / 30% / 6% |
| `eager` | 0.54% | 14.2% / 21.0% | 1.84% | 17.1% / 24.2% | 0.70 | 77% / 45% / 13% |

FIR is on simulated apps; on held-out real apps it was 0.00% for every profile. The targets are 0.1% (guard) and 0.5%
(heal): `cautious` meets both, `balanced` is slightly over both, `eager` trades well over them for about twice
`balanced`'s recall. Pick `cautious` if a wrong intervention costs more than a missed one.

- **Observe (default).** At `balanced`, scored offline per situation on held-out real apps, it reports 75% of duplicate
  submits, 30% of stale overwrites (`situation-v2.3`; 21% on `situation-v2`) and 6% of broken state with the right
  diagnosis. End to end in the compatibility matrix (commit `d04eff3`), it made 10 duplicate-submit detections
  over 10 seeds in each of the 14 data layers with that bug, and 10 stale-response detections in all over the 110
  stale-typeahead runs (none in 7 of those 11 layers), with 49 false findings in 880 correct-app runs. The 0.2.0
  report gate was fitted on dev data to keep false detections at or below 2% (real apps) / 3% (simulated) of clean
  decisions, and met that on held-out test; the exact rate is not published (RESULTS.md §11; model 0.1.0's exact rates:
  §1). One recurring pattern in your app can produce many more; `aggressiveness: "cautious"` raises the bar, for the
  whole app or for one page (`routes`). `policy.thresholds.report` puts one number in place of every limit: with
  GenClass 1 that raises some and lowers others (`rt.gates(trigger)` shows them). Set `detect: "possible"` with it, or
  old answers your page ignores are reported as likely again. With the
  possible tier, the fit held false detections to at most 5% / 6%; the share of possible ones that are false is not
  measured. Three 0.3.0 runtime fixes (overwritten writes decided in observe on slow devices, the body wait, the idle
  unload) can add likely reports, false ones included, at a rate not measured yet; `detect: "likely"` does not turn them
  off.
- **Guard (opt-in).** It rarely acts and misses most problems (the `balanced` row: it acts on 7.8% of clear
  simulated cases at a FIR of 0.13%). Precision among its actions was not measured for 0.2.0.
- **Heal (experimental).** Its FIR at `balanced`, 0.59%, is over the 0.5% target, and it acts on 7.1% of clear
  simulated cases.
- **Not yet met:** diagnosis ≥ 95% and clear-case recall ≥ 80%; recall is the open problem (training data:
  RESULTS.md §6).
- **Format.** Trained on `situation-v2` and `situation-v2.3` data; this runtime renders `situation-v2.3`.

On the six demo apps under network chaos, the text model's shipped gates did not lower the bug rate (72% with GenClass
off, 70%
observe, 72% guard, 73% heal), with 0 false interventions on clean trials
([RESULTS.md §5](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#5-demos)). Its main
value today is observe mode: plain-English detections with the evidence.

## Costs

**From `1.0.0`, with the default engine,** a page loads two files of the package after GenClass has started, about 0.7 MB
(0.4 MB compressed), from your own origin with a bundler and from the script tag's origin otherwise. There is
no worker, no WebAssembly and no download from another host, also on small devices and Save-Data connections. On an empty
page in Chromium (a fast laptop, files served locally, 9 loads) GenClass 1 is ready 27 ms after the page starts, the text model after 519 ms;
GenClass 1 adds 16 MB to the page's process, the text model 138 MB. Neither made a task over 50 ms, also not on a processor slowed
down four times ([RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md)).
Live Watch, which `init` turns on with an app's first token, loads one more file after the start, 16.3 KB gzip.

**The text model** (the only model up to `0.3.6`) loads from `1.0.0` only when it is needed: `rt.ask()` or `rt.decide()`,
a standing question, a custom action, diagnosis labels of a plugin, a `vocabulary` of your own, `model: { engine: "text" }`,
or when GenClass 1's files cannot load. What the rest of this section says about the model is about this one.

GenClass's own tests measure the JavaScript every page loads: 109.2 KB gzip for `/auto` and 99.3 KB for the main
entry ([Performance](#performance)). They measure no load times or memory in a browser (the visual bench measures
only the visual checks' own long tasks, RESULTS.md §13 and §14). The numbers below come from one real app (a pilot
app: a Next.js 16 ordering site, production build served by `next start`, Chromium, a phone-sized viewport, 4× CPU
throttling, medians of 5 runs, observe mode), measured twice, with different versions, setups and controls. Compare
each column only with its own control, and read them as one app's numbers, not a bound:

- **`0.1.0-beta.3` (2026-10-09, model 0.2.0):** `GenClass.init({ mode: "observe", telemetry: false })` from the
  main entry (no state discovery), the model from jsDelivr; Playwright Chromium, 390×844
  ([RESULTS.md §17](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#17-browser-cost-on-a-pilot-app-2026-10-09-and-2026-10-10)).
  JavaScript was compared with the app's build without GenClass. Everything else was compared with the same build
  loaded with `?genclass=off`, which skips installing GenClass but still downloads and evaluates its code, so those
  rows leave out the cost of loading it.
- **`0.3.0-beta.0` (2026-10-17):** compared with the same commit built without GenClass
  ([a build-time switch](#only-in-some-builds-nextjs), so the control ships none of its code), Chromium on a desktop
  Mac. `@genclass/runtime/auto/observe` was loaded first and synchronously, before hydration, on `localhost` (so
  development-host defaults applied) and with options that are not the defaults: visual checks and flow expectations
  on, `debug` on, telemetry with every decision record (`decisionSample: 1`, no per-page cap), possible detections,
  the model self-hosted (WASM q8, 1 thread). The JavaScript includes the app's own small wrapper around GenClass.
  These are one app's numbers with these options, not GenClass's defaults
  ([RESULTS.md §25](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#25-one-apps-browser-cost-030-beta0-measured-by-the-apps-owner-2026-10-17)).

| | `0.1.0-beta.3` (2026-10-09) | `0.3.0-beta.0` (2026-10-17) |
|---|---|---|
| JavaScript on each page's first load | +97 KB gzip on every page (today: [Performance](#performance)) | **+111.4 KB** on the wire (`/` 346.0 → 457.4 KB, `/menu` 285.7 → 397.1 KB) |
| Load event | no measurable change (control: `?genclass=off`) | **73 to 156 ms later** (`/` 222 → 295 ms, `/menu` 213 → 369 ms, medians) |
| Long tasks (over 50 ms) | no measurable change (control: `?genclass=off`) | first long task **about 55 ms longer** (`/` 57-71 → 116-132 ms); warm loads went from none to 1 or 2 of 50-62 ms |
| LCP | no measurable change (control: `?genclass=off`) | no regression above the noise |
| Main-thread JS heap | +0.4 MB | +1.5 to 1.8 MB |
| **Memory: renderer RSS (holds the model worker)** | **+190 to 280 MB** while the model is loaded (cold and warm) | not used (too noisy) |
| **Memory: per process (`top`, renderer and worker, 12 s after load)** | not measured | **+117 to 175 MB** while the model is loaded |
| **First visit download** | **about 13 MB** on WASM after the load event (12.7 MB measured: q8 model, ONNX Runtime wasm, tokenizer); WebGPU: a 5.5 MB brotli ONNX Runtime build, and with `shader-f16` the 13.6 MB fp16 model instead of the q8 | **about 14.0 MB** from the app's own origin, of which the q8 model is 10.2 MB (sent uncompressed) |
| Later visits | about 1 KB (`model.json` revalidated); the rest comes from Cache Storage, checked with sha256 | about 1 KB |
| Model load | WASM (1 thread): 0.9 to 1.3 s cold, 0.4 s warm. WebGPU (Apple M-series): 12 s cold, 2 s warm | WASM q8 (1 thread): 0.85 to 1.0 s cold, about 0.4 s warm (`status.loadMs`); model ready 1.25 to 1.5 s after navigation cold, 0.75 to 0.85 s warm (medians per page) |
| Model latency per decision | not measured | 97 to 127 ms (`Decision.latencyMs`: from the call to the worker to its answer, on the main thread's clock) |
| App build output | +41 MB of unused ONNX Runtime files (none since `0.2.0`) | no `.wasm` files |

The `0.1.0-beta.3` "no measurable change" leaves out loading GenClass's code, which its control did too; the
`0.3.0-beta.0` column includes it. What made the first long task longer (running the entry before hydration, or the
runtime's own install work) was not measured. To ship no GenClass code in builds that do not use it, see
[Only in some builds (Next.js)](#only-in-some-builds-nextjs): `?genclass=off`, `enabled: false` and `model: false`
stop work, not the download. To keep it out of the page load and still run it on some page loads, see the
[lite install](#lite-install-after-the-page-has-loaded).

**On phones** the text model's memory and download are what matter. **By default it is not loaded on devices that
report 2 GB of memory or less, nor on Save-Data connections** (since `0.3.0`; `model.loadIf` defaults to
`{ minDeviceMemoryGB: 4, saveData: "skip" }`; Safari and Firefox do not report device memory and load). The runtime
then keeps deciding with GenClass 1, and your questions reject; with `engine: "text"` it observes without a model (nothing is
detected or prevented on that device). It says why in one console line. `model.loadIf` also takes a function, such as
`(env) => !env.mobile` for no model on phones;
`model.preload: "lazy"` downloads on the first salient situation (GenClass 1's files too), and `model.unloadAfterIdleMs`
frees the worker's
memory (guard and heal actions after a reload: FIR not measured, RESULTS.md §11). `model: false` turns both models off
and keeps the runtime
observing with no download and no worker.

## Privacy and telemetry

- **Decisions are local.** Situations are built and decided in the browser; nothing is sent to make a decision.
- **Anonymous diagnostics are on by default** with `GenClass.init()` in a browser (and so with `/auto`, the script
  tag and `init` setups), except on local and private hosts (`localhost`, `*.localhost`, `*.local`, `*.test`,
  `127.0.0.1`, `::1`, private IP ranges), in Node/SSR, and in `createRuntime()`. `0.1.0-beta.3` to `0.2.1` send from
  local hosts too (fixed in `0.2.2`), and `0.1.0-beta.3` to `0.2.0` send the redacted situation text by default. They
  go to the GenClass maintainers' collector
  ([`telemetry-worker/`](https://github.com/genclass-dev/GenClass/tree/main/telemetry-worker), a Cloudflare
  Worker writing to a private R2 bucket) and are used to improve the model. One console notice per page says it is on.
- **By default no text from your page is sent.** Sent: a random per-page session id, versions, mode, device class,
  the app's hostname and id-normalised path, and per decision (every action and veto; detections and other decisions whose
  diagnosis is not `expected`, from `1.0.0` at most 30 a minute; of the routine ones, one in four and at most 200 per page
  load; the summary counts all of them) the trigger, the diagnosis and its confidence, the action and gate, the outcome and latency. The collector
  adds the visitor's coarse country (two letters) and stores no IP address or user agent.
- **Opt out:** `npx @genclass/runtime init --no-telemetry` writes the opt-out into what `init` added to your project. By
  hand, with the one line (`/auto`): `<meta name="genclass" content="telemetry=off">` in `<head>`, or
  `window.GENCLASS_CONFIG = { telemetry: false }` in an inline script in `<head>` or in a file of its own imported right
  before `/auto` (above the import in the same file it comes too late). If your build puts `node_modules` in a chunk of
  its own (a "vendor" chunk), that file comes too late as well, also the one `init` writes: use the `<meta>` tag or the
  inline script. Script tag: `data-telemetry="off"`.
  `GenClass.init({ telemetry: false })` works only where that call starts GenClass: after `/auto` or the script tag it
  does nothing, and the console does not say so. One browser: `localStorage.setItem("genclass.telemetry", "off")`. One
  page load: `?genclass=no-telemetry`. Browsers sending Global Privacy Control are never collected. `runtime.telemetry`
  says whether it is on and why not.
- **The situation text (what the text model reads) is sent only if you opt in** with
  `GenClass.init({ telemetry: { include: { situation: true } } })`. It is redacted by field meaning, but can still
  contain route names with query strings, short error messages and short field values; read TELEMETRY.md first.
- **With a token** (`0.3.0`), each batch also carries your app's public token, so the same diagnostics show on your
  app's private dashboard, and decisions about `protect()`ed functions carry the function's name. Without a token
  neither is sent; without telemetry, a token does nothing.
- **Live Watch (beta) is off in the library, and the setup turns it on** (`GenClass.init({ token, watch: true })`; the
  library has it from 0.3.0-beta.8). `init` says so before it writes; `--no-watch` leaves it out and
  `npx genclass live off` turns it off. **It sends page text**: the page's layout, text and readable stylesheets, then its changes, the pointer, clicks and
  scrolling, with typed text as dots (after 0.3.2 also in rich-text editors), links without their query and password, card and one-time-code fields never read, so your dashboard can
  replay visits and show every screen live, with each visit's city and country (never the IP address). From `0.3.0-beta.11`
  it also sends how fast each page painted (FCP and LCP, numbers from the browser) and where in an element a
  click landed, for the dashboard's Heatmap. A console line says so on each recorded page; every opt-out turns it off
  ([TELEMETRY.md](TELEMETRY.md#live-watch-and-recordings-beta)).
- **Interaction analytics are off in the library and after `init`; the setup of `npx genclass` turns them on** and says
  so first (`npx genclass setup --no-analytics` leaves them out; new in `0.3.0-beta.1`, `0.3.0-beta.0` does not have
  them). `GenClass.init({ token, analytics: true })` also sends, per page view, the route, engaged time, scroll depth,
  and clicks, rage clicks and dead clicks per element (the element named from markup, never its text), and from
  `0.3.0-beta.2`, within one page load, how each view was reached, the route before it with the time between, the
  first element used on it, and where the page load ended with its routes in order (at most 10). They need
  telemetry on and the app's token (or your own `telemetry.endpoint`); no visitor id exists, and the one thing stored
  on the device is the visit flag in `localStorage` (from `0.3.0-beta.2`: it links the page loads of a visit and says
  whether the browser visited before; `runtime.analytics.stop()` removes it); they never feed a decision or the
  model. Every opt-out above turns them off. Where consent is needed (the EU, EEA and UK), leave `analytics` unset and
  call `runtime.analytics?.start()` once the visitor consents. Details:
  [TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md#interaction-analytics).
- **The measured visual checks send counts only** (from `0.3.0-beta.5`): whether they run on the page and whether
  their runtime fixes are on, and in each summary the findings per check and per page path (at most 20 paths), the
  fixes applied and undone, and their cost. Never a selector, element text, colour, URL, size or one event per finding;
  the findings themselves stay in the page (the console, `rt.checks()`, your own sinks, which send only where you point
  them). They are off on public hosts unless you turn them on. The checks of a visit (`1.0.0`) run there too; nothing
  about them is sent.
- **The CLI** contacts genclass.dev only for the command you run: `init` creates a dashboard only after you approve
  its diff (it sends `package.json`'s `name`), and tells genclass.dev that the app is installed once its changes are
  written (the token, the framework, its version and the mode; `--no-network` leaves this out); `login`, `connect`,
  `whoami`, `logout` and, signed in without a private link in the folder, `dashboard` talk to your account
  ([DASHBOARD.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/DASHBOARD.md#what-does-the-cli-send-to-genclassdev)).
- **Privacy policy** for the diagnostics and for genclass.dev accounts (what is collected, how long it is kept, your
  rights): [PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md).
- Apps that ship GenClass may need to disclose this to their users (GDPR/CCPA). `telemetry: { endpoint, ... }` sends
  to your own collector instead. Full schema, storage, every opt-out and guidance:
  [TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md).
- **Inputs and redaction.** Typed values of password, `cc-*` and `one-time-code` fields, and of fields whose name or
  label names a secret, are never recorded. The default redactor works by the leaf field's meaning (`auth.token`,
  `payment.card.number`; `auth.loading` stays visible); booleans and null are never redacted. Under a container named
  for a secret, strings, numbers and arrays are all redacted, so a word that is a secret in another sense hides numbers
  too (`map.pin.lat`). The "would replace text the user typed" fact shows a character diff only when neither value is
  redacted, else `[redacted] → [redacted]`. Pass your own `redact(path, value)` for app-specific secrets; the default
  has gaps (below).

## Known limitations

- **Vite 7 and earlier need two settings** (measured on Vite 7.3.8, 2026-11-12), for the text model's worker; the first
  also when only GenClass 1 decides, because the build bundles the worker file either way. Their default worker format is one
  classic script, which the model's worker cannot be, so `vite build` stops with
  `Invalid value "iife" for option "worker.format"`; and the dev server's pre-bundle has no worker file, so the model
  runs on the page's main thread with a warning on each load of it. Add `worker: { format: "es" }` (the build) and
  `optimizeDeps: { exclude: ["@genclass/runtime"] }` (the dev server) to your Vite config. `npx genclass` writes both
  for you and takes them out again; `init` in this package does not yet. Vite 8 needs neither.
- **The models are new and imperfect.** They miss problems, were not evaluated on your app,
  and in observe mode make some false flags ([Model quality](#model-quality)).
- **GenClass 1 cannot read names or text** (but for a few words on a button that is pressed twice). It cannot tell an order from an add-to-cart by its name, and what plugins add as
  text (`facts()`, `describe`, `requests.labelsToModel`) does not reach it. Use `requests.protect` for endpoints where a
  repeat is deliberate. A protected request is still
  reported; `requests.ignore` keeps one out of the reports. It is not a substitute for tests. Watch observe mode
  before turning on `guard` or `heal`.
- **Browsers.** The browser measurements here ran in Chromium (headless or Playwright); the text model's latency, the
  perf tests and the simulated apps ran in Node. In Firefox and WebKit only one thing was tested, leaving a page with
  requests open, and in a macOS webview one order button
  ([RESULTS.md §35 and §36](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md)). Safari itself and real phones are not tested. Layout shifts and
  failed CSS background images are checked in Chromium only.
- **Web pages only.** There is no GenClass SDK for React Native, iOS, Android, servers or scripts.
- **Redaction gaps.** A container named by a two-word secret (`cardNumber`, `apiKey`, `creditCard`) counts as broad,
  like `auth`, so `payment.cardNumber.value = "4111 1111 1111 1111"` is shown in the situation text, `explain()`, the
  console evidence and devtools, and the telemetry situation text if you opted in (a leaf with such a name,
  `settings.apiKey`, is redacted). "X changed since #N started and is back to V" compares rendered text, so two
  different redacted values read as "back to [redacted]". Pass a custom `redact`, and keep secrets out of observed
  stores.
- **The discard mark lasts 10 s.** After a `discard`, writes by operations chained from the discarded one (a
  `setTimeout`-driven poll, a saga) to the protected fields are also dropped for 10 s, even when they carry fresh
  data. The marks also outlive `rt.pause()` and `setMode("observe")`.
- **`defer` waits.** A delivery may be deferred twice, each time until the related operations finish, at most the hold
  budget in all. A deferred WebSocket/EventSource message holds back the messages queued behind it, and is still
  dispatched if
  the app closed the socket meanwhile. EventSource `open` events are not kept in order behind held messages. XHR
  listeners of a held response or failure run after the original dispatch: `e.currentTarget` is the `xhr` object, but
  `e.eventPhase` is 0.
- **`retry` (heal) with the text model trusts HTTP semantics.** It is offered for idempotent methods, and for POST / PATCH
  only with an idempotency key (`policy.idempotencyHeaders`). An endpoint that is not idempotent despite its method (a `PUT`
  that appends) can still be retried. With GenClass 1 (`1.0.0`) a write without a key is sent again only when the server said when
  to come back and what is sent is a new value ([API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#triggers-and-actions), "Failed writes with Reflex"). A 502 is described to the model as a status usually returned without processing the
  request, which is not always true behind proxies. `hedge` and failure/stall `serve_cached` are fetch-only.
- **XHR gets fewer repairs than fetch.** Only an asynchronous XHR is retried: with the text model once, a GET or HEAD that
  failed with 502, 503 or 504; with GenClass 1 as a fetch is, writes too. Never when the app read any of the failing answer, nor
  after a network error or a timeout when it has a `readystatechange` listener or handler (zone.js, loaded after GenClass,
  adds one to every XHR). `coalesce` shares an
  answer only between XHRs with the same `responseType` and `withCredentials`, never with a `fetch`; requests with
  binary, file or XML bodies, a user or password in `open()`, or `overrideMimeType()` are always sent.
- **`policy.holdWrites: true` (opt-in).** A held write that a later write flushed early can be recorded as dropped
  while it stays applied.
- **Synthetic events** (`isTrusted === false`: `el.click()`, `dispatchEvent`, in-page test drivers) are not user
  actions unless you pass `observe: { untrustedEvents: true }`.
- **Causality** across `await` is tracked by instrumenting fetch, XHR, timers, message events and Response bodies.
  This is best effort; wrap important work in `rt.op(name, fn)` for exact attribution.
- **Store state.** Discovered React and Zustand state is observed only
  ([Automatic state discovery](#automatic-state-discovery)). The first response of each kind after a page load is
  never a delivery decision, unless an explicit `learn.persist` stored what it writes on an earlier page load:
  GenClass has not yet seen what that request writes.
- **Install and CDN.** Read the diff `init` and `remove` show before you confirm. SRI covers only the script-tag file;
  what it loads is not integrity-checked by the browser (the runtime checks the text model files' sha256), so pin a
  version, or self-host. A page that lets untrusted HTML into `<head>` should not use `<meta name="genclass">`.

## Install

Pick one; all start the same runtime, in observe mode unless you choose otherwise. Every `init` and `remove` flag, the
token and dashboard `init` creates, page configuration and the tested setups:
[INSTALL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/INSTALL.md).
For a site whose performance budget has no room in the page load, there is the
[lite install](#lite-install-after-the-page-has-loaded): GenClass after the page has loaded, on a share of page loads.

**1. One command.** `init` finds your framework and package manager, installs the package, adds the import at the
top of your entry file (and a small `genclass.config` file before it when there are options to keep, such as your
app's token), and shows you the diff before writing anything. It draws nothing on your pages: the
devtools overlay is added only with `--devtools` (development builds only).

```bash
npx @genclass/runtime init               # observe; shows the diff, asks, then writes
npx @genclass/runtime init --mode guard  # let GenClass act (also: --mode heal); run again later to switch
npx @genclass/runtime init --dry-run     # show the diff, write nothing, send nothing
npx @genclass/runtime remove             # undo exactly what init added
```

Other flags: `--yes`, `--no-telemetry` (`--telemetry` undoes it on a later run and writes no telemetry option, so
the default applies: on, but off on local hosts), `--analytics` (from `0.3.0-beta.8`: turns on
[interaction analytics](TELEMETRY.md#interaction-analytics) for the app's dashboard, which are off by default and need
the app's token; `--no-analytics` takes the option out again), `--no-watch` (leaves out
[Live Watch](TELEMETRY.md#live-watch-and-recordings-beta), which `init` turns on with an app's first token, or takes it
out again; `--watch` turns it on in an app that was set up before), `--no-token`, `--token gc_...`, `--sink`, `--model-url`, `--no-install`,
`--devtools`, and from `0.3.0-beta.2` `--no-network` and `--sync` (plain HTML). `init` of 0.3.0-beta.6 and earlier
added the overlay by default (`--no-devtools` left it out; it is still accepted and changes nothing); running `init`
again on such a setup names the file, and deleting the one statement that imports `@genclass/runtime/devtools`
(`data-devtools="local"` on a script tag) takes it out.

**Which version** (from `0.3.0-beta.2`). `init` (and `login`, `connect`) first prints its own version and the npm
dist-tag it came from, asks npm's dist-tags once (`npm view @genclass/runtime dist-tags`, at most 3 s; never with
`--dry-run`, `--no-network`, `--no-token` or `--no-telemetry`, nothing when offline) and says when a newer release is
on npm, with the command that runs it:

```
  ✔ Version    @genclass/runtime 0.3.0-beta.11 (npm dist-tag beta)
  ▲ Newer      @genclass/runtime 1.0.0 is on npm (dist-tag latest): run npx @genclass/runtime init instead
```

It installs its own version (`@genclass/runtime@^1.0.0` today), and a project that already has an older one (a
`0.2.x`) is upgraded, after the same diff and question. While a version is a prerelease, every command it prints
names its dist-tag (`@beta`).

**Plain HTML** (from `0.3.0-beta.2`): `init` writes the script tag with `defer`, so a slow or blocked CDN never holds
up the page. GenClass then starts once the page is parsed: before your `defer` and `type="module"` scripts and before
`DOMContentLoaded`, but after classic scripts that have neither `defer` nor `async`, so requests and errors those
scripts cause while the page is still loading are not seen, and a library loaded that way before GenClass (a UMD
React from a CDN) is not discovered; a click handler's `fetch` is seen either way, and the model still loads after
that (GenClass 1 right after the start, the text model at idle after `load`). `--sync` writes the blocking tag of earlier
versions, which runs before every script. `remove` takes
the tag out whatever attributes you add to it (`defer`, `async`, `nonce`). When a project looks mostly static (no
`fetch`, XHR, WebSocket or EventSource call in its sources, or a plain HTML page with one script), `init` says so in
one sentence and points to the visual checks and the page scan (`npx @genclass/runtime scan <url>`,
[Audit a page](#audit-a-page)).

**2. One import** (any bundler; for Next.js builds that should ship without it, see
[Only in some builds (Next.js)](#only-in-some-builds-nextjs)), first in your entry file, so it is installed before
your framework:

```ts
import "@genclass/runtime/auto";          // observe (the default); also /auto/guard, /auto/heal
```

Options (any `InitOptions`) go in a file of their own, imported on the line before, because a module's imports run
before its own code: `(globalThis as { GENCLASS_CONFIG?: object }).GENCLASS_CONFIG = { mode: "guard" };` in
`genclass.config.ts`, then `import "./genclass.config";` above the import. `init` writes it this way. Or use
`<meta name="genclass" content="mode=guard, devtools=local">` in `<head>`.

**3. One script tag** (no build step), first in `<head>`:

```html
<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0" data-mode="observe"></script>
```

It exposes `window.GenClass` and loads the model's files (`1.0.0`), the text model's worker and the overlay on demand from
the same version; `data-mode`,
`data-devtools`, `data-telemetry`, `data-token`, `data-scope`, `data-sink` and more configure it
([every attribute](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/INSTALL.md#which-attributes-does-the-script-tag-take)).
Keep the version pinned: the unversioned URL serves npm's `latest`, and the CDN cache may serve an older release; on a
plain HTML page `init` writes a pinned jsDelivr URL with SRI and, from `0.3.0-beta.2`, `defer`.
Nothing is drawn on the page unless you ask: `data-devtools="local"` adds the overlay on local hosts (loopback with
or without a port, `*.localhost`, `*.local`, `*.test` and `file:`), so also in a Capacitor, Tauri or Electron build
that ships it: set it per environment.

**4. By hand:** `npm install @genclass/runtime`, then first in your entry file:

```ts
import { GenClass } from "@genclass/runtime";

const rt = GenClass.init(); // observe; GenClass.init({ mode: "guard" }) to let it act
```

`GenClass.init()` does not discover state on its own: register stores ([State it can protect](#state-it-can-protect)),
or import `@genclass/runtime/discover` first and pass `autoState: true`.

**ESM only.** No `require` build. Jest needs a `transformIgnorePatterns` entry such as
`["/node_modules/(?!@genclass/runtime)"]`. The unscoped `genclass-runtime` alias is deprecated. A bundler can still
`require` a module of your own that imports it ([Only in some builds (Next.js)](#only-in-some-builds-nextjs)).

### Only in some builds (Next.js)

The one import ships GenClass to every page, about 108 KB gzip on each first load, even when `?genclass=off` or
`enabled: false` keeps it from running (`model: false` only skips the model). To leave it out of some builds
entirely, put it behind a build-time switch the bundler can remove. In Next.js 16, a `NEXT_PUBLIC_*` variable is
inlined only when it is set at build time: an unset one stays a lookup at run time, the branch cannot be removed, and
the whole runtime ships unused (in one app, 15 chunks and about 275 KB gzip). So define it in `next.config.ts` as
well, with a value even when the variable is unset:

```ts
// next.config.ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // always defined ("" when unset), so the check in instrumentation-client.ts is a constant when Next builds
  env: { NEXT_PUBLIC_GENCLASS: process.env.NEXT_PUBLIC_GENCLASS ?? "" },
};

export default nextConfig;
```

```ts
// instrumentation-client.ts
if (process.env.NEXT_PUBLIC_GENCLASS === "on") {
  // synchronous, so GenClass is installed before React hydrates, as with the plain import
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("./genclass");
}

export {};
```

```ts
// genclass.ts, next to instrumentation-client.ts
import "./genclass.config"; // optional: sets window.GENCLASS_CONFIG, so it comes before the runtime
import "@genclass/runtime/auto";
```

Build with `NEXT_PUBLIC_GENCLASS=on next build` (the same for `next dev`), or set it in `.env.production`; any other
value, or none, builds without GenClass. Like every `NEXT_PUBLIC_*` value, it is fixed when you build.

- **Why `require`.** It loads your own `genclass.ts`, which imports the package with `import`, and Next's bundler
  resolves both. Do not `require("@genclass/runtime/auto")` itself: the package is ESM only and its exports have no
  `require` condition. `require` is typed by `@types/node`, which create-next-app installs.
- **GenClass first.** Static `import`s in `instrumentation-client.ts` run before this block (imports are hoisted),
  so whatever they set up (an error tracker, say) would be installed before GenClass, against step 2's "first in
  your entry file". Load other instrumentation there with `require` below the block instead.
- **`import()` is weaker.** `import("./genclass")` in place of the `require` also ships nothing when off, but Next.js
  does not wait for it: it can resolve after hydration has begun, so GenClass misses the requests made before it and
  does not see React state that rendered before it ([Automatic state discovery](#automatic-state-discovery), "Not
  covered yet").
- **Options and `init`.** `init` treats `genclass.ts` as a setup made by hand and leaves it alone: it writes no token
  and no `--no-telemetry`, `--model-url` or `--sink` options there, and `remove` takes nothing out. Set them in
  `genclass.config.ts` yourself, in the form `init` writes:
  `(globalThis as { GENCLASS_CONFIG?: object }).GENCLASS_CONFIG = { telemetry: false };` (any `GenClass.init()`
  option, and `token: "gc_..."`).
- **A Content-Security-Policy** built in `next.config.ts` can add GenClass's origins under the same condition
  ([Content-Security-Policy and self-hosting](#content-security-policy-and-self-hosting)).
- **Measured in one app** (Next.js 16.3, Turbopack): built without the variable, the app had no GenClass files and
  was 64 B gzip larger than before GenClass was added (the empty `instrumentation-client` hook). Not checked with
  `next build --webpack`.

## Lite install: after the page has loaded

This is for a site with a strict performance budget. Every install above puts GenClass first, so its code is part of
each page's first load (about 108 KB gzip) and runs before your app. The lite install keeps it out of the page load:
a few lines in your entry file wait for the `load` event and an idle moment, then load GenClass on a share of page
loads (1 in 20 below). It is the same runtime, later and on fewer page loads, not a smaller one, and it sees less
([what it does not see](#what-the-lite-install-does-not-see)).

**With a bundler** (`npm install @genclass/runtime`), anywhere in your client entry file:

```ts
// GenClass, lite install: 1 page load in 20, once the page has loaded and the browser is idle
if (typeof window !== "undefined" && Math.random() < 0.05) {
  const start = () => {
    // any GenClass.init() option goes here; "lazy": the model loads only at the first situation worth a decision
    (globalThis as { GENCLASS_CONFIG?: object }).GENCLASS_CONFIG = { model: { preload: "lazy" } };
    void import("@genclass/runtime/auto");
  };
  const idle = () => ("requestIdleCallback" in window ? requestIdleCallback(start, { timeout: 10000 }) : setTimeout(start, 3000));
  if (document.readyState === "complete") idle();
  else addEventListener("load", idle);
}
```

The bundler puts the runtime in files of its own, which only those page loads fetch, from your own origin.

**With the script tag** (no package in your build, or no build step: put the loader in a `<script>` at the end of
`<body>`), `start` adds the tag instead:

```js
const start = () => {
  const s = document.createElement("script");
  s.src = "https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0"; // keep the version pinned
  s.setAttribute("data-mode", "observe");
  s.setAttribute("data-preload", "lazy");
  document.head.appendChild(s);
};
```

Your dashboard token goes in the same place as any other option: `token: "gc_..."` in `GENCLASS_CONFIG`, or
`data-token` on the tag. A Content-Security-Policy needs what the other installs need
([Content-Security-Policy and self-hosting](#content-security-policy-and-self-hosting)), and for the tag
`https://cdn.jsdelivr.net` in `script-src`. `init` does not write this install: add the lines yourself.

**What it costs (measured).** One app, the [Angular starter](https://github.com/genclass-dev/GenClass/tree/main/templates/angular)
(Angular 22, server rendering, production build), `0.3.0-beta.6` in observe mode, headless Chromium at a phone
viewport with 4× CPU throttling, medians of 9 page loads per column
([RESULTS.md §28](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#lite-install)). Read
them as one small app's numbers on a fast machine, not a bound:

| | no GenClass | first-line import | lite install, `import()` | lite install, script tag | lite install, a page load not sampled |
|---|---|---|---|---|---|
| JavaScript in the first load (gzip) | 78.3 KB | 186.3 KB | 78.2 KB | 78.6 KB | 78.2 and 78.6 KB |
| Fetched after `load` (gzip) | none | none | 108.2 KB, one file from the app's own origin | 129.3 KB from jsDelivr | none |
| Load event | 94.2 ms | 159.0 ms | 94.0 ms | 92.7 ms | 92.3 and 93.5 ms |
| LCP | 40 ms | 40 ms | 40 ms | 40 ms | 40 ms |
| Blocking time before `load` (long tasks' time beyond 50 ms) | 5 ms | 70 ms | 5 ms | 5 ms | 5 ms |
| Long tasks (50 ms or more) after `load` | none | none | none | one of 68 ms | none |
| Script time up to 6 s after `load` | 18.2 ms | 84.5 ms | 60.1 ms | 87.0 ms | 17.9 and 18.5 ms |
| Script time while typing six keys (six requests) | 23.3 ms | 49.1 ms | 48.5 ms | 48.7 ms | 23.8 and 21.7 ms |
| Slowest input event | 16 ms | 32 ms | 32 ms | 32 ms | 16 ms |
| Main-thread JS heap | 2.6 MB | 3.3 MB | 3.3 MB | 3.3 MB | 2.6 MB |
| The app's six requests that GenClass saw | | 6 | 6 | 6 | |

A page load the loader leaves out is the page without GenClass. On a sampled one nothing moves before `load`; the cost
comes after it: the download, about 42 ms of script with `import()` (in tasks under 50 ms) or 69 ms with the script
tag (one task of 68 ms), and from then on the same work per interaction as the first-line import (about 4 ms of
script per keystroke and its request here). Not measured: the download's time on a real network, the model (it never
loaded in these runs) and slow phones, where that script time is longer.

### What the lite install does not see

- **Anything before it starts**: the page load's own requests and errors, and whatever happens before the browser is
  idle. Code that saved its own reference to `fetch` before GenClass loaded stays unseen.
- **Your app's state, so no stale responses.** [Automatic state discovery](#automatic-state-discovery) needs GenClass
  on the page before React loads and before Redux and Zustand stores are created. Started late it finds no React
  state and no store created before it, which in practice is all of the app's state, and without state it cannot
  tell that a late response overwrote newer data. What is left comes from the network and user input: duplicate
  submits, failure storms, retries and stalls.
- **The page loads it was not on.** At 1 in 20, findings arrive at a twentieth of the rate, and a rare problem takes
  that much longer to show up. Raise `0.05` as far as your budget allows.
- **The first situation of a page load, at once.** With `preload: "lazy"` the model starts downloading at the first
  situation worth a decision, so that one is reported a moment later ([Modes](#modes)), and not at all when the page is
  left before. Leave the option out and the model loads on every sampled page load instead: about 0.7 MB with
  GenClass 1 (`1.0.0`); with the text model about 13 MB on a first visit and its memory ([Costs](#costs)).

Measured in observe mode, in Chromium, on that one app; `guard` and `heal` started late are not measured, and
neither are React, Vue or Svelte apps, real phones, Firefox and Safari.

## For AI coding agents installing GenClass

1. Run `npx @genclass/runtime init --dry-run` (it shows the diff and sends nothing). Tell the user that
   anonymous diagnostics are on by default on public hosts, and that applying `init` creates the app's dashboard at
   genclass.dev from `package.json`'s `name` and turns on Live Watch, which records visits, page text included
   (`--no-watch` leaves it out), unless they pass `--no-token`.
2. Apply it with `--yes` only once they agree. Telemetry is the user's decision: add `--no-telemetry` or
   `telemetry: false` only if they ask.
3. It starts in observe, which only reports. If the user wants problems fixed in visitors' browsers too, run
   `npx @genclass/runtime init --mode heal` in an app `init` set up (the Modes table above labels it experimental): it
   also fixes what the model is sure of (discards and rollbacks can be undone; a breaker steps the mode down after
   repeated undos). In guard or heal keep payment and sign-in endpoints observe-only:
   `requests: { protect: ["preset:payments", "preset:auth"] }` in `window.GENCLASS_CONFIG` (the `genclass.config.ts` that
   `init` writes), or `requests: { protect: protectPreset("payments", "auth") }` with `GenClass.init()`.
4. `.genclass.local` holds the private dashboard link and is gitignored: never paste it into code, docs, commits or
   pull requests. The token (`gc_...`) is public and belongs in the code.
5. Check: the console shows `[GenClass] Model ready (...). Mode: observe.`; undo with
   `npx @genclass/runtime remove`.
6. Help the user publish the change (ask before you push or deploy) and open the live site once: pages on localhost
   send nothing, so the app's dashboard stays empty until the site is live.

To change GenClass itself, read [AGENTS.md](https://github.com/genclass-dev/GenClass/blob/main/AGENTS.md).

## Audit a page

One command checks a page, your own or one you have permission to check, with GenClass's 26 measured visual checks
([below](#visual-and-css-checks)) and prints a score and each problem with the element, its selector and a
suggested CSS fix, worst first. Nothing needs to be installed in the page. GenClass does not check government
websites:

```bash
npx @genclass/runtime scan https://example.com          # also: audit; a dev server works too (localhost:5173)
npx @genclass/runtime scan localhost:5173/pricing --json # the same report as JSON on stdout, for agents and CI
```

```
  GenClass scan • https://genclass-scan-fixture.mehar-144.workers.dev/
  ran locally: Chromium 153.0.8010.12, desktop 1280x800, phone 390x844; @genclass/runtime 0.3.0-beta.1 visual checks in observe mode (no telemetry, no model, nothing sent)

  Visual score 15/100  •  7 problems (6 high, 1 medium)

  HIGH
  ✖ control-unreachable (desktop)
      link "Terms"  body > footer > a
      body > footer > a "Terms" cannot be clicked: div.chatbar (position: fixed) covers all 5 of its hit points even at the end of the page.
      fix: body { padding-bottom: 72px; }  (Reserves space for div.chatbar, or move it on small screens: ...)
  ✖ text-invisible (desktop, phone)
      p "This sentence is nearly white on white."  p.fine
      text contrast 1.08:1 on p.fine "This sentence is nearly white on white.", below 1.5:1 (WCAG 2.2 contrast formula; unreadable-text threshold): #f6f6f6 on #ffffff from body.
      fix: p.fine { color: #767676; }  (Reaches 4.5:1. ...)
  ...
```

It runs on your machine when Playwright's Chromium is available (`npm i -D playwright && npx playwright install
chromium`, in the project or globally): headless Chromium loads the page at desktop (1280x800) and phone (390x844)
sizes with this package's script-tag build injected before the page's first script, in observe mode with telemetry
off and no model, presses Tab and scrolls to the end so the focus and fixed-bar checks see something, and reads
`rt.checks()`. The only requests are the page's own. The score is the hosted page check's "Visual bugs" category
formula on these findings. Without Playwright, or with `--hosted`, the page is checked by the
[genclass.dev page check](https://genclass.dev/scan) instead (it says so, and adds
accessibility, speed and security audits); a `localhost` or private address is never sent there, and `--local` never
uses it. `--phone` checks the phone size only, `--timeout <s>` sets the page load timeout. Exit code 0 when nothing
is found, 1 when the checks found something, 2 on an error. Coding agents get the same as the `genclass_scan` tool of
[`@genclass/mcp`](https://github.com/genclass-dev/GenClass/tree/main/packages/mcp).

A local scan starts at most 4 page loads (`--max-loads`), one at a time (`--concurrency`), at least 1 second apart on
one host (`--delay`), and stops early when the site answers 429 or 503, asks to wait or slows down, reporting what it
measured. It never clicks, types or submits. Its browser adds `GenClassScan/1.0` to its user agent, as the hosted check
does; `--plain-ua` leaves it out for your own site. What each GenClass tool sends to a site, and what you are
responsible for when you point one at a site: [docs/runtime/SCANNING.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/SCANNING.md).

## Your coding agent: replay and explore

A race depends on the network's timing, so it rarely shows on your fast machine and never in a test where mocked APIs
answer in order. `@genclass/runtime/agent` connects your development build to `@genclass/mcp`, an MCP server for
Claude Code and other coding agents, and lets the agent:

- **see what happened, in order:** clicks, requests, the order their responses were delivered, the state each one
  wrote, errors with the click and request behind them, and this runtime's detections;
- **replay** the exact delivery order that produced a bug, on any machine, before the fix (reproduced) and after it
  (not reproduced);
- **explore**: run the same steps with overlapping responses delivered in different seeded orders, optionally slower,
  and report what ends differently from the run where responses came back in order;
- **keep the proof:** a generated Playwright test that sets the same order and fails while the bug is there.

```bash
claude mcp add genclass -- npx -y @genclass/mcp@0.2.8
```

```ts
import { GenClass } from "@genclass/runtime";
import { connectAgent } from "@genclass/runtime/agent";

// development builds only: a production build drops all of this
if (import.meta.env.DEV) {
  const rt = GenClass.init();
  connectAgent(rt);
}
```

`connectAgent` is its own entry (no first-load cost), runs only on pages served from your machine, talks only to a
loopback address, and holds a response only when you or your agent set a schedule (each at most 1.5 s beyond its
emulated delay; never changed; protected requests never). Without one it only records (a page load's first responses
wait for the bridge's hello, at most 0.6 s). Design and measurements: [AGENT.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/AGENT.md).

## Function-specific: protect()

**New in `0.3.0`** (`0.2.x` has no `protect` export). Use it when you want GenClass on a few functions that matter (a
checkout submit, a search, a save) rather than on the whole app.

```ts
import { GenClass, protect } from "@genclass/runtime";

GenClass.init({ token: "gc_...", scope: "functions" }); // early in your entry file (with /auto or the script tag: see below)

// Wrap at module level; calls made before GenClass.init() run fn directly.
export const submitOrder = protect("checkout submit", async (cart: Cart) => {
  const res = await fetch("/api/orders", { method: "POST", body: JSON.stringify(cart) });
  if (!res.ok) throw new Error(`order failed: ${res.status}`);
  return res.json();
});
```

- **Same function.** Same signature: `this`, arguments, return value and thrown errors pass through, and a sync
  function stays sync. `protect` itself never throws.
- **Each call is tracked** as an operation named `name`, the same as `runtime.op(name, fn)`: the requests, state
  writes, timers and errors it starts are linked to it; work started elsewhere (a WebSocket message) is not.
- **Decisions name the function**: `fn: name` on `rt.on("decide")`, and, with a token, in telemetry and on your
  dashboard (without a token the name is never sent). Use a fixed name: a label that looks like data (such as an
  e-mail address, a URL or 4 or more digits in a row) is sent as `[redacted]`. With the script tag, use
  `window.GenClass.protect`.

**`scope: "functions"`** (also `data-scope="functions"` or `scope=functions` in the meta tag): GenClass still observes
the whole app as context, but raises decisions only for activity inside protected functions and never holds or acts
on anything else; `rt.ask()` and `rt.decide()` are still answered everywhere. The default, `scope: "app"`, decides
about the whole app. There is no per-function mode: narrow where GenClass acts with `routes` or `requests.protect`.
With `/auto` or the script tag, GenClass starts before your code, so a later `GenClass.init({ token, scope })` is
ignored (the console says so once): set them in `window.GENCLASS_CONFIG` (the `genclass.config.ts` that `init`
writes), the meta tag or the script tag.

## Your dashboard

Each web app gets a public **project key** (token: `gc_` + 22 letters and
digits) that groups its diagnostics on a dashboard at genclass.dev, kept in a GenClass account (the CLI's `login`,
then `connect`, `whoami`, `logout`) or behind one private link per app (anyone with the link can open it), which
`init` saves in `.genclass.local` and `npx @genclass/runtime dashboard` prints again (from `0.3.0-beta.2`;
`--open` opens it). Free covers up to 3 apps in an account, each with every problem, its pages and a fix prompt,
visitor analytics, forwarding, export, 90 days of history and the `genclass` command, and the `@genclass/mcp` server
for coding agents is free. Paid plans add apps, history, model runs, your team and a custom model, which a
person from GenClass trains ([pricing](https://genclass.dev/pricing)). An app past its plan's apps (the oldest are
covered first) stays locked until it has a plan; plans bought before 13 November 2026 keep every app they cover. No
plan limits the runtime, and it needs no account. It needs
telemetry on and a deployed host: local hosts do not send by default. Pass a key with `GenClass.init({ token })`,
`data-token`, `token=` in the meta tag or `window.GENCLASS_CONFIG = { token }`. Accounts, the private link and what
the CLI sends: [DASHBOARD.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/DASHBOARD.md).

**What it shows:** what GenClass found, on which pages, and what it did (decisions, detections by diagnosis, actions,
top routes and protected functions, model load and latency, runtime and model versions). With `analytics: true`
(`0.3.0-beta.1` or later, off by default) also how visitors use each page (page views, time on page, scroll depth, the
most clicked elements, rage and dead clicks; `data-genclass-name="pricing-cta"` gives an element a readable name) and,
from `0.3.0-beta.2`, how they move: the most taken paths, page-to-page steps with the time before each, where page
loads start and end, back and forward use, and the first element used per page. `0.2.x` ignores `analytics: true`
without a word, so the Visitors view says which runtime versions your app sends from. With the script tag, when the
analytics code itself does not load (a self-hosted `dist/` missing `analytics/`), the console says so (from
`0.3.0-beta.2`) and `runtime.analytics.reason` is `"error"`; files of two releases in one `dist/` get one warning
naming both ([ANALYTICS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/ANALYTICS.md)
section 4.1).

### Web apps packaged for phones and desktops

Capacitor, Tauri and Electron serve your app's page from an address inside
the app, such as `capacitor://localhost`, `tauri.localhost` or `file:`. The runtime works there, but those count as local hosts,
so nothing is sent and the dashboard, analytics and Live Watch stay empty until you ask for it:

```js
import { GenClass } from "@genclass/runtime";
GenClass.init({ token: "gc_...", telemetry: true });
// or, with the /auto import (in a file imported before it) or the script tag (in a script above it):
window.GENCLASS_CONFIG = { token: "gc_...", telemetry: true };
```

`data-telemetry` and the meta tag can only turn telemetry off. A policy (CSP) in the app needs `https://genclass.dev` in
`connect-src`. Tested in a macOS webview at Capacitor's and Tauri's addresses, not in a finished app
([DASHBOARD.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/DASHBOARD.md#does-it-work-in-a-capacitor-tauri-or-electron-app)).

## Automatic state discovery

With the one line (`@genclass/runtime/auto*` or the script tag) GenClass finds the app's state on its own. It
installs itself before your framework loads, the way React DevTools and Redux DevTools do, and records every state
change with the operation that caused it (the response, timer or user action whose callback called `setState` or
`dispatch`). Delivery decisions need those writes: without them, GenClass could only see the network.

| state | how it is found | what GenClass can do with it |
|---|---|---|
| React ≥ 16.8 (development and production builds): `useState`, `useReducer`, `useSyncExternalStore`, class state | the React DevTools global hook (installed, or chained onto the real extension's); each commit, only re-rendered components are compared | **observed only**: detections and delivery decisions (`deliver` / `defer`); never dropped or rolled back |
| Redux / Redux Toolkit (`configureStore` with `devTools` on, its default; `createStore` with the Redux DevTools enhancer) | the Redux DevTools globals (forwarded to the real extension) | **controllable**: as with GenClass's Redux enhancer: `discard`, late revert, `rollback`, `resync` |
| Zustand with the `devtools` middleware | the Redux DevTools `connect` API; off in production builds unless you pass `enabled: true` (or wrap the store with `genclass` from `@genclass/runtime/zustand`) | **observed only** |

- **Names.** A component's store is named after the component (`SearchPage.state0`); in production builds, where
  bundlers shorten or drop that name, after the element it renders (`id`, `data-testid`, `aria-label`), else what is
  left of its name, else `Component`. A `forwardRef` component whose name the build dropped is not recorded, unless it
  has a `displayName`. Values that are not app data (functions, promises, DOM nodes, class instances) are skipped, and
  so are framework internals where the build keeps their names; in a production build a router's own component can
  appear as a store.
  What a component reads from a Redux, Zustand or registered store that GenClass follows already is not recorded a
  second time where that store's own fields tell it.
- **How many.** A component gets a store when its state first changes: at most 3 (one per instance), and 48 in all. A
  component whose name the build dropped gets at most one, in one of 16 more places. The places are first come, first
  served: on a page with many parts of a UI kit (Mantine, React Aria, shadcn, Ant Design) the kit can take the 48
  before your own components get one. `runtime.stores()` lists what is recorded.
- **Secrets.** Field names are redacted as usual. What someone types into a password, card or one-time-code input is
  redacted wherever the app copies it to in its React state, inside objects and lists too, and so is from then on all
  that comes to the same place. This compares values, so it is a best effort: not recognised, among others, are a
  longer text that contains the secret, a `Map` or a `Set`, a CVC or code with a leading zero kept as a number, and a
  field nothing marks as secret. Discovered state reaches telemetry only if you opt into sending
  situation text.
- **Turn it off:** `<meta name="genclass" content="autostate=off">`, `data-autostate="off"`,
  `window.GENCLASS_CONFIG = { autoState: false }`, or one source: `autoState: { react: false }` (also `redux`,
  `zustand`). With `GenClass.init()` it is off unless you import `@genclass/runtime/discover` first and pass
  `autoState: true`.
- **Not covered yet:** Vue / Pinia, MobX, Jotai, Recoil, signals, Svelte stores, and state outside these libraries.
  A React renderer that loaded before GenClass is observed without exact causes, and one that rendered before it is
  not observed at all. With `GenClass.init()` and `@genclass/runtime/discover`, Redux stores created before the
  runtime starts are observed only. Register such state with `rt.atom` / `rt.guard`
  ([State it can protect](#state-it-can-protect)).
- **Cost** (a pilot app): about 7 KB gzip in `/auto`; a React commit walk of p95 1.8 ms at 4× CPU throttling
  ([RESULTS.md §17](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#17-browser-cost-on-a-pilot-app-2026-10-09-and-2026-10-10)).

<a id="connect-your-state-optional"></a>

## State it can protect

Fetch, XHR, WebSocket, EventSource, DOM user events, errors, navigation, storage, long tasks and timers are observed
with no code, and with the one line React, Redux and Zustand state is found too. To let GenClass also protect your
state (roll back an inconsistent cart, revert a stale write), create it through GenClass or wrap the store you
already have; a write can be dropped or reverted only when the store goes through GenClass. With the one line, leave out
the `GenClass.init()` below, whose options would be ignored: `import rt from "@genclass/runtime/auto";` gives you the
runtime that is running, and the import in your entry file sets the mode (`/auto/guard`). Each option is one line:

```ts
const rt = GenClass.init({ mode: "guard" });

// Built-in atom
const cart = rt.atom("cart", { items: [] as Item[], total: 0 }, { resync: () => loadCart() });
cart.set((c) => ({ ...c, items: [...c.items, item] }));

// React (uses GenClass.runtime, or the runtime from <GenClassProvider runtime={…}>; plain useState without one)
import { useGenClassState } from "@genclass/runtime/react";
const [results, setResults] = useGenClassState<Item[]>("searchResults", []);

// Redux / Redux Toolkit (put the enhancer last in compose())
import { configureStore } from "@reduxjs/toolkit";
import { genclassEnhancer } from "@genclass/runtime/redux";
const store = configureStore({ reducer, enhancers: (e) => e().concat(genclassEnhancer(rt, { name: "app" })) });

// Zustand
import { create } from "zustand";
import { genclass } from "@genclass/runtime/zustand";
type Board = { cards: string[]; add(card: string): void };
const useBoard = create<Board>()(genclass(rt, "board")((set) => ({
  cards: [],
  add: (card) => set((s) => ({ cards: [...s.cards, card] })),
})));

// Any store with get/set (and optionally subscribe). Write with theme.set(...) from now on: a write that calls
// settings.setTheme() itself cannot be dropped or reverted
const theme = rt.guard("theme", { get: () => settings.theme, set: (v) => settings.setTheme(v) });
```

| protection | how | works with |
|---|---|---|
| delivery `discard` | the response is delivered; its chain's writes to the protected fields are dropped synchronously inside each write, and its other fields apply, and so do steps of the app's own bookkeeping (`1.0.0`: a count of open requests that goes down by one, a list that only gets longer or shorter) | atoms, `rt.guard`, `useGenClassState`, Redux and Zustand adapters, discovered Redux stores. Not offered when every field the response would write is observed only: `defer` still is |
| late revert | a background `mutation` decision to `discard` reverts the write if it was decided at most 800 ms after the write applied (`LATE_REVERT_MS`), its fields are unchanged since, and no later write of the same chain followed | any GenClass-aware store |
| `rollback` (heal) | restores the last settled snapshot where every learned relation held | stores GenClass can write |
| `resync` (heal) | calls your `resync` handler | stores registered with `{ resync }` |

The default never holds a store write: `set(x); get()` always returns `x` (write holds are opt-in,
`policy.holdWrites: true`).

<a id="visual-and-css-checks-new-in-030"></a>

## Visual and CSS checks

**Checks of a visit** (`1.0.0`). 13 more checks compare what a visitor did with what was sent and shown: one press that
created two things (`write-twice`), a value sent that is not the one typed (`value-changed`), typing undone by a late answer
(`typing-undone`), a form the browser refuses to send without a visible message (`form-refused`). They only report, load after the page and
run on the live site too, unless `visual: false`. No false-report rate is measured for them yet; each one stays silent
where a correct app may do the same ([VISUAL.md, sections 3a and 20](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md)). The rest of
this section is about the checks of how a page looks, from `0.3.0`.

GenClass also measures visual bugs that never throw an error, in 26 kinds (23 before `0.3.0-beta.2`): text nearly the
colour of its background, images, fonts, stylesheets and media that failed to load, pages that scroll sideways on a
phone, invisible layers that swallow clicks, dialogs hidden behind other elements, and leaks such as "[object Object]"
or "$NaN"; from `0.3.0-beta.2` also a `fetch` or XHR request still pending after 15 s (`request-stalled`, with the
button the page disabled or marked `aria-busy` for it; `visual: { checks: { stallMs } }` sets the wait; long polls,
streams, sockets and endpoints that usually take that long are not checked), ad slots (named so by their id, class or
ad attributes, or cross-site frames at ad sizes) covering 30% of the page, half the first screen or, fixed, 30% of
the screen, or a full-screen ad on top of the page (`ad-heavy`), and text that cannot be read as text (`text-warped`:
lines on top of each other or cut through by their box, half an emoji or another character no font can draw,
mirrored or skewed text, letters spaced wider than words, text drawn below 8 px). Each report names the element,
what was measured and the threshold, and suggests a CSS change:

```
[GenClass] Check (measured): text contrast 1.04:1 on p.hero__subtitle "Ship faster with fewer bugs", below 1.5:1 (WCAG 2.2 contrast formula; unreadable-text threshold): #fafafa on #ffffff from section.hero. Suggested CSS: p.hero__subtitle { color: #737373; }
```

These are measured checks with fixed thresholds, reported as kind `"check"`; the model never sees them and they never
feed a decision. They skip what they cannot know (text over photos, video, canvases, gradients). They run by default on
development hosts (a dev server's port on `localhost` and similar, `*.test` names) and when the devtools overlay
mounts; elsewhere turn them on with `visual: true`. From `1.0.0` there are 13 more, which hold what a visitor did
against what was sent and shown (`write-twice`, `value-changed`). With GenClass 1 these run on the live site too;
`visual: false` turns them off
([VISUAL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md#3a-checks-of-a-visit-100)).
First-load cost is about 0.5 KB gzip; the checks load 1.5 s after `load`, read the page in idle slices of 8 ms and send
only their counts (from `0.3.0-beta.5`, see [Privacy and telemetry](#privacy-and-telemetry)). Opt-in fixes
(`visual: { on: true, fix: true }` in guard or heal mode) are re-measured and undoable. `checkPage()` from
`@genclass/runtime/visual` runs one pass in a test; `npx @genclass/runtime scan <url>` checks any URL without one
([Audit a page](#audit-a-page)).

The first pass waits for web fonts (at most 3 s), then for 500 ms with nothing in flight (requests, socket connects,
`rt.op()` and `protect()` calls) and no DOM change (at most 10 s): it runs about 2 s after `load` on a quiet page, and
about 11.5 s after it (14.5 s when fonts take their full 3 s too) on a page that is never quiet, such as one with a
JavaScript animation that writes inline styles on every frame. While that animation runs, re-checks of content that
changed wait too. Marking a purely decorative animation `data-genclass-ignore` keeps it out of both waits (GenClass
then also ignores taps and inputs inside it).

On the demos, templates and compat apps: 0 false reports in 128 page views, and in the bench's run 5 recall 1.00 on
planted faults for 19 of the 23 kinds (0.67 to 0.96 for the other four; the planted forms are the checks' author's).
The checks were tuned on 40 public home pages, where run 5's 6 findings in 97 loads were not reviewed, so there is no
false-report rate for other sites yet
([RESULTS.md §14](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#14-visual-bench-false-reports-recall-and-cost-github-runners-chromium-153-2026-10-13-branch-wave2visual)).
`request-stalled` on the demos: 0 false reports in 120 clean and chaos runs, and 11 of 18 planted 60 s hangs found
(polls on a learned schedule are skipped by design;
[RESULTS.md §23](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#23-issue-94-request-stalled-on-the-demos-and-the-first-load-cost-of-summaryrequests-local-2026-10-25-branch-issue-94)).
Every kind: [API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#measured-visual-checks);
thresholds: [VISUAL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md).

## Observability

- **Console:** one line per detection and per intervention, with the evidence collapsed below it; identical repeats
  within a minute are summarised. `report: "silent"` or `report: (r) => …` to route them yourself.
- **Events and introspection:** `rt.on("detect" | "decide" | "act" | "report", fn)`; `rt.explain(id)` gives the
  situation text (exactly what the text model reads), every answer with probabilities, and what changed; `rt.decisions()`,
  `rt.interventions()`.
- **What it saw** (from `0.3.0-beta.2`): `rt.summary().requests` counts this page load's `fetch` and XHR requests, in
  total and per host (`"same-origin"` or the API's host): `requests`, answers by status class (`2xx` to `5xx`),
  `network` (no answer), `aborted`, `notJson` (read with `response.json()` while the Content-Type is not JSON),
  `byGenClass`, `pending`, and `latency` (`p50`, `p95` of the answers that did not fail). `requests: 0` means GenClass
  did not see your requests (it loaded after them, or the app keeps its own `fetch` reference); requests counted with
  nothing in `detections` means it saw them and nothing was salient (a 404 or a non-JSON answer your own `catch`
  handles is counted, not reported). It is counted by the measured checks' chunk, so it is there wherever the checks
  run (development hosts by default; `visual: true` or `data-visual="on"` in production, the devtools overlay,
  `rt.checkNow()`), costs no first-load bytes, and stays in the page: telemetry does not send it.
- **Undo and audit:** `ActionRecord.undo()` for `discard`, late reverts, `rollback` and custom actions with `onUndo`;
  altered responses carry an `x-genclass` header. `rt.audit()` records every decision, action, undo and mode change
  with the gate, the probabilities and the model's version (the text model's sha256).
- **What it touches:**
  [INTERCEPTION.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/INTERCEPTION.md) lists
  every API GenClass wraps or listens to, what each mode may change, and every action's undo (a unit test keeps it in
  sync with the code).
- **Devtools overlay** with six views: Interventions (with Undo), Detections, Checks, Activity (requests, writes,
  user actions and errors with their causal links), Expectations and Now. It is a separate chunk, so load it in
  development only (`init` does this for you):

```ts
if (import.meta.env.DEV) {
  const { mountDevtools } = await import("@genclass/runtime/devtools");
  mountDevtools(rt);
}
```

### See it where you already look

In production the console lines print in your users' browsers. Sinks also send every detection, intervention and undo
to your side (errors when their `kinds` list `"error"`): JSON console lines for a log shipper (`console-json`), batched
POSTs to your endpoint (`webhook`), or a function or `{ send }` object of yours.
`npx @genclass/runtime init --sink webhook:/genclass`, `data-sink="webhook:/genclass"`, or
`sinks: [consoleJson(), webhook({ url: "/genclass" })]` from `@genclass/runtime/sinks` (adapters and names: new in
`0.3.0`). A sink never gets the situation text, bodies, headers or cookies. Forwarding to Sentry, PostHog or Datadog is
not part of the runtime: for an app in a GenClass account with telemetry on and a token, the genclass.dev collector
forwards likely detections once you turn it on in the dashboard (every plan, Free included). Details:
[SINKS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/SINKS.md).

## Configuration

GenClass runs with safe defaults (`mode: "observe"`, a `"balanced"` gate once you opt into guard or heal, circuit
breaker on). The options narrow where it acts, cap how much it does, and send findings to your tools; none of them
tell the model what a bug looks like.

**With the one line (`/auto`) or the script tag GenClass is already running, and the options of a later
`GenClass.init()` are ignored** (the console says so only for `mode`, `token` and `scope`). Put them in
`window.GENCLASS_CONFIG` instead, in the `genclass.config.ts` that `init` writes, or in a file of your own imported
right before `/auto`:

```ts
(globalThis as { GENCLASS_CONFIG?: object }).GENCLASS_CONFIG = {
  requests: { protect: ["preset:payments", "preset:auth", "/api/cart"] },
};
```

- **Your app** (`0.3.0`): `token` ([Your dashboard](#your-dashboard)), `scope` ([protect()](#function-specific-protect)).
- **Activation**: `enabled` (a boolean, a predicate or a feature flag; while false the model is never downloaded),
  `rt.disable({ undo: true })` (remote kill that also rolls back recent actions), `sample` (the share of sessions
  allowed to act).
- **Scope**: `routes` (per-route mode, which can only be lowered; `mode: "off"` also ends the reports for that
  page), `requests.ignore` (never judged or reported, and no longer seen as a cause), `requests.protect` (endpoints
  never held, retried, cached or discarded, still reported), `requests.labels`, `requests.crossOrigin` (requests to
  another origin are never acted on; `{ own: ["api.example.com"] }`, `1.0.0`, names the hosts that are your own API).
- **Safety**: `breaker` (automatic downgrade after undos or errors), `shadow` (records what a higher mode would have
  done), `onBeforeAction` (a synchronous veto), `policy.actionLimits`, `policy.holdBudgetMs`.
- **Reporting and loading**: `sinks`, `session` (tags, never shown to the model), `report: "interventions"`,
  `rt.summary()`; `model.engine` (`"reflex"`, the default, or `"text"`; `1.0.0`), `model.preload`, and for the text model
  `model.loadIf`, `model.maxDecisionsPerMinute`, `model.unloadAfterIdleMs`.

URL overrides can only lower settings. `?genclass=observe|guard|heal` and `localStorage.genclass` may also raise the
mode on a development host (http(s) on `localhost`, `127.0.0.1`, `[::1]` or `*.localhost` with an explicit port, or
`*.test`); since `0.3.0-beta.2` and `0.2.3`, `debug: true` no longer lets a link raise anything (it is console logging
only), and `?genclass-mode`, `?genclass-aggr` and `?genclass-sample` only demote. `rt.status.effectiveMode` is the mode
in force now.

```ts
import { GenClass, protectPreset } from "@genclass/runtime";

const rt = GenClass.init({
  mode: "guard",
  aggressiveness: "cautious",
  sample: 0.1,                                       // 10% of sessions act, 90% observe
  routes: [{ match: "/checkout*", mode: "observe" }, { match: /^\/admin/, mode: "off" }],
  requests: { ignore: [/sentry\.io/], protect: [...protectPreset("payments", "auth"), "/api/cart"] },
  breaker: { undos: 2, errorsAfterAction: 3, downgradeTo: "observe" },
  shadow: "heal",
  report: import.meta.env.PROD ? "interventions" : "console",
});
```

**Payments, checkout and sign-in: keep them observe-only.** Automatic intervention in money and identity flows is not
recommended. `requests.protect` is checked first, in every mode, and covers the request, its response and everything
its response callbacks cause. `protectPreset("payments", "auth")` (in JSON configs, `"preset:payments"`,
`"preset:auth"`) matches checkout, payment, billing, order, Stripe-style and sign-in URLs;
`npx @genclass/runtime init` suggests them when your project uses a payment SDK
([INTERCEPTION.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/INTERCEPTION.md#money-and-identity-flows)).

**Rollout recipe:** start with `mode: "observe", shadow: "guard"`, then `mode: "guard", sample: 0.05`, and widen
`sample` while `rt.summary().undos` and `breaker` events stay quiet. Every option:
[API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#options); why each exists:
[OPTIONS-SPEC.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/OPTIONS-SPEC.md).

## Ask it questions

The text model answers typed questions about what is happening now. From `1.0.0` the first question loads it (about 13 MB
on a first visit, [Costs](#costs)) and waits for it, so ask an early one ahead of the moment you need the answer:

```ts
const busy = await rt.ask({ type: "noul", instructions: "Is a save in flight or failing?" });
// { type: "noul", noul: <calibrated P(true)> }

const when = await rt.decide("Which upload strategy fits what is happening now?", {
  now: "start the upload immediately",
  later: "wait until the network is calm and the user is idle",
});
// "now" | "later"
```

Without the text model (`model: false`, `loadIf`, a blocked download) both reject with `GenClassUnavailableError`. Short
factual questions about the current situation work
best; it is not a general-purpose reasoner.

## Extend it

Plugins (`rt.use({ name, setup, actions, ... })`) can add observers, facts, actions, standing questions and diagnosis
labels. The text model reads each action's description, so an action, a question or a label of your own loads it; the goal
is that clearly described actions work without
retraining, which has not been measured
([API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#plugins)).

## Performance

- **Most work never reaches the model.** `test/review-perf.test.ts` (run in CI, reported, not blocking) holds a
  keystroke write into a store with a 5,000-item array under 1 ms, a Redux-style dispatch on 5,000 entities under
  1 ms (2 ms for a write from async work) and a settled-point check under 16 ms. Its last recorded run (a shared VM,
  2026-10-07, the runtime just before `0.1.0-alpha.1`, commit `bac4409`; not re-recorded since) measured 0.22 ms,
  about 0.7 ms and 0.3 ms.
- **Bundle** (`1.0.0`, minified, gzip): 109.2 KB for `/auto`, 99.3 KB for the main entry and 112.4 KB for the script-tag
  file (`0.3.6`: 109.8, 101.1 and about 129 KB), measured with Node 22 on the development Mac
  ([RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md)). `test/bundle.test.ts` keeps them
  under 109.2 KB and 100.95 KB (the limits follow CI's gzip on Node 22; RESULTS.md §14 lists each raise). GenClass 1, the
  text model's worker, ONNX Runtime, the devtools, the sinks and the visual checks load on demand; ONNX Runtime's `.wasm`
  (3.1 MB brotli; 5.5 MB with WebGPU, per the install tests) is never part of your build.
- **GenClass 1** (`1.0.0`) answers in the same task, so nothing is held while it thinks, and it has
  no per-minute limit. Measured in Chromium on that laptop: median 0.2 ms, longest 2.1 ms (the text model: 81 and 122 ms); the first ones on a page of a real app take a few milliseconds.
- **Text model:** with onnxruntime-web 1.30 on single-thread WASM, a forward pass takes an estimated 182 / 330 / 599 ms at
  500 / 780 / 1,170 tokens (fitted to runs in Node on the training VM, not in a browser), so about 180 ms per decision
  at the single-thread situation budget (1,000 characters). Serving the page with
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` enables WASM threads
  (about 3× faster with 4 threads in headless Chromium, measured with GenClass 0.1's 32M-parameter model; not
  re-measured for model 0.2.0; model card).
- **Holds are bounded.** A held response or request waits at most the hold budget (by default 800 ms with GenClass 1, all of it
  for what the action waits for; with the text model 1.5 × the median of
  the last 20 model latencies, clamped to 150 to 800 ms), then proceeds unchanged. What an action itself waits for can be
  longer: `delay` up to 8 s, a pause before `retry` up to 5 s (with GenClass 1 up to 8 s where the server says so with `Retry-After`), `coalesce` up to 8 s for a twin that hangs
  ([API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#triggers-and-actions)). Background
  decisions have a 5 s
  deadline.

## Content-Security-Policy and self-hosting

**With the default engine (`1.0.0`) only `script-src` matters:** GenClass 1's two files are scripts, from your own origin with a
bundler, from the script tag's origin otherwise. No `connect-src`, no `'wasm-unsafe-eval'`, no `worker-src` and no model
files to host. The anonymous diagnostics and a webhook sink need the `connect-src` entries at the end of the list below.

**The text model** needs more, and only when your app uses it ([when](#costs)). Its files and ONNX Runtime's wasm come from
`https://cdn.jsdelivr.net`, fetched by a worker. A policy
whose `connect-src` does not allow that origin blocks them: GenClass 1 then keeps deciding, your questions reject (with
`engine: "text"` GenClass keeps observing without a model), and it prints
**one** console warning naming the blocked origin and the fix. Either allow `https://cdn.jsdelivr.net` in
`connect-src`, or self-host (no third-party origin):

```bash
npx @genclass/runtime fetch-model public/genclass-model   # model + ONNX Runtime files (into public/genclass-model/ort/)
npx @genclass/runtime init --model-url /genclass-model/   # or pass the options yourself:
```

```ts
GenClass.init({ model: { baseUrl: "/genclass-model/", ortWasmPaths: "/genclass-model/ort/" } });
```

- `fetch-model` downloads every model variant and both ONNX Runtime builds (about 64 MB); `--variant q8 --ort wasm` is
  about 24 MB (then set `model.device: "wasm"`; `init --model-url` does this when it finds only the WASM build). The
  WebGPU build's wasm is 27 MB, over the 25 MiB per-file limit of some static hosts such as Cloudflare: use
  `--ort wasm` there. `info <dir>` verifies a downloaded directory's files.
- For the text model the policy also needs `'wasm-unsafe-eval'` in `script-src` and `worker-src 'self'` (or `blob:` for the
  script tag).
  When the worker cannot start, the model runs on the main thread (about 180 ms of blocking per decision on
  single-thread WASM) unless you pass `model: { inlineFallback: false }`.
- Anonymous diagnostics (on by default on public hosts) go to `https://genclass.dev/api/v1/events`: add
  `https://genclass.dev` to `connect-src`, or pass `telemetry: false`. A blocked page stops after 3 failed requests.
- A webhook sink on another origin needs that origin in `connect-src`.

CLI: `init`, `remove`, `login`, `connect`, `whoami`, `logout`, `dashboard`, `scan <url>` (alias `audit`, from
`0.3.0-beta.2`: [Audit a page](#audit-a-page)), `fetch-model <dir>` (self-hosting the text model) and `info <dir>`;
`npx @genclass/runtime --help` lists them, and `init --help` and `login --help` give every flag (Next.js-only
`--strategy`: INSTALL.md).

## Questions

Short answers to the common questions (how to find race conditions in a React app, whether it changes what the app
does, how accurate it is, what it costs, what it sends) are in the
[FAQ](https://github.com/genclass-dev/GenClass/blob/main/FAQ.md). Ask anything else, or report a bug or a false
detection, on [GitHub Issues](https://github.com/genclass-dev/GenClass/issues) or
[Discord](https://discord.gg/KyKbg6HR76). Security reports:
[SECURITY.md](https://github.com/genclass-dev/GenClass/blob/main/SECURITY.md).

## Documentation

- [Install](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/INSTALL.md): every `init` flag, tested setups
- [Dashboard and CLI](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/DASHBOARD.md): accounts, `login`, `.genclass.local`
- [Configuration](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/OPTIONS-SPEC.md) and [API](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md): every option and export
- [Sinks](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/SINKS.md) · [Visual checks](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md) · [Threat model](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/THREAT-MODEL.md)
- [What it intercepts](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/INTERCEPTION.md) · [Telemetry](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md)
- [Measured results](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md) · [Compatibility matrix](https://github.com/genclass-dev/GenClass/blob/main/compat/RESULTS.md) · [Model card](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime-model/MODEL_CARD.md)
- [Changelog](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/CHANGELOG.md) · [All documents and the glossary](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/README.md#glossary)

## License

Apache-2.0. The model package, `@genclass/runtime-model` (Apache-2.0), comes with its own
[model card](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime-model/MODEL_CARD.md).
