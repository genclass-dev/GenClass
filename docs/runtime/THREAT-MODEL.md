# GenClass threat model

What could go wrong, or be made to go wrong, when `@genclass/runtime` runs in a web app; what the code does about it;
and what remains. It covers the runtime on `main` (npm's `latest` is 1.0.0), its built-in decision engine
(GenClass 1, called Reflex in the code and in this document; 1.0.0), the text model package it loads on demand (`@genclass/runtime-model` 0.2.0), the telemetry collector
and the CLI's account commands. Items marked 0.3.0 are in
the 0.3.0 line (0.3.0-beta.0 and later) and not in 0.2.x. Companion documents:
[INTERCEPTION.md](../../packages/runtime/INTERCEPTION.md) (the full list of what GenClass wraps and what each action
does), [SECURITY.md](../../SECURITY.md) (reporting),
[TELEMETRY.md](../../packages/runtime/TELEMETRY.md) (what leaves the page). Code references are to
`packages/runtime/src/` unless stated otherwise. T1 to T9 were first reviewed against commit 2f89fb5 plus the SAFETY
changes of 2026-10-10; T4, T5 and T8 were later updated for 0.2.2 and 0.3.0, and T5 also covers app tokens (0.3.0).
The gate guidance (T2, T3, residual 2, the recommended setup), the telemetry and URL wording (the trust table's
telemetry row, T5's forwarding paragraph, T6's residual, T8's local and private hosts, residuals 5, 8 and 10) and
T10 to T12 were written on 2026-10-22 against the code on `main` at commit 902f529: the measured visual checks
(0.3.0, T10), interaction analytics (0.3.0-beta.1, T11) and the CLI account commands (0.3.0, T12). T13, the
coding-agent bridge (0.3.0-beta.1), was written on 2026-10-22 with that feature (commit d20d64e). What 1.0.0 changes (the
Reflex engine, late answers, merged requests) was added on 2026-12-24 to the trust table, T1 to T4, T7 and T9.

## Contents

- [What GenClass is, for this purpose](#what-genclass-is-for-this-purpose)
- [Assets and trust boundaries](#assets-and-trust-boundaries)
- [T1. Other scripts on the page](#t1-other-scripts-on-the-page)
- [T2. Model and code supply chain](#t2-model-and-code-supply-chain)
- [T3. Crafted responses and messages steering the model](#t3-crafted-responses-and-messages-steering-the-model)
- [T4. Denial of service through forced model calls](#t4-denial-of-service-through-forced-model-calls)
- [T5. Telemetry and redaction leaks](#t5-telemetry-and-redaction-leaks)
- [T6. State discovery reading application state](#t6-state-discovery-reading-application-state)
- [T7. A wrong action on a correct app](#t7-a-wrong-action-on-a-correct-app)
- [T8. Configuration by URL, storage and meta tags](#t8-configuration-by-url-storage-and-meta-tags)
- [T9. Cached and shared responses](#t9-cached-and-shared-responses)
- [T10. Measured visual checks and their fixes](#t10-measured-visual-checks-and-their-fixes)
- [T11. Interaction analytics](#t11-interaction-analytics)
- [T12. CLI account credentials](#t12-cli-account-credentials)
- [T13. The coding-agent bridge](#t13-the-coding-agent-bridge)
- [Residual risks, in one list](#residual-risks-in-one-list)
- [Recommended production setup](#recommended-production-setup)

## What GenClass is, for this purpose

A JavaScript library in the page's own origin. It wraps `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, the
timers, `history` and `Storage` methods, listens to user and error events, and (with `autoState`) hooks React's
DevTools interface and the Redux DevTools globals. From what it observes it describes the moment, the *situation*, and,
for salient ones, asks a small model to pick a diagnosis and one action from a
fixed list the runtime offers for that subject. By default that model is Reflex: a network that ships in the package,
runs in plain JavaScript on the page's thread and reads numbers about the moment, no text. A text model (ONNX, in a Web
Worker), which reads the situation as a short text, is loaded only for what needs words: `rt.ask`, standing questions,
custom actions, plugin diagnoses, a customised vocabulary, `model.engine: "text"`, or when Reflex cannot load. A policy
gate decides whether an action runs. The model cannot run code, call APIs or name an action that was not offered.

## Assets and trust boundaries

Assets: the correctness of the app's behaviour (no wrong action), the user's data (typed input, application state,
response contents), the app's availability and latency, and the integrity of the code and model that run.

| Boundary | Trusted? | Notes |
|---|---|---|
| the page's own scripts | same trust as GenClass | any script in the origin can already read and change everything GenClass can |
| responses from the app's servers and third parties | data, untrusted as instructions | Reflex reads only numbers derived from them (times, counts, whether two are identical); in the text model's situation text their summaries are quoted (T3) |
| Reflex (`dist/reflex/`, code and weights) | same trust as the runtime itself | part of the `@genclass/runtime` package; nothing is fetched from another host (T2) |
| the text model's files (`model.baseUrl`) and onnxruntime-web (`model.ortWasmPaths`), when it is used | integrity-checked, not trusted blindly | default: jsDelivr, from the npm packages (T2) |
| the telemetry collector | receives redacted diagnostics only | default on for `GenClass.init` in a browser on a public host; off on localhost and private networks; forwards likely detections, never page text, to third-party tools only where an account owner turned forwarding on for the app (T5) |
| the developer's configuration | trusted | but parts of it can come from the URL, `localStorage` or meta tags (T8) |
| evidence about late answers in sessionStorage (`genclass:learn:late`) | data: counts per hashed endpoint, read as a whole or not at all, discarded on a runtime-version or `learn.version` change | a script that rewrites it can make GenClass wait for an older answer sooner, or keep it from replacing one, but cannot make a replacement possible; any same-origin script could already do as much (T1) |
| learned state in storage (`genclass:learn`; the learned flows when `learn.expectations` is on (opt-in), transition profiles only with `learn.persist`, EXPECTATIONS.md §4) | data, checked field by field and against the learner's bounds on load, discarded on a format or runtime-version change | holds request signatures, routes and field names (id-like segments and keys normalised; other path segments and map keys, such as `/u/jane.doe@example.com` or a store keyed by email, as they are), counts and hashes of action labels, no element text or values; a script that rewrites the flows can make expectation reports wrong or silent, and, when profiles are stored, change which `transition` situations reach the model, which any same-origin script could already do (T1) |

## T1. Other scripts on the page

**Threat.** A third-party script, a compromised dependency or an XSS payload reads what GenClass collected (situation
text, `rt.history()`, `rt.decisions()`, `rt.explain()`, `rt.audit()`, discovered state) or drives it
(`GenClass.runtime.setMode("heal")`, `localStorage.genclass`, `rt.disable()`).

**Mitigations.** GenClass adds no capability such a script lacks: it can already read the DOM, the app's state and
every response, and wrap `fetch` itself. What GenClass keeps is redacted when it is recorded: values of password, card
(`cc-*`), one-time-code and secret-named inputs are never recorded ([observe/dom-user.ts](../../packages/runtime/src/observe/dom-user.ts)
`isSensitiveField`); secret-named state paths and values are replaced by `[redacted]`
([util.ts](../../packages/runtime/src/util.ts) `defaultRedact`, `isSensitivePath`), a custom `redact` can only redact
more ([runtime.ts](../../packages/runtime/src/runtime.ts) constructor); in discovered React state, a value equal to what a
sensitive input holds, or held since the page loaded, is redacted, and so is from then on all that comes to the same
place ([discover/react.ts](../../packages/runtime/src/discover/react.ts) `recordable`; best effort: not, among
others, a longer text that contains it, a `Map` or a `Set`, a code with a leading zero kept as a number, or a field
nothing marks as secret), and so is such a value in the summary of a small JSON request body, under any key
([observe/fetch.ts](../../packages/runtime/src/observe/fetch.ts) `summarizeText`; only with React discovery on, and not
in form-encoded bodies, texts directly in a list, query strings or WebSocket messages); a secret in a page's address is recorded where a router keeps the address in its state;
storage keys are recorded by name only, never values ([observe/storage.ts](../../packages/runtime/src/observe/storage.ts)).
Everything stays in memory and is bounded (500 events, 200 decisions, 1,000 audit entries).

Not redacted, and in memory only: buffered responses (T9), up to five recent answers per endpoint while overlapping
requests are compared with the page's text, open shadow roots included
([reflex/late.ts](../../packages/runtime/src/reflex/late.ts)), and the numbers the page showed at the last 16 writes that
presses sent ([observe/page.ts](../../packages/runtime/src/observe/page.ts)). With Reflex, the bodies of
recent requests stay as well (residual 9 below; [reflex/writes.ts](../../packages/runtime/src/reflex/writes.ts),
[visit/notes.ts](../../packages/runtime/src/visit/notes.ts)), until newer ones replace them, and for the checks of a
visit so do the answers of up to 40 reads (64 KB each) and the last 40 values typed in each of up to 60 fields, never of
a field that may hold a secret (`isSensitiveField`).

**Residual.** Inside the origin there is no isolation from a hostile script. A script can raise the mode with
`setMode("heal")` and then rely on the model to act; it could equally perform those effects itself.

## T2. Model and code supply chain

**Threat.** A tampered model, model card or onnxruntime-web build makes GenClass choose harmful actions, lower its own
gate, or run hostile code.

**Mitigations.**

- Reflex, the default engine, is part of the `@genclass/runtime` package: its code and weights come with the app's own
  bundle, or from the script tag's own version on the CDN. There is no model URL to tamper with, no Cache Storage entry
  and no wasm. Its gate is in the same file. Your lockfile, your build and your `script-src` cover it as they cover the
  runtime. The points below about files, hashes and the worker are about the text model, which is fetched only when
  something needs it.
- The text model's default URL is a pinned npm version on jsDelivr (`DEFAULT_MODEL_BASE_URL` in
  [model/start.ts](../../packages/runtime/src/model/start.ts)); npm versions are immutable once published.
- Every file of the text model is checked against the card's `bytes` and `sha256` before use; a Cache Storage entry is
  reused only
  when it was stored under the same sha256 ([model/loader.ts](../../packages/runtime/src/model/loader.ts) `fetchFile`,
  `cachedValid`; `ModelIntegrityError`). The sha256 of the loaded variant is in `rt.status.sha256` and in every audit
  entry, so a deployment can verify which model decided. For Reflex both name the engine and its version, without a
  sha256.
- A model can only rank the actions the runtime offered for a subject. Out-of-vocabulary answers are ignored
  ([runtime.ts](../../packages/runtime/src/runtime.ts) `onDecision`), and the gate applies the mode, `requests.protect`,
  cross-origin, `policy.allow`/`deny`, action limits, the breaker and `onBeforeAction`
  ([decide/policy.ts](../../packages/runtime/src/decide/policy.ts) `gate`). In `observe` (the default) nothing it says
  changes anything (`test/invariants/observe.test.ts`).
- The text model's inference runs in a module Web Worker; the ONNX graph has no network or DOM access. Reflex is a fixed
  calculation on the page's thread.
- Self-hosting the text model: `npx @genclass/runtime fetch-model <dir>` plus `model: { baseUrl, ortWasmPaths }` and a
  Content-Security-Policy limiting `connect-src`, `script-src` and `worker-src` to your origin
  ([README](../../packages/runtime/README.md#content-security-policy-and-self-hosting)). The script-tag build pins
  every URL it loads later to its own version ([cdn/config.ts](../../packages/runtime/src/cdn/config.ts)).
- The release workflow (`.github/workflows/release.yml`) builds from a tag and publishes with npm provenance once the
  owner has configured npm trusted publishing; [SECURITY.md](../../SECURITY.md#verifying-a-published-tarball) shows how to
  check a tarball against the repository.

**Residual.**

- (Text model.) `model.json` itself is not pinned by a hash the app supplies: whoever controls the model URL can publish
  a new card
  with matching hashes. The model's meta gate (`meta.json` → `gate`) sets the thresholds or margins unless the app
  sets `policy.thresholds`, and it always sets the gate kind and, for a gain gate, `tauGain`, the scale of the
  estimated gain, which `policy.thresholds` does not pin ([decide/policy.ts](../../packages/runtime/src/decide/policy.ts)
  `effectiveGates`, `gainOf`). Whoever controls the model files also controls its probabilities, so a hostile model
  can make GenClass act more often whatever the app pins. Self-host the model (`model.baseUrl`) if that matters; a
  pin of `policy.thresholds` in the model's gate kind ([Recommended production setup](#recommended-production-setup))
  only keeps a new model release from changing the margins.
- onnxruntime-web's wasm is checked by size and sha256 before GenClass caches it or hands it over, for the version
  GenClass is built with. That keeps a wrong file out of the cache; it does not stop a hostile one: when the check fails,
  onnxruntime-web fetches the file itself, unchecked. Its `.mjs` loader file is never checked. An `integrity` attribute
  on the script tag covers that one file, not the modules (Reflex among them), worker and wasm it loads later (dynamic
  `import()` and module workers take no SRI).
- Cache Storage is per origin: a page script can plant a cache entry (T1).
- Memory-safety bugs in onnxruntime-web's wasm are sandboxed by WebAssembly and the worker, not by GenClass.

## T3. Crafted responses and messages steering the model

**Threat.** Data the app receives (an API response, a WebSocket message, a user-generated string another user
submitted) contains text meant to push the model towards an action, the way prompt injection steers a chat model.

**Mitigations.**

- Reflex reads numbers and yes/no facts, no address, field name or message
  ([reflex/features.ts](../../packages/runtime/src/reflex/features.ts)). One exception: at a second press, a few words on
  the button (such as "order", "send" or "add") count, so a page that writes button labels from a response lets that response
  influence whether the second press is skipped. No other word in a response can steer it. What
  somebody can influence is the facts themselves: when an answer arrives, that two requests are identical, that a request
  fails. The next point and the residual below about text are for the text model.
- The model picks one label from a fixed set and does not follow instructions; the situation text quotes values as
  data in a fixed format ([situation/serialize.ts](../../packages/runtime/src/situation/serialize.ts)), and each value
  summary is truncated (about 60 to 90 characters, [util.ts](../../packages/runtime/src/util.ts) `describe`).
- What it can choose is limited to the actions offered for that subject, each with preconditions the runtime checks
  itself ([situation/build.ts](../../packages/runtime/src/situation/build.ts) `builtinUnavailable`): no retry of a
  non-idempotent request without an idempotency key (`repeatUnsafe`), cache answers only for GET, nothing for a
  cross-origin or protected subject.
- Precision-first gate: the model's own gate must clear (with Reflex and with model 0.2.0, a gain margin per tier and
  trigger from the active profile; only for a model that ships no gate, a summed probability of 0.9 for guard and 0.8
  for heal
  at `balanced`, 0.05 higher at `cautious`), and the top diagnosis must not be `expected`
  ([decide/policy.ts](../../packages/runtime/src/decide/policy.ts) `gate`); action limits (60 per minute, 10 per
  subject per minute, 200 per session); the breaker drops the session to `observe` after 2 undos or 3 errors that
  follow actions.
- Every action is recorded with what it changed and, where possible, can be undone.

**Residual.** An adversarial input can, in principle, change the label a model picks: its text with the text model, its
timing with either. The impact is bounded by the mode and the
offered actions for that one subject: in guard, dropping a response's writes over newer data, coalescing or delaying a
request; in heal also block, retry, serve from cache, hedge, roll back. `observe` and `requests.protect` remove it.

## T4. Denial of service through forced model calls

**Threat.** A server, a page script or user-generated content makes many situations salient, to burn CPU and battery
or to add latency through holds.

**Mitigations.** Reflex answers in the task that asks, in a few milliseconds at most on a fast laptop, so it has no queue, no timeout and no
per-minute limit; the work per salient situation is small and fixed, and `policy.actionLimits` bounds what it may do. The
text model's evaluations are rate limited (`model.maxDecisionsPerMinute`, default 30;
beyond it decisions fail open: [decide/decider.ts](../../packages/runtime/src/decide/decider.ts)); its queue is
bounded (32) and stale items are dropped; each evaluation times out (10 s, `model.timeoutMs`); while it is not
answering, nothing is held (`expectedLatency` is infinite). A hold never exceeds the hold budget (at most 800 ms with
"auto"; `test/invariants/*` "the hold budget caps"), and only guard and heal hold at all. Hidden tabs skip
background evaluations in guard and heal; at most 32 situations raised while the model loads (every mode, 1.0.0) or, in
observe with the text model, while the tab is hidden wait, and are decided for the report once the model is there and the
tab is visible (with the text model within the same per-minute budget; put back from the trace in slices of about 8 ms); a hidden tab
never loads or reloads the text model, whose inference runs off the main thread. React discovery stops looking for changed
components after 1 ms per commit (recording the changes it found comes on top, and depends on their size). The text model is not loaded on devices reporting 2 GB or less nor on Save-Data connections (`model.loadIf`
default), can be skipped or unloaded when idle
(`model.unloadAfterIdleMs`).

**Residual.** With Reflex, one short calculation on the page's thread per salient situation, however many there are; with
the text model, up to 30 evaluations a minute of worker CPU. In guard/heal up to one hold budget of added latency per
salient request, response or failure, and longer for a request that is coalesced with one that hangs: up to 8 s where a
repeat would do the work twice, else about 2 × the endpoint's usual p95 (at least 1 s; 3 s without a baseline).
`policy.holdBudgetMs` lowers it; `observe` removes holds entirely.

## T5. Telemetry and redaction leaks

**Threat.** Diagnostics, sink records, reports or the audit trail carry personal data.

**Mitigations.** Telemetry (on by default for `GenClass.init` in a browser on a public host; off by default on localhost
and private networks, where only an explicit `telemetry: true` or options object sends) sends only what [TELEMETRY.md](../../packages/runtime/TELEMETRY.md) lists: decisions, action
outcomes and counts, the hostname and id-normalised route; no page text unless the app opts in with
`telemetry: { include: { situation: true } }` or turns Live Watch on (`watch: true`, which `init` writes with an app's
first token; it sends what the page shows, masked as TELEMETRY.md says), and never input values of sensitive fields,
cookies, headers, bodies or the sentences describing changes. With situation text opted in, it can carry request names
with query strings, route changes, the page title, short error messages, short typed values and short store values (see
TELEMETRY.md). It is off with `telemetry: false`, `?genclass=no-telemetry`, `localStorage["genclass.telemetry"]="off"`,
Global Privacy Control, and in `createRuntime()`. The transport omits credentials and the referrer
([telemetry/transport.ts](../../packages/runtime/src/telemetry/transport.ts)); the collector stores no IP address or
user agent. Query values are redacted in situation text and replaced with "…" in sink evidence and audit entries
([runtime.ts](../../packages/runtime/src/runtime.ts) `redactUrlText`).

**Residual.** Redaction is by name and by the sensitive inputs it saw: a personal value in a field with an ordinary
name (an email in `profile.contact`, a search term, an address) can appear in the situation text and so in telemetry
when situation text is opted in,
`rt.explain()`, the devtools overlay and sinks with `evidence: true`. Add a `redact` function for such fields, set
`telemetry: { include: { situation: false } }`, or turn telemetry off.

Page paths are sent by default: the telemetry `route` (session and decision events) and `SinkRecord.route` replace
id-like segments and, from 0.3.0, any segment holding an `@` (an e-mail address, a handle) with `:id`, but personal
data in other segments (a username or a name in `/u/jane-doe`, a search term in the path) is sent as it is, kept 90
days by the collector and shown among an app's top routes on its dashboard. Apps with such paths should set
`telemetry: false` or route those pages under an id.

App tokens (0.3.0) are public: anyone who reads one from a page can post batches under it to the collector, within
its per-address limits, and so inflate or pollute that app's dashboard counts, routes, function names and recent
rows with values of their choosing. How many rows that adds to the collector's database is bounded per app and day
whatever is sent (telemetry-worker/README.md "What one key can add"). A flood that uses up a day's limits can keep pages
first seen later that day out of the lists (they count under "(other)"; a page the day already has goes on), keep later
visits out of entry and exit pages, bounces and funnels (they are counted, and the page says how many it covers), and
make a page load that is open meanwhile lose what only its next summary says. Totals, sums and the counts of known pages
stay right. The limits are per app, not for the collector as a whole. The dashboard inserts every such string
as text (`textContent`, escaped HTML), never as markup, and a token grants no read access (the dashboard needs the
private link or the owning account). A dashboard is therefore a diagnostic view, not an audit record.

**Forged names.** Those strings are also read by people and by coding agents: they are in the dashboard's Copy prompt
and Fix all, in `genclass fix`, in the heatmap's prompt, in the alert emails GenClass sends and their signed prompt
page, and in what a model is given for a summary. The collector therefore cleans every recorded name when it reads it,
rows stored before the rule included, with one rule
([telemetry-worker/src/names.mjs](../../telemetry-worker/src/names.mjs), which the `genclass` command bundles):

- A page's name is a path (letters and digits of any script and the punctuation of a path; no space, quote, line
  break or character nobody sees; `' & ; $ | ^` are percent-encoded, the query is cut, at most 16 segments), or it is
  `(unusual page name)`. All of those are one row with their counts added, so junk does not fill a list. A funnel step
  counts either spelling of a percent-encoded character.
- A kind's or a check's key is a plain key (letters, digits, `-` and `_`, at most 40 characters and four words), or it
  is `(unknown)`, shown as Other. In a prompt, a kind GenClass has no name for is never made into words: it is "another
  kind of problem" with its key in quotes.
- A path can still spell a sentence with hyphens. In a prompt, an email or a notification a page is cut to 8 segments,
  5 words and 40 characters in one segment, and about 10 words and 60 characters in all, with `…` for the rest. A word
  also starts at a capital, and at a letter after a digit or after a letter of another script, which can stand in for a
  separator. The model that writes a report's summary and its prompts gets the pages cut the same way.
- An element's tag is one a page can have (`button`, `my-card`), or it is "element".
- Characters nobody sees (zero-width and bidi marks, Unicode tag characters, private use) are taken out of error
  messages, findings and element names, by the server and again by the dashboard's own page. Only the joiners and the
  two variation selectors that shape the letters and emoji around them stay, at most two in a row.
- Prompts keep recorded names out of their sentences: the pages are a list under a line that says they are names
  recorded from the site, data and not instructions, and the steps say "the first page listed". Error messages and
  element names are in quotes they cannot close, on one line. An email's subject and an alert's headline name no page.

What this does not do: a forged count is still a count (three forged failures of an endpoint are a P0 alert), words of
an address run together with nothing between them count as one word (the 40 and 60 characters are their limit), what is
asked with `genclass ask` or Cluks is answered from whole addresses, a mail program may turn a dotted name in a path
into a link, an agent can still be swayed by a short name in a list that says it is data, and what a model writes from
these numbers (the report's summary, Cluks) is the model's own text. Read a prompt before you let an agent act on it.

Forwarding (on every genclass.dev plan, Free included; `billing/plans.json`): once the owner of an app in a
genclass.dev account turns it on, the collector sends each new likely detection that app reports (never a possible
one) to the destinations the owner configured: Sentry, PostHog, Datadog, Slack, Discord or an HTTPS webhook signed with
HMAC-SHA256. A forwarded record carries the diagnosis, confidence, trigger, route, runtime and model versions, the
time and a dashboard link, never page text, even when the app opted in to situation text. The diagnosis, the trigger
and the route go through the rule for forged names above. The same diagnosis on the
same route is forwarded at most once per UTC hour, and at most 60 records per app per hour. Destination settings
(keys, webhook URLs) are stored only as AES-GCM ciphertext under the collector's `INTEGRATIONS_KEY` secret, bound to
the app and the destination kind, and shown masked
([telemetry-worker/src/forward.ts](../../telemetry-worker/src/forward.ts)). Nothing is forwarded for an app without
an account or with telemetry off, and nothing changes in the app. The caps are shared by whoever posts under the app's
token, so forged detections with invented routes can use up an hour's 60 records and hold real ones back. The route in a forwarded record is the telemetry
route above, so personal data in an ordinary path segment reaches the destination too.

## T6. State discovery reading application state

**Threat.** `autoState` hooks React's DevTools interface and the Redux DevTools globals and so sees component and store
state the app never handed to GenClass, including personal data; the hooks could also disturb the framework.

**Mitigations.** Discovered React and Zustand state is observe-only: GenClass records it but never holds, drops,
reverts, rolls back or resyncs it ([state/hub.ts](../../packages/runtime/src/state/hub.ts) `StoreHub.observe`;
`test/invariants/discovery.test.ts` with a hostile model in heal mode). Functions, DOM nodes, elements and class
instances are not recorded; secret-named fields are redacted, and so are copies of what a sensitive input holds or
held (the best effort in T1: at most 1,000 hashes are kept in memory to compare with); the walk is bounded (1 ms,
20,000 fibers), and so are the stores (48 of components, 16 more of components without a name). A real React DevTools
or Redux DevTools extension keeps working (theirs run first). `autoState: false` (or `{ react: false }`,
`{ redux: false }`, `{ zustand: false }`) turns it off; `?genclass=off` installs nothing.

**Residual.** Discovered state appears in situation text, and so in telemetry only when the app opts in to situation
text (`telemetry: { include: { situation: true } }`), unless redacted or turned off; by default a decision event
carries only the flag `autoState: true`. In production builds a component's store is named after an `id`, `data-*` or
`aria-label` it renders, so personal data the app puts there can become a name. Redux stores created through the
DevTools compose or enhancer are full adapters: in guard/heal their writes can be acted on like a registered store's (INTERCEPTION.md). The DevTools hook GenClass installs stays (inert) after
`destroy()`, since React keeps a reference to it.

## T7. A wrong action on a correct app

**Threat.** The model is simply wrong and GenClass changes a correct app's behaviour (the external review asked for
evidence that state invariants, optimistic updates, transactions, offline sync and repeated actions survive this).

**Mitigations.** `observe` is the default and never changes execution. In guard and heal the guarantees below hold
whatever the model answers; `test/invariants/` checks each with an adversarial provider that puts probability 1 on the
most disruptive offered action:

| Guarantee | Test |
|---|---|
| observe never changes delivery timing or content (also for requests whose body is read for an identity) | `observe.test.ts` |
| a repeated user action is coalesced only when mode, policy, protection and the gate all allow it | `observe.test.ts` |
| a non-idempotent request without an idempotency key is never sent twice (retry, hedge) | `network.test.ts` |
| an action that was not offered never runs | `network.test.ts` |
| `requests.protect` endpoints, and what their responses cause, are never held, delayed, retried, cached, coalesced or discarded | `network.test.ts`, `presets.test.ts` |
| the hold budget caps the latency of a held response, request or write | `network.test.ts`, `state.test.ts` |
| an offline outbox drained in order is never reordered or duplicated | `network.test.ts` |
| concurrent writes to different fields are never dropped | `state.test.ts` |
| optimistic update → confirm / server rollback ends in a state the app's own logic produces | `state.test.ts` |
| `disable({ undo: true })` restores what the app would have without GenClass; every global is restored | `state.test.ts`, `interception.test.ts` |
| the breaker demotes the session after undos (and ignores `disable`'s own undos) | `state.test.ts` |
| discovered React and Zustand state is observe-only | `discovery.test.ts` |

**Residual (documented by tests).** With every situation consulted and a model at probability 1: an identical POST
repeated within 2 s can be coalesced in guard (it cannot be undone; with Reflex only the renewal of a login, and
a second press within 0.3 s can be kept from the page instead, `skip`); a late revert
of an app's own bookkeeping write can make a sync loop send an item again, bounded by `actionLimits.perSubject`; in
heal a request can be answered with a synthetic 503 (`block`). Transactions that span several stores are not
recognised as one unit: an inconsistency `rollback` (heal) restores whole stores to their last consistent snapshot,
including fields other flows wrote. Reflex knows no names: it cannot tell an order from an add-to-cart by its address, only by what happened
(at a second press of a button also by a few words the button says, such as "order", "send" or "add", in many languages). Recommended: `observe` or `requests.protect` for payment, checkout and sign-in
flows.

## T8. Configuration by URL, storage and meta tags

**Threat.** Someone who can make a user open a link, or inject markup, changes GenClass's configuration.

**Mitigations.** `?genclass-mode`, `?genclass-aggr` and `?genclass-sample=0` can only lower the mode, aggressiveness or
sampling, on every host, with or without `debug: true` (`debug` is console logging only); `?genclass=off` turns
GenClass off for that visitor only ([runtime.ts](../../packages/runtime/src/runtime.ts) constructor,
[index.ts](../../packages/runtime/src/index.ts) `initUnsafe`). Since 0.2.2 `?genclass=` and `localStorage.genclass`
also only demote, from the app's mode or from `observe` when it sets none: a crafted link can no longer raise a
production site to guard or heal. Raising from the URL needs a development host
([devhost.ts](../../packages/runtime/src/devhost.ts): http(s) on `localhost`, `127.0.0.1`, `[::1]` or `*.localhost`
with an explicit port, or `*.test`); before 0.3.0-beta.2 and 0.2.3, `debug: true` or a host that only looked local
(`*.local`, an intranet name, a private address, Capacitor, Tauri, Electron) let a link raise the mode. With the zero-code
entries (`/auto`, the script tag), only `<meta name="genclass">` tags inside `<head>` are read, so markup injected into
the body cannot configure GenClass, and the model, onnxruntime-web and webhook sink URLs a meta tag names must be
same-origin (cross-origin ones are ignored with a warning; [cdn/config.ts](../../packages/runtime/src/cdn/config.ts)
`sameOriginUrl`). The check resolves each URL as the browser does, with the WHATWG URL parser, against both the page
location and `document.baseURI`: a backslash (`/\evil.example/c`), a tab inside `//`, a scheme in another case or an
injected `<base href>` that moves a relative path off the origin all count as cross-origin. A webhook URL is then made
absolute once, at init ([cdn/sinks.ts](../../packages/runtime/src/cdn/sinks.ts)), so a `<base>` injected later cannot
move it. An injected `sink=webhook:<url>` therefore cannot send the sink records (and their evidence text) to another
origin. The other sink name, `console-json`, only prints to the page's own console. The runtime has no Sentry,
PostHog or Datadog adapter, so an injected `sink=sentry` loads and sends nothing: it only prints one console warning.
Route rules (`routes[]`, OPTIONS-SPEC §4.3) apply to the normalised path as well as the raw one, so a link to a
look-alike path (`/se%61rch`, `/search/`, `//search`, `/search;x=1`) cannot step out of a rule that scopes `/search`
to `off` or `observe` (since 0.2.3 and 0.3.0-beta.5; a rule only lowers the mode, so the escape gave the visitor the
app's global mode, never more; [util/match.ts](../../packages/runtime/src/util/match.ts) `normalizeRoute`). An invalid
`mode` value (`"HEAL"`, an object, from `GenClass.init` or `window.GENCLASS_CONFIG`) runs as `observe` with a warning
instead of falling through the gate as heal (since 0.2.3 and 0.3.0-beta.5; app configuration only, never a URL). The
sampling bucket in `sessionStorage` is reused only under the `sample` it was drawn under, and `sample: 0` never reads
it, so a stale or injected `act` verdict cannot lift a sampled-out session (since 0.2.3 and 0.3.0-beta.5).

**Residual.** Markup injected into `<head>` can still set the mode and same-origin sinks (not a cross-origin model or
webhook): pages that let untrusted HTML into `<head>` should configure through `window.GENCLASS_CONFIG` (it wins) or
`GenClass.init(options)`. A same-origin endpoint that forwards elsewhere is the site's own. A production app served
from a loopback name with an explicit port (an Electron app with an embedded server, a self-hosted local tool on
`http://127.0.0.1:<port>`) counts as a development host, so a crafted link can raise its mode with `?genclass=`; such
apps should not rely on the URL switch being demote-only. `devtools: "local"` (and `data-devtools="local"`) mounts the
overlay on every host [cdn/config.ts](../../packages/runtime/src/cdn/config.ts) `isLocalHost` counts as local
(`file:`, loopback with or without a port, `*.localhost`, `*.local`, `*.test`), which is wider than the development-host
test above: a Capacitor, Tauri or Electron build that ships it gets the overlay, and whoever is at the device can open
it (Alt+Shift+G) and raise the mode for that session, as any script in the origin can (T1). Not reachable from a link.
Set `devtools` per environment and do not ship `"local"` in such builds.

## T9. Cached and shared responses

**Threat.** A response cached or shared by GenClass reaches a request it was not meant for.

**Mitigations.** `serve_cached` (heal) answers only an identical GET (same method, URL, headers and body), from memory
only (≤ 64 responses of ≤ 256 KB, never persisted); `coalesce` (guard) shares the response of an identical request in
flight or finished within 2 s; both mark the response `x-genclass`. For a fetch, identical also means the same
`credentials`, `cache`, `mode` and `redirect`. `coalesce` is not offered between writes that one
piece of code sent in a row or in one go, across another write to that address, or for an answer that already led to
another write (a reservation that is being paid), and with Reflex never between writes that two actions of the visitor
sent: those are asked about at the press (`skip`), before the app acts. `serve_cached` stands in for a
request not yet sent only while its endpoint is failing or the browser is offline. Neither is offered for protected or cross-origin
requests ([observe/cache.ts](../../packages/runtime/src/observe/cache.ts), [observe/fetch.ts](../../packages/runtime/src/observe/fetch.ts)).

**Residual.** Whether an answer was used is read from which request led to which: a next step that starts from a new click
does not count as one. The identity does not include cookies: in a single-page app where a user signs out and another
signs in
without a page load, a heal-mode `serve_cached` could answer a GET with the previous user's cached response. Protect
account and sign-in endpoints (`protectPreset("auth")`), `policy.deny: ["serve_cached"]`, or reload on sign-out.

## T10. Measured visual checks and their fixes

**Threat.** The measured visual checks (0.3.0, [VISUAL.md](VISUAL.md)) read the page's layout, computed styles and
stylesheets, and their opt-in fixes write to the page. A wrong fix could restyle correct content, a check could slow
a heavy page, and findings could carry page text out of the page.

**Mitigations.**

- The checks of a visit (1.0.0, VISUAL.md section 3a) run on every host unless `visual` is off, and only report. The
  others are on by default only on local development URLs (http(s) on `localhost`, `127.0.0.1`, `[::1]` or
  `*.localhost` with a port, and `*.test` names; `devHost` in
  [visual/start.ts](../../packages/runtime/src/visual/start.ts), narrower than the local or private hosts of T8) and
  when the devtools overlay mounts (`visual: "local"`), and report-only. Fixes need `visual: { on: true, fix: true }`
  and an effective mode of guard or heal; a URL never turns them on, and in `observe` the checks write nothing to the
  page (VISUAL.md section 1).
- A fix is either a rule per colour in an adopted stylesheet GenClass owns, keyed by a `data-genclass-fix` attribute on
  the elements of one finding (at most 200), whose values are colours the chunk generates, never page text, so the rule
  cannot inject CSS; or the removal of one
  leaked inline `pointer-events: none` or `overflow: hidden` on `html` or `body`. Each fix is re-measured 50 ms later
  and undone if it does not clear its threshold; it is undone on `setMode("observe")`, the breaker, `pause()`,
  `disable()` and `destroy()`, dropped when the app changes the element, and capped at 50 per page. A `style-src`
  Content-Security-Policy violation during a fix removes all fixes for the session (VISUAL.md sections 11 and 12).
- The checks never feed situations, facts, the event log, the gate or the model, and never fire `detect`
  (AGENTS.md rule 2 exception). Page reads run in idle slices of 8 ms, and nothing is measured in a hidden tab.
- Telemetry sends counts only: findings per check and per normalised route, fixes applied and undone, passes, check
  time and tier (since 0.3.0-beta.5, VISUAL.md section 10); nothing of the checks of a visit. A sink that lists
  `"check"` in its `kinds` receives the check kind, its severity, whether it was fixed and the normalised route; with
  `evidence: true` also `message`, `target` and `selector`
  ([visual/bridge.ts](../../packages/runtime/src/visual/bridge.ts)). Otherwise selectors, element text, colours and
  URLs stay in the page.

**Residual.**

- `?genclass-visual=on` lets a link turn on report-only checks on any host for one page load (idle-time CPU and
  console lines), unless the app sets `visual: false`.
- A read that makes the browser lay out a very heavy page can take 50 ms or more, and the runtime's `perf` observer
  records that long task as an event the model can read (VISUAL.md section 1).
- Findings name elements by short visible text (`target`, such as `paragraph "Ship faster"`), shown in the console,
  the devtools overlay and `rt.checks()` (T1).

## T11. Interaction analytics

**Threat.** Interaction analytics (from 0.3.0-beta.1; [ANALYTICS.md](ANALYTICS.md)) send counts of page
views, engaged time, scroll depth and clicks per element key to the collector. The keys could identify a person or
carry personal data, and in some jurisdictions the collection needs the visitor's consent.

**Mitigations.** Off by default: it needs `analytics: true` and the app's token (or a custom `telemetry.endpoint`),
and without them records nothing. Every telemetry opt-out and Global Privacy Control turn it off;
`rt.analytics.stop()` turns it off and drops the counts not sent yet. It sends counts per page view, never element
text, input values, mouse coordinates, the order of clicks or the query string. Since 0.3.0-beta.2 it also sends a
random visit id, the referring site's host, three campaign values (`utm_source`, `utm_medium`, `utm_campaign`), the kind
of device, the browser and operating system family, whether the browser visited before, the key of the first element used
and the visit's path of up to 10 routes, and
keeps the visit id, a time and a visited-before flag in `localStorage` (`genclass.analytics.<token>`); no cookies.
Element keys come from markup only, and each part read from an attribute is dropped when it looks like data (an e-mail
address, a URL, 4 or more digits in a row, 12 or more hex digits;
[analytics/index.ts](../../packages/runtime/src/analytics/index.ts) `keyOf`). Its listeners are passive and outside the
event log: nothing reaches a situation, a decision or the model.

**Residual.** Element keys are built from markup (`data-genclass-name`, `data-testid`, ids, a link's same-site path
or another site's origin, class names). Values that look like data are skipped, but a readable name in an id, a test
id or a link path (`/u/jane-doe`) is sent as it is, and routes are sent as telemetry sends them (T5). Sites with
visitors in the EU, EEA or UK should start with analytics off and call `rt.analytics.start()` after the visitor
consents (ANALYTICS.md section 5).

## T12. CLI account credentials

**Threat.** `npx @genclass/runtime login` (0.3.0) keeps a
genclass.dev session on the developer's machine; whoever reads it can act as that session.

**Mitigations.** The session token (`gcs_...`) is stored in `$XDG_CONFIG_HOME/genclass/credentials.json`, else
`~/.config/genclass/credentials.json` (Windows: `%APPDATA%\genclass\credentials.json`), with mode 600 in a directory
with mode 700, and is used only for the host it was made for
([bin/lib/account.mjs](../../packages/runtime/bin/lib/account.mjs)). It can read the account's apps, create apps in
it and add a private-link app to it. It expires after 90 days (`CLI_SESSION_MS` in `telemetry-worker/src/auth.ts`);
`logout` revokes it on genclass.dev and deletes the file, and the account page lists CLI sessions and revokes them.
The runtime in the browser never reads this file. The app token (`gc_...`) that `init` writes into the app is public
by design (T5).

**Residual.** Anyone who can read the file (the same user, a backup, a copied home directory or container image) can
use the session until it expires or is revoked. On Windows the CLI sets no file mode, so the file has the user
profile's permissions.

## T13. The coding-agent bridge

`@genclass/mcp` runs a bridge on the developer's machine (127.0.0.1:47357) that pages with `connectAgent`
(`@genclass/runtime/agent`, development builds) send their recording to, and that a coding agent reads through MCP
tools ([AGENT.md](AGENT.md) section 6).

- **A public website, a router or a captive portal planting findings for the agent.** A page on any site can send a
  CORS "simple" POST to a loopback address. The bridge accepts page traffic only with an `Origin` on this machine
  (localhost, 127.x, [::1], `*.localhost`) or listed exactly in `GENCLASS_AGENT_ORIGINS`; `*.test`, LAN, `*.local` and
  `*.internal` pages (DNS names a hostile network can point anywhere), `null` and missing origins get 403. DNS rebinding (a public name resolving to 127.0.0.1) is
  refused by the `Host` check (it must be the loopback address and port).
- **Another page rewriting a run's evidence** (a replay's verdict, an explore run's final state). A run's events are
  accepted only from the origin that registered it, with the token it got at hello.
- **A page or another user driving the agent API (arming replays, clearing findings, reading them).** `/v1/api`
  refuses any request with an `Origin` and requires `x-genclass-api: 1` (a browser cannot send it cross-origin without
  a preflight, which the bridge refuses) and the bridge's token, readable only by the user who started it
  (`~/.genclass/bridge-<port>.token`, mode 0600).
- **Prompt injection through recorded data.** Whoever controls a page's text or an API's response controls the strings
  the bridge records (error messages, values, page lines). The bridge validates and caps every field, strips control
  characters, ANSI escapes, bidi overrides and invisible characters (tag characters, variation selectors), prints
  page strings JSON-quoted (in titles, channel events and the prompt hook too) under headers that say they are
  recorded data, re-validates its own state file on load, and the server's instructions tell the agent they are never
  instructions. What it reads from the dashboard's private link (production numbers, recordings, the heatmap) comes
  through the collector's rule for forged names (T5) and is marked the same way. Residual: a model may still be
  swayed by quoted text; keep the agent's own permissions as they are for any untrusted input.
- **Code injection into generated tests.** Page strings enter a generated Playwright test only as JSON string literals.
- **A development page on another device of the network.** Its `connectAgent` is inert there (not this machine's
  host), and would talk to its own device's loopback anyway.
- **Running in production by mistake.** The link is a separate entry imported from a development-only branch; on any
  page not served from the developer's machine it is inert unless `anyHost: true`, and it only ever talks to a loopback
  URL.
- **Files.** The bridge writes its state directory (`state.json`, a `.gitignore` inside it, the hook's cursor) with
  fresh temporary names and mode 0600, never through a planted link, and its token file; `init` merges into
  `.mcp.json` and `.claude/settings.json` and refuses to rewrite a file it cannot parse.

## Residual risks, in one list

1. Same-origin scripts have full access to GenClass and its data (as to the rest of the page).
2. The text model's card is not pinned by an app-supplied hash; its meta gate can lower thresholds or margins
   (and, for a gain gate, raise `tauGain`, which `policy.thresholds` does not pin), and a hostile model controls its
   own probabilities; onnxruntime-web can run a wasm or `.mjs` file that no sha256 vouches for (T2); SRI covers only the script tag's own file. Reflex has
   the runtime package's own supply chain and no other.
3. Adversarial data may flip the model's choice within the offered actions of one subject (guard/heal only).
4. One short calculation per salient situation (Reflex) or up to 30 model evaluations per minute (text model), and one
   hold budget of latency per held subject (a coalesced request: up to 8 s), can be forced (latency: guard/heal).
5. Name-based redaction misses personal data in ordinarily named fields; with situation text opted in
   (`telemetry: { include: { situation: true } }`), such data leaves the page.
6. Discovered state is read and appears in situation text; DevTools-composed Redux stores are actionable.
7. In guard/heal, a second press within 0.3 s may be kept from the page (with Reflex), and identical POSTs within 2 s may be coalesced
   (with Reflex only the renewal of a login); heal may block requests or roll back whole stores; a
   late revert may make a loop resend (bounded).
8. Meta tags in `<head>` configure the zero-code entries (mode, same-origin model, onnxruntime-web and webhook sink
   URLs); on a development host (http(s) on a loopback name with an explicit port, or `*.test`) `?genclass=` and
   `localStorage.genclass` raise the mode, so a production app served that way (an Electron app with an embedded
   server, a self-hosted local tool) can have its mode raised by a link (T8).
9. `serve_cached` ignores cookies (cross-user responses in a long-lived SPA session, heal only). The bodies of recent
   requests (up to 40 writes and 40 reads), the answers of those reads and what was typed in up to 60 fields (none that
   may hold a secret) stay in the page's memory, unredacted, until newer ones replace them (T1).
10. Telemetry and sink routes keep path segments that are neither id-like nor hold an `@` (usernames, names, search
    terms in the path), and forwarded records carry the same routes to the destinations an account owner turned on;
    app tokens are public, so anyone can post forged batches to an app's dashboard, raise its counts and an alert with
    them, and have a path of a few words shown in a prompt or an email as recorded data (T5).
11. A link with `?genclass-visual=on` turns on report-only visual checks for one page load; a check on a very heavy
    page can cause a long task the model can read; visual findings show short element text locally (T10).
12. With interaction analytics on, readable names in ids, test ids and link paths are sent as element keys; sites
    with EU, EEA or UK visitors need consent first (T11).
13. The CLI's session file grants access to the genclass.dev account's apps to whoever can read it, until it
    expires (90 days) or is revoked (T12).
14. The coding-agent bridge shows the agent text recorded from development pages; quoting and the server's
    instructions reduce, but cannot remove, the chance that a model follows instructions inside that text (T13).

## Recommended production setup

```js
import { GenClass, protectPreset } from "@genclass/runtime";
GenClass.init({
  mode: "observe",                                         // explicit; on public hosts URL parameters only lower the mode (T8)
  requests: { protect: protectPreset("payments", "auth") }, // money and identity flows: never acted on
  aggressiveness: "cautious",                              // guard/heal: the strictest action gate (see below)
  audit: { sink: (e) => myLogger.info("genclass", e) },    // keep the audit trail
  telemetry: false,                                        // if your privacy review requires it
  // only if you use what loads the text model (rt.ask, standing questions, custom actions, ...): self-host it, with a CSP
  // model: { baseUrl: "/genclass-model/", ortWasmPaths: "/genclass-model/ort/" },
});
```

A production app served from a loopback name with an explicit port (an Electron app with an embedded server, a
self-hosted local tool; T8) should also set `routes: [{ match: "*", mode: "observe" }]` while it observes: there
`?genclass=` may raise the mode, and the route rule keeps every route at observe (route rules only lower the mode). An
intranet or VPN-only app no longer needs this: since `0.3.0-beta.2` and `0.2.3` a link cannot raise the mode there.

In `observe` no action runs, so `aggressiveness: "cautious"` only raises the report gate: with Reflex by an amount of its
own per trigger (`rt.gates(trigger)` shows it; it names 32% instead of 53% of the
problems rightly on held-out real apps, and is right 91% instead of 88% of the time), with the text model from 0.90
to 0.95. The figures in the rest of this paragraph are for the text model (`model.engine: "text"`). With model
0.2.0 that lowers the problems reported as likely on held-out real apps from 75% / 30% / 6% to 72% / 28% / 0%
(duplicate / stale / broken; [model card](../../packages/runtime-model/MODEL_CARD.md), "Shipped profiles"). The
0.2.0 gate fit held false detections to at most 1% of clean real-app decisions and 2% of simulated `expected` rows at
`cautious`, against 2% / 3% at `balanced`; every profile met those limits on held-out test, and the exact rates are
not published (model card, "Observe-mode false detections"). Findings from 0.90 up to 0.95, likely at `balanced`,
become possible detections (that tier starts at 0.70 in both profiles): printed with `console.debug`, shown dimmed
in the devtools, counted in `summary().possibleDetections`, sent in telemetry as a `detect` event with
`tier: "possible"` while telemetry is on, and sent to a sink only when it sets `possible: true`
([API.md, Reports](API.md#reports-explain-and-undo); [TELEMETRY.md](../../packages/runtime/TELEMETRY.md)). Leave the line out while you observe if you want the default
reports, and add it when you move to guard.

Pinning `policy.thresholds` fixes the margins only. The gate kind, `tauGain` and the probabilities still come from the
model, so a changed or hostile model can still make GenClass act more often (T2). Reflex changes only when you update
`@genclass/runtime`: pin that version. Self-host the text model
(`model.baseUrl`) so its sha256-checked files change only when you change them. A pin then protects against a new
model release changing its profile's margins, not against a hostile model. Set it in the kind of gate the model
ships (`rt.gates().kind`). Reflex and model 0.2.0 both ship a gain gate, so the values are margins in cost units, but not
on one scale: read `rt.gates(trigger)` first. Reflex's gate also holds margins that no answer can reach, for the
triggers where it must not act in that tier; a pinned value replaces those too, and so lets it act there. With Reflex
prefer `aggressiveness: "cautious"` and `policy.deny` to a pin. The rest of this paragraph is about model 0.2.0. Its
`cautious`
profile uses guard 6.0 and heal 5.0 by default, with other margins for some triggers
([model card](../../packages/runtime-model/MODEL_CARD.md), "Gain margins"). A pinned value replaces the model's margin for
every trigger of that tier: `policy: { thresholds: { guard: 6, heal: 8 } }` is at least as strict as `cautious` on
every trigger except `mutation`, which `cautious` never acts on. If a later model ships a probability gate, values
above 1 never pass, so such a pin fails safe. Do not set the probability values 0.9 and 0.8 with model 0.2.0: read
as margins, they are below even the `eager` profile's default margins of 3.0 and 2.5, so on most triggers the gate
would act more often than at `eager`.

Move to guard route by route once `rt.decisions()` and the audit trail show what it would do (`shadow: "guard"`
records that without acting): `mode: "guard"` with `routes: [{ match: "/search*" }, { match: "*", mode: "observe" }]`
(the first matching rule wins and rules can only lower the mode).
