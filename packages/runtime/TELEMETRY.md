# GenClass Runtime telemetry

GenClass Runtime (`@genclass/runtime`), an open-source browser library that reports race conditions in web apps,
sends anonymous diagnostics about its own decisions to its maintainers, by default on public websites; this page lists
every event and field it sends, where they are stored and for how long, and every way to turn it off.

> **Version.** Written for `@genclass/runtime` 1.0 as it is on GitHub `main`; the exact version is in `package.json`
> and in the `runtime` field of every batch. The copy in an npm package describes that package's version.
> `npm i @genclass/runtime` installs the newest release (npm's `latest`, 1.0.0 since 2026-12-27; 0.3.0 is from 2026-12-05, after 0.3.0-beta.0 to beta.11).
> Items
> marked 0.3.0 are not in 0.2.x; interaction analytics are marked 0.3.0-beta.1, visits and navigation paths
> 0.3.0-beta.2.

Since **`0.1.0-beta.3`**, `GenClass.init()` in a browser sends **anonymous diagnostics** about GenClass's own
decisions to the GenClass maintainers (GenClass, Inc.). We use them to measure and improve the GenClass
model (accuracy, false interventions, latency, which situations it sees in real apps).

**Turn it off:** `npx @genclass/runtime init --no-telemetry` when `init` set GenClass up. By hand:
`<meta name="genclass" content="telemetry=off">` in `<head>` with the one line (`/auto`), `data-telemetry="off"` on the
script tag, or `telemetry: false` in your own `GenClass.init()`. One browser:
`localStorage.setItem("genclass.telemetry", "off")`. One page load: `?genclass=no-telemetry` in the URL. Browsers that
send Global Privacy Control are never collected. Details under [Opting out](#opting-out).

## When it is on

| how GenClass starts | default |
|---|---|
| `GenClass.init()`, `import "@genclass/runtime/auto"` (and `/auto/*`), the CDN script tag, `npx @genclass/runtime init` setups | **on** in a browser on a public host |
| the same, on a local or private host (`localhost`, `*.localhost`, `*.local`, `*.test`, `*.internal`, `127.0.0.1`, `::1`, `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, link-local, private IPv6, `*.home.arpa`, a name without a dot such as `intranet`, `file:`) | off unless `telemetry: true` / `{ ... }` (`0.1.0-beta.3` to `0.2.0`: on, with no local-host rule yet; `0.2.1`: on, by mistake; fixed in `0.2.2`, see the CHANGELOG) |
| `GenClass.init()` outside a browser (Node, SSR, workers) | off unless `telemetry: true` / `{ ... }` |
| `createRuntime()` (headless, tests, the simulator) | off unless `telemetry: true` / `{ ... }` |

In `0.2.1` the local-host row did not apply to `GenClass.init()` (and so to `/auto` and the script tag): it passed
an explicit `telemetry: true` internally, so local and private hosts sent too. Fixed in `0.2.2`
([CHANGELOG](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/CHANGELOG.md)).

When it is on, the console shows one notice per page:

```
[GenClass] Sends anonymous diagnostics (decisions and counts, no page text) to improve the model. Opt out: GenClass.init({ telemetry: false }) or ?genclass=no-telemetry.
```

Under it, once per page and only while `report` is `"console"` (the default), a second line says what GenClass is:

```
[GenClass] Finds bugs: https://genclass.dev/?src=console
```

`runtime.telemetry` reports `{ enabled, reason?, endpoint?, sessionId?, token?, flush() }`; `reason` says why it is off
(`option`, `headless`, `local`, `url`, `localStorage`, `gpc`, `sampled-out`, `no-crypto`, `no-transport`,
`kill-switch`, `disabled`, `error`).

## What is sent

(The coding-agent link, `connectAgent` from `@genclass/runtime/agent`, is not telemetry: it runs in development builds
on development hosts and sends its recording only to a bridge on the same machine, `http://127.0.0.1:47357`. It changes
nothing below. [docs/runtime/AGENT.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/AGENT.md)
section 6.)

Only data the runtime already computes for its own decisions. **By default, no text from the page is sent:**
decision events carry the trigger kind, the diagnosis and its confidence, the chosen action, the gate, the outcome,
latency and counts, plus the app's hostname and the id-normalised route (no query or fragment; from 0.3.0 a path
segment holding an `@`, such as an e-mail address, is `:id` too).

- **The situation text is sent only with `include: { situation: true }`** (default off since
  `0.2.1`). It is the text exactly as built for the text model, after the redactor (`InitOptions.redact`, default:
  secret-named fields such as passwords, tokens, card numbers, API keys are replaced by `[redacted]`; see the
  README's [Privacy](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#privacy-and-telemetry) section for the rules and their known gaps). It describes
  operations (e.g. `GET /api/items/:id`), store fields and short value summaries, timing and the facts GenClass
  computed. **Before enabling it, know what it can contain:** request names with their query strings (parameter
  values are redacted only when the parameter name looks secret), route changes with query string and fragment,
  the page title, the first 100 characters of your app's error messages, the first 40 characters typed into
  ordinary inputs (a name or an email typed into a field called "Email"), fragments of WebSocket / SSE messages
  (up to 60 characters) and store leaf values up to 48 characters, including state the runtime discovered on its
  own (`autoState`: React, Redux or Zustand state the app never registered; those decisions carry
  `autoState: true`). Add a `redact` function for fields with ordinary names and personal values.
- **Interaction analytics** (new in `0.3.0-beta.1`; [design](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/ANALYTICS.md)): **off unless the app
  turns them on** with `analytics: true`, and only with the app's token (or your own `telemetry.endpoint`). Then the
  page also sends `interactions` events: per page view, the route, engaged time, scroll depth milestones and clicks,
  rage clicks and dead clicks per element, the element named from markup (a `data-genclass-name`, a `data-testid`, an
  id, a link's target, stable class names or a short structural path), never its text; and (`0.3.0-beta.2`) per visit
  a random visit id kept 30 minutes, where the visit came from (the referring host, utm values), the device class,
  browser and OS families and whether the browser visited before (a flag in `localStorage`). See
  [Interaction analytics](#interaction-analytics).
- **Measured visual checks** ([VISUAL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md) section 10; counts sent from `0.3.0-beta.5`,
  approved by the maintainers on 2026-10-27): **counts only.** The `session` event says whether the checks run on the
  page (`visual`: `off`, `local` or `on`) and whether the app turned their runtime fixes on (`fix`). Once the checks
  have run on the page, every `summary` event carries how many findings each check made (`counts.checks`), the same
  per page path (`counts.checksByRoute`, the path normalised as on `session`, at most 20 paths), how many runtime
  fixes were applied and undone (`counts.fixes`), and how many passes ran, their check time in ms, how many ran out
  of their budget and the tier (`runtime.visual`). The findings themselves stay in the page (the console,
  `rt.checks()`, your own sinks): never a selector, element text, colour, URL, size or one event per finding. The
  checks that look at the page are off on public hosts unless the app turns them on (`visual: true`), so most pages send
  `visual: "local"` and no counts. The checks of a visit (1.0.0, VISUAL.md section 3a) run on public hosts too; they are
  neither counted nor sent. When they start with telemetry on, the console says so once:

  ```
  [GenClass] The diagnostics also carry the measured visual checks' counts: findings per check and page, runtime fixes applied and undone, never selectors, page text, colours or URLs.
  ```
- **Never, in either setting:** typed values of password, payment (`cc-*`), one-time-code or secret-named inputs
  (the runtime never records them in the first place; where your app copies one into its own React state, the copy is
  redacted on a best effort: one inside a longer text, a `Map` or a `Set`, for example, can reach the situation text above), cookies, request or response headers, request or response
  bodies (with situation text on, the text can hold a short redacted summary of a small JSON request body or of a
  WebSocket or EventSource message, at most 60 characters each, redacted by key name and, in JSON request bodies where
  React state is discovered, also by what such inputs held; see the situation text above), storage contents, the sentences GenClass prints about what it changed, the measured visual checks'
  selectors, element text, colours, URLs, sizes and messages (only their counts, above), IP addresses or user agents
  (the collector does not store them).

### Batch envelope (schema `genclass-telemetry/1`)

`POST <endpoint>` with `content-type: text/plain;charset=UTF-8` (JSON body), no credentials, no referrer:

```jsonc
{
  "schema": "genclass-telemetry/1",
  "token": "gc_…",           // only when the app configured a valid token (InitOptions.token); see "App tokens"
  "sid": "3f9c…",            // 24 hex chars from crypto.getRandomValues, new on every page load; kept with its events, never in the browser
  "sent": 12034,             // ms since this page's GenClass started (no wall-clock time is sent)
  "runtime": "1.0.0",        // @genclass/runtime version
  "model": "1.1.0",          // the version of the model that decides (Reflex's, or the text model's card), or null without a model
  "events": [ /* ≤ 100 events, ≤ 60 KB per request */ ]
}
```

Every event has `t` (type), `seq` (0, 1, 2, … per page) and `at` (ms since start). Event types:

| `t` | when | fields |
|---|---|---|
| `session` | once, at init | see [`session` event](#session-event) |
| `model` | model state changes, and (0.3.0) once right after `session` when the model was skipped or failed before telemetry started | see [`model` event](#model-event) |
| `status` | mode, aggressiveness or breaker changes | `mode`, `effectiveMode`, `aggressiveness`, `breaker` |
| `decision` | a model decision: always when its top diagnosis is not `expected`, it acted, it would have acted in shadow mode or it was vetoed; a sample of the routine ones (0.3.0; [Volume](#volume)) | see [`decision` event](#decision-event) |
| `detect` | a decision reported as a detection (from 0.3.0 also a "possible" one): never sampled, at most 30 a minute | see [`detect` event](#detect-event) |
| `action` | an action ran, failed or was undone | `id`, `decision`, `action`, `tier`, `trigger`, `outcome` (`applied` / `failed` / `undone`), `late` (a late revert), `reversible`, `droppedFields` (count) |
| `veto` | `onBeforeAction` vetoed an action (every one) | `decision`, `action`, `enforced` |
| `breaker` | the breaker tripped or reset | `tripped`, `reason`, `undos`, `errors`, `decisions` (ids) |
| `model-error` | model errors (first 20 per page; all are counted) | `code`, `message` (≤ 200 chars, URLs replaced by `<url>`: a model host's message can quote the browser's worker error, which names the script and the page origin) |
| `summary` | about once a minute (≥ 60 s apart) while decisions continue, never capped; when the tab is hidden, on pagehide and on destroy | see [`summary` event](#summary-event) |
| `interactions` | only with `analytics: true` and a token (or a custom endpoint; 0.3.0-beta.1): when a page view ends, when the tab is hidden and before a `summary`, if anything changed | see [`interactions` event](#interactions-event) |

Not sent: `expectation` reports (a learned step that did not happen,
[EXPECTATIONS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/EXPECTATIONS.md)) and anything
else learned about the page (flows, profiles, relations); those stay in the browser: in memory by default
(`rt.learned()`), in `localStorage` with `learn.persist` or `learn.expectations`. What the runtime itself stores by
default is one `sessionStorage` entry with counts of overlapping answers, once two requests overlapped
([INTERCEPTION.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/INTERCEPTION.md)).

Numbers are rounded to 4 decimals. The source of truth is
[`packages/runtime/src/telemetry/client.ts`](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/src/telemetry/client.ts).

#### `session` event

**When:** once, at init.

**Fields:**

- `runtime`
- `host` (the page's hostname, which identifies the app using GenClass)
- `route` (the page path with id-like segments replaced by `:id`, and from 0.3.0 any segment holding an `@` or `%40`,
  such as an e-mail address; no query or fragment)
- `mode`
- `effectiveMode`
- `aggressiveness`
- `sampled`
- `model` (`local` / `custom` / `off`)
- `modelState`
- `modelVersion`
- `triage`
- `shadow`
- `holdWrites`
- `device` (`webgpu` available, `cores`, `memoryGB` (the browser's coarse deviceMemory), `crossOriginIsolated`,
  `effectiveType`, `saveData`)
- `sample`
- `situation` (whether situation text is included)
- `visual` (`0.3.0-beta.5`: the measured visual checks `off`; `local`, the default on a public host, where they load
  only when the devtools overlay mounts or `rt.checkNow()` runs; or `on`, where they start after `load`: a development
  host, `visual: true` or a `?genclass-visual=on` link) and `fix` (the app turned their runtime fixes on,
  `visual: { on: true, fix }`; they still run only in guard or heal)

Not the page's `decisionSample` or `maxDecisions` setting: `summary.telemetry` says how many records were sent and
withheld ([Volume](#volume)).

#### `model` event

**When:** model state changes, and (0.3.0) once right after `session` when the model was skipped or failed before
telemetry started (the device floor of the text model, 0.3.0: `state` `skipped`, `reason` `device-memory` / `save-data` / `loadIf`;
with `model.inlineFallback: false` and no worker, also 0.3.0, `reason` `worker-unavailable`). On 0.2.x the model is
skipped only when the app sets `model.loadIf` to skip, and a skip before telemetry started shows only as
`modelState` on the `session` event, with no `model` event. With the default engine (Reflex, 1.0.0) the event carries
`state`, `version`, `model` (`GenClass 1`), `worker: false` and `bytes`; the fields about devices, threads, WebGPU,
ONNX Runtime, load times and attempts are the text model's.

**Fields:**

- `state`
- `version`
- `model`
- `variant`
- `device` (webgpu/wasm)
- `threads`
- `worker`
- `workerError` (why the model worker was not used, URLs replaced by `<url>`)
- `gpu` (WebGPU probe summary)
- `ort`
- `loadMs`
- `warmupMs`
- `fromCache`
- `bytes`
- `phase`
- `reason`
- `error` (GenClass model-host error text, ≤ 200 chars, URLs replaced by `<url>`)
- `attempts` (variant, device and error per load attempt, URLs replaced by `<url>`)

#### `decision` event

**When:** a model decision: every one whose top diagnosis is not `expected` (detections and near-misses), that acted,
that would have acted in shadow mode, or that was vetoed, always; a `decisionSample` share (default 1 in 4) of the
routine ones (top diagnosis `expected`, nothing acted), at most `maxDecisions` (default 200) routine ones per page
load (0.3.0; 0.2.x sends every decision record; [Volume](#volume)); all are counted in `summary`.

**Fields:**

- `id`
- `trigger`
- `route` (the page path, normalised; for a decision deferred until the model loaded or the tab was visible again,
  0.3.0, the path at its trigger)
- `model`
- `latencyMs`
- `held` (the subject waited for the answer; false = decided in the background)
- `situation` (text, see above)
- `autoState` (true when discovered state was recorded on the page)
- `budget`
- `compact`
- `questions` (question ids)
- `answers` (per question: calibrated `probabilities` per label, `choice`, `confidence`; or `p` / `score`)
- `diagnosis`
- `diagnosisConfidence`
- `action` (chosen: a built-in name such as `discard` or `retry`, in 1.0.0 also `again` and `skip`, or the
  name of an action of the app's own)
- `confidence`
- `tier`
- `candidate`
- `ran`
- `executed`
- `acted`
- `reason` (why the passive action ran)
- `mass`
- `gateKind`
- `threshold` / `gain` / `margin`
- `thresholdSource`
- `gates` (report/guard/heal thresholds, aggressiveness, level and sources)
- `effectiveMode`
- `shadow`
- `fn` (only on batches with a token: the name the app gave the `protect()`ed function the decision's subject ran
  inside, the outermost one; omitted otherwise)

#### `detect` event

**When:** a decision reported as a detection: never sampled, at most 30 a minute, with its `decision` record; since
0.3.0 also observe's "possible" ones (`InitOptions.detect`: below the report gate, at or above the eager profile's
report value). In observe (1.0.0), one about a delivered response is sent, with its `decision` record, once the page
wrote state from the response, or a second or two later (CONTRACT.md section 8).

**Fields:**

- `decision`
- `trigger`
- `diagnosis`
- `p`
- `tier` (0.3.0: `"possible"` on a possible detection; absent on a likely one, as from earlier runtimes. It cannot be
  derived from the decision record: a possible detection is one whose `p` is below `gates.report` and at least the eager
  profile's report value (`gates().possible`, 0.70 with model 0.2.0), which the record does not carry, so `tier` says
  which side of that threshold a near-miss fell on. A decision deferred until the model loaded or the tab was visible
  again is `"possible"` whatever its `p`. In observe, so is one about a delivered response that the page wrote no state
  from and was not seen to show (1.0.0), whatever its `p`. The event does not say which
  of the three it is, but a `"possible"` one whose `p` is at or above `gates.report` was either decided late or about a
  response the page ignored. With the engine of 1.0.0 `gates.report` is the trigger's own value; values set for one
  diagnosis (`gates(trigger).reportOwn`, `reportFlip`) are not in the record, so there only `tier` tells the two apart.
  (What the app itself is told about the time the model was loading is more since
  1.0.0, in every mode and at its own tier: none of that is sent, nor are uncaught errors, their text or their count.) Nothing about
  the page)

#### `summary` event

**When:** about once a minute (≥ 60 s apart) while decisions continue, never capped; when the tab is hidden, on pagehide
and on destroy.

**Fields:**

- `reason`
- `counts` (decisions, acted, detections (likely ones), `possibleDetections` (0.3.0: the possible ones, counted apart),
  actions applied/failed, late reverts, undos, vetoes, breaker trips, per trigger / diagnosis / action ran, detections
  per diagnosis, action limits hit, model errors per code, fail-opens per reason and trigger)
- `runtime` (model state, p50/p95 latency, decisions, dropped, hidden-tab skips; held time total and max; denied and
  shadow counts; an error count that is always 0)
- from `0.3.0-beta.5`, once the measured visual checks have run on the page (their own file adds them, so first load
  carries no code for them): `counts.checks` (findings per check kind), `counts.checksByRoute`
  (`{ [path]: { [kind]: n } }`, at most 20 paths, normalised as on `session`), `counts.fixes` (`applied`, `undone`)
  and `runtime.visual` (`passes`, `ms` of check time, `partial` passes, `tier` `full` or `light`)
- `telemetry` (queued, dropped, send failures, events sent; and, 0.3.0, `decisionRecords` (decisions whose records
  were sent), `decisionsSampledOut` and `decisionsCapped` (routine ones sampled out and capped))

#### `interactions` event

**When:** only with `analytics: true` and a token (or a custom endpoint; 0.3.0-beta.1): when a page view ends (a route
change, page exit), when the tab is hidden, and before a `summary`, if anything changed ([Interaction
analytics](#interaction-analytics)).

**Fields:**

- `view` (page view number in this page load)
- `route` (normalised as on `session`)
- `start` (the view's first event: a page view)
- `engagedMs`
- `scroll` (milestones 25 / 50 / 75 / 100 first reached since the previous event)
- `clicks`, `rage`, `dead` (counts per element key, at most 50 / 20 / 20 keys, the rest under `(other)`)
- `end` (the view ended)

Counts are deltas since the view's previous event.

**Visits** (0.3.0-beta.2; [Visits](#visits)), on a view's first event only:

- `visit` (16 hex characters, random)
- and when that view opened the visit: `entry: true`; `ref` (the referring site's host, `www.` dropped, when it is
  another site; `(other)` when the host looks like data); `utm` (`source`, `medium`, `campaign`: lower case, letters,
  digits, `. _ + -` and spaces, words that look like ids dropped, at most 40 characters each); `device` (`desktop` /
  `mobile` / `tablet`); `browser` (`Chrome`, `Safari`, `Firefox`, `Edge`, `Opera`, `Samsung Internet`, `Other`); `os`
  (`Windows`, `macOS`, `iOS`, `Android`, `Linux`, `ChromeOS`, `Other`); `returning` (whether this browser had a visit
  before; absent when storage is blocked)

**Navigation paths** (0.3.0-beta.2;
[design](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/ANALYTICS.md#11-navigation-paths-2026-10-25)):

- on the view's first event, `nav` (how it was reached: `load`, `reload`, `back_forward`, `push`, `back`, `forward`,
  `pop`) and, from a page load's second view on, `from` (the previous view's route) and `fromMs`
- once per view, `first` (the element key of the first click, or of the first focus on a form field after a key press)
  and `firstMs`
- on the page load's last event (pagehide), `exit: true` and `path` (its routes in order, at most 10, then `"(more)"`)

### Volume

The text model takes up to 30 decisions a minute (`model.maxDecisionsPerMinute`). Reflex, the default engine since 1.0.0,
has no such limit: it decides every salient situation, and counts them all. What is sent stays within the measurements
below, which were made at 30 a minute. In `0.2.2` and earlier every decision
was sent as a `decision` record with its answers, gates and shadow fields, so a busy tab left open kept uploading for as
long as it stayed open. Three limits bound that, with either model. None changes a count:

- **Detections are never sampled.** Every `detect` event is sent with the `decision` record it points to, and so is every
  decision whose top diagnosis is not `expected` (a near-miss below the report gate included), up to **30 a minute**, as
  many as the text model ever decided; the rest of that minute is counted only. Every decision that ran an action or would
  have in shadow mode, and every veto, is always sent.
- **`decisionSample` (default `0.25`):** of the routine decisions (top diagnosis `expected`, passive action, no veto),
  one in four is sent. The draw is a hash of the session id and the decision id (mixed, so every page sends close to
  that share), not a random number at decision time.
- **`maxDecisions` (default `200`):** after 200 routine decisions' records in a page load, no more routine records are
  sent. Detections and the other events (`summary`, about once a minute while decisions continue, so the exact counts
  keep arriving; `action`, `veto`, `model`, `status`, `breaker`, `model-error`) continue. Summaries are not capped:
  their cost grows with how long a busy tab stays open, not with how many decisions it takes (see the table).

`summary.counts` count every decision, detection, action and veto whatever was sampled, and `summary.telemetry`
says how many decisions' records were sent (`decisionRecords`), how many routine ones were sampled out
(`decisionsSampledOut`), and how many were over a limit (`decisionsCapped`), so a collector can scale what it received.
`telemetry: { decisionSample: 1, maxDecisions: Infinity }` sends every routine record too (your own collector, debugging).

How much that is, measured in CI ([RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#10-release-030-beta0-first-load-and-telemetry-volume-ci) §10)
by `test/telemetry.test.ts` "an hour at the built-in model's maximum rate" (the text model's limit): one page, 30 decisions a minute for a
simulated hour (1,800 decisions from a scripted decider, not the model; situation text off), all bytes of all
request bodies counted:

| decisions | defaults (`0.3.0-beta.0`: CI run 38471973596 with the detection tiers, and the release candidate's runs 38485063587, 38485289326 and 38488753971) | `decisionSample: 1, maxDecisions: Infinity` (every record, as in `0.2.2` and earlier) |
|---|---|---|
| all routine | 250.9 to 252.2 KB in 157 to 167 requests (which routine decisions are sampled, and so how many requests, follows the random session id) | not measured |
| every one a detection | 2,068.5 KB in 361 requests: every record (30 a minute is the limit) | 2,068.5 KB in 361 requests |
| of which `summary` events | 61 summaries, 40.7 KB (routine) and 42.2 KB (detections) | 61 summaries, 42.2 KB |

The summaries are 1.4 KB an hour larger than in CI run 38465242176 (39.3 / 40.8 KB): each carries the new
`possibleDetections` count. The scripted detections in this test are likely ones, which carry no `tier`.

A page where every decision is a detection sends every record, as `0.2.2` did: the detections are what the
diagnostics are for. A page whose decisions are routine costs about 40 KB an hour in summaries after the cap, plus
the batch envelopes, for as long as it stays open and keeps deciding; the test fails if that case reaches 300 KB. A
real page takes far fewer decisions than this (only salient situations go to the model), so with the text model these are
ceilings, not typical volumes. With Reflex the limit of 30 detections a minute keeps them ceilings.

### Transport

- Batches every 10 s (`flushMs`) of activity, and on `pagehide` / when the tab becomes hidden via
  `navigator.sendBeacon` (falling back to `fetch` with `keepalive`).
- The `fetch` and `sendBeacon` captured when `@genclass/runtime` loaded, so GenClass never observes, holds or decides
  about its own requests.
- At most 1,000 queued events; beyond that the oldest routine decision record (top diagnosis `expected`, nothing
  acted) makes room for a new event (since 0.3.0), else the new event is dropped; both are counted
  (`summary.telemetry.dropped`). A detection and its decision record are never dropped while a routine record is
  queued. A failed request (a network error, a 5xx) is dropped, never retried; after 3 failures in a row the page
  stops sending (`MAX_FAIL_STREAK`). Since 0.3.0 an HTTP 429, or a 503 with a `Retry-After` the page can read, is a
  back-off, not a failure: the refused batch goes back to the front of the queue and nothing is sent for 30 s,
  doubling per back-off in a row, or the `Retry-After` (in seconds) when it is longer, never more than 5 minutes
  (page exit still sends, by `sendBeacon`). After 8 back-offs in a row (about 27 minutes) a refusal counts as a
  failure. A `Retry-After` on any other status is ignored. Before 0.3.0 a busy network address (an office or campus
  behind one IP, against the collector's per-address limit) could stop its pages for good after three 429s.
  Telemetry never throws into your app, never changes what the model sees, and never delays a decision.

### Interaction analytics

New in `0.3.0-beta.1`. **Off by default.** An app turns them on for its own dashboard:

```ts
import { GenClass } from "@genclass/runtime";

GenClass.init({ token: "gc_…", analytics: true });
```

(also `data-analytics="on"` on the script tag, `<meta name="genclass" content="analytics=on">`,
`window.GENCLASS_CONFIG.analytics`). `npx @genclass/runtime init --analytics` (from the release after
`0.3.0-beta.7`) writes the option for you, and `init --no-analytics` takes it out again. **The `genclass` command's
setup turns them on** (`npx genclass`, from genclass 0.3.14): it writes `analytics: true` next to the app's token
unless it is run with `--no-analytics`, says so before writing, and `npx genclass analytics off` turns them off later.
The runtime's own default is unchanged. They need telemetry on and the app's token, or a custom `telemetry.endpoint`;
without either, `analytics: true` warns once in the console and records nothing. Every telemetry opt-out below, Global
Privacy Control and the local-host default turn them off too. When they start, the console says so once:

```
[GenClass] Interaction analytics are on (this app turned them on): page views and the path between them, visits, time on page, scroll depth, clicks per element, the referring site, campaign and device type, never page text.
```

What is recorded, per page view (a page load, and each route change to a new path):

- **page views** and the **route** (the path as on `session`: id-like segments and segments with an `@` as `:id`, no
  query, no fragment);
- **engaged time:** while the tab is visible, at most 30 s after the visitor's last input (pointer, key, wheel, scroll,
  touch);
- **scroll depth:** which of 25 / 50 / 75 / 100 % of the page height the bottom of the viewport reached (a page that
  fits the screen reaches 100 % at once);
- **clicks** per element; **rage clicks** (3 or more on one element within 1 s, once per burst, not while text is
  being selected); **dead clicks** (a click on a link or button after which nothing in the page changed within 1 s: no
  DOM change, no URL change; not counted for modified clicks, links that open another tab or download);
- the **element key:** `[data-genclass-name="…"]` (a name you put on the element; the way to get readable keys),
  `[data-testid="…"]`, `tag#id` (ids that look generated or like data are skipped), a link's target (`a[href="/route"]`
  on your site, the other site's origin only), the tag with up to two stable class names, or an `nth-of-type` path of
  up to 4 levels under a named ancestor or a landmark. At most 120 characters. Any attribute value that looks like data
  (an e-mail address, a URL, 4 or more digits, 12 or more hex digits) is not used;
- **navigation within the page load** (`0.3.0-beta.2`,
  [design](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/ANALYTICS.md#11-navigation-paths-2026-10-25)):
  how each view was reached (a page load, a reload, the browser's back or forward button, an in-app route change, an
  in-app back or forward), the previous view's route and the time from its start to this view's, the element key of
  the view's first interaction (a click, or a focus on a form field right after a key press) and the time to it, and
  when the page load ends (`pagehide`), the routes of its views in order (at most 10) and that it ended there. These
  describe one page load: a full page navigation to another page of the same site starts a new path (the visit, below,
  follows pages across page loads), so on a site without client-side routing each path is one page long.

#### Visits

New in `0.3.0-beta.2` (2026-10-25). A **visit** is a run of page views with no gap over 30 minutes:

- **The visit flag, in `localStorage`.** The runtime keeps one entry, `genclass.analytics.<the app's token>` (or
  `genclass.analytics.endpoint` with your own endpoint and no token), holding `{ "v": <visit id>, "t": <time of the
  last page view or event, ms>, "r": 1 }`. The visit id is 16 random hex characters (`crypto.getRandomValues`). A page
  view more than 30 minutes after `t`, or a page load that comes from another site or from a link with utm values,
  starts a new visit with a new id. From `0.3.4`, coming back from a payment or sign-in page (Stripe,
  PayPal, Google sign-in, GitHub and others in a fixed list, or an address that starts with `auth.`, `login.`,
  `checkout.` or the like) within those 30 minutes goes on with the visit, and so does reloading a page.
  `r` only says that this browser had a visit before, which is all "new or
  returning" means: there is no visitor id. It is written only while analytics run (so never with any opt-out below,
  GPC or on a local host by default) and `runtime.analytics.stop()` removes it. With storage blocked, a visit lasts
  the page load and `returning` is not sent.
- **Where a visit came from**, on the view that opened it: the referring site's host only (`google.com`, never its
  path or query; your own site is not a source), and the `utm_source`, `utm_medium` and `utm_campaign` values of the
  page's URL, cleaned (the rules are under the [`interactions` event](#interactions-event) above). From
  `0.3.4`, a value with an `@` in it, an e-mail address, is not sent. No other query parameter is read.
- **The device class, browser family and OS family**, from the user agent and its hints, as one of the buckets listed
  under the [`interactions` event](#interactions-event) above. The user agent string itself is never sent.
- **The country** is the collector's own coarse `request.cf.country` (two letters), as for every batch, counted once
  per visit and kept with it (below).

The collector's row for a visit holds only a hash of the app's token and the visit id (never the id itself), when it
started and was last seen, its entry and exit page, its number of page views, the routes of its first 50 page views in
order and of the pages it reached for the first time after those, whether the first of them was a reloaded tab, where it
came from (the `utm_source` value, one with a dot only when it is a site GenClass knows, since it may be an e-mail
address; else the referring host, else direct; or that it was a script, not a person), its country and whether the
browser had visited before; never the visitor's e-mail address, IP address or city, and no name unless the app puts one
in a page's path or a link. It is deleted 90 days after the visit started.
That is what the dashboard's entry and exit pages, pages per
visit and **funnels** come from: an app defines up to 5 funnels of 2 to 6 routes on its dashboard (stored with the
app), and each step counts the visits that reached the steps before it in that order. The app's owner can also mark
pages that mean a purchase, a sign-up, a sent form or a booking, or a key page: the visits that reached them are
counted, and the latest are described ("a new visitor from ChatGPT, in Canada"). When exactly one recording
([Live Watch](#live-watch-and-recordings-beta)) fits such a visit (the same page reached, the same country where both
are known, started within 3 minutes) and no other such visit from that country was going on, the dashboard links it.

**Never recorded:** element text, labels, `alt`, `title`, placeholders, input values or what was typed, mouse
coordinates, the order or timing of clicks, the query string or fragment (beyond the three utm values), the
referrer's path or query, the page title, the screen size, the user agent string, a visitor id. No cookies are set,
and nothing links two visits of one browser except the yes-or-no `returning` flag, so the dashboard does not count
unique visitors. The order of page views and the time between them are sent only within one page load (the visit's
pages in order are stored by the collector, keyed by a hash of the visit id). Synthetic events (`isTrusted` false) and
events inside `[data-genclass-ignore]` are not counted.

They never reach the model or a decision: they are recorded by their own listeners (a separate file the runtime loads
only when analytics are on), outside GenClass's event log, and change nothing on the page in any mode. The
maintainers use `interactions` events only to show the app's owner their own app (the dashboard, the email reports, the
`genclass` command and the export), never for model training or evaluation.

**After consent:** `runtime.analytics.start()` (`runtime.analytics?.start()` in TypeScript) turns them on later (for
example once a visitor accepts analytics in your consent banner), `runtime.analytics.stop()` turns them off, drops the
counts not sent yet and removes the visit flag from `localStorage`. `runtime.analytics` reports `{ enabled, reason? }`
(`option`, `telemetry-off`, `no-token`, `stopped`, `error`).

### Live Watch and recordings (beta)

New in `0.3.0-beta.8`. **Off by default in the library; the setup turns it on**, for the app's own dashboard's Live
Watch and Recordings ([docs/runtime/LIVE-WATCH.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/LIVE-WATCH.md)):

```ts
GenClass.init({ token: "gc_…", watch: true });
```

(also `data-watch="on"`, `<meta name="genclass" content="watch=on">`, `window.GENCLASS_CONFIG.watch`). From `0.3.2`,
`npx @genclass/runtime init` (and `npx genclass`, from genclass 0.3.28) writes that option when it gives an app its
first token, and says so before it writes anything. `--no-watch` leaves it out, and `npx genclass live off` (or
`init --no-watch`) takes it out later. The prompts and script tags on genclass.dev have it too. An app that was set up
before stays as it is, also when its package is updated, until its developer adds the option (`npx genclass live on`).
Say in your privacy page that visits are recorded. **Unlike the
rest of this page, it sends page text.** It records what the visitor's screen shows, as structure, not video: the
page's elements, attributes, text and styles, image and stylesheet addresses, the text of each stylesheet the page
can read (once per recording, so a replay never loads it from the app again) and the page's address without its query,
then its changes, the pointer, clicks, scrolling, the window size, the device class, page changes, whether the tab is
visible, and flags for rage clicks, errors and GenClass findings. It goes to `/v1/watch` next to the telemetry
endpoint, in chunks every 10 s (every second while someone watches the app's Live Watch). With each recording the
collector keeps the visitor's coarse country and city, as Cloudflare names them for the request (`request.cf.country`,
`request.cf.city`); never the IP address, region, postal code or coordinates.

New in `0.3.0-beta.11`, for the dashboard's Heatmap: a recording also carries **how fast each page painted**, for
every page load and, where the browser measures them, every page change inside the app: the first and the largest
contentful paint in ms (FCP, LCP) as the browser's `PerformanceObserver` reported them, the wait for the page's first
byte, the kind of page load, the largest paint's element as its tag and a short name from its markup, an image's
address without its query and its size, and the largest paint's time in three parts. A click also says where in its
element it landed (two numbers). These are numbers and markup a recording already holds: no new page text, nothing
about the visitor. An app without `watch` on sends none of it.

Also new in `0.3.0-beta.11`: **a flag says what it was**, so the dashboard can name a recording's problems instead of
counting them. An error's flag carries the error's name, the first 120 characters of its message and its place as
`file:line`; a GenClass finding's flag carries its diagnosis (`stale`, `duplicate`, ...), its subject as the runtime
words it (`GET /api/search was answered.`) and whether it was a possible one. **An error's message is text your app
wrote**: it goes through the recorder's masking (e-mail addresses, runs of 9 or more digits and, after `0.3.2`, what
was typed on this page are dots, what looks like a token or follows a secret's name is `•••`, query values are `…`),
and with `watch: { maskText: true }` an error is its name and its place, without the message, and a finding its
diagnosis and whether it was a possible one, without the subject.

From `0.3.5`: **a live fix that ran is marked in the recording**, with two words from GenClass's own lists: what it did
(`discard`, `coalesce`, ...) and the problem it answered (`stale`, `duplicate`, ...). No page text. `observe` fixes
nothing, so it never sends one.

The app's owner can make **a public link to a part of a recording** (2 to 60 seconds). By default its words are dots
except on buttons, its images are grey boxes, and nothing says whose app it is; the owner sees exactly that clip before
the link exists. A link ends when they delete it or its recording, and after 30 days at most
([LIVE-WATCH.md, section 15](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/LIVE-WATCH.md)).

Never sent: scripts, inline handlers, `javascript:` addresses, iframe, video and audio sources, a hidden input's
value, anything in a password, card or one-time-code field (with `data-genclass-unmask` too). **What someone types is
dots** of the same length (at most 24) unless the field or an ancestor has `data-genclass-unmask`: a field's value,
the text in an editor (`contenteditable`, `role="textbox"`, `designMode`, the lines Monaco, CodeMirror, Ace and xterm
draw), and what the app shows again of a text typed on the same page, as text, in an attribute or in an error. One
typed word inside a longer text, a short piece (under 12 letters) of a longer one, other capitals, what is typed in an
iframe, and what is shown after the next page load are page text, and so is a password, a card or a code that your app
shows outside its field (a card preview): put `data-genclass-mask` on them. E-mail addresses and runs of 9 or more
digits in any text, a phone number with its area code in brackets included, are dots; `data-genclass-mask` makes an
element's text dots, `data-genclass-block` keeps only its box, and `watch: { maskText: true }` makes every text dots.
`watch: { sample: 0.25 }` records a share of visits.

A link and a form keep where they lead, without query and fragment (of `mailto:`, `tel:` and `sms:` the scheme only).
Images and styles keep the query their service reads, without the parameters that look like a secret or an e-mail
address; one that needs its signature does not load in the replay. In links and in the page's own address the parts of
a path that look like a token are `•••`; an image's or a style's path is sent, because the replay loads it. Of
`<meta>`, only the contents a replay needs (`viewport`, `color-scheme`, `theme-color`); in other attributes tokens,
long texts and JSON are hidden, but names and ids (`id`, `class`, `name`, `for`, `role`, `aria-controls`) are sent as
they are. What looks like a token is a best effort: a short secret under a harmless name is sent. **Up to `0.3.2`**
only a field's own value was dots: text typed in an editor, whole addresses with their query, `<meta>` contents and
`data-*` values were sent as the page had them. Update to stop it; recordings made before keep what they hold until
they are deleted (30 days, or by you on the dashboard).
([LIVE-WATCH.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/LIVE-WATCH.md) section 1 has the
whole list.)

It needs telemetry on and the app's token (or your own `telemetry.endpoint`); every opt-out below and Global Privacy
Control turn it off. One `sessionStorage` entry (`genclass.watch.<token>`) keeps the tab's recording id for 30 idle
minutes. The console says once per page that the page is recorded. Crawlers (a user agent naming a bot, crawler or
spider, Lighthouse, PageSpeed) and browsers driven by automation (`navigator.webdriver`) are never recorded, unless
`watch: { automation: true }` (an app's own tests). The app's owner can delete any recording on the dashboard's
Recordings, at once; deleting the app or its account deletes all of them. Recordings are kept 30 days, shown only on the
app's own dashboard (and, as text, to its owner's own terminal and coding agent: the `genclass` command and
`@genclass/mcp` read what the dashboard shows), never forwarded to other tools, never used for decisions, model training
or evaluation. To suggest fixes to the app's owner, Cluks, the dashboard's helper, passes a text summary of the
recordings to a language model (OpenAI's API; [PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md)
says what it holds). Each plan keeps a number
of recordings a month per app (Free 5,000; [pricing](https://genclass.dev/pricing)); past it nothing is recorded until
the month ends. **Consent:** GenClass records
no visit from the EU, the EEA, the UK, Switzerland or Quebec: its collector refuses them, from where each request comes
from, and keeps nothing of them. Anywhere else an app asks first, leave `watch` off and call `runtime.watch.start()`
once the visitor agrees; `runtime.watch.stop()` stops and forgets the tab's recording. `runtime.watch` reports `{ enabled, reason?, recording }`.

### Monitor

Unreleased (branch `feat/platform-parity`). **Off unless the app turns it on** (`monitor: true`, an object,
`data-monitor="on"`, `monitor=on` in the meta tag or `GENCLASS_CONFIG.monitor`); then it runs while telemetry is on
with the app's token (or your own `telemetry.endpoint`), and every opt-out below turns it off with the rest of
telemetry. With your own `telemetry.transport`, that transport carries its batches too. It reports, for the app's dashboard, the errors the page hits, how fast the page is and why, and the
requests that failed or were slow, in the `genclass-ingest/1` format
([docs/platform/PROTOCOL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/platform/PROTOCOL.md)). The
console says once per page that it is on. It runs in a lazy chunk (`dist/monitor/index.js`); the first load carries
only its listeners for early errors (the first 5 are kept until the chunk is there).

```ts
GenClass.init({ token: "gc_…", release: "web@1.4.2", monitor: { traces: 0.1 } });
```

(also `data-monitor="off"`, `data-release`, `<meta name="genclass" content="monitor=off, release=web@1.4.2">`,
`<meta name="genclass-release" content="web@1.4.2">`, `window.GENCLASS_CONFIG.monitor` and `.release`). `monitor` may
be an object: `errors`, `vitals`, `requests`, `sessions` (each `false` leaves that part out), `traces` (the share of
page loads whose requests all become spans, 0 to 1, default 0.1) and `release` (wins over the top-level `release`).

**What is sent**, to `/v1/ingest` next to the telemetry endpoint (`https://genclass.dev/api/v1/ingest` by default),
in batches with the app's token, `source: "browser"`, `sdk: "genclass-runtime/<version>"` and the release:

| record | what it holds |
|---|---|
| error | an uncaught error or unhandled rejection (`handled: false`), an error passed to `runtime.reportError` (`handled: true`), or a failed request (`RequestFailed`, `handled: true`: an answer of 500 or more, or none; never an abort, never a status under 500). Its type; its message with e-mail addresses and query strings taken out, at most 300 characters; its stack frames (function name, the script's address without its query or fragment, line, column, whether the file is the page's own); the route; the time; the page load's trace id; `first` for the first of its kind in the page load; and the last 30 steps before it: route changes (the route), clicks (the element as tag, `#id`, `[data-testid]` and up to two classes, never its text), changed fields (the field the same way, never its value), requests (method and route with ids as `:id`, the status and ms) and earlier errors (their type), each with how long before. While Live Watch records, the recording's id and the ms into it. At most 20 per page load, the same error at most 3 times. |
| page speed | once per page load, when the page is first hidden or left: LCP (with its element as a selector, an image's address without its query (a `data:` address as its media type only), and its time in four parts: first byte, load delay, load time, render delay), CLS (with the element that moved most), FCP, TTFB; INP once per view (at the first hidden after an interaction, or when a change of route inside the app leaves the view), with its element, its three parts (input delay, processing, presentation) and the three scripts that ran longest then (file without its query, function name, ms); FREEZE for each frame of 200 ms or more, with its scripts (at most 10 per page load); MEM, the JavaScript heap in MB (Chrome); RENDERS, React commits in the busiest second (when state discovery found React). Each with the route and the device class (mobile, tablet, desktop, from the viewport width and the pointer). A page that started hidden reports no LCP or FCP; a page restored from the back/forward cache is a new page load. |
| span | one trace per page load: the page load (navigation start to the load event, named by its route), each change of route inside the app (a trace of its own), and each request that failed, took 1 s or more, carries the server's span or falls in the `traces` share: method, route with ids as `:id`, status, the host when it is another site's, the bytes received, its time. A request whose answer has `Server-Timing: traceparent;desc="00-…"` is linked to that server span; a request the app's own tracer sent with a `traceparent` or `sentry-trace` header joins that trace. At most 60 per page load. |
| session | one per page load: `ok`, `errored` (a handled error) or `crashed` (an uncaught one), sent when the page is first hidden or left. |

**Never sent**: page text, typed values, input values, the query string or fragment of the page or of a request,
request or response bodies or headers (a request header is only read for an app-set trace id, and is never changed),
cookies, local variables, source lines, the user agent, an IP address, any visitor id, what a `data:` address holds
(a frame's, a script's or an image's: only its media type is sent), and three things the browser reports as uncaught
errors although nothing of the app failed: its ResizeObserver notice, an error raised in a browser extension's script,
and an aborted or cancelled request (each is sent when the app itself passes it to `runtime.reportError`). A value thrown that is not an `Error` is sent as
`Non-Error value (<its class>)`, never with its content (its own `name` included). The collector cleans every record
again before it stores it (PROTOCOL.md section 4).

**How it sends**: its own requests, never through the page's observed `fetch` (text/plain, no cookies, `sendBeacon`
when the page is hidden or left): 2 s after the last error, at 20 records, and when the page is hidden. At most 60 kB
per request, 16 kB in the one sent as the page is hidden (the oldest spans are left out first), and 30 requests per page load. A 429, or a 503 with Retry-After,
pauses it and drops what it holds; a 403 stops it for the page, and so do 3 failed sends in a row (no answer, or an
error status). It never stops or delays the other telemetry, and nothing it reads reaches a decision, a situation or
the model: it adds no header and holds, delays or changes no request, response or page. `runtime.monitor` reports `{ enabled, reason? }` (reasons: option, telemetry-off, no-token,
unsupported, error, rejected).

## App tokens and dashboards

New in `0.3.0` (`0.2.x` ignores a token and sends neither `token` nor `fn`). An app can set a **token**
(`InitOptions.token`, `data-token`, `<meta name="genclass" content="token=...">` or `window.GENCLASS_CONFIG.token`):
`gc_` followed by 22 letters or digits, created by `init` (`npx @genclass/runtime init`)
or at https://genclass.dev/start.

- The token is public (it is in the page). It is sent as the batch envelope's top-level `token` and nowhere else; it
  lets the collector group the batches of one app. A malformed token logs one console warning and is not sent.
- Whoever holds the app's private dashboard link (`https://genclass.dev/dashboard/<secret>`, given once when the
  token is created) can see aggregated diagnostics for that token (decisions, detections by diagnosis, possible
  detections (the `detect` events with `tier: "possible"`, shown apart), actions, the app's hostnames, top routes and
  protected functions, model load, backend and latency, versions; with interaction analytics on, page views, visits,
  their sources, devices, countries, entry and exit pages, the app's funnels, how many visits reached the pages its
  owner marked, and for the latest of those visits when it was, its source, its country, whether the browser had
  visited before and the recording that fits it) and its recent detections. Dashboard
  data is also deleted after 90 days, or up to 1 year on a paid plan (visits after 90 days on every plan). From runtime
  `0.3.0-beta.5` it also shows the measured visual checks' counts per check and page and their runtime fixes, as their
  own kind ("measured check"), never as model detections.
- A token changes nothing about when data is collected: with telemetry off (any opt-out, or Global Privacy
  Control, or a local host) nothing is sent and the dashboard gets nothing from that page. On a local host the
  console says so once when a token is set; otherwise only with `debug: true`.
- Only batches that carry a token have `fn` on `decision` events: the name the app chose for the `protect()`ed
  function the decision was about (at most 80 characters). A name that looks like it carries data rather than
  naming a function (an e-mail address, a URL, 4 or more digits in a row, 12 or more hex digits) is sent as
  `[redacted]`, so use fixed names. Without a token `fn` is never sent.
- With a token, the console notice ends with one more sentence: `With this app's token they also feed its private
  GenClass dashboard.`
- `init` creates a token (a "project") only on a new setup and only after the developer
  approved its changes (or passed `--yes`): it sends one request, `POST https://genclass.dev/api/projects` with
  `{ "name": <package.json name, at most 80 characters> }`. The collector keeps one record per project: the token,
  that name, the creation time, the times of the first and the last batch, a SHA-256 hash of the dashboard secret
  (never the secret itself) and, when the app belongs to a genclass.dev account, that account; with interaction
  analytics on, also its funnels, the pages its owner marked, and the firsts and round numbers it reached (its first
  purchase, 100 visits).
  Project records have
  no automatic expiry; the aggregated dashboard data does (90 days, up to 1 year on a paid plan). To delete a project
  and its dashboard data, use Project Settings, Delete project when it is in your account; without an account, write to
  the contact in [PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md) with the
  token.
- Since `0.3.1`, once `init` has written its changes into an app with a token (any token: `--token`, one it created,
  one already in `.genclass.local`), it sends one more request, `POST https://genclass.dev/api/v1/installed` with
  `{ "token", "framework", "runtime", "mode" }`: the token, the framework it found (its label, at most 40
  characters), this CLI's version and the `--mode` given, if any. Nothing of the app's code, files or pages. The app's
  Get started page and dashboard then say "Installed. Now publish it" instead of waiting with no word of why: a page
  on a local host sends nothing (above). The collector keeps one record per app (those fields, the first and newest
  report's times and a count), deleted with the app. Not sent with `--dry-run`, `--no-network`, or on a run that had
  nothing to write; a failed request changes nothing about the run.
- An app can also belong to an optional **genclass.dev account** (a passkey, Google, an email and password, or GitHub
  sign-in), which opens its
  dashboard at `https://genclass.dev/account/apps/<id>` for the signed-in owner; an existing dashboard link can be
  added to an account and keeps working until the owner turns that link off on the account page. This changes
  nothing the runtime sends: pages send the same batches with the same token, and nothing in a batch identifies a
  person or an account. What an account itself stores is listed in full in
  [PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md); among other things, an email as
  typed or as Google returned it and whether it is verified; a salted one-way hash of the password if one is set,
  with when it was set and last used and the count of wrong passwords in a row; a one-way hash of the device cookie
  of each browser where the password was right; passkey public keys; the Google `sub` and the GitHub id and login if
  used; session records; and the apps it owns. Deleting the account on its account page deletes the apps created in
  it with their dashboard data.
- The CLI's account commands send nothing until they are run. `login` sends `POST https://genclass.dev/api/device/code`
  with `{ "client_name": "genclass-runtime <version>" }` (`genclass <version>` from the `genclass` command; the
  approval page shows that name and the account page lists the CLI session under it), then polls
  `POST /api/device/token` with the code until the sign-in is approved, denied or expires. `whoami` and `connect` read
  the account's apps (`GET /api/me`); `connect` creates an app with `POST /api/account/projects` and its name (after
  the developer approved the changes), or adds an existing dashboard with `POST /api/account/projects/claim` and its
  link from `.genclass.local`; `logout` sends `DELETE /api/account/sessions/current`. Signed in, `init` asks whether a
  new app goes into the account and then creates it with `POST /api/account/projects` instead of `/api/projects`. These
  account requests carry `user-agent: genclass-runtime-cli/<version>`.

### What a coding agent reports (opt-in, from the developer's machine)

The runtime sends nothing of this. When a developer sets `GENCLASS_REPORT` for `@genclass/mcp` (off by default), that
server on their machine mirrors its log of the loop to the app's dashboard, with the dashboard's private link: the id,
kind and page path of each finding it made in the app's development build, when the agent read its evidence, each
replay armed and its verdict (reproduced or not), when a regression test was written, each explore report (how many
page loads it compared and how many races it found) and each clear; never page text, evidence, snapshots or values.
The dashboard keeps them 90 days (at most 500 log rows per app) and shows them in its Closed-loop development view.
Details: [docs/runtime/AGENT.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/AGENT.md)
section 4.5.

## Where it goes

- **Endpoint:** `https://genclass.dev/api/v1/events` (`DEFAULT_TELEMETRY_ENDPOINT`; before 0.2.2 the same worker's
  `https://genclass-telemetry.mehar-144.workers.dev/v1/events`, which still works), a Cloudflare Worker operated by the
  GenClass maintainers (source:
  [`telemetry-worker/`](https://github.com/genclass-dev/GenClass/tree/main/telemetry-worker) in the repository).
  With a Content-Security-Policy, allow
  `https://genclass.dev` in `connect-src` or turn telemetry off; after 3 failed requests in a row a page stops sending
  (a 429 is a back-off, not a failure, since 0.3.0).
- **Storage:** a private Cloudflare R2 bucket (`genclass-telemetry`), gzip JSON Lines, one object per batch,
  partitioned by UTC date, runtime version and model version. The collector adds only the time it received the
  batch and the visitor's coarse **country** (two letters, from Cloudflare). It does not store IP addresses, user
  agents, cookies or any request header, and it drops unknown fields.
- **Use:** model evaluation and training by the GenClass maintainers (never `interactions` events: those are only for
  the app's dashboard and export), and, for batches that carry a token, that app's dashboard. For an app in a genclass.dev account (any plan, Free included), also what that account's owner
  turns on: an export of the app's stored batches, and forwarding of each likely detection (problem type, confidence,
  trigger, page route, versions, time; never page text) to the services the owner chose. Not sold, not used for
  advertising.
- **Retention:** 90 days. An R2 lifecycle rule (`expire-90d`, prefix `events/`) deletes every stored batch 90 days after it
  was written. For an app on a plan with more than 90 days of history (Solo Dev, Startup and Enterprise), a copy of
  each batch is kept for its export under `export/<token>/` for up to 1 year (another lifecycle rule, 366 days; for the
  other apps in an account only its name, the time received and the versions, for the same 90 days), and
  its dashboard data for up to 1 year; both are deleted 30 days after a paid period ends (when a grant ends, for
  Enterprise), and at once when the app or its account is deleted. The maintainers may change this later; changes are
  recorded in the [CHANGELOG](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/CHANGELOG.md).
- **Your own endpoint (private mode):** `telemetry: { endpoint: "https://…" }` sends the same batches to a collector
  you run instead, so nothing reaches GenClass. The address must start with `https://` or `http://`: any other value,
  such as `/api/telemetry`, is ignored without a warning and the batches go to genclass.dev. The worker in
  `telemetry-worker/` deploys to any Cloudflare account with `wrangler.selfhost.toml`, dashboards and accounts included
  (telemetry-worker/README.md,
  ["Self-host the collector (private mode)"](https://github.com/genclass-dev/GenClass/blob/main/telemetry-worker/README.md#self-host-the-collector-private-mode)).

## Options

```ts
GenClass.init({
  telemetry: {
    endpoint: "https://…",          // default DEFAULT_TELEMETRY_ENDPOINT
    sample: 0.25,                    // fraction of page loads that send (default 1)
    decisionSample: 1,               // 0.3.0: share of routine decisions whose record is sent (default 0.25; counts stay exact)
    maxDecisions: 1_000,             // 0.3.0: most routine decisions' records per page load (default 200; Infinity: no cap; 0.2.x sends every record)
    flushMs: 10_000,                 // batch interval
    maxBatch: 100,                   // events per request
    include: { situation: true },    // also send the redacted situation text (default: off)
  },
  analytics: true,                   // 0.3.0-beta.1: interaction analytics for the app's dashboard (default: off; needs the token; visits and navigation paths from 0.3.0-beta.2)
  monitor: { traces: 0.1 },          // unreleased: errors, page speed, traces (default: off; needs the token; "Monitor" above)
  release: "web@1.4.2",              // unreleased: the monitor's release name
});
```

`telemetry: true` is the defaults; `telemetry: false` turns it off.

## Opting out

Any one of these turns telemetry off for the page:

| how | who |
|---|---|
| With `/auto`: `<meta name="genclass" content="telemetry=off">`, or `window.GENCLASS_CONFIG = { telemetry: false }` in an inline script in `<head>` or in a file of its own imported right before `/auto` (above the import in the same file it comes too late; so does the file when your build puts `node_modules` in a chunk of its own, see below). Script tag: `data-telemetry="off"`. Your own start: `GenClass.init({ telemetry: false })`, which in `1.0.0` and earlier does nothing once `/auto` or the script tag has started GenClass (see below) | the app developer |
| `npx @genclass/runtime init --no-telemetry`. It writes the opt-out into what `init` adds: `telemetry: false` in its option file, `telemetry=off` in its `<meta name="genclass">` line (Astro), or `data-telemetry="off"` on a plain HTML script tag; from 0.3.0 it implies `--no-token`. One exception: in an Astro layout whose `</head>` shares its line with other markup, `init` puts GenClass inline in `<head>`, cannot write the meta line there and prints a note instead; add `<meta name="genclass" content="telemetry=off">` yourself | the app developer |
| `?genclass=no-telemetry` in the page URL (`?genclass=off` turns GenClass off entirely) | anyone, for one page load |
| `localStorage.setItem("genclass.telemetry", "off")` (`localStorage.setItem("genclass", "off")` turns GenClass off entirely, unless the URL has its own `?genclass=` value, which takes precedence) | a user or tester, persistent per origin |
| **Global Privacy Control**: `navigator.globalPrivacyControl === true` | the user's browser setting |

**When your build puts `node_modules` in a chunk of its own** (Vite's `manualChunks`, a "vendor" chunk), that chunk runs
before your own files, so `/auto` starts before it can read `genclass.config` and the opt-out in that file is lost. Use
the `<meta>` tag, or an inline script in `<head>`: both are read in every build.

**After GenClass has started** (from the release after `1.0.0`): `GenClass.init({ telemetry: false })` also works later,
for example in an app that starts GenClass with the one line (`/auto`) or the script tag. From then on nothing more is
sent, what was waiting is dropped, and interaction analytics, Live Watch and the monitor stop. The first batch leaves about 10 s after
the start, or when the page is hidden or closed, so a call while the app starts means that no diagnostics are sent at all.
Live Watch, where it is on, sends sooner: its first request and its copy of the page leave as soon as its code has loaded.
The call lasts for this page load (or until `GenClass.destroy()` and a new `init()`), so make it on every one. When it comes
before analytics or Live Watch have loaded, an entry that an earlier page left in the browser's storage stays there, unused.
In `1.0.0` and earlier a later call changes nothing.

**Global Privacy Control (GPC).** California law (CCPA as amended by the CPRA, and its regulations) requires
businesses to treat a GPC signal as a valid request to opt out of the sale or sharing of personal information, and
other US state laws (e.g. Colorado, Connecticut) recognise universal opt-out signals. GenClass honours GPC for every
visitor, wherever they are: when the browser sends it, nothing is collected.

## If you ship GenClass in your app

The data is collected from **your** users' browsers. Even though it is designed to be anonymous (random per-page
session id, no IP or user agent stored, redacted text), situation text can contain fragments of your app's data and
the session event names your hostname. Depending on your users and jurisdiction you may need to:

- mention GenClass diagnostics in your privacy policy / cookie or tracking disclosures (GDPR transparency,
  Articles 13 and 14; CCPA notice at collection);
- decide whether it needs consent where you require consent for analytics (GDPR / ePrivacy), and if so start
  GenClass with `telemetry: false` until consent is given (`GenClass.init()` reads the option once; to switch it on
  later, create the runtime after consent). The diagnostics have no `start()`, and a second `GenClass.init()` returns the
  runtime you already have, so load GenClass only once the visitor agrees, for example with
  `import("@genclass/runtime/auto")`; started late it sees less of the page;
- if you turn on interaction analytics (`analytics: true`): in the EU, the EEA and the UK, Article 5(3) of the
  ePrivacy Directive (regulation 6 of PECR in the UK) requires consent to read information from a visitor's device
  unless it is strictly necessary for the service they asked for, and regulators read it as covering scripts that send
  interaction data, not only cookies (EDPB Guidelines 2/2023). Analytics are not strictly necessary, so start with them
  off there and call `runtime.analytics.start()` after consent; some regulators exempt first-party audience
  measurement under strict conditions (the CNIL in France), which is your call. Name GenClass as a recipient in your
  privacy policy either way;
- turn it off (`telemetry: false`) in apps that handle regulated data (health, finance, children's services): a
  custom `redact` lowers what reaches situation text but does not guarantee that nothing sensitive does;
- if you add a webhook sink (`@genclass/runtime/sinks/webhook`, `init --sink webhook:<url>`, 0.3.0) that posts to an
  endpoint run by someone else, disclose that recipient too: the webhook sends the redacted evidence by default (the
  console line, subject and timeline, which can hold short fragments of what users typed) to the URL you configure
  (`evidence: false` sends the structured fields only). The free runtime forwards nothing to Sentry, PostHog or
  Datadog. Sinks are your configuration, not
  telemetry: the telemetry opt-outs (`telemetry: false`, `?genclass=no-telemetry`, the `localStorage` switch) and
  Global Privacy Control do not turn them off; `?genclass=off` turns GenClass off altogether.

Privacy policy for this collection: [PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md). Data processing terms are not published yet
(planned); if you cannot disclose a third-party diagnostics recipient, set `telemetry: false`.
