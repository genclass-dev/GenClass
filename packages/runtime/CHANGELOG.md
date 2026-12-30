# Changelog

## Unreleased

- **`GenClass.init({ telemetry: false })` turns the diagnostics off while GenClass runs.** The console notice names it,
  but after the one-line import (`/auto`), the script tag or an earlier `init()` it was ignored, like every option of a
  second call. Now nothing more is sent, what was waiting is dropped, interaction analytics and Live Watch stop with it, and
  the console says `Diagnostics are off.` Other options of a second call are still ignored.
- **`runtime.watch.stop()` drops the part of a recording that is being packed.** It was still sent.
- Analytics: `rt.analytics.stop()` also drops the interaction counts that wait for the next batch.
- Coding-agent link: with many responses at once, the gap between releases (`gapMs`) no longer holds one past
  `maxHoldMs`. It goes at the limit and the run is marked forced.
- **Less work at a click.** The check for an Undo that is ignored read every text a click had changed. In a CPU profile taken
  before this change, on a page that draws a list of 60 rows anew at each click, that was the largest single item of the runtime
  (3.7 ms for ten clicks, of 26 ms of JavaScript in all). Where the pressed button stays, it now reads them only while it
  remembers a row that an earlier click took out. What it finds is the same.
- **What a password, card or one-time-code field holds, or held, is redacted in the short summary of a small JSON request
  body too**, under any key. Until now the summary (at most 60 characters) was redacted by key name only. It works where
  GenClass finds React state by itself (`autoState`: `/auto`, the script tag); elsewhere, and in form-encoded bodies, texts
  directly inside a list, query strings and WebSocket messages, redaction still goes by name. It compares values, so it is a
  best effort, and an unrelated value that equals a secret one, or its first three characters or more, is hidden too. The summary is in `rt.history()`, in the text
  model's questions and, for apps that opted into situation text, in telemetry. Its wording and format are unchanged
  (`situation-v2.3`), and a request without such a value is summarised as before. GenClass 1 reads no text. It takes one
  thing from the summary: whether the request asked for the value that a late answer writes. A redacted value does not count.
  Tests: `request-body-redaction.test.ts`.
- **The visual checks' colour fix covers the whole page.** With `visual: { on: true, fix: true }` in `guard` or `heal`,
  unreadable text was repaired on one element per finding. Now every element of the finding gets a readable colour,
  also further down the page once it is scrolled into view and measured there. Text that reads fine is not touched, nor
  is text in an editor or a code block. When the background changes (a theme switch, a hovered row), the colour comes
  off, also where the text is out of view or under a dialog. It is still one finding and one fix, and `fix.undo()`
  takes it off every element.
- **The colour fix holds on text with a `transition` on its colour**, and is applied once more when the app draws the
  text again.
- **Text under a dialog is checked once the dialog is gone**, removed or closed, about a second later. It used to wait
  for the next full pass, or was never checked. A repair also stays in place while a dialog or a sticky header is on
  top of it.

What GenClass may change on a page:

- A tab that goes hidden lets go of every request, response and message GenClass holds for a decision at once, unchanged,
  and of an answer that waits for related requests (`defer`). The late answer is reported and never acts. A retry, a delay
  or a shared request that was already decided on goes on.
- `policy.holdBudgetMs` holds in every case: an answer that comes after it no longer delays or drops anything
  (`limit:hold`), the waits for a body stay inside a budget under 100 ms, and messages queued behind a held one share its budget.
- Once `policy.actionLimits` are used up, nothing waits for a decision any more.
- `pause()`, observe and `disable()` also stop an earlier `discard` from dropping later writes.
- Heal: `rollback` and `resync` never undo what the answer of a protected request wrote, also when the same click sent both.
- `rollback` restores the right values in stores with more than 32 top-level keys or a dot in a name or a key.
- `rollback` and deferred writes keep class instances in the app's state. What the app changed inside one, or inside a typed
  array, without replacing it is not undone.
- `policy.holdWrites`: an updater that changes the stored object in place keeps that object where nothing can be held.
- A store whose entries point at each other is copied once for a snapshot, not once per changed entry, and what they share
  stays shared after a `rollback`.
- WebSocket and EventSource: when the app calls `close()`, messages GenClass still holds reach the app first, unchanged and
  in order. Nothing arrives after `close()`, unless the browser refuses the call (a code such as 1001) and the socket stays open.
- fetch: a read with `cache: "no-store"`, `"reload"` or `"no-cache"` is always sent and never gets a stored or shared answer.
  Heal no longer offers `serve_cached` for it.
- fetch: `fetch(request, { signal: null })` is sent even when the Request's own signal is aborted.
- fetch: in browsers without `Request.body` (Firefox), two Requests with different bodies no longer count as the same.
- XHR: a Blob or a File is no longer read, which could end in an uncaught `NotReadableError`.
- XHR: a listener added before GenClass started, or under an earlier runtime that was destroyed, runs once.
- XHR: a request sent again from a `load` or `error` listener is no longer counted as ended together with the old one.
- XHR: listeners that were removed or have run as `once` are no longer kept in memory.
- WebSocket and EventSource: the trace no longer keeps the parsed content of a short message in memory, only its summary.
- What a response started no longer counts as the cause of the visitor's next input or of React's next work.
- Zustand: `genclass` inside `immer` keeps immer's draft recipes. Such updates are recorded, never held. Put `genclass`
  outside for full support.
- A write to a long list costs less: the rows the old and the new list start and end with are skipped when the two are
  compared. For 5,000 rows with one replaced, added or removed that comparison went from about 0.4 ms to 0.01 ms (Node 22).
  Hashing the rows costs the same as before.

Turning things off:

- `runtime.watch.stop()` and `runtime.analytics.stop()` remove what an earlier page load stored in the browser.
- After `disable()` or `destroy()`, `runtime.watch.start()` and `runtime.analytics.start()` do nothing.

The coding-agent link:

- A fetch the app aborts while its response is held rejects at once and no longer blocks the requests behind it.

The command line:

- `init` puts the script tag after a `<head>` tag that is wrapped over several lines, not above the doctype.
- `init` does not edit an entry file outside the project, or behind a link that leads out of it. It asks you to add the line.
- `remove` keeps the package while another GenClass package, such as `@genclass/playwright`, needs it.

## 1.0.0 (2026-12-27)

This is a new model: **GenClass 1**, a small network inside the package, now decides instead of the text model. In the code, the
options and the technical documents it is called Reflex (`model: { engine: "reflex" }`). The version goes from 0.3.6 to 1.0.0 for the new model; an app that asks for `^0.3` stays on 0.3.6
until you change that.

- **New default: GenClass 1 decides, in the page and at once.** A small network (about 440,000 parameters) that is part of the
  package reads about 350 numbers and yes/no facts about the moment and answers in the same task (about 0.2 ms,
  the first ones on a page a few milliseconds), so nothing is held while it thinks. It is plain JavaScript in two files that load after the start (about
  0.7 MB, 0.4 MB compressed): no ONNX Runtime, no worker, no WebAssembly, no limit per minute. It reads no names and no text: renaming a
  variable or an endpoint cannot change a decision, and it cannot tell an order from an add-to-cart by its name (only at a second press a few words
  on the button count, see `skip` below). It runs on
  small devices and Save-Data connections too. On held-out moments
  from apps built with real libraries, `heal` takes 55% of the possible improvement and `guard` 32%, touching 0.47% and
  0.08% of the healthy moments. In 910 whole visits to such apps, `heal` with one line installed
  put 21 of 511 right that went wrong without it and broke 4 of 399 that went right (0.3.5: 4 and 7)
  ([RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md)).
- **`status.model` is `"GenClass 1"`**, and so is the name in the console line `Model ready`. It was `"genclass-runtime-r17"`, and still is with
  `model: { engine: "text" }`.
- **The text model loads only when words are needed** (`@genclass/runtime-model`, still 0.2.0): `rt.ask()`, `rt.decide()`,
  standing questions, custom actions, plugin diagnoses, a `vocabulary` of your own, or when GenClass 1's files cannot load
  (one console warning). `model: { engine: "text" }` brings back the old behaviour for everything. Only then do the
  download of about 13 MB, `model.loadIf`, `fetch-model`, `'wasm-unsafe-eval'` and `worker-src` matter. The first question
  waits for the download. What plugins add as text (`facts()`, a store's `describe`, `requests.labelsToModel`) reaches the
  text model and `rt.explain()`, not GenClass 1.
- **Uncaught errors are reported.** An error nobody caught, a promise rejection nobody handles and `rt.reportError()`
  give one report line each (`kind: "error"`, `Report.error`), in every mode but off, also before the model is there:
  name, message (without what looks like a secret), place, and the request and the click before it. It is a fact, so
  no model is asked and nothing is done. The same error gives one line a minute with its count, a page at most 20
  lines; `rt.summary().errors` counts them all. No line for errors your own handler takes, rejections handled a moment
  later (0.75 s, or up to 5 s while a request or a short timer of the app's runs; later than that the line is taken
  back, `handled: true`), errors an error boundary takes in React's development build, aborted requests, "Script
  error." without details, ResizeObserver notices and browser extensions. A thrown object that is no error is told by
  its field names, and no line holds the page's address. "Flagged a duplicate error", which came once for each repeat
  from about the seventh on, also for ResizeObserver notices, is no line any more. Sinks get the new record only with
  `kinds: ["error"]`; anonymous telemetry, Live Watch and the dashboard get nothing new.
- **13 new checks for bugs that cause no error:** what a visitor did, held against what was sent and shown. What was typed is not what the
  request holds (`value-changed`), a late answer takes away what somebody is typing (`typing-undone`), one press created two
  things (`write-twice`), a payment was repeated under a new idempotency key (`retry-new-key`), Undo came too late
  (`undo-ignored`), and `form-refused`, `press-covered`, `enter-removes`, `focus-lost`, `fields-linked`, `old-choice-sent`,
  `choice-ignored`, `request-malformed`. They are measured checks like those of the page's looks (kind `check`, `rt.checks()`),
  with fixed limits: no model is asked and nothing is changed or held. They are on wherever `visual` is not off, on the live
  site too; `visual: false` turns them all off, `visual: { checks: { "write-twice": false } }` one of them. A finding names the control
  and the field, never what somebody typed, and none of it goes out with telemetry. They say nothing where a correct app may do the
  same, so they miss some bugs: [VISUAL.md sections 3a and 20](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md) list
  when each stays silent and what it misses.
- **What goes wrong while the model loads is reported, in every mode.** A request that failed at page load, before
  GenClass's lazy files were there, was never reported in guard and heal, nor in observe when it was faster than the
  file that reads situations. Everything still goes its way at once (nothing is held for the loading and nothing is
  done later); up to 32 moments are kept and decided for the report once the model is there, as of the time they
  happened (`Decision.loading`, `Decision.at`), and at the normal report level (0.3.0 to 0.3.3: in observe only, and
  as possible ones at most). The same thing going wrong several times in that time is one report; from then on
  everything is reported as before. A "+1" pressed twice on purpose before the engine was there is not reported as a
  duplicate: the numbers on the page are noted at each press that sends a write (in memory only). Telemetry and Live
  Watch hear of these moments what they heard before; your own `sinks` get them as `detection` records like any other.
- **Late answers are repaired where GenClass cannot see your state.** It compares overlapping GET requests of one endpoint
  and whether the newer answer's words are on the page (open shadow roots included; in memory only). `discard` gives the
  app the newer answer once more in place of the late one (`x-genclass: newer`). What an endpoint's late answers did before is remembered for the tab, as counts per hashed
  endpoint, in `sessionStorage` (`genclass:learn:late`; in `localStorage` with `learn.persist: true` or `"local"`, nowhere
  with `false`); `rt.learn.clear()` removes it. To replace an answer, GenClass must have seen the harm on that page itself.
- **Merging identical requests is safer.** With GenClass 1, writes are all sent, however alike: two equal rows of an import
  or two presses may both be meant. The one exception is the renewal of a login, when several requests were refused with
  a 401 and each of them renews it: the second one waits and gets the first one's answer, because a second renewal often ends the
  session. It does so only where the page has shown that this is right: each earlier renewal at that address brought another refresh token in
  place of the one it was sent with, no token was taken twice, and the login had worked for several requests. Otherwise each is sent at once. A read no longer gets an answer that was asked for before a write of the page was done (the
  balance before a payment). Where the text model or your own decider decides, equal writes can still be merged, but not
  those that one piece of code sends in a row or in one go, two with another write to that address between them (on,
  off, on), an answer that already led to another write, a write the user asked for again after its answer was there, or
  one that went through before on this page (+1, +1, +1). A request that waits for its twin is sent itself when the twin
  hangs: after 8 s for a write that would do its work twice (for the renewal of a login 3 s, or 2 × its usual p95 if that is longer), else after 2 × the endpoint's usual p95 (at least 1 s; 3 s
  with no baseline). Fetches are identical only when `credentials`, `cache`, `mode` and `redirect` match as well.
- **GraphQL operations are told apart.** They share one address, so a mutation used to inherit the history of every query,
  and the query's text made it look like a big order. GenClass 1 takes each operation for an endpoint of its own and counts the
  variables only.
- **"Prevented a stale response" is told and counted when something was dropped.** GenClass said so, and counted it, for
  every late answer it was ready to drop writes of, also in an app that leaves late answers out by itself and writes
  nothing. Now the line, `rt.interventions()`, the "act" event and `rt.summary()` come with the first write that is dropped
  and name the fields it was. An app with such guards of its own shows fewer actions than before. A late answer that only
  adds its own rows, a count or a word in a history is no "stale write" any more, and a count of open requests goes down
  also for an address that answers for the first time ("Loading" could stay).
- **Counts that agree.** One double press is one finding in `rt.summary()`, telemetry, the devtools and for your coding agent
  (telemetry counted it twice, or as another kind); `rt.summary().model.decisions` counts every decision whose detection is
  counted; `rt.summary().denied` has "expected" for what the model saw nothing wrong in (it was "the").
- **A page that stays open for long.** Pages the visitor left are let go after failed saves, and `rt.explain()` keeps 400
  entries also where actions are many.
- **`serve_cached` before a request is sent** is offered only while the endpoint is failing or the browser is offline, and
  not while the same request is already on its way (merging gives the app that one answer). On a slow but healthy endpoint a
  second press of Refresh could be answered from the old copy.
- **A retry never undoes a newer write.** When the app wrote to the same address again during the pause before a retry of a
  PUT or DELETE, the old one is not sent and the app gets the failure. An abort during that pause reaches the app at once.
  When the second copy is told that the first one did the work (412, or 404 and 410 for a DELETE), the app gets the first
  failure, not that answer.
- **Failed writes are saved, not only reads.** With GenClass 1, `retry` sends a failed write again, twice at most and within 8 s,
  over fetch and XHR: a write with an idempotency key; and, where the server says when to come back (a 429 or 503 with
  Retry-After), a PUT or PATCH that sets fields of a thing the app had read to new values, or a DELETE of one entry of a list
  it had read. With GenClass 1 no other write is sent again, also no other PUT or DELETE, as `retry` did before. A repeat ends,
  and the app has its first failure at once, when the visitor presses or types anything, for a newer write, another login, an
  abort, or a page that is left. A newer write waits for one that is on its way, but never a protected one, one to another
  origin or one on a route in observe: that goes at once, and the repeat is broken off.
- **A second request no longer waits for the first one's place in the browser's cache.** `hedge` sent an identical GET that
  Chrome kept back for up to 20 s; it asks with `cache: "reload"` now. With GenClass 1 it is offered only where the server lets
  its answers be kept (`Cache-Control`), since a GET can also hand out the next ticket. An error never wins over the first
  request.
- **Turning GenClass off ends what it holds at once**: `pause()`, `observe`, `enabled: false`, the breaker and `destroy()` also
  end the pause before a retry. The app gets its failure in the same moment, and nothing more is sent.
- **An XHR that is opened again in its own error or timeout handler** (a poll) is no longer taken for a failed one when the
  next answer is good.
- **Dropping a late response no longer breaks the app's own count.** `discard` used to drop every field over newer data,
  also the number of open requests or the list of finished ones, so a spinner could turn for good. Steps of the app's own
  bookkeeping go through now: a count, a sum of what every answer cost, a history (also one that keeps only the last few),
  and the row, the drawer or the cache tag the answer was about, when nobody else has touched that part since. Taking
  back a single write leaves them too, and what an answer writes after it was dropped is not judged a second time.
- **One store is one store.** A Redux or Zustand store that GenClass had found was followed a second time through every
  React component that read it (react-redux, Zustand's `useStore`, `useSyncExternalStore`), written when React drew it and
  not always with the same cause: twice the fields and conflicts, decisions about the copy, and a repair of the store that
  was refused because the copy had been written since. A hook is no state of its own now while the fields of a followed
  store tell what it shows, also when a react-redux or Zustand selector computes it. Everything else a hook shows is still
  recorded: other stores, values made by a function of the app, parts of class instances and of large maps, rows of lists.
  Not covered, as before: Zustand 4 with `devtools`, and several Zustand stores in one `devtools` connection.
- **Polls whose numbers grow evenly are no repeats.** An update that adds as much as the last one, but comes from another
  answer, is never taken back.
- **A shared answer looks like the first one**: `redirected`, `type` and `clone()` too.
- **Request headers given as an iterator** (`map.entries()`, a generator) reach the server; they used to be read by GenClass
  and were gone, in every mode.
- **Leaving a page is no failure.** The browser breaks off the requests that are still open, and the page hears "Failed to
  fetch". GenClass 1 is fast enough to judge that before the page is gone, so GenClass looks whether the page is being left:
  such a request is in no report, console line, sink, event or count, in any mode. A request that failed before is
  still told, also when the visitor leaves then. To know the difference, a network error is told a moment later than before: on the next
  task, in Safari after one second, and in the first second of a navigation once the page has stayed for 10
  seconds (a download, a navigation that was called off).
- **A smaller first load.** The code that writes a situation down (facts, texts, questions) loads with GenClass 1 instead of with
  your app, and the script-tag file no longer holds the text model's code and the flow expectations, which come when a page
  turns them on: `/auto` 109.8 to 109.2 KB, the main entry 101.1 to 99.3 KB, the script-tag file about 129 to 112.4 KB (0.3.6
  against this version, minified and gzipped). What changes: a decider of your own given to `GenClass.init()` or to the script tag is
  asked once `await rt.ready` resolves; `rt.situation()` answers with a note until the code is there. `createRuntime()` from
  the package is as before. If you host `dist/` yourself, serve all of it: `dist/situation/index.js`, `dist/reflex/`, `dist/learn/` and `dist/text-model.js` are new.
- **New actions, for GenClass 1 only.** `again` shows the newest data once more when the page fell back to older data. `resync`
  also answers a change the page showed before it was saved, when the save failed, with the `resync` handler of a store. They
  appear under these names in reports, `rt.explain()`, the devtools, telemetry and the dashboard; nothing else new is sent.
- **The second press of a double click can be kept from the page** (`skip`, guard, for GenClass 1 only; new trigger `press`). A
  press that comes less than 0.3 s after the one before it, on the same control or on what stands in its place now, is asked
  about before any listener of the page hears it, and only when the first press made the app send something. Every later press
  is heard and nothing is asked. A press is judged once: one that is heard goes on untouched, one that is skipped is gone,
  also when the first write then fails; GenClass never presses anything itself. For a checkbox or a switch it is less than
  0.2 s: people do flick those. At most two presses in a row are skipped, and
  once the visitor pressed again, that control is left alone. Never skipped: a press after anything else the visitor did
  (scrolled, went back, another key), after a write that failed, a press of the same control after one that only read something ("Next month",
  unless the button sends a form or says that it orders, pays or sends), or on a key of a keypad the page draws. A browser test that
  presses that fast sees what a visitor would. The `click` and
  `submit` listeners on `window` are no longer passive for this. GenClass 1 tells a press on "Place order" from one on "+1" by a few words that the button says
  ([what is never skipped](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md#triggers-and-actions)).
- **A slow device gets the same decisions as a fast one.** A page that is busy hears of a press late. How far apart two
  presses are is now told to GenClass 1 by when the visitor pressed, without the time the app's own code took.
- **An old answer that the page itself ignores is no longer reported as a likely problem.** In observe, a report about
  a response now waits for what the page does with it. If the page writes state from it, the report is what it was. If
  it wrote nothing a second after the body was read (two seconds when a request it started because of it was answered meanwhile), as a
  correct page does with an old answer, and was not seen to show it in place of a newer one, the report is a possible one that says "The page wrote nothing from this
  response." (`Decision.wroteNothing`): by default it is hidden in the console and does not reach `rt.on("detect")` or
  your `report` function. If the page writes the old answer later still, that write is judged on its own. The response
  is not delayed; only the report, and the `decide` and `shadow` events with it, come later, and until then
  `Decision.detection` is unset, also for a standing question's `onAnswer`. GenClass 1 by itself names an old answer only
  once the page shows it, so this is mostly about its other findings, the text model and your own decider. A page that
  writes an old answer straight into its HTML gets a possible report where GenClass could not see that on the page. Where GenClass cannot tell, nothing
  changes. `detect: "likely"`, or `policy.thresholds.report` without `detect: "possible"`, turns the wait off. Numbers
  in RESULTS.md section 34.
- The coding-agent link's `whenSettled()` waits for such a report too (at most about two seconds), so a run closed there
  does not lose it. It sends `wroteNothing` with the detection, and the devtools card of one says so.
- A report made while the page is being left reaches a sink also when the tab had been hidden once before.
- **Fewer false reports.** Each name has a limit of its own in the kinds of moments that may be healthy (`reportOwn`), fitted on
  how many false names a visit gets, not on how many moments. A request that is told as failing is told once a minute for
  its address, not once a try.
- **The gate can differ by trigger and by mode.** A model's gate may carry `reportBy` (a report threshold per trigger) and
  `guardInHeal` (the lower margin `discard`, `defer`, `coalesce` and `delay` need in heal mode, whose user accepts more
  risk). `policy.thresholds` still wins; `rt.gates(trigger)` shows the values in force.
- **`requests.crossOrigin: { own: ["api.example.com"] }`** names the hosts that are your own API: requests to them are
  treated as the page's own origin. Every other origin stays observe-only, as before.
- **The hold budget "auto" is 800 ms with GenClass 1**, all of it for what the chosen action waits for. With the text model it
  stays 1.5 × its median latency, 150 to 800 ms.
- **XHR gets repairs too.** `coalesce` shares an answer between XHRs that read it the same way, and an asynchronous GET or
  HEAD that failed with 502, 503, 504, a network error or a timeout can be retried once (with GenClass 1 up to three times, also
  after another 5xx, 408 or 429), before the app hears of the failure (README, Known limitations, has the exact conditions). Listeners of a held XHR see the `xhr` as
  `e.currentTarget`; before it was `null`.
- **A held fetch is sent as it was at the call.** GenClass copies the options, headers and body during the call, so an app
  may reuse its `URLSearchParams` or `FormData` at once; what cannot be copied cheaply (a stream, a buffer over 1 MB) is not
  held and not sent again, nor is a buffer that was sent while GenClass could hold nothing (it was still loading). When your own `AbortSignal.timeout()` runs out only because GenClass held an answer that was
  there in time, you get the answer (`x-genclass: held`).
- **The breaker does not blame an action for a failure that was there before it.** An action on a subject that had already
  failed on its own within the last 30 s no longer counts towards the breaker.
- **GenClass can load before zone.js** (Angular): an XHR listener whose call waited for a decision runs in the zone it would
  have run in, and GenClass's own listeners are no tasks of the app's zone.
- **In observe, GenClass 1 decides in hidden tabs too**, at once. The text model still waits until the tab is visible.
- **Telemetry volume.** Nothing new is sent, but the limit of 30 decisions a minute belonged to the text model: a busy page
  makes more decisions, all counted. To keep what is sent where it was, at most 30 detections a minute are sent with their
  records ([TELEMETRY.md](TELEMETRY.md)); actions and vetoes always are.
- **Removed: the export `IdleUnloadProvider`** (undocumented). `model.unloadAfterIdleMs` works as before.

## 0.3.6 (2026-12-26)

- **GenClass sees the state of React apps again in the production builds of today's bundlers.** Vite 8.4.4 and later,
  webpack 5.114, Rsbuild, Parcel and Next.js 16.2 and later with Turbopack leave some components without a name: the
  root `App` of a small app, a route page written `element: <Page/>`. React Router's framework mode does it to every
  page, and every bundler to a component passed straight to `memo()`. GenClass skipped components without a name, so on
  the live site it saw nothing of their state, and an old response that landed over newer React state was neither
  reported nor deferred. Nothing said so, and development builds were fine. In production builds such a component is
  now recorded: its state is named after the first labelled element it renders, else `Component`. So is one that the
  build names after the key it is under (`component`, `Image`, `Link`). **If you build with one of these, update**, and
  expect more reports than before, right and wrong ones: GenClass now judges responses in these apps as it does in any
  other. A component without a name gets at most one store (a named one up to three), in one of 16 new places next to
  the 48 there were, so none of your named components loses its own; a component the build named after its key counts as
  one without a name. A `forwardRef` component whose name the build
  dropped is not recorded, unless it has a `displayName`.
- **What people type into a password, card or one-time-code field is redacted in more of the places React state copies
  it to**: inside an object or a list (`{ card: { number } }`), without the spaces it was typed with, and after the
  field is gone. Until now only a state value, or a text directly inside a state object, that was exactly what a field
  held at that moment was. Any other copy could be read in `rt.history()`, in the questions to the model (it runs in
  the page) and, for apps that opted into situation text, in telemetry. A code or card number typed over up to 8
  neighbouring boxes is recognised, a field whose label or hint comes later, and a password that is being shown; a
  field that was emptied is recorded as empty. This compares values, so it is a best effort. Not recognised, among
  others: a longer text that contains the secret, a `Map` or a `Set`, a CVC or a code with a leading zero kept as a
  number, a value a script put into the field, a field in an iframe or a closed shadow root, and a field nothing marks
  as secret. Cover those with your own `redact(path, value)`.
- **State that cannot be read no longer stops the recording.** An object that throws when it is read (a revoked proxy,
  another origin's window) made GenClass miss that commit, or an app's own store write throw. Such a value is left out.
- A component that opens again no longer looks as if the last response had written its starting values, and the state
  of a React root that was unmounted is let go of.
- **The coding-agent link's "older answer over newer data" says it less often about correct pages**
  (`overwrote-newer`, also what `@genclass/playwright` reports). No longer counted as newer: a request that the
  write's own request led to (a list read again after a save), the click from before the request left, and a data
  library's own flags of what is on its way (`isFetching`). In TanStack Query, polling and optimistic-update pages that
  were flagged on every run, none is now; the buggy pages next to them are found as before (RESULTS.md section 33).
- **A page no longer crashes when React state holds objects that point at each other and functions.** TanStack Table 9,
  Ant Design's `TreeSelect`, and its `Tree` when titles are elements keep such state. Each time the page came to rest,
  GenClass copied the state of every store for a possible rollback, and made a new copy of an object for each way that
  led to it: by calculation, 29 trillion for a table of two rows. An object is now copied once, and state GenClass
  cannot write back (React's) is not copied at all. A store it cannot copy (functions among more than 1,000,000
  objects) is still recorded, but no longer rolled back. **If you use one of these with an earlier version, update.
  Until you can, put `<meta name="genclass" content="autostate=off">` in the page's `<head>`**: GenClass then finds no
  state by itself, so it reports no late responses for it.
- **A long list of objects that point at each other costs less**, a tree whose nodes know their parent for one: in a
  test page, opening one of 1,000 nodes took GenClass half a second, now about 35 ms. In a list of more than 100 such
  objects, each is compared by its own fields and the first 1,000 characters of what they lead to: a change deeper
  than that can go unnoticed.
- **Two copies of GenClass on one page both see which response wrote React's state.** This happens when an app that
  starts GenClass from npm runs in a `@genclass/playwright` test, or on a page that also has the script tag. With React
  18 and 19 only the copy that started last knew the response, so those tests missed late ones. If the copy that starts
  first is 0.3.5 or older it still misses them: update `@genclass/runtime` where your tests run.
- If GenClass starts after React's first render (a dynamic import), it no longer replaces React's setters when a second
  renderer such as react-three-fiber loads later. Before, each setter changed once at that moment, and effects that
  depend on one ran again. GenClass then cannot tell which response wrote state in that second renderer.
- `renderToString` in the browser works on a page with GenClass when a component it renders calls
  `renderToStaticMarkup` itself. React 18 and 19 threw "This is a bug in React" before.
- A React store is no longer named after an `aria-label` that says what its component shows just now ("3 items",
  "Results for tea"), nor after React Router's `data-discover` attribute.
- A rollback that cannot copy what it is about to replace now stops before it changes anything.
- **The measured visual checks stop reporting six kinds of finding that were not problems.** A person looked at 85
  findings from 340 public home pages on 2026-12-25: 12 of the 19 pages called seriously broken were not. genclass.dev's
  page check was corrected that day; these are the same rules in the runtime, so your app's own reports follow them too.
  How often apps with GenClass installed got these reports has not been measured.
  - `scroll-lock-stuck`: not while a consent or sign-up window is open that holds the page's scroll until it is
    answered, also when it is not marked up as a dialog. **With `visual: { on: true, fix: true }` in guard or heal mode,
    GenClass could release that lock and let the page scroll behind the window; now it leaves it alone.** A lock such a
    window leaves behind is still reported, and released if it appeared after the page settled, as before.
  - `text-invisible`: not for a pale "/" or "|" between links, the fallback text inside a `video`, transparent text over
    an ancestor's `background-clip: text`, a product mock-up's text drawn under 9 px, or pale text on a coloured
    background at 1.25:1 or more (white on amber: poor contrast, readable). A close button whose only sign is a white
    "×" on white is still reported.
  - `image-broken` and `media-failed`: not for a file off screen whose address still waits in a `data-` attribute for a
    lazy loader. An answer of 400 or above is still reported, 401, 403 and 429 included.
  - `image-distorted`: not for a placeholder of at most 20 x 20 px shown at four times its size or more.
  - `page-blank`: looks three times, 3, 5 and 7 s after the page settled (it was two, at 3 and 5 s), so it is reported 2 s
    later than before; and not when the page's content is painted over an empty `main` from outside it.

  What each rule can miss is in docs/runtime/VISUAL.md section 19.
- **`scan` reports a blank page.** It read the findings before the last `page-blank` look, so a page that renders nothing
  came back clean (seen with 0.3.5 on our own test page, at both sizes). When the page's main region shows no text, it now
  waits 3.5 s longer per size; other pages take as long as before.

## 0.3.5 (2026-12-25)

- **`scan` never checks a government website, and keeps limits on a site you do not run.** A government address
  (`.gov`, `.gc.ca`, `gov.uk`, a Canadian provincial or US locality namespace, or a name on the list in
  `bin/lib/safeguards.mjs` such as canada.ca or toronto.ca) is refused before anything is loaded or sent to the hosted
  check: "GenClass does not check government websites." A page whose redirects end on one is dropped. Ordinary `.ca`
  and `.com` sites are checked as before. A local scan starts at most 4 page loads (`--max-loads`), one at a time
  (`--concurrency`, at most 4), at least 1 second apart on one host (`--delay`), and stops early when the site answers
  429 or 503, sends `Retry-After`, times out twice in a row or answers much slower than at first: it reports what it
  measured, with the note "Stopped early: the site started to slow down or asked us to wait." The defaults scan a
  healthy site as before. Its browser adds `GenClassScan/1.0 (+https://genclass.dev/scan)` to its user agent, as the
  hosted check does; `--plain-ua` leaves it out for your own site. The rules are in one module the `genclass` command
  and genclass.dev's Cyber Safe use too (`bin/lib/safeguards.mjs`), and
  [docs/runtime/SCANNING.md](../../docs/runtime/SCANNING.md) says what each GenClass tool sends to a site, its limits,
  what an active assessment needs, and what the operator and GenClass are each responsible for.
- **`scan` follows a page's redirects itself before loading it, and your own dev server is measured as it is.**
  Before the browser loads the page, a local scan of a site this computer does not run follows the address's
  redirects itself (GET, one hop at a time, at most 20 like Chromium, with the browser's own user agent and the
  cookies the site set on the way, within the scan's gap) and checks each hop before asking it, since Chromium follows
  redirects without showing them. A redirect to a government site is never asked from there, and an address whose
  redirects do not end on a page (more than 20, or a redirect to something that is not a web address) is not loaded.
  When the walk cannot see where the browser ends (its request failed, or the site answers the browser differently), a
  page that ends on a government site is dropped after its load, with nothing of it reported. A navigation of the
  page, or of a popup it opens, to a government site is aborted and counted as "skipped: government site". A
  redirect that carries `Retry-After` is followed as a browser follows it; a 429 or 503 stops the scan. A site on this
  machine or its network (`localhost`, `*.localhost`, `*.test`, the private ranges) gets no walk, no gap and no strain
  stop, so a dev server's 503 while it compiles is measured; `--max-loads` still holds. The strain watch times an
  answer to its headers and takes its baseline from the page's first answer that is not a redirect, and a load whose
  first byte time is unknown sets none. `--delay` now counts the walk's requests too.
- **The government rule, the same in genclass.dev's scanner.** The short labels count only where governments use
  them: `go` before jp, kr, th, id, ke, tz, ug, cr and ci; `gv` before at and ao; `gc` before ca (so `shop.go.co`,
  `go.io` and `gc.ai` pass). Added: anything under `fed.us`, `gov.scot`, `gov.wales`, `gov.yt.ca` and `gouv.yt.ca`, and
  london.ca, markham.ca, vaughan.ca, burnaby.ca, richmond.ca, oakville.ca, citywindsor.ca and longueuil.quebec. Both
  repositories test it with one table of refused and passed hosts (`test/install/government-table.ts`).
- **The `GenClassScan/1.0` token stays in the local scan's user agent by default**, so a site's owner can tell a
  GenClass scan from a visitor and block it. A firewall rule that blocks "scan" user agents can block it too; on your
  own site, `--plain-ua` leaves the token out.
- **The visual bench no longer loads government sites.** The five in `bench/visual/sites.json` are gone (35 public
  sites from 2026-12-16), and `corpus.mjs` skips and counts any that is added back. Past numbers in RESULTS.md stay as
  measured.
- **`init` no longer loses your app's key in projects with `"sideEffects": false`.** That line in `package.json` tells
  bundlers to drop files that are imported only for their effect, and `genclass.config.ts`, which holds the key and your
  options, is one. The app worked in development; its production build ran GenClass without the key, so the dashboard
  stayed on "Waiting" with no error anywhere. Lovable's TanStack Start projects have that line. `init` now lists this
  one file as the exception (`"sideEffects": ["./src/genclass.config.ts"]`, or one more entry in your list), shows it in
  the diff and says why; every other file is treated as before, and `remove` puts the field back. **If you set GenClass
  up in such a project with 0.3.4 or earlier, run `init` again**: it adds the missing line. Checked with esbuild and
  Vite production builds; webpack documents the same field and was not run.
- **`init` knows TanStack Start.** It adds the import to `src/client.tsx`, or creates that file as the framework's own
  default client entry with GenClass first. If your version's default differs from the one `init` knows, it changes
  nothing and says what to create. Before, it took the app for Vite + React and stopped because it found no entry file.
- **A recording marks each live fix.** With `watch` on and in `guard` or `heal`, a fix that ran is one event in the
  recording: what GenClass did and the problem it answered, two words from its own lists, no page text
  (TELEMETRY.md). The dashboard shows it on the replay's timeline, and its owner can share a clip of that moment.
- **The console says who found the problems.** Once per page, after the diagnostics notice: `[GenClass] Finds bugs:
  https://genclass.dev/?src=console`. Only where that notice is printed (so not on a local host by default, nor with
  telemetry off), and only with `report` left at `"console"`. It sends nothing.

## 0.3.4 (2026-12-23)

- **Coming back from paying or signing in is the same visit.** With interaction analytics on, every page load that came
  from another site opened a new visit, so someone back from Stripe or Google sign-in counted twice, the second time as
  a visit from there. Within 30 minutes such a return now goes on with the visit it left (a fixed list of payment and
  sign-in hosts, GitHub, Discord and Facebook among them, and addresses that start with `auth.`, `login.`, `checkout.` or
  the like), so an app that sends people through one counts fewer visits than before. Reloading a page that was reached
  from another site or a tagged link no longer opens a second visit either. Nothing new is sent.
- **An e-mail address in a link's `utm_` value is not sent.** `?utm_source=jane.doe@example.com` was sent as
  `jane.doeexample.com`. A value with an `@` is left out now.
- **The dashboard says what goes well next to what to fix.** The runtime sends nothing more for it. For an app with
  interaction analytics on, the collector now keeps with each visit where it came from, its country and whether the
  browser had visited before (deleted after 90 days as the visit is), and counts the visits that reached a page the app's
  owner named as a purchase, a sign-up, a form or a key page.

## 0.3.3 (2026-12-23)

- **Live Watch no longer sends text typed in an editor, nor the tokens a page holds.** Up to 0.3.2 only the value of an
  `<input>` or `<textarea>` was dots. Text typed in a rich-text editor (`contenteditable`, `role="textbox"`: chat boxes,
  comments, notes, documents) was recorded as page text, key by key; so were whole link, form and image addresses with
  their query, the contents of every `<meta>` (a CSRF token), and `data-*` values. **If your app has recordings on,
  update**; recordings made before keep what they hold until they are deleted (30 days, or from the player). Now:
  - Typed text is dots in editors too, also when the app closes the editor, in the lines Monaco, CodeMirror, Ace and
    xterm draw, in attributes that mirror a field (`data-replicated-value`), and where the app shows it again on the same
    page: a live preview (also one drawn before the field says it changed), an `<output>`, a sent message, a review step,
    a title, an error's message, a map image's address. It is known however much was typed, with one word in bold, with
    two lines run together, and when it was typed before the recording began. `data-genclass-unmask` on the field or
    around it shows it, as before.
  - Page text that repeats what was typed is dots too: after a search for `wireless headphones` a product's name with
    these words has dots in a replay. One typed word inside a longer text (`Results for tires`) and a piece of fewer
    than 12 letters are still page text, and so is what is shown after the next page load: `data-genclass-mask` hides those.
  - Links and forms are recorded without query and fragment, `mailto:`, `tel:` and `sms:` as the scheme only. Images,
    stylesheets and `url()`s keep the query their service reads, without the parameters that look secret by name or by
    value; an image that needs its signature no longer loads in a replay. Parts of a path that look like a token
    (`/reset/<token>`) are `•••`, in links and in the page's own address.
  - Of `<meta>` only `viewport`, `color-scheme` and `theme-color`; in other attributes, tokens, long texts and JSON are
    dots. What styles select on (`class`, `data-state="open"`) stays, so a replay looks the same.
  - `data-genclass-mask` and `watch: { maskText: true }` cover the attributes that hold text and the paths of links.

  The recorder, a lazy chunk, is 16.3 KB gzip (9.4 KB before); the first load does not change.
- **Live Watch masks phone numbers with a bracketed area code.** Recordings turn runs of 9 or more digits into dots, but
  a bracket ended the run, so `(416) 555-1234` and `+1 (416) 555-1234` were recorded in clear text; so were numbers
  written in pairs with no three digits in a row, as `01 23 45 67 89`. Both are dots now. Prices, amounts, dates, times
  and short numbers next to a count or a year in brackets stay readable. Recordings made before the update keep what
  they hold until they are deleted (30 days, or from the player).
- **A very long text without a space no longer holds the page while it is recorded.** Looking for e-mail addresses read
  such a text (base64, for one) again from each of its characters: 200,000 characters took more than 20 seconds on the
  development Mac, and take about 35 ms now.
- **`init` and `remove` on Windows give your package manager exactly what they say.** npm, pnpm, yarn and bun were
  started through cmd.exe with nothing escaped: the `^` of `@genclass/runtime@^0.3.2` was lost, so pnpm, yarn and bun
  could pin the exact version, and `--from` with a path that has a space in it (`C:\Users\Jane Doe\...`) failed.
- **GenClass emails an address only once somebody with that mailbox confirmed it** (the collector on genclass.dev;
  nothing changes in the package). Anyone could sign up with anyone's address, and that person then got the account's
  reports and alerts. A typed address now gets one email, "Confirm your email address for GenClass", with nothing the
  account's maker wrote in it, and no report, alert, reminder or test until its link is confirmed. An address Google
  vouched for goes on as before, and an account made before we began to ask counts as confirmed. "This
  wasn't me" on the link's page stops every GenClass email to that address for good, with a +tag or without, also when
  the account that used it is gone; it names your own account first if that one's emails would stop too. Emails stopped
  from a link in one of them start again only from that mailbox. An address on genclass.dev/unsubscribe is not asked.
  Confirming is not a way to sign in. PRIVACY.md, "Reports and alerts by email", says which ways to write an address
  count as one, and what is kept.
- **What one app's key can add to genclass.dev's database is bounded** (the collector on genclass.dev, deployed
  separately; nothing changes in the package). A project key is public, and a batch of made-up pages added hundreds of
  rows to the database, without end. Now an app has a set number of different pages, elements, functions and errors a
  day; new ones past it count under "(other)" on the dashboard, so sums and totals stay right, and one the day already
  has always goes on counting. The limits are above what a site of 400 pages with 100,000 page views a day has (1,000
  pages; 12,000 steps from page to page; 8,000 elements clicked), but for the tail of its paths of up to five pages.
  Past 50,000 page loads a day an app's further ones share rows and are counted as before; past 40,000 visits a day the
  further ones are counted, and entry and exit pages, bounces and funnels cover the first ones, which the page says.
  The export lists an app's batches from storage instead of a database row for each, a coding agent's findings are kept
  up to 1,000 per app, and the dashboard of an app that was flooded opens (telemetry-worker/README.md "What one key can
  add").

## 0.3.2 (2026-12-23)

- **Setup turns Live Watch on.** `init` (and `connect`, when it adds an app's first token) now writes `watch: true` next
  to the token, or `data-watch="on"` and `watch=on` in plain HTML, so visits show in Live Watch, Recordings and the
  heatmap from the first one. It says so before it writes: the page's layout and text, clicks and scrolling are
  recorded; what people type is dots; passwords and card fields are never read; visits from the EU, the EEA, the UK,
  Switzerland and Quebec, and from localhost, are not recorded. Say in your privacy page that visits are recorded.
  `--no-watch` leaves it out or takes it out again. **The library's own default is still off**: updating the package,
  or running `init` again on an app that already has a token, changes nothing; `init --watch` turns it on there.
- **`init` works with pnpm 11 and 12.** They end `pnpm add` with an error (`ERR_PNPM_IGNORED_BUILDS`) while a package's
  install script waits for your yes or no, although the package is in. `init` read that as a failed install and stopped
  before it changed your app, with the package left in `package.json`. Now `init` and `remove` go by what is in
  `package.json` and `node_modules`, and say in one sentence what pnpm still wants: until you run
  `pnpm approve-builds` and commit `pnpm-workspace.yaml`, every later `pnpm install` fails, in a fresh clone and in a
  deploy too. The script is `protobufjs`'s (it comes with `onnxruntime-web`), it only prints a version warning, and
  GenClass does not need it: leave it off. `init` never answers for you (docs/runtime/INSTALL.md, "pnpm").
- **A failed install leaves every file as it was**, also when the package manager had already written some (pnpm 12
  leaves a new `pnpm-workspace.yaml` when a download breaks).

## 0.3.1 (2026-12-19)

- **`init` tells genclass.dev the app is installed, and says to publish it.** A new user's recording (2026-12-10) showed
  a developer add GenClass, open the app on localhost and wait 20 minutes on a dashboard that said only "Waiting":
  pages on a local host send nothing, and nothing said so where they were looking. Now, once `init` has written its
  changes into an app with a token, it sends `POST https://genclass.dev/api/v1/installed` with the token, the framework
  it found, its version and the mode (nothing of the app's code, files or pages; TELEMETRY.md "App tokens and
  dashboards", PRIVACY.md), and the app's Get started page and dashboard say "Installed. Now publish it". Its
  "Next" steps end with "Publish the change and open your live site". `--no-network` (and `--dry-run`) sends no such
  report, nor does a run with nothing to write; a failed request changes nothing about the run. `--token` no longer
  says "(no network)" in `--help`: it still makes no new app.
- **npm description and README wording.** The package's npm description now starts with "GenClass runtime:" and
  says what it reports, that it only reports by default and that guard mode is opt-in. The README's plans sentence
  says "a custom model" for the model a person from GenClass trains. Nothing the runtime does changes.
- **Docs: TELEMETRY.md says exactly what situation text can hold of a body.** The "never, in either setting" list
  named request and response bodies without a qualifier; with `include: { situation: true }` the situation text can
  hold a short redacted summary (at most 60 characters) of a small JSON request body or of a WebSocket or EventSource
  message, as the runtime has always built it. Nothing the runtime sends changes. SECURITY.md's supported-versions
  sentence now matches its own table (the newest release and the newest `0.2.x`).

## 0.3.0 (2026-12-05)

- **0.3.0 is the stable release.** It is 0.3.0-beta.11 plus the changes below, and npm's `latest` moves to it from
  0.2.3, so `npm install @genclass/runtime` and `npx @genclass/runtime init` install it without `@beta`. The `beta`
  dist-tag points at 0.3.0 too, so an existing `@beta` line keeps working. Every install line in the READMEs, the
  docs, the templates and the CLI's printed commands drops `@beta`. `heal` stays experimental and Live Watch stays
  marked beta: those labels are about the features, not the package. Upgrading from 0.2.x: read the 0.3.0-beta.0 to
  beta.11 entries below.
- **`init`, `login` and `scan` no longer describe the old Free.** genclass.dev's plans moved up one tier on
  2026-12-04: Free has every problem with its fix, the genclass command and the full page check. The lines under a
  dashboard link point to genclass.dev/pricing instead of saying Free shows the totals, and the hosted page check's
  free view says the rest comes with a free genclass.dev account. Nothing the runtime does or sends changes.
- **Security: `requests.protect` and `requests.ignore` now match the path a server routes on.** Both lists matched the
  URL exactly as the app sent it, so a request to `/api/check%6Fut`, `/api/checkout;jsessionid=1` or
  `/api/check%6Fut%2Fconfirm` was not covered by `protect: ["/api/checkout"]` or `"preset:payments"`, although a
  server decodes those to the same endpoint. In guard or heal mode such a request was an ordinary subject: with a
  model that asked for it, heal could retry it (with an idempotency key) or block it. Now an entry that does not
  match the URL as sent is also tried on the URL with its path percent-decoded, `;` path parameters dropped, dot
  segments resolved and repeated slashes collapsed (the form `routes` rules already used for the page's path;
  `util/match.ts` `normalizeRequestUrl`). The query string is matched as sent, matching stays case-sensitive, and
  `requests.labels` are unchanged. Both lists only take interventions away, so the broader match never adds one.
  Affected: every version with `requests.protect`, 0.2.3 included; `observe` mode never acted on any request.
  Reported privately (SECURITY.md).
- **Docs: where a protected request's causal chain ends.** INTERCEPTION.md said protection covers everything a
  protected response's callbacks cause. That holds for what the causal context reaches: the callbacks themselves,
  their promise continuations in the same task, and `setTimeout` / `setInterval` callbacks they schedule. Work
  deferred through an API GenClass does not wrap (`requestAnimationFrame`, `MessageChannel`, `postMessage`, the
  others in its "Not wrapped or observed" list) starts a new chain: a store write made there is an ordinary write.
  The page now says so and names the `routes` rule that keeps a whole page observe-only. No behaviour change.

## 0.3.0-beta.11 (2026-12-03)

- **Live Watch measures how fast every page paints, and where in an element a click lands.** With `watch` on, the
  recorder reads the browser's own paint entries on every page load, and on every page change inside the app where
  the browser measures those (soft navigations): the first and the largest contentful paint in ms (FCP, LCP), the wait
  for the page's first byte, the kind of load, the largest paint's element (its tag, a short name from its markup, an
  image's address without its query, its size) and the largest paint's time in three parts. They go in the recording
  as one `T` event per page view; a click's `C` event gains two numbers, 0 to 1000 across and down its element. The
  app's dashboard adds them up in its new Heatmap (where visitors click most, FCP and LCP for every page, what to
  fix), and the `genclass` command and `@genclass/mcp` read the same. **What is sent changes** for apps with `watch`
  on: these numbers and names, no new page text (TELEMETRY.md "Live Watch and recordings"); every opt-out still turns
  it off, and an app without `watch` sends nothing new. A view that was in a background tab before it painted reports
  no timings. The recorder's lazy chunk is 9.1 KB minified and gzipped (7.0 KB before); the first load is unchanged.
  Nothing of it reaches the event log, a situation or the model.

- **A recording says what its problems were.** With `watch` on, a flag in a recording used to be only its kind (a rage
  click, an error, a GenClass finding), so the dashboard could count a visit's problems and not name them. An error's
  flag now carries the error's name, the first 120 characters of its message and its place (`file:line`); a finding's
  flag carries its diagnosis, its subject and whether it was a possible one. The dashboard names them in the
  Recordings list, the replay, Overview, Health and the Heatmap, and the `genclass` command and `@genclass/mcp` say
  the same. **What is sent changes** for apps with `watch` on: an error's message is text the app wrote; it goes
  through the recorder's masking (e-mail addresses and long digit runs are dots, query values are `…`), and with
  `watch: { maskText: true }` only the error's name and the finding's diagnosis are sent (TELEMETRY.md "Live Watch
  and recordings"). Recordings made by an older runtime keep saying only that an error or a finding happened.

- **genclass.dev's dashboard and account pages run GenClass** (the collector on genclass.dev; nothing changes in the
  runtime). The pages a signed-in developer uses (Home, Get started, New app, an app's dashboard, the report and
  GitHub settings) and the sample dashboard load runtime 0.3.0-beta.10 from jsDelivr with its SRI hash, in heal mode
  with the visual fixes and Live Watch on, and report to GenClass's own app, as genclass.dev's public pages already
  did. Keys, agent links, export keys, setup prompts and the command that signs a terminal in are under
  `data-genclass-block` (an empty box in a recording); a conversation with Cluks is under `data-genclass-mask`. The
  sign-in pages, Plans and billing, private-link dashboards and the email report's preview are not touched. A
  collector you host yourself adds nothing (`SELF_TOKEN` is unset there). PRIVACY.md, "GenClass on genclass.dev's own
  pages"; `telemetry-worker/src/self.ts`.

## 0.3.0-beta.10 (2026-12-01)

- **Live Watch joins a long visit at once.** The recorder makes a fresh copy of the same page (marked `again: 1`, the
  same node ids) once 24 chunks have gone since the last copy and 4 minutes have passed, while the tab is in sight
  and the recording is under three quarters of its 8 MB, so copies never end a recording early. A visitor long on one
  page then has a copy near the end of the recording, where the dashboard starts when someone opens Live Watch; before,
  their screen was replayed from the start. The dashboard never shows such a copy as a page, and does not rebuild the
  screen for it while playing forward. `COPY_AFTER`, `COPY_EVERY_MS` and `COPY_ROOM` in `src/watch/index.ts`.

## 0.3.0-beta.9 (2026-11-30)

- **Live Watch plays every app's own styles.** A linked stylesheet the page can read (its own, or another site's that
  allows it) is recorded as its text, with its address for the url()s in it, once per recording: later pages send
  only its key. A replay then never depends on loading the CSS again from the app: a private or local app, a deploy
  that removed old CSS files, or a header that keeps them from other sites. Another site's sheet the page cannot read
  is played from its address, as before. At most 400 KB a sheet and 1.5 MB a page; bigger ones play from their
  address. The lazy recorder chunk grows by 0.4 KB gzip (6.9 KB); the first load does not change.

## 0.3.0-beta.8 (2026-11-30)

- **An app with no web page can list its errors on its GenClass dashboard** (the collector on genclass.dev; nothing
  changes in the runtime, which still needs a web page). A desktop app, a server or a script gives the Sentry SDK it
  already uses the project's DSN, `https://<project key>@genclass.dev/1` (on the dashboard under Project Settings, API
  keys), and its errors and logged messages are listed under Errors: per kind of error its type, how many, the latest
  message, the place and the stack. Of what the SDK sends, only that is kept: no local variables, source lines, the
  stack's full paths, breadcrumbs, user or request data, traces, replays or attachments; addresses, e-mail addresses
  and home folders' names are taken out of the text that is kept, on a best effort. The list comes with Pro, like
  every list of problems; Free sees how many there were. What is kept and for how long (90 days) is in
  [PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md) ("Errors from apps with no web page")
  and `telemetry-worker/README.md`.

- **Live Watch and recordings (beta): `watch: true`.** With the app's token, GenClass records what the visitor's
  screen shows, as structure, not video, for the app's dashboard: Recordings replays a visit (every page, click and
  scroll), and Live Watch shows every screen on the site at once while someone watches. **It sends page text**: the
  page's elements, attributes, text and styles, then its changes, the pointer, clicks, scrolling, the window size and
  page changes. Typed values are dots, password, card and one-time-code fields are never read, scripts, handlers,
  iframe and media sources and the query string are never recorded, and e-mail addresses and long numbers in text are
  dots; `data-genclass-mask`, `data-genclass-block`, `data-genclass-unmask` and `watch: { maskText: true }` hide more,
  `watch: { sample }` records a share of visits; crawlers and automated browsers are not recorded (`watch: {
  automation: true }` for your own tests). The owner can delete any recording; deleting the app deletes them all. The collector keeps each recording's city and country as Cloudflare
  names them, never the IP address. Off by default; every telemetry opt-out and Global Privacy Control
  turn it off; a console line says so on each recorded page. The recorder is GenClass's own (no new dependency): a
  lazy chunk, `dist/watch/index.js`, 5.9 KB gzip, that copies the page in 8 ms idle slices; the first load grows by
  0.14 KB. `runtime.watch` is the consent switch (`start()`, `stop()`). Also `data-watch="on"`, `watch=on` in the meta
  tag, `window.GENCLASS_CONFIG.watch` ([LIVE-WATCH.md](../../docs/runtime/LIVE-WATCH.md), TELEMETRY.md "Live Watch and
  recordings").

- **`init --agent-link` connects the app's development build to your coding agent.** It adds the three dev-only lines
  that connect its pages to GenClass's MCP server (`@genclass/mcp`), right after the `@genclass/runtime/auto` import
  (init's or your own): `import { GenClass } from "@genclass/runtime"`, `import { connectAgent } from
  "@genclass/runtime/agent"` and `if (import.meta.env.DEV && GenClass.runtime) connectAgent(GenClass.runtime)`.
  Next.js and webpack test `process.env.NODE_ENV === "development"` instead. An app that starts GenClass with its own
  top-level `const rt = GenClass.init(...)` gets the call on that `rt`, right after it. Each line carries init's
  marker, and `remove` now recognises these statements, so it takes them out and leaves the file as it was. The diff is
  shown and asked first (`--yes` applies it, `--dry-run` shows it). On an app with GenClass already in it, only these
  lines are added; on a new setup they come with init's own changes. A build with no known development check
  (Angular, Nuxt, Astro, plain HTML) is told the lines to add instead, and nothing is written. An app that already
  imports the agent entry is left as it is. A production build drops the lines (`bin/lib/agent-link.mjs`, `edit.mjs`).

- **`connect` gives a hand-written setup its key when it can do so without touching your code.** On an app that
  brings GenClass in with its own `import "@genclass/runtime/auto"` (GenClass's starter templates do) and has no key,
  `connect` used to create the app and print the key to add by hand. It now writes the key the way `init` writes its
  options: a file of its own, `genclass.config.ts/js`, and one line importing it right before your import, both
  inside init's markers, so `remove` takes them out and leaves your import. The diff is shown and asked first
  (`--yes` applies it), the new app is created only once it is applied, and `--dry-run` shows it. `init --token`
  does the same on such a setup. A `GenClass.init()` call, a script tag or the Nuxt and Astro integrations take the
  key in their own options, so for them the key is printed as before (`bin/lib/init.mjs`, `login.mjs`).

- **`scan`'s Top issues name a locked issue by its category** ("Security problem, details with Pro") instead of a
  blank title, in the hosted check's free view; the note under the findings says your coding agent can fix the ones
  shown now, free (`genclass fix <url>`).

- **Pro's free trial is 7 days** (it was 3): `init`'s note about what Free shows and `scan`'s note about the free view
  say so.

- **`init --analytics`** turns on interaction analytics for the app's dashboard, and **`init --no-analytics`** takes
  the option out again. The runtime's default is unchanged: off. `--analytics` writes `analytics: true` in the option
  file (`genclass.config.ts/js`), `data-analytics="on"` on a plain HTML script tag, `analytics=on` in the Astro meta
  line, all inside init's markers, so `remove` takes them out; on a setup init already made it changes that one
  option in place. init says what is counted and kept (page views, time on a page, scroll depth, clicks per element,
  where visits come from, the device class; no cookies, one `localStorage` entry), the consent advice for the EU, EEA
  and UK, and how to turn it off, before anything is written. Analytics need the app's token and telemetry on: with
  `--no-telemetry` or `--no-token` the flag is a usage error, a setup without a token is told so and gets no option,
  and when a token cannot be made the option is left out with it. The `genclass` command's setup passes `--analytics`
  from genclass 0.3.14 (owner, 2026-11-20), with `--no-analytics` to leave it out (`bin/lib/init.mjs`, `edit.mjs`).

## 0.3.0-beta.7 (2026-11-16)

- **`init` no longer adds the devtools overlay** (owner, 2026-11-16: nothing GenClass sets up is drawn on a page;
  findings go to the console, the dashboard and the terminal). The overlay is opt-in: `init --devtools` adds the
  dev-only line as before. `--no-devtools` is still accepted and changes nothing. Running `init` again on a setup
  that still loads the overlay (made by `init` 0.3.0-beta.6 or earlier) names the file and says what to delete: the
  statement that imports `@genclass/runtime/devtools`, or `data-devtools="local"` on a script tag; `remove` still
  takes out the rest. The hand-install help shows the script tag without `data-devtools`. The overlay itself, and
  `mountDevtools`, `devtools` / `data-devtools` in the page configuration, are unchanged (`bin/lib/init.mjs`).

- `scan --hosted`: on a computer signed in to genclass.dev (`login`), the page check is asked on genclass.dev with
  that sign-in, so an account with Pro gets the whole report (since 2026-11-15 the page check's score and findings
  are Pro's). Without Pro the report is the free view: how many problems and how serious, one finding in full, and
  `npx genclass fix <url>` for the rest; it never prints a score of null.

- CLI (shared with the `genclass` command): a request to genclass.dev that fails on a connection closed while the
  command was busy (a package install) is sent once more on a new one; a token that could not be created for a
  network error says to run the command again, not to sign in again; `connect` names the host it signs in at.
  Under the `genclass` command, rows and notes wrap to the terminal (58 columns and up) and `whoami` stacks a long
  app row; `genclass-runtime`'s own output is unchanged. `connect`'s question names the folder only when it is
  not the current one, and `logout`'s last line wraps under the `genclass` command.

- The CLI's note under a dashboard link says what each plan shows since genclass.dev's plans changed (2026-11-12):
  Free the totals for the last 7 days; every problem, its pages, fix prompts and visitor analytics with Pro (3 days
  free). Run by `genclass`, whose commands come with Pro, it names the terminal's own dashboard instead, and a member
  of a paying team is told a new app goes into the team's account. `whoami` and `login` no longer say every dashboard
  is free.
- **Narrow terminals:** `init`'s install command folds between words instead of breaking one, the telemetry address
  is on its own line, and the session file is shown with `~` for the home folder.

- **`init`/`connect` recognise more existing setups:** `@genclass/nuxt` and `@genclass/astro` in a config, and the
  key of a hand-written setup (`bin/lib/init.mjs` `inspectProject`). `connect --yes` refuses to replace a key that is
  none of the account's apps unless `--app` or `--name` says which (`bin/lib/login.mjs`). Run by a host CLI
  (`genclass`) they leave the developer overlay out and use its name in help, errors and hints.

- **`init` and `connect`: an app the account's plan has no room for points at an app it has.** When creating the
  app's token fails because of the plan's app limit, the hint was "run login again, then connect", which hits the
  same limit. It now says to pick one of the account's apps with `connect`, or make room on the account page
  (`bin/lib/init.mjs`).

- **`scan` waits for a scan of the same page that is already running** on the hosted page check (the check answers
  `in-progress` with how long to wait) and prints that scan's report, within the command's own time limit
  (`--timeout`, 120 s by default); with no time left to wait it stops with the check's message as before
  (`bin/lib/scan.mjs` `fetchHosted`).
- **`scan`: a hosted report that covers only part of the check says so** (`bin/lib/scan.mjs` `hostedReport`,
  `formatReport`): the score line reads "over 3 of 8 parts", one line says which parts and whether the check's time
  ran out, with the command for a local run; "no problems found" is only said when everything was measured. The JSON
  report gains `partial` (`{ measured, of, labels, timedOut }` or null), and `fullReport` is the report's page on
  genclass.dev.
- **`scan`: the report folds to the window** (50 to 110 columns; 100 when piped), so a long finding or note no
  longer runs off a narrow terminal, and a part the page gave nothing to try (the race probe on a page with no
  search box and no form) reads "nothing to try on this page" and is not counted as unmeasured (`partial` stays
  null for it).
- **Known limitation, now written down: Vite 7 and earlier need `worker: { format: "es" }`** or `vite build` fails
  with the runtime installed, and `optimizeDeps: { exclude: ["@genclass/runtime"] }` for the model to run in a worker
  in dev (README "Known limitations", `src/model/README.md`). The `genclass` command writes both (0.2.3); this
  package's own `init` does not yet.
- **`init --brief`** folds its sentences to the window and keeps each command and address whole on its own line.
- **`scan` inside the `genclass` command** finds the script-tag build of the runtime installed in the project
  (`runtimeDist`: `node_modules/@genclass/runtime/dist`, this folder upwards), says what to install when there is
  none, and names itself `genclass scan` (`genclass` 0.2.3). In this package's own bin nothing changes.
- **`init --brief`**: the same facts in a few lines and a short ending, for a caller that has printed its own header
  (the `genclass` command's walk, `genclass` 0.2.2). The change is still shown in full, and the telemetry notice
  keeps its switch and its link. Without the flag `init` prints what it printed before.
- **`ui.mjs` `stopOnEnter()`**: lets a wait be stopped with Enter (used by the `genclass` command).
- **`init --in-account`**: a signed-in developer's new app goes into their account without the question
  (`bin/lib/init.mjs`). The `genclass` command passes it when the person signed in one step earlier
  (`genclass` 0.2.0). Without the flag `init` asks as before.
- **Fixed in the CLI: a question asked right after another one could end the command at the prompt.** The reader of
  one question closes a turn after its answer; a question asked before that had its input paused by the close. Each
  question now waits for the one before it to have closed (`bin/lib/ui.mjs` `ask`). `init` and `login` always had
  something that waits between their questions, so they were not affected; the `genclass` command was
  (`genclass` 0.1.1). Tests: `packages/cli/test/prompt.test.ts`.
- **The CLI's modules can run inside the `genclass` command** (`packages/cli`, `npx genclass`, not on npm yet;
  nothing in the runtime changes, and `npx @genclass/runtime@beta init` and its other commands behave as before).
  `genclass` bundles `bin/lib` into its own file and names itself before those modules load: `version.mjs`,
  `account.mjs` and `ui.mjs` then take the runtime version to install, the command people type again
  (`npx genclass`) and the banner's name from it, instead of reading this package's `package.json`. Without that name
  (this package's own bin) everything comes from `package.json` as before. No model-visible text changed
  (`situation-v2.3`). Tests: `packages/cli/test/`.
- **A lite install is documented: GenClass after the page has loaded, on a share of page loads** (README "Lite
  install"; nothing in the runtime changes). For a site whose performance budget has no room in the page load: a few
  lines in the entry file wait for the `load` event and an idle callback, then run `import("@genclass/runtime/auto")`
  (or add the script tag) on 1 page load in 20, with the model on `preload: "lazy"`. Measured on the Angular starter
  (0.3.0-beta.6, observe, headless Chromium, 4× CPU throttling; RESULTS.md §28, `bench/late-load/run.mjs`): the load
  event at 94.0 ms with the late import against 94.2 ms without GenClass and 159.0 ms with the first-line import; a
  page load the loader leaves out matches the build without GenClass; the cost moves after `load` (108.2 KB fetched,
  about 42 ms of script in tasks under 50 ms; with the script tag 129.3 KB and one task of 68 ms), and interactions
  cost the same as with the first-line import. It sees less: nothing before it starts, and none of the app's state
  (state discovery needs GenClass before the framework), so no stale responses. One small app on a fast machine;
  `guard` and `heal` started late are not measured. `init` does not write it.
- **genclass.dev has a Team plan, and the CLI says what is free** (plans changed on 2026-11-11; nothing in the
  runtime changes, and no plan limits it). The dashboard's problems stay free for every app: what GenClass found, on
  which pages and what it did, for the last 7 days and up to 3 apps in an account. Visitor analytics
  (`analytics: true`), forwarding, export, 90 days of history and team members come with Team, US$15 a developer a
  month; your own classifier with Enterprise. The runtime sends the same as before whatever the plan: an app with
  analytics on has them counted, and they show once its plan includes them.
  - `init`, `dashboard` and the help text no longer say analytics are included in the free dashboard.
  - When genclass.dev refuses a request because of the account's plan (a fourth app on Free), the CLI prints the
    server's own sentence as `upgrade needed: ...`, with the page that has the plans, instead of a bare HTTP status.
  - No model-visible text changed (`situation-v2.3`). Tests: `test/install/account.test.ts`.

## 0.3.0-beta.6 (2026-11-11)

One fix in the user-action observer, found by running a public app's own test suite with the runtime on its pages,
and a quieter `init`. No model-visible text changed (`situation-v2.3`) and the default model is unchanged.

- **Submitting a form that has a control named `id` no longer throws into the page.** A form's named controls shadow
  its own properties, so with `<input type="hidden" name="id">` (the usual hidden field of an edit form) `form.id` is
  that input and not a string. The submit listener read it as text and threw a `TypeError` from its capture listener:
  an uncaught error in the app's own console and error tracker on every such submit, which the runtime's errors
  observer then recorded as the app's error, and the submit itself was not recorded. Found on a public React Router
  app's own test suite. The id is now read from the attribute when the property is not a string, and the user-action
  listeners (click, input, change, submit, keydown) never let an exception reach the page: an element they cannot
  describe is not recorded and its event goes on to the app as it was. No model-visible text changed
  (`situation-v2.3`): a form that was described before is described the same way.
- `init` prints much less after it applies: the telemetry note is two lines (still what is sent, how to turn it off and
  the link), the next steps name the overlay first, and the optional upgrades are one line pointing at `init --dry-run`,
  which still lists them.

## 0.3.0-beta.5 (2026-11-02)

Security fixes from the adversarial review of the mode-raise fix (`0.3.0-beta.2`); the same four fixes are in `0.2.3`
on the stable line (tag `v0.2.3`). The measured visual checks' counts now reach the diagnostics and the dashboard
(counts only, below; every opt-out is unchanged). No model-visible text changed (`situation-v2.3`) and the default
model is unchanged.

- **The measured visual checks' counts reach the dashboard** (owner approval 2026-10-27; VISUAL.md section 10,
  TELEMETRY.md). A site full of stuck scroll locks and frozen clicks, each measured and fixed in its visitors'
  consoles, looked clean on genclass.dev, because telemetry sent nothing about the checks. Now, counts only: the
  `session` event says whether the checks run on the page (`visual`: `off`, `local` or `on`) and whether the app
  turned their runtime fixes on (`fix`); once the checks have run, every `summary` event carries `counts.checks` (per
  kind), `counts.checksByRoute` (per normalised path, at most 20), `counts.fixes` (`applied`, `undone`) and
  `runtime.visual` (`passes`, `ms`, `partial`, `tier`). Never a selector, element text, colour, URL, size or one event
  per finding. The summary counts are added by the checks' own file (`src/visual/bridge.ts`), so first load grows only
  by the two session fields. With telemetry on, the console says once when the checks start what of them is sent.
  The checks stay off on public hosts unless the app turns them on (`visual: true`, `data-visual="on"`, or
  `data-visual="fix"` in guard mode for the fixes). Tests: `telemetry-visual.test.ts`. No model-visible text changed
  (`situation-v2.3`).
- **The dashboard shows them** (telemetry-worker): checks are their own kind ("Measured check", never a model
  detection), with a card per check (what was measured, the pages, the usual fix, a Copy prompt that measures the page
  again with `genclass_scan`), a hatched slot in the problems chart, their pages in the Pages table, their runtime
  fixes in What GenClass did, and their coverage in Health. They count in the app's status (Critical, Needs attention,
  Healthy) and in Fix them all; a check fix still in place counts as fixed live. The sample dashboard shows simulated
  checks. The Snow Day Predictor's demo estimate (`src/demo.ts`) yields to the measured counts as soon as that project
  receives its first page load with measured checks.

### Security

- **A look-alike path no longer steps out of a route rule.** `routes[]` matched the raw `location.pathname`, which the
  browser never percent-decodes, while most servers route on the decoded path: a link to `/se%61rch`, `/search/`,
  `//search` or `/search;x=1` reached the `/search` page with the app's global mode although a rule scoped `/search`
  to `off` or `observe` (a rule can only lower the mode, so the visitor got the global mode, never more). A rule now
  matches the raw path or its normalised form (percent-decoded, `;` parameters dropped, dot segments and repeated
  slashes resolved, no trailing slash; `util/match.ts normalizeRoute`); `status.scope.route` is still the raw path.
  Matching is case-sensitive, and `/admin/*` does not cover `/admin` itself (use `/admin*` or a RegExp); both are now
  documented. Affected: every version with `routes` (`0.1.0-beta.1` to `0.2.2`, `0.3.0-beta.0` to `0.3.0-beta.4`).
  Tests: `test/status-scope.test.ts`; docs: OPTIONS-SPEC §4.3, API.md, THREAT-MODEL T8.
- **An invalid `mode` ran as heal.** `mode: "HEAL"`, `"Guard"`, `"heal "`, an object or a number (a typo in an
  env-driven config, or `window.GENCLASS_CONFIG`, which was copied unchecked) fell through the mode ranking and the
  gate's `modeAllows` and ran guard- and heal-tier actions, which `?genclass-mode=observe` could not lower. Now any
  value but `observe`, `guard` or `heal` runs as `observe`, with one warning (`window.GENCLASS_CONFIG.mode` is
  validated like the meta tag and the data attributes already were), and `modeAllows` permits a non-passive tier only
  for `guard` and `heal`, so the gate fails closed. App configuration only, never reachable from a URL. Affected: every
  version (`0.1.0-alpha.0` to `0.2.2`, `0.3.0-beta.0` to `0.3.0-beta.4`; `window.GENCLASS_CONFIG` since `0.1.0-beta.0`).
  Tests: `test/options.test.ts`, `test/policy.test.ts`; docs: OPTIONS-SPEC §3, API.md, THREAT-MODEL T8.
- **A stored sample verdict overrode `sample: 0`.** The act/observe bucket is frozen in
  `sessionStorage["genclass:bucket"]`, and a tab that drew `act` under `sample: 0.5` kept acting after a deploy set
  `sample: 0`, until it closed (a same-origin script could write the value too). Now `sample: 0` never reads the
  storage, and a verdict is stored with the sample it was drawn under (`act@0.5`) and reused only under that sample: a
  change of `sample` draws again. Open tabs are re-bucketed once on upgrade. Affected: every version with `sample`
  (`0.1.0-beta.1` to `0.2.2`, `0.3.0-beta.0` to `0.3.0-beta.4`). Tests: `test/options.test.ts`; docs: OPTIONS-SPEC
  §4.2, INTERCEPTION.md.
- **Hardening: `aggressiveness` level names.** The three names were looked up with `in` on a plain object, so
  `"constructor"`, `"__proto__"`, `"valueOf"` or another `Object.prototype` member name (from the option, a route rule
  or `?genclass-aggr=`) gave a function instead of a number, and NaN gate thresholds downstream (which clear nothing,
  so the page acted on and reported nothing at that gate; from the URL the value was never applied). Only `cautious`,
  `balanced` and `eager` are names now; anything else is `balanced`, as documented. Test: `test/gates.test.ts`.
- **Docs: `devtools: "local"` is wider than the development-host test.** It mounts the overlay on every host
  `isLocalHost` counts as local (`file:`, loopback with or without a port, `*.localhost`, `*.local`, `*.test`), so a
  Capacitor, Tauri or Electron build that ships it gets the overlay, whose mode switch raises the mode for whoever is at
  the device. Unchanged in code; documented in THREAT-MODEL T8 and the README. Set `devtools` per environment.
- **Docs: OPTIONS-SPEC §3 and THREAT-MODEL T8 now describe the URL switches as `0.3.0-beta.2` left them** (lower-only
  on every host, `debug` as console logging only, raising only on a development host); they still carried the
  pre-fix wording.

### Docs and package metadata

- **Docs and package metadata.** The npm description, keywords and author are new, and `CHANGELOG.md` now ships in
  the package. `repository` and `bugs` follow the repository's rename to `genclass-dev/GenClass` (the old name,
  `GenClass-lib`, redirects; npm's provenance check requires the current name). The README is shorter: the full install guide, the dashboard and the sinks moved to
  [INSTALL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/INSTALL.md),
  [DASHBOARD.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/DASHBOARD.md) and
  [SINKS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/SINKS.md), next to a new
  [FAQ](https://github.com/genclass-dev/GenClass/blob/main/FAQ.md) and a
  [docs index](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/README.md) with a glossary.
  TELEMETRY.md gives the six larger events (`session`, `model`, `decision`, `detect`, `summary`, `interactions`) a
  section each, adds `init --no-telemetry` (with its one exception: in an Astro layout where GenClass is inline in
  `<head>`, add the `telemetry=off` meta tag yourself) and the `genclass` kill switch to its opt-out table and opens
  with a version note. It now also lists two things that were already sent: a decision that would have acted in
  shadow mode is always sent (never sampled), and `summary.runtime` carries the model state and the longest hold
  (`heldMs.max`). INTERCEPTION.md also opens with a version note, lists the webhook sink's requests (and the chunks
  the zero-code entries load for a named sink) and corrects four rows: learned state is stored only with
  `learn.expectations` or `learn.persist`, only routine decision records are sampled and capped (0.3.0), the devtools
  overlay listens for theme changes only with `theme: "auto"`, and a `?genclass=` value in the URL takes precedence
  over the `genclass` kill switch in localStorage. It also marks the model's default device floor and
  `inlineFallback: false` as 0.3.0 only. Links that leave the package point at GitHub.
  The unscoped `genclass-runtime` alias is documented as deprecated in this repository (it is not yet marked
  deprecated on the npm registry). Nothing that is sent changed; no runtime code and no model-visible text changed.
- **Docs: what GenClass costs a page, `init --telemetry`, and a Next.js switch that ships nothing when off** (from a
  check of 0.3.0-beta.0 in the pilot app, 2026-10-17). README "Costs" said the main thread showed "no measurable
  change": that was `0.1.0-beta.3` against the same build with `?genclass=off`, which still loads GenClass's code.
  Costs now puts it next to `0.3.0-beta.0` in the same app against a build without GenClass, on `localhost` with
  options that are not the defaults (first long task about 55 ms longer, load event 73 to 156 ms later at 4× CPU
  throttling, +111.4 KB per page, +117 to 175 MB per process by `top`), each with its own control; the Performance section names the limits `test/bundle.test.ts` enforces, and
  docs/runtime/RESULTS.md §25 has the method (cost only: no recall or FIR applies). The README no longer calls
  `init --telemetry` "explicitly on": as since 0.2.2, it undoes `--no-telemetry` and writes no telemetry option, so
  local hosts stay off. Install has a new "Only in some builds (Next.js)" part: an always-defined `NEXT_PUBLIC_*`
  value in `next.config.ts` and a synchronous `require` of your own module in `instrumentation-client.ts`, so a build
  without GenClass ships none of its code (the weaker `import()` variant installs after hydration); the Next.js
  starter's README links to it. No runtime code, CLI behaviour or model-visible text changed (test/readme.test.ts,
  test/install/cli.test.ts).
- **Docs: when the first visual pass runs, what a stall needs, and a double-tap candidate** (from the same check of
  0.3.0-beta.0 in the pilot app, 2026-10-17). The visual checks' first pass waits for web fonts (at most 3 s), then
  for 500 ms with nothing in flight and no DOM change, under one 10 s cap: about 2 s after `load` on a quiet page,
  about 11.5 s (14.5 s with slow fonts) on a page that is never quiet, such as a `requestAnimationFrame` loop writing
  inline styles; while such an animation runs, incremental and route-change re-checks do not run. `data-genclass-ignore`
  around a decorative animation keeps it out of both waits (and hides taps and inputs inside it from user-action
  recording and analytics). The README said only "loaded 1.5 s after load", API.md gave the fonts wait a 10 s cap,
  and VISUAL.md 8 said a slow read doubles the settle wait (it doubles later persistence waits). VISUAL.md 2.3 and 8
  now also give the as-built deadline when `load` is late: the chunk is imported at the latest 6.5 s after init, the
  1.5 s included (the design's 5 s `load` cap plus 1.5 s gives the same). README and API.md now say what triggers a
  decision about a slow request: `stall`, against latency baselines learned per page load (5 successful completions
  of the signature, then max(4× median, 2× p95, 0.5 s)), else after 10 s in flight; a `delivery` decision is about
  overwriting newer, pending or typed state, so a slow first response with no conflict gets none, by design.
  VISUAL.md section 4 lists `tap-target-swapped` (a second tap landing on a control inserted under the pointer) as a
  candidate that waits for a labelling policy and a clean-page double-tap driver. No runtime behaviour or
  model-visible text changed (two comments in `src/visual/engine.ts`; test/visual-scheduler.test.ts checks that the
  documented delays and caps are the ones `src/visual/start.ts` and `engine.ts` use, and pins the settle wait on a
  quiet page, an animated one, one whose animation is inside `[data-genclass-ignore]`, one with a request in flight
  or one that never ends, and one whose web fonts never load, where the quiet window and the 10 s cap start after the
  3 s fonts wait).

## 0.3.0-beta.4 (2026-10-27)

- **The devtools pill counts measured checks** (`src/devtools/`, VISUAL.md 9.3). The collapsed pill showed only
  interventions and model detections, so a page where GenClass had fixed invisible text, a stuck scroll lock and a
  click block on screen still read "0 · 0". The pill now has a third counter (the scan icon) with the page's measured
  checks, red when there are any, its title saying how many were fixed on screen, and it pulses when a new one arrives.
  With checks and no interventions or detections yet, the panel opens on the Checks tab. Each check card leads with
  the kind in words ("Page cannot scroll", "Page stopped taking clicks", "Invisible text", "Ads covering content"),
  the kind itself beside it. Checks stay labelled "measured", never model findings. Tests: `devtools-checks.test.ts`.
  No model-visible text changed (`situation-v2.3`).

## 0.3.0-beta.3 (2026-10-26)

- **A colour fix stays while its element is out of view** (`src/visual/engine.ts`, VISUAL.md 11.2). The periodic
  re-measure of a `text-invisible` fix hit-tests the element's points; off the viewport there are none, which read as
  a changed background and undid the fix (the demo shop's banner lost its fix as soon as the page scrolled, and did not
  get it back). An element outside the viewport is now left as it is until it is back in view; the 50 ms check after
  applying is unchanged. Likewise while `pointer-events: none` reaches the text (a click block left on `body`): hit
  testing skips it, so the re-measure finds no points, which used to undo the fix (the snow day demo's banner lost its
  fix while "Load road conditions" blocked clicks). Tests: `visual-fix.test.ts`. No model-visible text changed
  (`situation-v2.3`).

## 0.3.0-beta.2 (2026-10-25)

- **Security: a link can no longer raise the mode through `debug: true` or a host that only looks local.** In
  `0.3.0-beta.1`, `0.2.2` and earlier (`0.2.3` carries the same fix; entry added after the release), `debug: true` let a crafted link raise any site: `?genclass=guard|heal` and
  `localStorage.genclass` raised the mode, `?genclass-mode=` raised it too (in `GenClass.init()` and
  `createRuntime()`), `?genclass-aggr=` raised the aggressiveness and `?genclass-sample=1` put a sampled-out session
  into the acting group (a raised mode or acting session also lets visual runtime fixes run where `visual.fix` is
  set). With debug on, a lowering link could even be undone (`?genclass=observe&genclass-mode=heal`). Separately, `?genclass=` treated every
  host telemetry counts as local as a development host, so without debug a link raised production apps on intranet
  bare names, private addresses, `*.internal`, `*.local`, Capacitor (`https://localhost`), Tauri (`tauri.localhost`)
  and Electron (`file:`). Exposed: sites that left `debug` on in production (from `GenClass.init`,
  `window.GENCLASS_CONFIG`, `<meta name="genclass" content="debug">` or `data-debug`), and apps on those hosts. Now
  `debug` is console logging only, as documented. `?genclass-mode`, `?genclass-aggr` and `?genclass-sample` only
  lower, on every host (`?genclass-sample=1` does nothing). `?genclass=` and `localStorage.genclass` may raise the
  mode only on a development host (new `src/devhost.ts`, the visual checks' narrow test moved out of
  `src/visual/start.ts`: http(s) on `localhost`, `127.0.0.1`, `[::1]` or `*.localhost` with an explicit port, or
  `*.test`). Lowering (`?genclass=off|observe|guard`, `?genclass-mode`, `?genclass-aggr`, `?genclass-sample=0`,
  `localStorage.genclass`) works on every host as before; telemetry and its opt-outs are unchanged. The debug-based
  QA recipe (`?genclass-sample=1` with `debug: true`, or `?genclass=heal` with `debug: true`) is gone: set `mode` /
  `sample` per environment, call `rt.setMode()`, or use the devtools overlay. Remaining residual: a production app
  served from a loopback name with an explicit port (an Electron app with an embedded server) counts as a development
  host (THREAT-MODEL T8). No model-visible text changed. Docs: CONTRACT §2 and §13, THREAT-MODEL T8, OPTIONS-SPEC §3
  and §4.2, API.md, README, INTERCEPTION.md (test/mode-switch.test.ts).
- **The dashboard is laid out like Supabase Studio** (telemetry-worker, owner request 2026-10-25; `src/studio.ts`).
  An account is the organization and each app a project: `/account` is the organization's Projects page (search,
  New project, a card per project, Import a dashboard from a private link; Account settings under `#settings`),
  `/account/new` is Studio's Create a new project, and `/account/billing` sits in the same frame. A project has
  Studio's 48px header (the organization and project switchers, Connect, Feedback, a search pill for the command menu
  with Ctrl or Cmd K, help, the account menu), the icon rail that widens on hover (Project overview, Problems, Pages,
  Actions, Activity, Visitors, Health, MCP, Loop, Integrations, Project Settings) and product menus for Problems,
  Visitors and Project Settings. Project overview follows Studio's project home: the name and status, the summary
  and four stats beside the problems chart, usage cards per hour or day, Get connected, the problems that need
  attention, and Getting started until the first event. **Connect** is Studio's dialog with Framework, API Keys,
  **MCP** and Analytics tabs. The **MCP** view sets up `@genclass/mcp` for Claude Code, Cursor, VS Code, Codex,
  Claude Desktop, Windsurf and Gemini CLI, with **Copy prompt** and the configuration, and gives the agent its
  production numbers through an **agent link**: on a private link the page's own address, in an account a new
  private link made with `POST /api/account/projects/<id>/link` (shown once; it replaces any earlier link, which
  stops working; the account's browser session only). Every problem has a **Copy prompt** for a coding agent (what,
  where, the usual fix, the MCP steps that prove it), and every data view copies as **Markdown**. The sign-in pages
  and `/start` keep genclass.dev's own look. Studio's dark tokens with two contrast deviations the tests measure
  (input borders at 3:1, muted text at 4.5:1). No runtime change; no model-visible text changed (`situation-v2.3`).
- **Every path lands on the newest line.** npm's `latest` is still `0.2.2`, so `npx @genclass/runtime init` and
  `npm install @genclass/runtime` give an app the older line without the token, the dashboard, analytics, visual
  checks or the agent link. Now `init` (and `login`, `connect`) prints its own version and the npm dist-tag it came
  from (`Version  @genclass/runtime 0.3.0-beta.1 (npm dist-tag beta)`), asks npm's dist-tags once
  (`npm view @genclass/runtime dist-tags`, at most 3 s; never with `--dry-run`, the new `--no-network`, `--no-token`
  or `--no-telemetry`; nothing when offline) and says when a newer release is on npm, with the command that runs it.
  A project that already has an older `@genclass/runtime` (a 0.2.x from `init` without `@beta`) is upgraded to
  `^<this version>` after the same diff and question, instead of being kept; the plain "install it by hand" hint
  names the version too. Every command the CLI prints, and the console messages that name one (an invalid token, a
  blocked model, the mode and token hints), say `npx @genclass/runtime@beta` while the runtime is a prerelease. The
  READMEs, templates (`^0.3.0-beta.1`), TELEMETRY.md, API.md and the script tags (pinned to `@0.3.0-beta.1`) put the
  newest line first and the stable `0.2.x` as the exception. No model-visible text changed (`situation-v2.3`).
- **Interaction analytics are loud when their code is missing or from another release**
  ([docs/runtime/ANALYTICS.md](../../docs/runtime/ANALYTICS.md) section 4.1). `0.2.x` and `0.3.0-beta.0` ignore
  `analytics: true` without a word (reproduced on 0.2.2; they cannot change). On this line, the script tag's analytics chunk that does not
  load (a self-hosted `dist/` without `analytics/`) warns once per load, `[GenClass] analytics: <url>
  (@genclass/runtime <version>) did not load; nothing is recorded. ...`, with `runtime.analytics.reason` `"error"` as
  before; the tag passes its version to the chunk, and a chunk of another release warns once per page with both
  versions and the install line, and still records (`src/cdn/analytics-loader.ts`, the chunk). Not in the ESM first
  load; the `@beta` console messages above add 16 B gzip to `/auto` and 13 B to the main entry. Under the dashboard's
  copy-prompt button, the Visitors view and the Connect panel name the version analytics need and the app's older
  runtimes.
- **Interaction analytics: visits, where they come from, devices, entry and exit pages, funnels** (inside
  `analytics: true`, off by default; [docs/runtime/ANALYTICS.md](../../docs/runtime/ANALYTICS.md) sections 1.2 and
  3.1, TELEMETRY.md "Visits"). A view's first `interactions` event now names its **visit** (`visit`: 16 random hex
  characters; a visit is page views with no gap over 30 minutes, or until a page load comes from another site or a
  utm link). The view that opens a visit also sends `entry: true`, `ref` (the referring site's host only), `utm`
  (`source`, `medium`, `campaign`, cleaned of ids, at most 40 characters each), `device` (desktop, mobile, tablet),
  `browser` and `os` (families, never the user agent) and `returning` (whether this browser had a visit before). To
  know that, the runtime keeps **one `localStorage` entry while analytics run**, `genclass.analytics.<token>` (the
  visit id, its last time, a visited-before flag); `runtime.analytics.stop()` removes it, and every opt-out keeps it
  from being written. The dashboard's Visitors view adds Sources, Devices (with the collector's country), Sessions
  (visits per day, pages per visit, one-page visits, returning share), Entry and exit pages and **Funnels** (up to 5
  of 2 to 6 routes, defined on the dashboard and counted from the routes each visit went through in order); for an
  app without analytics it is one big "Copy the prompt for your coding agent" button. All of it is in the lazy
  analytics chunk: the first load is unchanged. No model-visible text changed (`situation-v2.3`). The collector needs
  migration `0010_visits_funnels.sql` before it is deployed.
- **`rt.summary().requests`: the requests GenClass saw, per host** (issue 94; [API.md](../../docs/runtime/API.md)
  "Requests in `rt.summary()`"). Counts of the `fetch` and XHR requests of the page load, in total and per host
  (`"same-origin"` or the API's host, 30 at most): `requests`, answers by status class, `network` (no answer),
  `aborted`, `notJson` (a fetch answer read with `response.json()` while the Content-Type is not JSON; the body is never
  parsed for it), `byGenClass`, `pending`, and the latency `p50` / `p95` of the answers that did not fail, from the
  learned baselines. `requests: 0` now tells "GenClass did not see the requests" apart from "it saw them and nothing
  was salient" (a 404 or a non-JSON answer the app's own `catch` handles is counted, not detected). Counted in the
  measured checks' chunk, so it is present wherever the checks run (development hosts by default, `visual: true`
  elsewhere); first load +34 B gzip (the not-JSON flag), within the existing limits. Local only: telemetry does not
  send it (a proposal for that and a dashboard alert waits for the owner,
  [OPTIONS-SPEC.md](../../docs/runtime/OPTIONS-SPEC.md) §4.21); a sink's `summary` record carries the totals only.
- **Measured check `request-stalled`** ([VISUAL.md](../../docs/runtime/VISUAL.md) 3.24). A `fetch` or XHR request
  still pending after `visual: { checks: { stallMs } }` (default 15 s) is reported once as a kind `"check"` finding
  with its method, host and path, how long it waited, and the control the page disabled or marked `aria-busy` when it
  started if that control still is (severity high then). Long polls the runtime learned, endpoints that usually take
  that long, EventSource and WebSocket are not checked. Same rules as the other visual checks: on by default on
  development hosts, `visual: true` elsewhere, report-only, never a situation or model input, nothing sent. It lives
  in the lazily loaded checks chunk: no first-load bytes. Demos: 0 false reports in 120 clean and chaos runs, 11 of 18
  planted 60 s hangs found (polls on a learned schedule are skipped by design; RESULTS.md §23).
- **`init` writes `defer` on the plain-HTML script tag**, so a slow or blocked CDN no longer holds up rendering.
  GenClass then starts after classic scripts without `defer` or `async` (their requests during page load are not
  seen), still before deferred and module scripts; model loading is unchanged (idle after `load`). `--sync` writes the
  blocking tag of earlier versions; existing setups are not changed. `remove` already took out the tag with attributes
  added by hand (`defer`, `async`, `nonce`); that is now tested and said in `remove`'s help.
- **`init` notes when a project looks mostly static** (no `fetch`, XHR, WebSocket or EventSource call in its sources,
  or a plain HTML page with one script): one sentence that GenClass will have little to find there, pointing to the
  visual checks and the page scan, `npx @genclass/runtime@beta scan <url>`.
- **Two measured visual checks: `ad-heavy` and `text-warped`** ([docs/runtime/VISUAL.md](../../docs/runtime/VISUAL.md)
  sections 3.25 and 3.26). `ad-heavy` reports a page whose ad slots (elements whose id or class names an ad slot, the
  AdSense, Ad Manager and Prebid attributes, cross-site frames at a fixed ad size) cover 30% of the page, half the first
  screen, a fixed ad 30% of the screen (the Coalition for Better Ads thresholds), or a full-screen ad on top of the page
  (an interstitial, high). `text-warped` reports text a reader cannot read as text, from line boxes, rects, transforms
  and code points: two lines overlapping by half a line, a line cut mid-way by its overflow box, lone surrogates and
  unassigned code points (half an emoji), mirrored text, text skewed over 20° or stretched 2x, letter spacing of
  0.5 em or more (or -0.2 em and less), and text drawn below 8 px that is still meant to be read. Both are kind
  `"check"`, report only (no runtime fix), run in the lazy chunk's idle slices on the full tier, and never feed the
  model; `CheckKind` gains both. First load unchanged (0 B of first-load code; the lazy visual chunk grows by about
  6.7 KB gzip).
- **Interaction analytics: navigation paths** ([docs/runtime/ANALYTICS.md](../../docs/runtime/ANALYTICS.md) section
  11, TELEMETRY.md "Interaction analytics"). With `analytics: true` (still off by default, still only with the app's
  token), `interactions` events also say how each page view was reached (`nav`: load, reload, back_forward, push, back,
  forward, pop), the previous view's route in the same page load and the ms between (`from`, `fromMs`), the element key
  of the view's first click or keyboard focus on a form field (`first`, `firstMs`), and at pagehide that the page load
  ended there with its routes in order (`exit`, `path`, at most 10). Never text or the referrer; these fields describe
  one page load (visits, above, follow pages across page loads). The console notice now also says "the path between
  them". The dashboard's Visitors view shows the most taken paths, page-to-page steps, page load starts and ends,
  back/forward use, and the first interaction per page.
- **`scan <url>` (alias `audit`): audit any page in one command.** `npx @genclass/runtime@beta scan https://example.com`
  loads the page in headless Chromium through Playwright (resolved from the project, this package or the global
  node_modules, never a dependency) at desktop (1280x800) and phone (390x844) sizes, with the script-tag build
  injected first in observe mode (telemetry off, no model, visual checks on; the runtime's files come from disk on a
  virtual same-origin path, so the only requests are the page's own), runs a check pass, presses Tab four times and
  scrolls to the end like the hosted page check, and prints a score (the hosted check's "Visual bugs" formula) and
  each finding with its count, sizes, element, selector and suggested CSS, worst first. `--json` prints the same
  report (`format: "genclass-scan/1"`) as JSON on stdout only; `--phone` checks the phone size only; `--timeout <s>`.
  Without Playwright's Chromium it prints the line to install it and checks the page on the genclass.dev page check
  instead, saying so (`--hosted` asks for that directly, `--local` never uses it; a loopback or private address is
  never sent). Exit code 0 when nothing is found, 1 when something is, 2 on an error. No runtime code, no telemetry
  and no model-visible text changed. `@genclass/mcp`'s `genclass_scan` tool runs it.
- **`dashboard` prints the link to this app's free dashboard.** `npx @genclass/runtime@beta dashboard` prints the link
  to the dashboard of the app in the current folder: the private link in `.genclass.local` (nothing is contacted),
  else the app's page in the signed-in account (one `GET /api/me`), else the account's apps; `--open` also opens it in
  the browser. `init`'s dashboard notice says what the dashboard shows and how to print the link again, and `whoami`
  and `login` point to the dashboards too. No runtime code, no telemetry and no model-visible text changed.
- **Coding-agent link: snapshots and witnesses that do not depend on arrival order** (`@genclass/runtime/agent`;
  [docs/runtime/AGENT.md](../../docs/runtime/AGENT.md) section 2). `snapshot()` takes up to 1,000 store fields (was 300)
  within 96,000 characters, in an order that does not depend on when they were written (registered stores, then
  discovered component state, then other discovered stores; shallower paths first), and says how many it left out
  (`stateLeft`, `stateTotal`). The final snapshot at page hide is not sent again when the bridge already has it or when it
  would not fit a keepalive request. Snapshots list the lines of ARIA live regions (`live`: status messages, alerts,
  toasts) beside the page text. An `overwrote-newer` witness is no longer recorded for a write that only reordered a
  field's elements or entries (a cache's list of keys re-sorted by arrival), nor for a path the hub's layout re-cut in
  the same write (an object or store that crossed its field limits, so its fields became one or the reverse). Development-only entry: the first load,
  situations, the model and telemetry are unchanged (`situation-v2.3`).

## 0.3.0-beta.1 (2026-10-22)

The second 0.3.0 prerelease, on the `beta` dist-tag (`latest` stays 0.2.2). It adds the coding-agent link
(`@genclass/runtime/agent`, used by `@genclass/mcp` 0.1.0) and carries everything below since 0.3.0-beta.0. No
model-visible text changed (`situation-v2.3`); the default model is still `@genclass/runtime-model@0.2.0`.


- **Coding agents: record, replay and explore (`@genclass/runtime/agent`, new; [docs/runtime/AGENT.md](../../docs/runtime/AGENT.md)).**
  `connectAgent(rt)` in an app's development build connects the page to `@genclass/mcp`, a local MCP server for
  Claude Code and other coding agents. It records the run (user actions; requests by key, `GET /api/search#3`; the
  order their responses were delivered; state writes; errors with their stack and causal chain; two happens-before
  facts as witnesses: a response that overwrote newer data, identical requests in flight from two separate clicks) and
  snapshots the app's state at quiet points. With a schedule (`fifo`, `seeded`, `given`, set by the agent, a test's
  `__GENCLASS_SCHEDULE__` or `?genclass-schedule=`) it delivers responses in that order, optionally slower: the same
  responses, unchanged, each held at most `maxHoldMs` (1.5 s), so a race shows up on a fast machine and replays
  exactly. Without a schedule it holds only a page load's first responses until the bridge's hello (at most 0.6 s);
  `hold: false` turns every hold off; protected requests are never held (unless `holdProtected`). Only on pages served from the developer's
  machine by default; it talks only to a loopback address; it is its own entry (`dist/agent.js`, no imports), so the
  first load stays within its limits (108.54 / 100.40 KB).
  It wraps the runtime's delivery gate and request ignore list while connected and restores both on `disconnect()`;
  nothing it records reaches a situation, a decision, the event log or the model (no model-visible text changed,
  `situation-v2.3`), and telemetry is unchanged. INTERCEPTION.md, THREAT-MODEL.md (T13), API.md, CONTRACT.md §16,
  RESULTS.md section 18.
- **Fix: a reused XHR object could get the next request's response early.** When the app aborted an XHR whose
  completion listeners the runtime held for a delivery decision (guard or heal) and sent a new request on the same
  object, releasing the old, held delivery ran the listeners queued for the new request before its own decision. The
  release now checks that it still belongs to the request it was made for (`src/observe/xhr.ts`). No model-visible
  text changed. Found by the coding-agent link's review.
- **The devtools overlay is in genclass.dev's black design.** `@genclass/runtime/devtools` (and `devtools: true`) now
  uses the site's black ground and raised panels, bone text, the mark's green for what GenClass changed and
  red-orange for the bugs it catches, amber for warnings, square corners and 1px rules without shadows, and the
  current GenClass mark (drawn inline, no image request). It is black by default whatever the page's or the OS's
  theme: `theme` defaulted to `"auto"` before and now defaults to `"dark"`; `"light"` gives the same design on white
  and `"auto"` still follows `prefers-color-scheme`. Type is the system UI font and a system mono stack: the overlay
  no longer names Inter or JetBrains Mono, so a page that declares either as a web font no longer downloads it for
  the overlay. The tab row scrolls sideways instead of hiding Expectations and Now past the panel's edge, and the
  header no longer clips the name. Every view, control and string is the same; no model-visible text changed.
- **Interaction analytics, off by default (`analytics: true`; [docs/runtime/ANALYTICS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/ANALYTICS.md)).**
  An app that sets `analytics: true` with its token also sends `interactions` telemetry events for its dashboard: per
  page view, the route, engaged time (the tab visible, at most 30 s after the last input), scroll depth milestones
  (25 / 50 / 75 / 100 %), and clicks, rage clicks (3 within 1 s on one element) and dead clicks (a link or button
  after which nothing changed within 1 s) per element key. Keys are built from markup only (`data-genclass-name`,
  `data-testid`, a stable id, a link's target, stable class names, a short structural path), never element text;
  nothing is stored on the device and no visitor id exists. Needs telemetry and the token (or a custom endpoint);
  every telemetry opt-out and Global Privacy Control turn it off; `runtime.analytics` reports it and its `start()` /
  `stop()` turn it on after consent and off again. The recording is a lazy chunk (`dist/analytics/index.js`, loaded
  only when an app turns analytics on) with its own passive listeners, outside the event log: no model-visible text
  changed (`situation-v2.3`), and nothing reaches a situation, a decision or the model. First-load cost of the stub:
  about 0.29 KB gzip on `/auto` and 0.27 KB on the main entry (TELEMETRY.md "Interaction analytics", README "Privacy
  and telemetry", API.md, INTERCEPTION.md).
- **CLI copy: the dashboard is free.** genclass.dev's dashboard is free for every app (every plan in
  `billing/plans.json` includes it, with analytics, export and forwarding; there is no trial): `init`'s dashboard
  notice and help, the top-level help and the README say so next to the private dashboard link. A link made by
  0.3.0-beta.0's `init` opens the dashboard. No runtime code and no model-visible text changed.
- **Docs: your own classifier is free; the Individual plan is gone.** genclass.dev has two plans, Free and Enterprise
  (`billing/plans.json`): Free now includes the classifier GenClass trains on your app's traffic, bug reports or
  labelled examples and ships as a private model your runtime loads, and nothing is sold on the site. The README's
  dashboard section and TELEMETRY.md's retention note say so. No runtime code and no model-visible text changed.
- **CLI copy: `login` lists email and password sign-in.** genclass.dev accounts also sign in with an email and a
  password now; `login`'s help, the line it prints with the link, and the README say "Google, email and password,
  GitHub or a passkey". The device flow is unchanged (the browser half signs in; the CLI only polls).
- **Fix: on WASM, the first salient request of a page load was not held on CPUs a little slower than the train
  VM's.** The model's warm-up timed a second, warm pass only on WebGPU (where the first compiles pipelines); on WASM
  `status.latency` came from the first, cold pass. The runtime's estimate before any measured decision (that pass's
  per-token cost × 1,200 tokens + 20 ms) then came to 4-7x a real decision (0.2.2, model 0.2.0, Chromium on the train
  VM): 711 ms against about 160 ms at the VM's speed, 2.0-2.5 s against about 340 ms at half of it. A request is held only when the estimate fits the hold budget (at most 800 ms automatically), so in guard
  and heal the first duplicate submit of every page load went through on a CPU about 15% slower than the VM's. The
  warm-up now times a second pass on every device: `status.latency` comes from it, `status.warmupMs` is still the
  first, cold pass. A load on WASM takes one more warm-up pass (a ~430-token situation, warm). No model-visible text
  changed.
- **Release notes: the npm registry's empty `readme` field.** Since 0.3.0-beta.0 went to `beta`, the registry's
  top-level `readme` for the package (`npm view @genclass/runtime readme`) is empty: the registry empties it on every
  publish to a tag other than `latest` and fills it again on the next `latest` publish, as it does for react,
  typescript, next and vitest. The npm and jsDelivr package pages are not affected; they show each version's full
  README. `.github/workflows/release.yml` now says so. No package contents, runtime code or model-visible text
  changed.

## 0.3.0-beta.0 (2026-10-15)

The first 0.3.0 prerelease, for the `beta` dist-tag (release.yml publishes a prerelease version to the dist-tag
named after it; `latest` stays where it is until the owner moves it). No model-visible text changed: the situation
text is still `situation-v2.3` and the default model is still `@genclass/runtime-model@0.2.0`.

### What changes when you upgrade from 0.2.x

- **App tokens and dashboards:** a page with `token` set also feeds that app's private dashboard on genclass.dev
  (below); the token and `fn` are sent only then.
- **Telemetry sends more kinds of events and counts, with or without a token** (nothing new about the page itself;
  TELEMETRY.md): a `detect` event for each of observe's possible detections, with `tier: "possible"` (on by default
  in observe; 0.2.x sent no `detect` event below the report gate); `summary.counts.possibleDetections`;
  `summary.telemetry.decisionRecords`, `decisionsSampledOut` and `decisionsCapped`; a `model` event right after
  `session` when the model was skipped (the device floor) or failed before telemetry started; and `decision` and
  `detect` records for situations deferred while the model loaded or the tab was hidden, which 0.2.x dropped, with
  the page path at their trigger. It sends less elsewhere: routine decision records are sampled and capped (next
  bullet), a path segment holding an `@` (an e-mail address) is sent as `:id`, and URLs in model error text as
  `<url>`.
- **Detections are never sampled or capped in telemetry.** Only routine decisions (top diagnosis `expected`, nothing
  acted) are thinned, to one in four and at most 200 per page load (Telemetry, below).
- **No model on devices reporting 2 GB of memory or less, or on Save-Data connections** (`model.loadIf` default;
  `loadIf: () => true` restores loading everywhere). Such a page observes without a model, detects nothing and says
  why, in the console and in telemetry.
- **`init` creates a project** (a dashboard) after you approve its diff, unless you pass `--no-token`,
  `--token <gc_...>`, `--no-telemetry` or `--dry-run`.
- **Stored learned state from 0.2.2 is discarded once** (a new format, tagged with the runtime version). In a default
  install nothing is stored; transition profiles are stored only with `learn.persist`, as before.
- **`model.inlineFallback: false` now skips the model** when the worker cannot be created or does not come up
  (`status.state` `skipped`, reason `worker-unavailable`); 0.2.x ignored the option and ran the model inline on the
  main thread. The default (`true`) is unchanged.
- **Guard and heal no longer retry a `fetch(new Request(...))` whose body is over 64 KB** (`retry` is not offered
  for it): 0.2.x kept a second copy of every such upload in memory to make it replayable. String, form, Blob and
  BufferSource bodies passed in `init` are unchanged (Defaults, footprint and fixes, below).
- New and opt-in: vendor-neutral sink adapters that keep the records on your side (`@genclass/runtime/sinks/console-json`
  and `/webhook`, `init --sink`), flow expectations (`learn: { expectations: true }`), `protect()` and
  `scope: "functions"`, and genclass.dev accounts with the CLI's `login`, `connect`, `whoami` and `logout` (`init`
  asks whether a new app goes into a signed-in account).
- **No Sentry, PostHog or Datadog adapter.** The vendor adapters that were in development for this release are not
  part of the free runtime. On Pro, the GenClass collector forwards detections to Sentry, PostHog, Datadog, Slack
  or a signed webhook once you turn it on (https://genclass.dev/pricing); the runtime has no adapter. A page config that names `sentry`, `posthog` or `datadog` gets one
  console warning that says so, and nothing else happens; `init --sink sentry` stops with a usage error that says the
  same.
- **The webhook adapter, if you add one, caps repeats and sends evidence by default.** Unlike telemetry, it forwards
  at most 10 records per bug signature per page load (`maxPerSignature`, `0` for no cap), a sink's `sampleRate` below
  1 can drop detections, and it sends the redacted evidence (console line, subject, timeline, which can hold short
  fragments of typed input) to the URL you configure unless you pass `evidence: false`.
- **Measured visual checks, on development hosts by default** (Measured visual checks, below): `visual` defaults to
  `"local"` with `GenClass.init()`, `/auto` and the script tag, so on `localhost`-style hosts with a port, `*.test`
  names and wherever the devtools overlay mounts, the page gets `[GenClass] Check (measured): ...` console lines, and
  an app's `report` function and `rt.on("report")` listeners receive reports of the new kind `"check"`. Off
  everywhere else and in `createRuntime()`; `visual: false` turns them off. They send nothing in telemetry, reach a
  sink only when its `kinds` lists `"check"`, and change the page only with `visual: { on: true, fix: true }` in guard
  or heal mode.
- **Observe reports more** (below). What an app wired to `rt.on("detect")`, `rt.on("report")` or `report: fn`
  receives is unchanged by default: likely detections only, as in 0.2.x. New: "possible" detections on
  `console.debug`, in the devtools, `summary()` and telemetry (to your listeners and report function only with
  `detect: "possible"`, to a sink only with `possible: true`), and situations from while the model loads or the tab
  is hidden, decided once it can and reported at the possible tier at most. `detect: "likely"` turns off both.
  Three fixes can add likely reports, false ones included, at a rate not measured yet, and `detect: "likely"` does
  not turn them off: overwritten writes now decided in observe on slow devices, the body-wait fix and the idle-unload
  fix (below). Guard and heal act exactly as before, except with `model.unloadAfterIdleMs`: they act again after the
  model reloads, where 0.2.x stopped for good after the first unload.

### Observe-mode detection: a "possible" tier, and no blind windows

No model-visible text changed (`git diff` of `src/situation` is empty) and no rule maps a fact to a diagnosis: the
tiers are thresholds on the model's own output, the rest is when a situation is decided.

- **Two detection tiers** (`InitOptions.detect`, `Decision.detection`). *Likely*: the top diagnosis is not `expected`
  and its probability reaches the report gate (`gates().report`: the aggressiveness profile's value from the model
  meta, 0.90 at balanced with model 0.2.0), as before. *Possible* (new): at least the eager profile's report value from
  the same meta (`gates().possible`, 0.70) and below the report gate. On by default only where the effective mode is
  observe and the app set no `policy.thresholds.report`; `detect: "likely"` turns it off (also as a meta tag or
  `data-detect` key), `detect: "possible"` on in guard and heal too (reporting only: no action gate reads either
  tier). A likely detection prints exactly as before. A possible one prints the same line plus ` (possible)` with
  `console.debug` only (hidden at Chrome's default console level; repeats fold per tier), shows as a dimmed devtools
  card left out of the badge counts and without the pill's pulse, is counted in `summary().possibleDetections`
  (`detections` keeps the likely ones), and is on `rt.on("decide")` with `detection: "possible"`. It reaches
  `rt.on("detect")`, `rt.on("report")` and a `report` function only when `detect: "possible"` is set explicitly, and
  sinks only with `possible: true` (`SinkRecord.detection`; the adapters take `possible` too; plain function sinks and
  sinks by name never get them). Telemetry: the same `detect` event with `tier: "possible"` (absent on likely ones),
  and `summary.counts.possibleDetections`; nothing new about the page. Expected effect, from measurements already
  made for the 0.2.0 profiles (eager vs balanced on held-out real apps: stale 30 → 45%, broken 6 → 13%, duplicate
  75 → 77%), and what is not measured end to end: docs/runtime/RESULTS.md §11. The 0.2.0 fit held eager-profile
  detections (likely and possible together) to at most 5% (real apps) / 6% (simulated) false per clean decision,
  against 2% / 3% for balanced; the share of possible detections that are false is not measured and is expected to
  be well above the likely tier's.
- **`explain()` and the devtools use the same gate as the "detect" event.** Both read the tier recorded with the
  decision; the devtools backfill (a panel opened after the fact) used a fixed 0.6 before, so it listed decisions
  that were never reported (0.6 to 0.9 at balanced) and missed reported ones under a report gate below 0.6.
- **Situations raised while the model loads are decided once it is ready** (observe, where the possible tier is in
  force). Until now, a page view's salient situations while the model loaded (about 4 s in production) were dropped
  before triage, uncounted; the ones before the idle preload started were counted as failOpen `not-ready`, and the
  first of them started the load. Now a salient situation is built at its trigger (the same text, at the smallest
  automatic situation budget while the device is not known yet) and kept, at most 32 (the oldest dropped, counted as
  failOpen `not-ready`), then decided in order as a background decision with a detection-only deadline (30 s from
  its submission), after any fresh decision. A lazy model starts loading at the first one. A deferred decision never
  acts: it is gated as observe whatever the mode is by then, and dropped (counted) if its subject is no longer in
  observe. **Its detection is reported at the possible tier at most** (a likely one is recorded as possible), until a
  cold-start and hidden-tab clean run measures the false-report rate of these late decisions (RESULTS.md §11). Its
  telemetry decision record carries the page path at its trigger, not the page it was decided on. Guard and heal do
  not defer and, as before 0.3.0, do not build situations while the model loads.
- **Hidden tabs (observe, where the possible tier is in force):** salient situations raised while the tab is hidden
  are built at once and decided when it is visible again, in order (the same queue of 32; a dropped one counts in
  `summary.model.hiddenSkipped`), at the possible tier at most. A hidden tab never starts loading or reloading the
  model: the tab becoming visible does (OPTIONS-SPEC §4.18 counts hidden time as idle). Before, observe skipped them
  like guard and heal still do (OPTIONS-SPEC §5.1); `detect: "likely"` keeps that.
- **Fix: with `model.unloadAfterIdleMs`, detection stopped for good after the first idle unload.** The "unloaded"
  state was not consultable, so nothing ever asked for the model again. Now the next salient situation in a visible
  tab reloads it (OPTIONS-SPEC §4.18), as does the tab becoming visible with deferred situations waiting: in observe
  that situation is decided once the model is back, in guard and heal it fails open and the next one is decided (so
  guard and heal act again after the reload). The reloaded model is idle-unloaded again later.
- **Fix: a response body slower than 100 ms hid pending-change and typed-text overwrites in observe.** A delivery
  whose only conflicts were a pending local change or text the user typed was settled as not salient when its body
  wait ran out, which covered its writes: neither the delivery nor the write was decided. Now, where those writes
  cannot act (observe), the delivery stays salient and undecided, as when the app writes before the body, so its
  writes get their own decisions. Guard and heal still decide such a delivery without its body.
- **Observe computes overwritten writes on slow devices.** The queue skipped a superseded decision (the write was
  overwritten before the model got to it) whenever decisions took over 300 ms, which is most single-thread WASM
  devices, to keep a fresh held item from waiting behind it. Nothing is held in observe, so there it is computed now;
  guard and heal keep the skip.
- **Priority aging in observe:** a queued decision gains one priority level per second it waits, up to the background
  level, so error and transition decisions (priority 0) go before newer writes instead of waiting out their deadline
  in a burst. Still 30 model evaluations a minute (`model.maxDecisionsPerMinute`); the provider timeout (10 s) also
  bounds the longer deadline of deferred situations.

### App tokens, dashboards and function-specific protection with `protect()`

Each web app can have a token that groups its diagnostics under a private dashboard on genclass.dev, and GenClass can
be pointed at a few functions instead of the whole app. No model-visible text changes (`scope: "functions"` changes
which subjects are decided, never what the model reads about one). Without a token, neither the token nor `fn` is
sent; what telemetry adds in 0.3.0 with or without one is under "What changes when you upgrade", above.

- **`InitOptions.token`** (also `data-token`, `<meta name="genclass" content="token=...">` in `<head>`,
  `window.GENCLASS_CONFIG.token`): `gc_` + 22 letters or digits (`TOKEN_PATTERN`, `isValidToken` exported). Sent as
  the telemetry batch envelope's top-level `token`; `runtime.telemetry.token` reports it. A malformed token logs one
  console warning and is ignored; never throws. It does nothing while telemetry is off: on a local host the console
  says so once (local hosts feed a dashboard only with an explicit `telemetry: true` or telemetry options object),
  otherwise only with `debug: true`. Opt-outs and Global Privacy
  Control still win. With a token, the telemetry console notice says the diagnostics also feed the app's dashboard.
  `token` and `scope` are fixed when GenClass starts: `GenClass.init({ token, scope })` on a runtime that `/auto` or
  the script tag already started is ignored with one console warning that says where to set them
  (`window.GENCLASS_CONFIG`, the meta tag, `data-token` / `data-scope`); before, only a different `mode` warned.
- **`protect(name, fn)`** (named export, `GenClass.protect`, and `window.GenClass.protect` on the script tag): returns
  a function with the same signature whose calls run as an operation named `name` (like `runtime.op`), so the
  requests, state writes, timers and errors it causes are linked to it. `this`, arguments, return value and thrown
  errors pass through; sync stays sync; an async function's promise is replaced by one that settles the same way;
  other thenables are returned untouched. Safe to wrap at import time: without a runtime it calls `fn` directly.
- **`InitOptions.scope`**: `"app"` (default, unchanged) or `"functions"`: the runtime raises decisions, and asks
  standing questions (`runtime.question()`, plugin `questions`), only for activity inside protected functions;
  everything is still recorded as context, and `runtime.ask()` / `runtime.decide()` are still answered everywhere.
  Also `data-scope` / `scope=` in the meta tag. Test: for an async function, `protect()` and `runtime.op()` give a
  byte-identical situation.
- **`Decision.fn`**: the outermost protected function in the subject's cause chain (the name the app chose, at most
  80 characters), also on a held subject's answer that arrives after the hold budget. Telemetry `decision` events
  carry it as `fn` **only when the app set a token** (it feeds that app's dashboard); a label that looks like data
  (an e-mail address, a URL, 4+ digits in a row, 12+ hex digits) is sent as `[redacted]`.
- **`init` can create a project**: after you approve the diff (or with `--yes`), `npx @genclass/runtime init` calls
  `POST https://genclass.dev/api/projects` with the `name` from `package.json`, writes the token into what it adds
  (`genclass.config.*`, `data-token`, or the Astro meta line), prints the private dashboard link and saves both in
  `.genclass.local` before writing anything else (git is asked whether it is ignored; if not, it goes into the
  project's `.gitignore`, created inside a git repository when missing; `remove` keeps the file and that line). A
  file init cannot write still leaves the link saved and printed, with how to retry. Nothing is sent when you decline,
  when there is no terminal and no `--yes`, with `--dry-run`, `--token <gc_...>`, `--no-token` or `--no-telemetry`,
  or when the project already has a token. A network failure or HTTP error warns, sets GenClass up without a token
  and points to https://genclass.dev/start. Running `init` again reuses the token; on a setup made without one it
  never creates a project as a side effect (pass `--token`).
- **Accounts in the CLI: `login`, `connect`, `whoami`, `logout`** (no new dependencies; Node 20 or later).
  `npx @genclass/runtime login` signs in with the device flow (RFC 8628): it asks for a code with
  `POST /api/device/code { client_name: "genclass-runtime <version>" }` (the approval page shows that name and the
  account page labels the session with it), prints the code and `https://genclass.dev/login/device?code=...`,
  opens the browser when it can (not over SSH, not without a display, not with `--no-browser`; it goes on either
  way), polls `POST /api/device/token` at the interval the server gives (5 s more after each `slow_down` or HTTP
  429, or the longer interval a `slow_down` names), and stops on approval, denial or expiry. Ctrl-C stops it and
  saves nothing (exit 130). The CLI session (`gcs_...`) is saved as `{ host, access_token, account, created }` in
  `$XDG_CONFIG_HOME/genclass/credentials.json` or `~/.config/genclass/credentials.json` (Windows
  `%APPDATA%\genclass\`), mode 600 in a directory with mode 700, and is only used for the host it was made for.
  Inside an app's folder `login` then asks whether to connect the app; `connect` does that alone: it picks one of the
  account's apps (`GET /api/me`; `--app <id|name>`) or a new one named after `package.json` (`--name`), created
  with `POST /api/account/projects` only after you approve the diff, and writes the token with init's own edits
  (a setup init made gets it in place; a new one is set up as by init; a hand-written one gets the snippet printed,
  nothing edited). An app init created with a private link can be added to the account instead
  (`POST /api/account/projects/claim` with the link from `.genclass.local`, and only when the link belongs to the
  host the session is for: with `GENCLASS_HOST` set elsewhere, a genclass.dev link is not sent), keeping its token; when genclass.dev
  refuses (the dashboard belongs to another account, or the link is unknown) `connect` says so and how to give the
  folder a new app instead (`--name`), and changes nothing. An app in an account
  has no secret link, so nothing goes into `.genclass.local` for it. `whoami` prints the account and its apps;
  `logout` calls `DELETE /api/account/sessions/current` and deletes the file. `--yes` skips the questions;
  `connect --dry-run` reads the account's app list (`GET /api/me`) and creates and writes nothing.
- **`init` with a saved session** asks, before anything is sent, whether the new app goes into the account
  (`--yes`: it does; no: a private link as before). Without saved credentials `init` is unchanged. A
  `GENCLASS_HOST` environment variable (an origin; plain http only on loopback hosts) points every command at
  another server, for tests and a local `wrangler dev` only, and every command prints it when set. Questions now
  take answers typed ahead, and Ctrl-C at a question exits with code 130. Tests: `test/install/account.test.ts`
  against a fake genclass.dev (`mock-account.mjs`, with the worker's own formats and error answers), and
  `telemetry-worker/test/auth.test.ts` runs the CLI's request functions against the real worker.
- **Accounts on genclass.dev** (the server side, `telemetry-worker/`; deployed separately from this package, see
  `telemetry-worker/README.md`). Sign up and sign in at `https://genclass.dev/signup` and `/login` with a passkey
  (WebAuthn, verified with WebCrypto and no dependencies), Google (OpenID Connect) or GitHub, each provider shown
  only once its client is configured. A Google or GitHub identity joins an existing account only through "Link" on
  `/account` while signed in, never because an email matches. `/account` lists the apps (project key, last event,
  dashboard link, whether a private link still opens it, with Turn off), adds an existing private-link dashboard
  (at most 200 apps an account, created or added), lists passkeys, browser sessions and CLI sessions with Revoke and
  "Sign out everywhere else", and deletes the account. Removing a passkey signs out every other session.
  An app's dashboard in the account (`/account/apps/<id>`) shows a Connect panel until its first event arrives: the
  project key with a copy button, `npx @genclass/runtime login`, the `GenClass.init({ token })`, `data-token` and
  meta snippets, and a status line that checks every 5 seconds; until this release is on npm it says first that
  keys and `login` are not published yet. `/login/device` approves or denies a CLI sign-in; only a signed-in visitor
  learns whether a code is live, and only the CLI's own name (`genclass-runtime <version>`) is shown as the
  requester. A CLI session can read the account's apps, create and add apps and end itself, nothing more.
  Private-link dashboards and `/start` keep working without an account.
- **Dashboard counts** (the server side, `telemetry-worker/`, deployed separately): page loads, decisions,
  detections, actions and the loss counters come from each page load's cumulative summary, so a repeated or split
  batch and sampled or capped decision records are counted once and exactly. A `detect` event with
  `tier: "possible"` counts as a possible issue (Fig. 2, its own cards and a Possible column), exact from
  `summary.counts.possibleDetections`, never as a detection; a `detect` without a tier is a detection, as from
  earlier runtimes. docs/runtime/RESULTS.md §12. This needs the worker from this release on genclass.dev: the one
  before it counts every `detect` event, possible ones included, as a detection, takes decisions from the records
  that arrived (too few once routine ones are sampled) and keeps those aggregates 90 days. So the worker, and the
  maintainers' admin aggregates (`site/`), are deployed before this version is published (release.yml, "Before you
  push the tag").
- **Not done:** a per-function mode (`protect(name, fn, { mode })`).
- **Cost:** about +1.8 KB gzip on each first load (CI run 38436014497); the release's total is under "First-load
  size" below.
- **Privacy:** TELEMETRY.md ("App tokens and dashboards") and PRIVACY.md ("Dashboards for website owners") describe
  the token, the `fn` field, what `init` sends to create a project, how long project records are kept and who can
  see dashboard data. Dashboards show counts, hostnames, routes, function names and versions, never situation text.
  PRIVACY.md ("Accounts on genclass.dev") and genclass.dev/privacy list what an account stores: the email as typed
  or as Google returned it and whether it is verified, passkey public keys, the Google `sub` and the GitHub id and
  login when used, session records (a hash, times, the CLI's name) and the apps it owns. An account changes nothing
  the runtime sends.

### Telemetry

- **Telemetry volume is bounded per page load; detections are never dropped; counts stay exact.** Every model
  decision used to be sent as a `decision` record (up to 30 a minute with the built-in model, for as long as a tab
  stayed open). Now every detection is sent, with its `decision` record, never sampled or capped, and so is every
  decision whose top diagnosis is not `expected` (near-misses below the report gate too), that ran an action, was
  vetoed or would have acted in shadow mode. Only routine decisions (top diagnosis `expected`, passive action) are
  thinned: one in four is sent (`telemetry.decisionSample`, default `0.25`, drawn from a mixed hash of the session
  and decision ids, so every page sends close to that share), and no routine records after 200 in a page load
  (`telemetry.maxDecisions`). `summary` events still count every decision, detection, action and veto, and their
  `telemetry` block adds `decisionRecords`, `decisionsSampledOut` and `decisionsCapped` (counts; the two settings
  themselves are not sent). Summaries are not capped: one about every minute while decisions continue, so the exact counts keep
  arriving after the cap (about 40 KB an hour). This narrows what is sent; nothing new about the page is sent.
  Measured in CI for one page over a simulated hour at 30 decisions a minute (scripted decisions, not the model;
  situation text off; the release candidate's runs 38485063587, 38485289326 and 38488753971, and 38471973596 with
  the detection tiers): all routine, 250.9 to 252.2 KB in 157 to 167 requests (61 summaries, 40.7 KB; which routine decisions are
  sampled follows the random session id); every decision a detection, 2,068.5 KB in 361 requests, the same as with
  every record (TELEMETRY.md, "Volume"; docs/runtime/RESULTS.md §10).
  (API.md also had `include.situation` defaulting to true; the default has been false since 0.2.1.)
- **A 429 is a back-off, not a failure.** 0.2.2 stopped a page's telemetry after 3 failed requests in a row, and an
  HTTP 429 from the collector's per-address limit counted as one, so pages behind a busy shared IP (an office or
  campus network) could go silent for good, detections included. Now a 429, or a 503 with a `Retry-After` the page
  can read, puts the refused batch back at the front of the queue and pauses sending for 30 s doubling per back-off
  in a row, or the `Retry-After` (seconds) when it is longer, never more than 5 minutes (page exit still sends by
  `sendBeacon`); it is not a strike. After 8 back-offs in a row (about 27 minutes) a refusal counts as a failure, so
  a collector that keeps refusing still stops the page after three more. Network errors, other statuses and a 503
  without a `Retry-After` count toward the stop as before; a `Retry-After` on them is ignored. When the 1,000-event
  queue is full, the oldest routine decision record makes room, so a detection and its record are never the events
  dropped while one is left. The default transport puts the HTTP `status` and a readable `retryAfterMs` on its
  error; a custom transport can do the same (`TelemetryTransport`).
- **A page the device floor skips still reports why.** Its `session` event says `modelState: "skipped"`, and a
  `model` event with the reason (`device-memory`, `save-data`, `loadIf`) follows it; before, the reason was only in
  the console line, because the model never changed state after telemetry started.
- **Telemetry: model error text carries no URLs.** This version also records the Worker
  constructor's exception in `status.workerError` (see `inlineFallback` below; before, nothing was recorded), and a browser's text
  for it can name the worker script's URL and the page's origin (a Content-Security-Policy or cross-origin
  `SecurityError`). Telemetry replaces every URL with `<url>` in the `model` event's `workerError`, `error` and
  `attempts[].error` and in `model-error` messages (a `ModelNotReadyError` refusing the inline fallback quotes the
  worker's error), for that and for the errors a worker reports before it comes up; `status.workerError` and the
  console warning keep the full text.
- **Telemetry: a page path segment holding an `@` is sent as `:id`.** The `route` on `session` and `decision`
  events replaced only id-like segments (numbers, UUIDs, long hex or tokens, slug ids), so `/users/alice@example.com`
  was sent as it is, kept by the collector and shown among an app's top routes; now any segment with `@` or `%40`
  (an e-mail address, a handle) is `:id`, as in sink records. A name or username in a segment without an `@` is still
  sent (docs/runtime/THREAT-MODEL.md T5). Not model-visible: the situation text and `util.ts` are unchanged.
- **Disclosed:** the app token in every batch of a page that sets one, `fn` on its `decision` events, and the
  project `init` creates (the `name` from `package.json`) are approved by the owner for 0.3.0 and described in
  TELEMETRY.md, PRIVACY.md, both READMEs and the console notice. What is new with or without a token (the possible
  tier's `detect` events and count, the `summary.telemetry` record counts, the skipped-model `model` event and the
  records of deferred decisions; "What changes when you upgrade", above) is counts and tiers of the runtime's own
  decisions, nothing about the page, and is described in TELEMETRY.md, PRIVACY.md and both READMEs.

### Reports where developers look: sink adapters

- **Findings reach the developer's own side: vendor-neutral sink adapters.** In production the `[GenClass]` console
  lines print in your users' browsers; `@genclass/runtime/sinks/console-json` and `/webhook` (both in
  `@genclass/runtime/sinks`) forward every detection, intervention, undo, breaker trip and runtime error as well: one
  JSON line per record on the console, for a log shipper; batched POSTs of
  `{ schema: "genclass-sink/1", version, records }` to a URL you configure by `navigator.sendBeacon`, else `fetch`
  keepalive (at most one POST per idle-time delivery round, or per `flushMs` window with a `clock`). No new
  dependency, and neither ever throws. They send only the record the runtime built: kind, diagnosis, probability,
  action, route, session tags and the redacted evidence (the console line, subject and timeline, URL query values as
  `…`; timeline lines can hold short fragments of app data, as the console does). `evidence: false` on either sends
  the structured fields only. Never the situation text, bodies, headers or cookies. Separate entries, never in the
  first-load bundle. The webhook caps repeats of one bug at 10 per page load (`maxPerSignature`); a bug's signature
  treats op ids, numbers and id-like path segments (UUIDs, hex, tokens, slug ids, emails) as one, so one bug on many
  orders is one cap. It sends at most 50 records and 32,000 UTF-8 bytes per POST and at most one POST per round (the
  browser's 64 KiB keepalive budget is shared with the app's own beacons); the rest waits for the next round, at most
  500 records wait, and on page hide one batch goes (the session summary first) and the rest is dropped.
- **Sentry, PostHog and Datadog: not in the free runtime.** The adapters for those tools that were in development for
  this release (`@genclass/runtime/sinks/sentry`, `/posthog`, `/datadog`, with `init --sink sentry` detecting an
  npm-installed SDK and passing it in) are not part of it and were never published. On Pro, the GenClass collector
  forwards detections to those tools once you turn it on (https://genclass.dev/pricing). The runtime has no adapter, export or CDN file for them. A page config that names `sentry`, `posthog` or `datadog` (any
  case, with or without an option) gets one console warning for them all, "Ignored sink sentry: Sentry, PostHog and
  Datadog forwarding is not in the free runtime: https://genclass.dev/pricing", and
  nothing is loaded or sent for those names; `init --sink sentry` is a usage error that says the same, and `init`
  suggests no sink for a project that depends on those SDKs.
- **Sinks by name, with no code:** `window.GENCLASS_CONFIG = { sinks: ["webhook:/genclass"] }`,
  `<meta name="genclass" content="sink=webhook:/genclass+console-json">`, `data-sink="webhook:/genclass,console-json"`
  on the script tag, and `npx @genclass/runtime init --sink webhook:/genclass` (repeatable; written to the option file,
  the tag or the Astro meta line; `remove` takes it out). `console-json:noevidence` (`--sink console-json:noevidence`)
  prints the structured fields only. The names become one proxy sink that queues records (at most 200) and loads the
  adapters on the first record, never before (a page with `?genclass=off`, or one that reports nothing, fetches none);
  the name table and the adapters are lazy chunks of `/auto` and come from the CDN for the script tag, so only the
  proxy is in the first load. A `webhook:<url>` is made absolute at init and only its own endpoint (origin and path) joins `requests.ignore`
  (`webhook:/collect` never hides `/collections`); from a `<meta>` tag it must be same-origin, like the model URL (a
  cross-origin one is ignored with one warning; THREAT-MODEL T8), and `init` says so for an absolute webhook URL on
  Astro. A string passed to `GenClass.init({ sinks })` directly is now ignored with one warning that names the fix
  (before, every record failed with "a sink failed: … is not a function", reported at most once a minute). Turning
  page-config sinks into options never throws into the app (it runs before `GenClass.init`'s own guard, while `/auto`
  is imported): a `requests.ignore` that is not a list stays as written, for `GenClass.init` to report as it would
  without sinks, and any other failure is one warning.
- **Security: the same-origin check on meta-tag URLs resolves them as the browser does.** A model, ORT or webhook URL
  in `<meta name="genclass">` is now resolved with the WHATWG URL parser against the page and `document.baseURI`, so
  `/\evil.example/`, a tab inside `//` or an injected `<base href>` no longer pass as a same-origin path (the 0.2.2
  check let them through for model and ORT URLs too).
- `SinkRecord.route`: the page path the subject's operation was created on, normalised as telemetry sends it (id-like
  segments and segments holding an `@`, such as an e-mail address, as `:id`; at most 200 chars).
- Both adapters send the evidence (the console line, subject and timeline) by default, while a sink you write
  yourself still gets it only with `evidence: true` (`SinkObject.evidence`, default false). `evidence: false` (or
  `console-json:noevidence`) turns it off per adapter.
- The console default (`report: "console"`) is unchanged. No model-visible text, no telemetry change.

### Flow expectations (opt-in): learn what each action usually does, report the step that did not happen

**Off by default** (`learn: { expectations: true }` turns it on) until its false-report rate on correct apps is
measured (docs/runtime/RESULTS.md, "Flow expectations": the demos' clean-trial gate has not been run). Off, nothing
is learned, stored or reported, and its code is never loaded: `src/learn/flows.ts` is a lazy chunk the runtime
imports on the next task after init (a 0 ms timer on the injected clock), only when the option is on, so it adds nothing to the first
load (the script-tag file carries it inline). Activity before it loads is not learned.

A deterministic, reporting-only layer (`docs/runtime/EXPECTATIONS.md`). For every user action on a route (click,
submit, change, Enter; never typing) the runtime learns which requests it starts and how soon, which request follows
which, what each response's handler writes, where the page navigates and how long the flow settles. Once a step
was seen in at least 95% of 20 or more observations over 3 or more visits (8 or more in one page load when nothing
is stored), a flow in which it did not happen is
reported: a click that sent nothing within its learned deadline, a follow-up request that never came after its
predecessor answered, a response whose handler wrote nothing, a navigation that did not happen, and a request still
waiting past twice its p99 latency. The model is never consulted for these and nothing acts on them in any mode. No model-visible
text changed (no new fact, trigger or situation text).

- `Report.kind "expectation"` with `Report.expectation` (the learned counts); `rt.on("expectation", fn)`; sink
  records of kind `expectation` (counts and signatures, no page text), which reach a sink that forwards every kind
  (a function, `{ send }` without `kinds`, the webhook and console-json adapters) only while the layer is on, and
  never a sink whose `kinds` leaves `"expectation"` out; one console line per deviation
  in the usual style, with a collapsed group; folded repeats as for every report. `report: "interventions"` prints
  none.
- `rt.learned()`: whether the layer is on (`expectations`), the learned flows (current route first) with their
  steps, counts, shares and delays, the recent deviations and the learned relations. Devtools: an **Expectations**
  tab shows the same, and says how to turn the layer on when it is off.
- `learn.expectations` (default false), `learn.minSupport` (8 while every observation is from this page load, 20
  once stored ones count; a number sets both), `learn.minShare` (0.95), `learn.minSessions` (3 when learned state is
  kept in localStorage, else 1; a reload in the same tab is not a new session) and `learn.maxBytes` (200,000).
- A step reported missing is not expected again until it is seen again (`missed` in `rt.learned()`), so an app whose
  behaviour changed gets one line, not one per visit; a flow's counts are halved when it reaches 64 observations; a
  run of hanging requests of one signature is one `response` line until one of them answers.
- False-positive controls (EXPECTATIONS.md §3), all learned counts or properties of the request: a step is
  checked only on the branch of the handler it was learned on (the same set of fields written: a submit that showed
  a validation error and sent nothing is not a gap); a repeat of the action within a page load is held to what
  earlier repeats did; only a request that changes data (not GET, HEAD or OPTIONS) is expected to start or to write
  after its answer; an answer with status 400 or above is no missing write and no predecessor of a follow-up; a
  request with the signature started from anywhere since the action counts as sent; a write that left the value as
  it was counts as handling the answer; an action repeated while its flow is open (a stepper) opens nothing and its
  open flow's writes are not checked; a flow whose page was left for another action is neither learned nor
  reported; deadlines have a 1 s floor.
- Skipped while the page is hidden or offline or the runtime is paused, for requests under `requests.protect`, on
  routes with `mode: "off"`, for the second click of a double click and for disabled controls (the DOM observer now
  records `UserAction.data.disabled`; not model-visible). The layer runs inside `try/catch` and never throws into
  the app.
- First-load size: see the package README "Costs" (measured by `test/bundle.test.ts` in CI). Telemetry does not
  send expectation reports (TELEMETRY.md's event table is unchanged).

#### Learned flows are stored (with the layer on); transition profiles only when asked

With `learn.expectations` on and `learn.persist` unset, the learned flows (reporting only) are kept per origin in `localStorage` under
`genclass:learn`; transition profiles, which the model reads, stay in memory as before (CONTRACT §4), so what
reaches the model in a default install is unchanged. `true` / `"local"` stores both in localStorage, `"session"`
both in sessionStorage, `false` nothing. Nothing is stored by default in jsdom or happy-dom (an app's unit tests) or
when storage throws (then learning stays in memory with this page load's thresholds). The stored value carries a
format number and the runtime version and is discarded, never migrated, when either or `learn.version` (default
`session.tags.release`) changes; the 0.2.2 value is discarded too. It is capped at `learn.maxBytes` (the stored copy
only; a cap below its header removes it), saved 5 s after a change, when the page is hidden or unloads and on
`rt.destroy()`, checked field by field and against the learner's bounds when loaded, and cleared (with a pending
save) by `rt.learn.clear()`. What is stored: request signatures, routes and field names (id-like path segments and
keys normalised; other path segments and map keys as they are), counts, delay samples and branch hashes; user-action
labels only as hashes (transition profiles of user actions, when stored, under `user#<hash>`), never values. A tab's
sessionStorage keeps its session ordinal (`genclass:learn:session`) so a reload is not a new session. The storage
observer does not record the runtime's own writes.

### Defaults, footprint and fixes

- **A device floor by default.** `model.loadIf` now defaults to `{ minDeviceMemoryGB: 4, saveData: "skip" }`: the
  model (about 13 MB downloaded on a first visit and 190 to 280 MB more renderer memory while it is loaded, README
  "Costs") is not loaded on devices whose `navigator.deviceMemory` is under 4 GB, which, as the value is quantised
  to powers of two, means exactly the devices reporting 2 GB or less, nor on Save-Data connections (before:
  Save-Data only made the load lazy). The runtime then keeps observing without a model (`status.state`
  "skipped", reason `device-memory` / `save-data`; nothing is detected or prevented on that device) and prints
  one line: `[GenClass] Model not loaded: this device reports 2 GB of memory and model.loadIf asks for at least
  4 GB. …`. Browsers that do not report `deviceMemory` (Safari, Firefox) load as before. An object `loadIf`
  without `saveData` now skips on Save-Data too (`saveData: "lazy"` keeps the old behaviour).
  `model: { loadIf: () => true }` forces the load. `DEFAULT_LOAD_IF` is exported next to `deviceEnv` and
  `evalLoadIf` (now in `src/model/device.ts`).
- **Fix: `model.inlineFallback: false` is honoured.** The option was documented since 0.2.0 but the model host
  ignored it and ran the model on the main thread whenever the worker could not be created, errored before it
  came up or never came up (a `worker-src` policy, `file:`). Now `false` means the model is not loaded in those
  cases: `status.state` is `skipped` with reason `worker-unavailable` and `workerError` naming the failure, pending
  evaluations fail open, `rt.ready` rejects, `load()` tries the worker again (with its one WebGPU-to-WASM retry), and
  one console warning names the error and the `worker-src` fix. `worker: false` still runs inline (that asks for the
  main thread). The default stays `true` as documented; the `Model ready` line now says `inline on the main thread`
  when it is, and `status.workerError` records why the worker was not used. `npx @genclass/runtime init` mentions `worker-src` in
  its CSP advice.
- **`fetch(new Request(...))` with a body no longer keeps a second copy of the upload.** The fetch observer cloned
  such a Request twice: once to read up to 64 KB for the request's identity, and once as a pristine template for a
  later retry or hedge. Nothing read the template until a replay, so its stream tee queued the whole body in memory
  for the request's lifetime (uploads through axios's fetch adapter or ky, which pass a `Request`). Now there is one
  clone, read up to 64 KB (then cancelled, which stops its tee from buffering), and a retry rebuilds the Request from
  the original's URL and fields with those bytes, only when it happens. A Request whose `content-length` is over
  64 KB is not cloned at all; it, and a body that turns out larger while being read, is not replayable (`retry` is
  not offered for it; before, the template made it replayable at any size). String, form, Blob and BufferSource
  bodies passed in `init` are unchanged.
- **WebSocket and EventSource messages are no longer JSON-parsed inside the dispatch.** Every incoming text message
  (≤ 16 KB) was parsed and summarised before the app's listeners ran, and parsed a second time when its delivery was
  analysed; every text `send` was summarised too. Now the summary and the parsed body are computed only when
  something reads them (the delivery decision of a salient message, a situation that lists the op, devtools), once
  each and from one shared parse. In observe mode a message that nothing finds salient is never parsed. The op, its
  event and the delivery gate are unchanged, and the summary text is the same when it is read (the model sees the
  same situation). Binary messages are still sized at once.

### Measured visual checks

- **New: measured visual checks** ([docs/runtime/VISUAL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md)). GenClass now finds visual
  and CSS bugs that never throw an error: text you cannot read because it is nearly the colour of its background
  (below 1.5:1, including on hover, on focus and in dark mode), images, CSS background images, stylesheets, web fonts,
  icon fonts and media that failed to load, styles and images a Content-Security-Policy blocked, `[object Object]`,
  `$NaN`, `{{ }}`, `Invalid Date`, mojibake and lorem ipsum in rendered text, `var(--x)` with `--x` defined nowhere,
  stretched images, pages that scroll sideways (with the element that causes it), a missing viewport meta tag on
  phones, layout shifts above 0.25, a blank main region, invisible layers that swallow clicks, `pointer-events: none`
  or a scroll lock left on `body`, controls under a fixed bar, focus or anchor targets under a sticky header, and
  dialogs covered by other elements: 23 kinds. Each report names the element, what was measured and the threshold,
  and suggests a CSS change for that selector (or the URL, header or HTML change when CSS is not the fix). These are
  deterministic measurements with documented thresholds, reported as kind `"check"` with the line
  `[GenClass] Check (measured): ...`; the model is not involved, they never feed a decision, and they abstain on what
  they cannot know (text over images, video, canvases and gradients, including layers that ignore the pointer,
  filters, partial opacity, forced colours, page translation).
  - **Where they run.** `visual` defaults to `"local"` with `GenClass.init()`, `/auto` and the script tag: on for
    development hosts (a dev server's port on `localhost`, `127.0.0.1`, `[::1]` or a `*.localhost` name, and `*.test`
    names) and when the devtools overlay mounts, off everywhere else, including Capacitor, Tauri, Electron and
    intranet hosts. `visual: true` (or `data-visual="on"`, `<meta name="genclass" content="visual=on">`) turns them on
    everywhere; `?genclass-visual=on` turns on report-only checks for the person who opened the link; `visual: false`
    or `?genclass-visual=off` turns them off. `createRuntime()` leaves them off.
  - **Cost.** First load grows by 550 B gzip on `/auto` and 524 B on the main entry (the stub; measured in CI against
    `release/0.3.0` without the checks), which puts both first loads over the earlier 0.3.0 limits; the maintainers raised them to 108.30 / 100.20 KB
    (see "First-load size" below). The checks are a lazy chunk (`dist/visual/index.js`, about 35 KB gzip), loaded 1.5 s after `load` and only in a visible tab
    that is not prerendering. Every page read (passes, the 2 s read of `html` and `body`, the click, hover, focus,
    scroll and page-blank checks) runs in idle callbacks: slices of 8 ms, 100 ms per pass and 1,000 ms per 10 minutes
    of check time. One step can still exceed a slice when the browser must first lay out a heavy page, and a step of
    50 ms or more is a long task the runtime's `perf` observer records. Low-end devices run only the near-free checks.
  - **Runtime fixes (opt-in).** With `visual: { on: true, fix: true }` and guard or heal mode, three narrow fixes can
    run: a readable text colour (one owned stylesheet rule and a `data-genclass-fix` attribute), and removing a leaked
    inline `pointer-events: none` or `overflow: hidden` on `html` or `body`. Each is re-measured and undone if it did
    not help; a colour fix is measured again every 2 s, after class or style changes and when the colour scheme
    changes, and undone once the background it was made for changes. A scroll lock held since the page loaded, with
    no dialog or menu ever open, is reported but not removed. Fixes can be undone (`finding.fix.undo()`, the devtools
    Undo button) and are undone on `setMode("observe")`, the breaker, `disable()` and `destroy()` at once, and on
    `pause()` at the next 2 s read. Observe mode never changes the page.
  - **API.** `rt.on("check", f => ...)`, `rt.checks(n?)`, `rt.checkNow()`, `Report.kind "check"`, `rt.summary().visual`
    (counts per kind and per route, fixes, cost), sink records of kind `"check"` (only for sinks whose `kinds` lists
    it; the route normalised as in every sink record, a segment holding an `@` as `:id`; the webhook adapter caps
    repeats per check kind and selector), audit entries of kind `"fix"`, a Checks tab in the devtools overlay (with Copy, Show and Undo), and
    `@genclass/runtime/visual` with `checkPage()` for your own Playwright or Cypress tests. An app's `report`
    function and `rt.on("report")` listeners receive reports of kind `"check"` without opting in (sinks only when
    their `kinds` lists it).
  - **Telemetry: nothing.** No field about the visual checks is sent; counts per kind are a proposal awaiting the
    maintainers' approval of the exact fields ([TELEMETRY.md](TELEMETRY.md)).
  - Not covered yet: text over photos, video and gradients, canvas and WebGL content, the colour scheme or viewport
    the visitor is not using, layout shifts and failed CSS images outside Chromium, low contrast that is readable but
    below WCAG AA.
  - **Measured** by a new bench (`bench/visual`, GitHub Actions only;
    [RESULTS.md section 14](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#visual-bench)): 0 false reports in 128 views of the demos, templates and
    compat apps (desktop and phone, light and dark), and recall 1.00 on planted faults for 19 of the 23 kinds
    (`click-blocked` and `scroll-lock-stuck` 0.67, `pointer-events-leak` 0.94, `css-var-undefined` 0.96; run 5). On
    about 40 public home pages the checks
    were tuned on the same sites (the first run had 44 check errors in 100 loads; the fourth had none confirmed);
    there is no held-out site set yet. Because of what the bench found, `css-var-undefined` reports a missing token only
    where its fallback leaves text below 3:1; `focus-obscured` needs a cover that paints and is at most half the
    viewport tall; `layout-shift` needs an element that moved and skips windows that start within 1 s after a scroll;
    `control-unreachable` sees controls inside open shadow roots and skips covers with no box; `scroll-lock-stuck` and
    `pointer-events-leak` treat an expanded popup trigger as something open; and a pass on a page that is never idle
    no longer advances one step per second.
  - **After a review of the checks** (VISUAL.md section 19), correct pages that looked broken no longer do:
    `text-invisible` follows the page's own colour scheme for the canvas (the `color-scheme` meta tag, and dark-only
    pages for every visitor), does not trust a low verdict while a layer that ignores the pointer paints under the
    text, and skips loading placeholders and emoji; `dialog-covered` tests a dialog's controls only where its own
    scroll area shows them; `page-blank` counts web components (shadow roots) as content and waits for a tab that
    stayed visible; `scroll-lock-stuck` ignores wheels at the ends of the page, sideways gestures, gestures the app
    handled and pages that scroll by moving a layer; `pointer-events-leak` ignores a busy shield while a request runs;
    `csp-blocked` and `layout-shift` are reported once per session, not again on every route; `icon-font-failed`
    re-reads the font's status before reporting.

### First-load size

Minified and gzipped by esbuild in `test/bundle.test.ts` (CI run 38477010836, commit 7c7c6d6): `/auto` (with state
discovery) **106.59 KB** and the main entry (`GenClass.init()`) **98.57 KB**, against 99.17 KB and 91.70 KB in
`0.2.2`. The test's limits are the sizes at bff4a71 (106.24 / 98.21 KB, CI run 38465242176) plus 1.5 KB,
**107.74 KB** and **99.71 KB** (owner-approved for 0.3.0); the telemetry 429 back-off added about 0.35 KB since. Each first load is four files now (100.26 + 3.05 + 2.74 + 0.19 KB for `/auto`): the util code the lazy flow
chunk shares is a chunk of its own. Where it goes (CI, step by step, docs/runtime/RESULTS.md §10): app tokens and
`protect()` about +1.8 KB; the device floor, telemetry sampling and Request replays about +1.5 KB; the sink names'
proxy +0.8 KB on `/auto`; the flow expectations' runtime side and learned-state persistence about +3.3 KB (the flow
layer itself, about 4 KB by difference, is a lazy chunk loaded only with `learn.expectations`). The script-tag file is
126.45 KB (it carries the flow layer inline). Observe's detection tiers and deferred situations, with their review
fixes, then add 0.97 KB to `/auto` and 1.02 KB to the main entry (the 429 back-off they brought is counted above;
the expectation report's console text moved into the lazy flow chunk to pay for the fixes): **107.56 KB** and
**99.59 KB** (CI run 38482297879; script tag 127.89 KB), still under the same limits, 0.18 / 0.12 KB below them
(docs/runtime/RESULTS.md §11). The release candidate (with main's accounts and CLI commands, which add no browser
code, and the dashboard's counting, which is the worker's) measures the same: 107.56 / 99.59 KB, script tag
127.89 KB (CI run 38485063587, RESULTS.md §10). With the release review's telemetry fixes (path segments holding an
`@` and URLs in model error text masked): **107.61 KB** and **99.61 KB**, script tag 127.92 KB (CI run 38488753971),
0.13 / 0.10 KB under the limits, which are not re-set. Removing the Sentry, PostHog and Datadog adapters changes no
first load (they were lazy chunks and CDN files); the one console warning for those names in a page config adds
0.10 KB to `/auto` and 0.08 KB to the script tag, and nothing to the main entry: **107.71 KB** and **99.61 KB**, script
tag 128.00 KB (CI run 38494904699, RESULTS.md §10), 0.03 / 0.10 KB under the limits, which are not re-set.

The measured visual checks' first-load stub then adds 550 B to `/auto` and 524 B to the main entry (measured against
`release/0.3.0` by `test/first-load-size.mjs` in CI; the checks themselves are a lazy chunk): **108.25 KB** and
**100.13 KB**, script tag 128.56 KB (CI run 38676978903, RESULTS.md §10 and §13), over the 107.74 / 99.71 KB limits.
The maintainers raised the test's limits to 108.30 / 100.20 KB for this release.

## 0.2.3 (2026-10-27; on npm's `latest` since 2026-10-28)

Security fixes on top of 0.2.2, and what the review of them found; nothing else changed. No model-visible text
changed (`situation-v2.3`), telemetry and its opt-outs are unchanged, and the default model is still
`@genclass/runtime-model@0.2.0`. The first fix is also in 0.3.0-beta.2; the review's fixes below are on the
0.3.0 line from 0.3.0-beta.5.

- **Security: a link can no longer raise GenClass's mode through `debug: true` or through a host that only looks
  local.** Two holes, both in what the page's own URL may change:
  - **With `debug: true`** (set in `GenClass.init`, `window.GENCLASS_CONFIG`, `<meta name="genclass" content="debug">`
    or the script tag's `data-debug`), a crafted link could raise GenClass on any site, for the visitor who opened
    it: `?genclass=guard|heal` (or a `localStorage.genclass` value) and `?genclass-mode=guard|heal` raised the mode
    from `observe` to `guard` or `heal`, `?genclass-aggr=eager` raised the aggressiveness (lower gate thresholds),
    and `?genclass-sample=1` put a sampled-out session into the acting group. A lowering link could even be undone
    (`?genclass=observe&genclass-mode=heal` ran in `heal`). The visitor then got a GenClass the site had not turned
    on: guard-tier actions (holding, delaying, coalescing or discarding responses and writes) or, in `heal`,
    blocked requests, rolled-back stores and cached responses, whenever the model and the policy gate cleared them
    (`requests.protect`, the action limits and the breaker still applied). Affected: 0.2.0, 0.2.1, 0.2.2,
    0.3.0-beta.0 and 0.3.0-beta.1 (and the unsupported 0.1.0 prereleases).
  - **Without `debug`**, `?genclass=guard|heal` and `localStorage.genclass` could raise the mode on every host that
    telemetry counts as local, which includes hosts that serve production apps: bare intranet names, private
    addresses, `*.internal`, `*.local`, Capacitor (`https://localhost`), Tauri (`tauri.localhost`) and Electron
    (`file:`). Affected: 0.2.2, 0.3.0-beta.0 and 0.3.0-beta.1 (0.2.0 and 0.2.1 let the link raise a default
    install to `guard` on any host, which 0.2.2 fixed).

  Now `debug` is console logging only, as documented. `?genclass-mode`, `?genclass-aggr` and `?genclass-sample` only
  lower, on every host (`?genclass-sample=1` does nothing). `?genclass=` and `localStorage.genclass` may raise the
  mode only on a development host (new `src/devhost.ts`: http(s) on `localhost`, `127.0.0.1`, `[::1]` or
  `*.localhost` with an explicit port, or `*.test`). Lowering (`?genclass=off|observe|guard`, `?genclass-mode`,
  `?genclass-aggr`, `?genclass-sample=0`, `localStorage.genclass`) works on every host as before. The debug-based QA
  recipe (`?genclass-sample=1` or `?genclass=heal` with `debug: true`) is gone: set `mode` / `sample` per
  environment, call `rt.setMode()`, or use the devtools overlay. Remaining residual: a production app served from a
  loopback name with an explicit port (an Electron app with an embedded server) counts as a development host
  (THREAT-MODEL T8). Upgrade to 0.2.3 (or 0.3.0-beta.2 or later: the npm dist-tag `beta`); until then, do not ship
  `debug: true` in production. Tests: `test/mode-switch.test.ts`; docs: CONTRACT §2 and §13, THREAT-MODEL T8,
  OPTIONS-SPEC §3 and §4.2, API.md, README, INTERCEPTION.md.
- **Security: a look-alike path no longer steps out of a route rule.** `routes[]` matched the raw `location.pathname`,
  which the browser never percent-decodes, while most servers route on the decoded path: a link to `/se%61rch`,
  `/search/`, `//search` or `/search;x=1` reached the `/search` page with the app's global mode although a rule scoped
  `/search` to `off` or `observe` (a rule can only lower the mode, so the visitor got the global mode, never more). A
  rule now matches the raw path or its normalised form (percent-decoded, `;` parameters dropped, dot segments and
  repeated slashes resolved, no trailing slash); `status.scope.route` is still the raw path. Matching is case-sensitive,
  and `/admin/*` does not cover `/admin` itself (use `/admin*` or a RegExp); both are now documented. Affected: every
  version with `routes` (0.1.0-beta.1 and later, 0.3.0-beta.4 included). Tests: `test/status-scope.test.ts`; docs:
  OPTIONS-SPEC §4.3, API.md, THREAT-MODEL T8.
- **Fix: an invalid `mode` ran as heal.** `mode: "HEAL"`, `"Guard"`, `"heal "`, an object or a number (a typo in an
  env-driven config, or `window.GENCLASS_CONFIG`, which was copied unchecked) fell through the mode ranking and the
  gate's `modeAllows` and ran guard- and heal-tier actions, which `?genclass-mode=observe` could not lower. Now any value
  but `observe`, `guard` or `heal` runs as `observe`, with one warning (`window.GENCLASS_CONFIG.mode` is validated like
  the meta tag and the data attributes), and `modeAllows` permits a non-passive tier only for `guard` and `heal`, so the
  gate fails closed. App configuration only, never reachable from a URL. Tests: `test/options.test.ts`,
  `test/policy.test.ts`.
- **Fix: a stored sample verdict overrode `sample: 0`.** The act/observe bucket is frozen in
  `sessionStorage["genclass:bucket"]`, and a tab that drew `act` under `sample: 0.5` kept acting after a deploy set
  `sample: 0`, until it closed (a same-origin script could write the value too). Now `sample: 0` never reads the storage,
  and a verdict is stored with the sample it was drawn under (`act@0.5`) and reused only under that sample: a change of
  `sample` draws again. Open tabs are re-bucketed once on upgrade. Tests: `test/options.test.ts`; docs: OPTIONS-SPEC
  §4.2, INTERCEPTION.md.
- **Hardening: `aggressiveness` level names.** The three names were looked up with `in` on a plain object, so
  `"constructor"`, `"__proto__"`, `"valueOf"` or another `Object.prototype` member name (from the option, a route rule
  or `?genclass-aggr=`) gave a function instead of a number, and NaN gate thresholds downstream. Only `cautious`,
  `balanced` and `eager` are names now; anything else is `balanced`, as documented. Test: `test/gates.test.ts`.
- **Docs: `devtools: "local"` is wider than the development-host test.** It mounts the overlay on every host
  `isLocalHost` counts as local (`file:`, loopback with or without a port, `*.localhost`, `*.local`, `*.test`), so a
  Capacitor, Tauri or Electron build that ships it gets the overlay, whose mode switch raises the mode for whoever is at
  the device. Unchanged in code; documented in THREAT-MODEL T8 and the README. Set `devtools` per environment.

## 0.2.2 (2026-10-13)

- **Fix (privacy): default telemetry is off on local hosts, as documented since 0.2.1.** `GenClass.init()` (and so
  `/auto` and the script tag) passed an explicit `telemetry: true` internally, which skips the local-host rule, so
  pages on `localhost`, `*.local`, `*.test` and private networks sent diagnostics and showed the console notice. An
  unset option now stays unset and the default applies as documented; an explicit `telemetry: true` still sends from
  a local host. This narrows what is sent; nothing new is sent. Test: `test/telemetry-local-hosts.test.ts`.
- **`init --telemetry` no longer writes `telemetry: true`.** It now takes the `--no-telemetry` opt-out out of what
  init wrote (back to the default) and, on a new setup, writes nothing. An explicit `true` would now mean "also send
  from local hosts". An options file written by an earlier `init --telemetry` holds `telemetry: true`: run
  `npx @genclass/runtime init --telemetry` again to take it out.

- **Security: a link or an injected `<meta>` tag can no longer raise GenClass's mode or swap its model.**
  `?genclass=guard|heal` and `localStorage.genclass` now only demote, from the app's mode or from `observe` when it
  sets none (before, they opted a visitor into guard when the app set no mode, so a crafted link could turn on
  guard-tier actions on a production site). Raising from the URL still works with `debug: true` or on a development
  host (`localhost`, `*.local`, `*.test`, private networks). The zero-code entries (`/auto`, the script tag) read
  `<meta name="genclass">` only inside `<head>` (before: anywhere, so markup injected into the body could set the
  mode and the model URL), and a meta tag's model and onnxruntime-web URLs must be same-origin: a cross-origin one is
  ignored with one console warning (use `data-model` / `data-ort`, `window.GENCLASS_CONFIG` or `GenClass.init()` for
  a CDN of your own). THREAT-MODEL T8 updated.
- **The first decision of a page load has a realistic hold budget, and a late answer is no longer thrown away.**
  Before any measured decision the budget came from the warm-up pass, a ~430-token situation (49–74 ms on an Apple
  GPU), so it was the 150 ms floor, while the first real decision measured 137 ms there: 13 ms of margin, and none
  on a slower GPU. The warm-up time is now scaled by its per-token cost to a typical situation (1,200 tokens, plus
  the worker round trip): 49 ms warm-up → 234 ms budget. An answer that arrives after a held request's or write's
  deadline (the queue has moved on and released the subject, as before) was ignored entirely; it is now recorded
  and reported ("the decision arrived after the hold budget expired"), counts as a latency sample and clears the
  queue's "stuck" state. A held subject's queued decision whose subject already went its way runs behind fresh ones
  while decisions are fast (median ≤ 300 ms) rather than being dropped. Deadlines, release timing and the queue's
  occupancy are unchanged. (Not a fix for a hidden tab: held decisions are skipped there by design.)
- **Telemetry goes to `https://genclass.dev/api/v1/events`** (the same collector worker, on the project domain instead
  of a personal workers.dev URL), and **a page stops sending after 3 failed requests in a row**. A strict
  Content-Security-Policy that does not allow the endpoint (the README's own example did not) logged a violation on
  every 10 s flush; now it logs at most 3. Allow `https://genclass.dev` in `connect-src` or pass `telemetry: false`.
  Nothing new is sent.
- **Model downloads retry transient failures.** The model card and model files are retried on HTTP 408, 429 and 5xx
  (after 1 s and 3 s, or a numeric `Retry-After` of at most 8 s) and once after a network error. A cached model card
  is still used at once when the network fails, without waiting. Other statuses (a 404) are never retried. Before,
  one rate-limited answer from jsDelivr left the page without a model: on the one production deployment, 5 of about
  65 sessions on 2026-10-11/12 failed with "model card download failed: HTTP 429".

## 0.2.1 (2026-10-10)

- **Telemetry: no page text by default.** `telemetry.include.situation` now defaults to **false**: decision events
  carry the trigger, diagnosis, confidence, action, gate, outcome, latency and counts, but not the situation text
  the model read. Opt in with `GenClass.init({ telemetry: { include: { situation: true } } })`; TELEMETRY.md now
  says exactly what that text can contain (request names with query strings, route changes, the page title, short
  error messages, short typed values, short store values). The console notice changed accordingly.
- **Telemetry stays off on local and private hosts** (`localhost`, `*.localhost`, `*.local`, `*.test`,
  `*.internal`, loopback, private IPv4 ranges, link-local, `file:`); `runtime.telemetry.reason` is `local`. An
  explicit `telemetry: true` / `{ ... }` still sends from them.
- **Fix: the first salient request after the model loaded was never held in guard or heal mode.** The hold
  budget and the expected model latency used the first warm-up pass, which on WebGPU includes pipeline compilation
  and reads as seconds, so the first decision was taken in the background and could not act. They now use the
  warm pass timed after compilation (`status.latency`), so a duplicate submit right after `Model ready` can be
  coalesced.
- **Fix: the "Model ready" console line repeated** (every 5 s, with each latency notification). Printed once per
  transition into ready.
- Docs: Zustand's `devtools` middleware is off in production builds unless `enabled: true`, so production Zustand
  stores are not discovered without it; `?genclass=guard|heal` only raise the mode within limits.

### From the compatibility matrix (`compat/RESULTS.md`)

Seven framework apps (React + Vite, Next.js 16, Vue + Pinia, SvelteKit 3, Angular 22, Solid, plain HTML) and 15 data
layers, every mode, 10 seeds: no bug introduced; observe identical to no GenClass except one seed of an app race (SWR
optimistic rollback) that GenClass's timing tipped to the correct outcome. No situation text or other model-visible
text changes; no telemetry change.


## 0.2.0 (2026-10-10)

The first release without the beta label, versioned to match `@genclass/runtime-model@0.2.0`. It contains the safety
work below and everything listed under `0.1.0-beta.4`, which was never published.

### Safety: audit trail, interception inventory, money-flow guardrails

- **`rt.audit(n?)`** and `audit: { size, sink }`: a JSON-serialisable audit trail of every decision (acted on or not),
  action, undo, breaker trip and reset, and control change (`setMode`, `setAggressiveness`, `pause`, `resume`,
  `enabled`, `disable`), each with a timestamp, the effective and requested mode, the aggressiveness profile, the gate
  kind, thresholds and their source, the model's probabilities and the model's name, version, variant, device and
  sha256. Bounded in memory (1,000 entries by default); the sink gets every entry after the current task. It never
  changes what the model reads. `status.sha256`: the digest the loaded model variant was verified against.
- **`requests.protect` presets** for payment, checkout and sign-in endpoints: `protectPreset("payments", "auth")`,
  `PROTECT_PRESETS`, or `"preset:payments"` / `"preset:auth"` strings in JSON configs. Protection now also covers what
  a protected response causes (writes, timers and requests started from its callbacks). `npx @genclass/runtime init`
  suggests the presets when the project uses a payment SDK or has checkout or payment pages. Keeping money and identity
  flows observe-only is the documented recommendation.
- **Docs:** [INTERCEPTION.md](INTERCEPTION.md) lists every API GenClass wraps or listens to, what each mode may change,
  what it never does, every action's preconditions and undo, and how `disable()` and `?genclass=off` restore the page;
  a unit test keeps it in sync with the code. New: `SECURITY.md` (reporting, supported versions) and
  `docs/runtime/THREAT-MODEL.md`. The release workflow publishes from a tag with npm provenance (RELEASE.md: how to
  verify a tarball).

### Fixes (found by the new invariant suite, `test/invariants/`)

- The hold budget is now a hard ceiling in three more places: a held store write that the model deferred
  (`policy.holdWrites`) could wait up to 10 s per defer (now its re-decisions share one budget); a response's wait for
  its body and a request's identity body read were not counted against the budget.
- `observe` mode never delays a `fetch` whose `Request` or `Blob` body GenClass reads to identify it (it was sent
  after the read, a few microtasks to 100 ms later); protected and cross-origin requests neither.
- After a late revert, a delivery `discard` no longer drops every later write of the same chain to that field (the
  revert counted as newer data).
- First-load size: `/auto` about 98 KB gzip, the main entry about 91 KB (+1.6 KB each).

## 0.1.0-beta.4 (never published; shipped in 0.2.0)

### One line covers the whole app (automatic state discovery)

`<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime"></script>` or `import "@genclass/runtime/auto"` now
also finds the app's state, so delivery decisions (a response that would overwrite newer data) work in apps that
register no store. In a pilot app (Next.js 16, React state) GenClass had made no state-based decision at all,
because it saw only the network. No situation text or other model-visible text format changes (discovered fields
are ordinary data); telemetry now includes discovered state (below).

- **`InitOptions.autoState`** (`boolean | { react?, redux?, zustand?, pinia? }`): on by default in
  `@genclass/runtime/auto*` and the script tag, off in `GenClass.init()` / `createRuntime()` so explicit setups do
  not change. Installed synchronously when the entry is evaluated, before the framework. Off with
  `autostate=off` (meta tag, `data-autostate`), `window.GENCLASS_CONFIG.autoState = false`, or the kill switch.
- **React ≥ 16.8** (development and production builds) through the React DevTools global hook, installed when absent
  or chained onto an existing one (the extension and React Refresh keep working). Renderers that inject before they
  render get stable wrapped setters that record the op that called `setState` (fetch callback, timer, user handler),
  so a commit that happens later in React's scheduler keeps its cause. Commits are walked over re-rendered fibers only,
  with a 1 ms budget. One observed store per component instance (`Comp.state0`, `Comp.external0`, class state keys;
  production builds: named after the rendered element), 3 instances per component and 48 stores at most; framework
  internals, error boundaries and non-data values are skipped; values equal to a password/card/one-time-code input
  are redacted.
- **Redux / Redux Toolkit** through `window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__` / `__REDUX_DEVTOOLS_EXTENSION__`
  shims (forwarding to the real extension): stores created with them get GenClass's Redux enhancer, a full adapter.
  **Zustand** `devtools` stores (and other Redux DevTools `connect` clients) become observed stores.
- **Observed-only stores** (new hub store kind `observed`): writes are recorded with their writer, versions and
  history and decided in the background (detection), never held, dropped, reverted or rolled back. A mutation of an
  observed store offers no write action, and a delivery `discard` is not offered when every field it would write is
  observed only (`defer` still is). Not-offered reasons are not model-visible.
- **`@genclass/runtime/discover`**: the discovery code for `GenClass.init({ autoState: true })` setups (the main
  entry stays without it). Importing it first installs the hooks at once; a runtime started later attaches.
- **`runtime.stores()`** lists registered and discovered stores; the devtools overlay's Now view shows them.
- **Telemetry:** discovered state is sent like registered stores, in the redacted situation text; decisions made
  after discovered state was recorded carry `autoState: true`. PRIVACY.md says so.
- **Cost:** `/auto` first load about 96 KB gzip (was 89 KB; the main entry is unchanged at 89 KB); the script-tag
  file about 110 KB gzip. Commit-walk and pilot-app measurements: README "Costs".

### Fixes from the local healing benchmark (`bench/heal/`)

No situation text or other
model-visible text changes; no telemetry change.

- **Fix: delivery `discard` on Redux and Zustand stores.** A response whose chain writes stale fields *and* other
  fields in one dispatch / `set()` was applied whole (the discard was a silent no-op while its record named the
  fields as dropped). The write now applies without the stale fields, as it already did for atoms and guarded stores.
- **Fewer model calls on fan-out polling (delivery triage).** Requests started together by the same operation (one
  timer tick or user action fetching several items) no longer count as "newer data" for each other, so a correct
  dashboard that writes a shared `updatedAt` from each response is not asked about (or, in guard/heal, held) on every
  poll. Overlapping rounds stay salient.
- **`policy.idempotencyBodyFields`** (opt-in, default none): top-level JSON body fields that carry an idempotency
  key the server deduplicates on (e.g. `["request_id"]`), so `retry` may be offered for such a POST.

### Fixes from the first real-app trial

Found in the pilot trial ( a Next.js 16 site with a strict Content-Security-Policy, observe mode,
`0.1.0-beta.3`). No change to what the model sees (no situation or model-visible text change) and none to the
telemetry payload.

- **No ONNX Runtime wasm in app builds.** Bundlers (Next/Turbopack, webpack, Vite) copied onnxruntime-web's two
  `.wasm` builds and two `.mjs` bundles (41 MB, one file 26.8 MB, over Cloudflare's 25 MiB per-file limit) into every
  app's build output, unused: the runtime fetches the wasm itself. The model worker and the inline fallback now
  import the prepared ORT copies in `dist/cdn/ort-*.js`, whose `new URL("<file>", import.meta.url)` patterns are
  hidden from bundlers (same value at runtime). A minimal Vite app went from 40 MB to 772 KB of output.
  onnxruntime-web is pinned to exactly `1.30.0` (the version bundled and fetched).
- **Smaller first load.** The inline (no-Worker) fallback loads the tokenizer, packer, engine and loader on first
  use. `/auto` is about 89 KB gzip (was 99 KB), the main entry with `GenClass.init()` 88 KB (was 98 KB). The README
  said 83 KB before; it now gives the measured number, and `test/bundle.test.ts` keeps it under 92 KB.
- **A CSP-blocked model says so, once.** When the model or ORT download is blocked (a `securitypolicyviolation`
  in the page or the worker, or a network-type failure of a cross-origin URL), the runtime prints one
  `console.warn` naming the blocked origin and the fix (self-host with `fetch-model` + `model.baseUrl` /
  `ortWasmPaths`, or allow the origin in `connect-src`) instead of a bare "Failed to fetch" at info level.
  `status.blocked` = `{ url, origin, csp, directive? }`. A failed ORT wasm download is named in the load error.
- **`fetch-model` self-hosts ONNX Runtime too** (`--ort all|wasm|webgpu|none`, default all, into `<dir>/ort/`, with
  `ort/ort.json`), and prints the options to pass, so `connect-src 'self'` is enough.
- **`init --no-telemetry`, `--telemetry`, `--model-url <url>`** write options without hand-editing: a marked
  `genclass.config.(ts|js)` that sets `window.GENCLASS_CONFIG`, imported right before the `/auto` import (plain HTML:
  `data-telemetry="off"` etc. on the script tag; Astro: a `<meta name="genclass">` line). Re-running `init` with
  them changes the options in place; `remove` takes everything out.
- **`init` discloses telemetry** (on by default, what it sends, how to turn it off, links to TELEMETRY.md and
  PRIVACY.md), and **detects a Content-Security-Policy** (next.config/proxy/middleware headers, meta tags, helmet,
  hosting header files) and prints the self-host steps.
- **ORT warnings no longer hit `console.error`.** Sessions are created with ORT's log cut to errors
  (`logSeverityLevel: 3`): the two benign WebGPU lines ("Some nodes were not assigned to the preferred execution
  providers ...") are gone; real failures still reject and are reported.
- **`status.scope` reports the effective mode.** `status.scope.mode` was the route ceiling ("heal" with no `routes`
  rule) and read as if the page ran in heal mode; it is now the effective mode on the current route (as
  `effectiveMode`), with `rule` and `ceiling` when a rule matches. `rt.gates()` carries `mode`.
- `DeviceEnv.mobile` (from `navigator.userAgentData.mobile`) for `model.loadIf` predicates, and a README "Costs"
  section with the trial's measurements (+190 to 280 MB renderer memory with the model worker, 12.7 MB first-visit
  download) and the options for phones.

## 0.1.0-beta.3 (2026-10-09)

> **Privacy-relevant change: anonymous telemetry is now on by default.** Review
> [TELEMETRY.md](TELEMETRY.md) before upgrading; apps that ship GenClass may need to disclose it to their users.

- **Default-on anonymous diagnostics (`telemetry` option).** `GenClass.init()` in a browser (and `/auto`, the
  script tag, `init` setups) now sends GenClass's own diagnostics to the GenClass maintainers' collector
  (`DEFAULT_TELEMETRY_ENDPOINT`, a Cloudflare Worker storing to a private R2 bucket) to improve the model: a session
  event (runtime/model versions, mode, aggressiveness, device class, model load, the page's hostname and
  id-normalised path), every decision (trigger, **the redacted situation text the model read**, calibrated answers,
  diagnosis, gate threshold and source, what ran, latency, held or background), action outcomes (applied, failed,
  undone, late revert, veto), detections, model status and errors, fail-open counts and periodic summaries. Never
  typed password/payment/secret values, cookies, headers, bodies, storage, query strings or app error messages; the
  collector stores no IP address or user agent. A random per-page session id (not persisted, no cookies). One
  console notice per page.
- **Opt-outs:** `telemetry: false` (also `telemetry=off` in `<meta name="genclass">` / `data-telemetry="off"`),
  `?genclass=no-telemetry` or `?genclass=off`, `localStorage["genclass.telemetry"] = "off"`, and Global Privacy
  Control (`navigator.globalPrivacyControl === true`) is always honoured. Off in Node/SSR and in `createRuntime()`
  unless enabled. `telemetry: { endpoint, sample, flushMs, maxBatch, include: { situation } }` for your own
  collector, sampling or leaving the situation text out; `runtime.telemetry` says whether it is on and why not.
- Telemetry is read-only: it never changes what the model sees (no situation or model-visible text change), never
  delays a decision, uses the fetch/sendBeacon captured at load (GenClass never observes its own requests), keeps a
  bounded queue and drops failed batches without retrying or throwing.
- New exports: `DEFAULT_TELEMETRY_ENDPOINT`, `TELEMETRY_SCHEMA`, `TELEMETRY_NOTICE`, `RUNTIME_VERSION`; types
  `TelemetryOptions`, `TelemetryTransport`, `TelemetryStatus`. `TELEMETRY.md` ships in the package.

## 0.1.0-beta.2 (2026-10-08)

Merges the 0.1.0-beta.1 work (model 0.2.0, aggressiveness, batch 12 options) with the fixes that shipped in
0.1.0-beta.0 but were missing from 0.1.0-beta.1, which was published from a branch without them.

- **Default mode is `observe` again.** `GenClass.init()` with no `mode` reports what it sees and never changes
  execution; `guard` is opt-in and `heal` is experimental (0.1.0-beta.1 defaulted to `guard`). `aggressiveness`
  still defaults to `"balanced"`; its action gates apply once you opt into `guard` or `heal` (in observe mode it
  only picks the profile's report threshold for detections: 0.95 / 0.90 / 0.70 for cautious / balanced / eager). `shadow: "guard"` in observe mode records what guard
  would have done, background delivery decisions included.
- **Observe never holds or delays a delivery.** A response or push message is released synchronously, before any
  body read, whenever no hold is possible (observe, sample cap, breaker downgrade, an observe / off route scope, a
  protected or cross-origin subject, no permitted action, or a model too slow for the remaining hold budget). The
  delivery decision is still made in the background and recorded (`executed: false`), on the state the delivery was
  released into; while it is pending it covers its chain's writes, so they are not decided twice.
- **Redaction fixes:** the "would replace text the user typed" fact no longer prints characters of a redacted
  field, and numbers and arrays under a secret-named container (`payment.cvv.value`, `login.otp.code`) are redacted.
- **Install CLI fixes:** `init` without `--mode` writes the observe import, and `--mode guard|heal|observe` writes
  `/auto/<mode>` (or `data-mode` on the script tag) and switches it in place when run again; `remove` deletes only
  what `init` wrote, including formatter-rewrapped lines, and changes nothing when you edited inside a marked block;
  Node servers and libraries are refused; SRI only for this version's own jsDelivr / unpkg file; `typesVersions`
  for `"moduleResolution": "node"`.
- **`fetch-model` downloads from jsDelivr by default:** `https://cdn.jsdelivr.net/npm/@genclass/runtime-model@0.2.0/files/`,
  the same directory as the runtime's `DEFAULT_MODEL_BASE_URL` (a test keeps them equal).
- **CI:** GitHub Actions runs typecheck, build, the unit tests and review-perf (separately, with retries) against a
  committed root `package-lock.json`.

## 0.1.0-beta.1 (2026-10-08)

Published from the `runtime` branch; it did not include the 0.1.0-beta.0 observe default, delivery, redaction and
install fixes listed above (0.1.0-beta.2 restores them).

- **Model 0.2.0** (`@genclass/runtime-model@0.2.0`, `genclass-runtime-r17` 2.0.0-rc4t, run `r17-v2dT`) is the
  default model: a gain gate and three aggressiveness profiles in `meta.json`. Numbers in `docs/runtime/RESULTS.md`.
- **`aggressiveness`** (runtime batch 11): `"cautious" | "balanced" | "eager"` or a number 0–1, per route too;
  `rt.setAggressiveness()`, `?genclass-aggr` (demote only unless `debug`), a devtools selector, `rt.gates()`.
- **Batch 12, 19 options** (`docs/runtime/OPTIONS-SPEC.md`): `enabled`, `rt.disable({ undo })`, `sample`, `routes`,
  `requests.{ignore, protect, labels, correlate, crossOrigin}`, `breaker`, `shadow`, `onBeforeAction` + `vetoMode`,
  `policy.actionLimits` (60/min, 10/min per subject, 200 per session), `policy.holdBudgetMs` as a hard ceiling,
  `sinks`, `session`, `report: "interventions"`, `rt.summary()`, typed `rt.on()` events, and `model.{loadIf,
  threads, timeoutMs, maxDecisionsPerMinute, unloadAfterIdleMs}`.

## 0.1.0-beta.0 (2026-10-08)

- **Ships with a model.** A default `GenClass.init()` now loads `@genclass/runtime-model@0.1.0`
  (`genclass-runtime-r17` 2.0.0-rc2, checkpoint `r17-v2b`) from jsDelivr. The model is 9.6 MB (q8, WASM) and is
  cached after the first load. On held-out data:
  - Diagnosis: 84.2% on simulated apps and 83.6% on real apps.
  - False interventions: 0.01% (guard) and 0.07% (heal) on simulated apps; none were seen on held-out real apps.
  - Recall is low: guard acts on 0.7% of clear simulated cases; heal on 2.9% of them and on 5.7% of actionable
    real-app cases.
  - In observe mode, 1.4% (simulated) to 3.8% (real) of decisions where nothing was wrong get flagged (3.1% on the
    model's own on-policy simulated traffic).

  Numbers, gates and limits are in the model card (`@genclass/runtime-model`, `MODEL_CARD.md`).
- **The model sets the gate thresholds** (runtime batch 6). The model's `meta.json` `gate` provides the report,
  guard and heal thresholds per trigger kind; `policy.thresholds` still overrides them. The shipped model uses:
  - report 0.85;
  - guard 0.80 (mutation 0.95);
  - heal 0.85 (failure 0.95).

  These were refit on the model's own on-policy traffic before release.

  `rt.gates(trigger)` shows the values in force and where each came from. Decisions record the threshold and its
  source, and the devtools overlay shows the gates. Also in batch 6: a request with no latency baseline counts as a
  stall after 10 s.
- **Observe stays the default**, and in this version it never holds or delays a response. The delivery decision is
  made in the background and recorded with `executed: false`. A later `GenClass.init({ mode })` that cannot apply
  (the runtime is already running) now logs one warning instead of being ignored silently.
- **`retry` only when repeating is safe** (runtime batch 7). It is offered for idempotent methods, and for POST /
  PATCH only with an idempotency-key header (`policy.idempotencyHeaders`). `Situation.notOffered` says why an action
  was left out.
- **Fewer false `inconsistency` triggers** (runtime batch 8, relation learner precision):
  - sentinel "nothing selected" values are understood;
  - uniqueness is learned only for id columns;
  - pagination and envelope fields are ignored;
  - nothing is checked during typing bursts;
  - busy counters are excluded;
  - equality, count and sum relations need compatible field names.

  On 444 clean runs of 148 real apps, inconsistency decisions fell from 745 to 45. The situation format tag is now
  `situation-v2.3`.
- **One-command install** (new in this version; not in 0.1.0-alpha.1): `npx @genclass/runtime init` detects your
  framework and installs GenClass, and `remove` undoes it. In end-to-end runs on fresh Vite (React, Vue, Svelte),
  Next.js App and Pages Router, Create React App, SvelteKit, Astro, Nuxt, React Router, Angular and plain-HTML
  projects, `remove` restored every file byte for byte. Those runs predate the install fixes below.
- **One import:** `import "@genclass/runtime/auto"` (also `/auto/observe`, `/auto/guard` and `/auto/heal`).
- **One script tag:** `<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime"></script>`, which loads the model
  worker cross-origin.
- **Install fixes:**
  - `init` without `--mode` writes the observe import. `--mode guard|heal|observe` writes `/auto/<mode>` (or
    `data-mode` on the script tag), and running `init` again with another `--mode` switches it in place.
  - `remove` deletes only what `init` wrote, including lines a formatter rewrapped (Prettier, ESLint `curly`). If you
    edited inside a marked block, it reports where and changes nothing. It keeps the package installed while
    dot-folders or `tmp` / `out` / `build` still import it.
  - Node servers and libraries that merely list a bundler are refused instead of edited.
  - An SRI hash is added only for this version's own jsDelivr / unpkg file.
  - `typesVersions` makes the subpath types resolve under TypeScript `"moduleResolution": "node"`.
  - `fetch-model` downloads from `@genclass/runtime-model@0.1.0` on jsDelivr by default, the runtime's own default
    model.
- **Redaction fixes:**
  - The "would replace text the user typed" fact no longer prints characters of a redacted field.
  - Numbers and arrays under a secret-named container (`payment.cvv.value`, `login.otp.code`) are redacted.

## 0.1.0-alpha.1

- **Never reorders your app's writes.** Decisions now happen at the network boundary (the new `delivery` trigger
  for fetch, XHR, WebSocket and EventSource), which looks like latency to the app. Store holds are opt-in
  (`policy.holdWrites`). With a model that never intervenes, GenClass changed 0 of 396 clean runs across 66 real
  apps.
- **Observe is the default mode**; `guard` is opt-in and `heal` is experimental.
- **New facts:** "would put back a value a newer write replaced", "would replace text the user typed", "response
  changes nothing", stale-value provenance, refresh/save cadence, failure scope, commit ambiguity, repeat-click
  evidence, and count-by-group relations.
- **Fixes:**
  - an infinite recursion when app state contains `NaN`;
  - clicks inside shadow DOM were described as the host element;
  - nested-label element names included the text of their options;
  - redaction is now by field name, so a store named `auth` is no longer hidden wholesale;
  - 34 review findings, each with a regression test.

No model for this runtime was published with this version.

## 0.1.0-alpha.0

First alpha.
