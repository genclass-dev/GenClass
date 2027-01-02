# GenClass interception surface: every browser API @genclass/runtime wraps

Everything `@genclass/runtime` wraps, replaces or listens to in a page, what each mode may change, what it never
does, how every action can be undone, and how everything is put back. The source is the code; each row names the file
and function. `test/interception.test.ts` checks this page against the code: it installs the runtime on a synthetic
browser global, compares what changed with the inventory at the end of this page, checks that `destroy()` restores it,
and counts the patch sites in `src/` (a new `addEventListener`, `defineProperty` or global assignment fails the test
until this page is updated).

> **Version.** Written for `@genclass/runtime` 1.0 as it is on GitHub `main`. The copy in an
> npm package describes that package's version. `npm i @genclass/runtime` installs the newest release (npm's `latest`, 1.0.0 since 2026-12-27;
> 0.3.0 is from 2026-12-05, after 0.3.0-beta.0 to beta.11). The older 0.2.x has no measured visual checks, no `protect()`,
> no webhook sink and no interaction analytics. Items marked 0.3.0 are not in 0.2.x; the interaction analytics rows
> (`src/analytics/`) and the devtools overlay's `theme: "dark"` default are 0.3.0-beta.1, the `genclass.analytics.<token>`
> entry 0.3.0-beta.2.

The `src/...` links are relative to `packages/runtime/` in the repository
([GenClass on GitHub](https://github.com/genclass-dev/GenClass/tree/main/packages/runtime)): the npm package
ships the built `dist/`, not `src/`.

Related: [THREAT-MODEL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/THREAT-MODEL.md) (what
an attacker could do with this surface),
[SECURITY.md](https://github.com/genclass-dev/GenClass/blob/main/SECURITY.md),
[TELEMETRY.md](TELEMETRY.md) (what leaves the page),
[OPTIONS-SPEC.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/OPTIONS-SPEC.md) (every option),
[API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md).

## Contents

- [At a glance](#at-a-glance)
- [Globals and prototypes it replaces](#globals-and-prototypes-it-replaces)
- [Event listeners it adds](#event-listeners-it-adds)
- [Objects it instruments after handing them to the app](#objects-it-instruments-after-handing-them-to-the-app)
- [Automatic state discovery (React, Redux, Zustand)](#automatic-state-discovery-react-redux-zustand)
- [Stores you register](#stores-you-register)
- [Other side effects](#other-side-effects)
- [The coding-agent link (development only)](#the-coding-agent-link-development-only)
- [What each mode may change](#what-each-mode-may-change)
- [What it never does](#what-it-never-does)
- [Actions: preconditions and reversibility](#actions-preconditions-and-reversibility)
- [Money and identity flows](#money-and-identity-flows)
- [Turning it off and restoring the page](#turning-it-off-and-restoring-the-page)
- [Audit trail](#audit-trail)
- [Machine-checked inventory](#machine-checked-inventory)

## At a glance

| Mode | Wraps and listens | Holds (adds latency) | Changes what the app sees |
|---|---|---|---|
| `?genclass=off`, `enabled: false` | nothing | never | never |
| `observe` (default) | everything below | never | never |
| `guard` (opt-in) | everything below | a salient request, response, failure or (with `policy.holdWrites`) store write, up to the hold budget (at most 800 ms by default; the default engine, GenClass 1 (Reflex in the code and on this page), answers in the same task, so the time goes to the action, not to the decision) | only through guard-tier actions: `discard`, `defer`, `coalesce`, `delay` (not with Reflex), with Reflex `skip` |
| `heal` (experimental) | everything below | as guard | guard-tier plus `block`, `serve_cached`, `retry`, `hedge`, `rollback`, `resync`, with Reflex `again`, custom actions |
| any mode + `connectAgent` (`@genclass/runtime/agent`, development hosts, imported by the app's dev build) | also the delivery gate and the request ignore list ([below](#the-coding-agent-link-development-only)) | only with a schedule the developer or their agent set: a response waits for others, at most `maxHoldMs` (1.5 s) | never what a response contains; only when it reaches the app |

Every action needs the model's answer to clear the gate's threshold or margin for its tier and trigger, a
diagnosis other than `expected`, and must pass `requests.protect`, cross-origin, route scope, `policy.allow`/`deny`,
action limits, the breaker and `onBeforeAction` ([src/decide/policy.ts](src/decide/policy.ts) `gate`,
[src/runtime.ts](src/runtime.ts) `RuntimeImpl.onDecision`). The model never runs code: it picks a label from the list
of actions the runtime offered for that subject, and a label that was not offered is ignored.

Observers are installed by `RuntimeImpl.installObservers` ([src/runtime.ts](src/runtime.ts)); `observe: { fetch:
false, ... }` leaves any of them out (`timers` defaults to on only when a `document` exists). Each installer is wrapped
in `try/catch`: an installer that throws (a read-only global) is skipped, never fatal.

## Globals and prototypes it replaces

Each wrapper calls the original with the same `this` and arguments and returns its result. After `destroy()` a wrapper
is restored only if it is still the installed value; if another library wrapped it afterwards, GenClass's wrapper
stays in that chain as a pure pass-through (a `disabled` flag), so neither library breaks.

| Global | How | File, function | What it reads | What it may change (guard/heal only) | After `destroy()` |
|---|---|---|---|---|---|
| `window.fetch` | replaced by a wrapper | [src/observe/fetch.ts](src/observe/fetch.ts) `installFetch` | method, URL, header names, a hash of header values (tracing ids excluded), `credentials`, `cache`, `mode` and `redirect` where they are not the default, the request body (strings, form data, ≤ 64 KB of a Blob, BufferSource or of one clone of a `Request` stream; a `Request` whose `content-length` is larger is not cloned at all) to compute an identity; a clone of each response (≤ 256 KB, ≤ 1 s; never `text/event-stream`; after the app's `body.cancel()` the connection can stay open until GenClass has read its clone, at most that long; aborting the request closes it at once) | hold before sending; `coalesce`, `delay`, `block`, `serve_cached` (request); hold a failure, `retry`, `serve_cached` (failure); `hedge`, `serve_cached` (stall); hold a response (delivery `defer`, `discard`). What is sent after the app's call returned (held, retried, hedged) is a copy of the options, headers and body it passed, made during the call; a request whose body cannot be copied cheaply (a stream, a buffer over 1 MB) is not held and not sent again | restored |
| `XMLHttpRequest.prototype.open`, `send`, `abort`, `setRequestHeader` | replaced on the prototype | [src/observe/xhr.ts](src/observe/xhr.ts) `installXHR` | method, URL, header names and values (for the identity hash), the body (strings and BufferSource for the identity; Blobs are not read), the completed response's JSON | hold before `send`; `coalesce`, `delay`, `block`, `serve_cached` (request); hold the completion events (delivery). Held before `send` is only an asynchronous request without a body or with a string (up to the size an identity is made of), `URLSearchParams` or `FormData` without files, sent later with a copy made during the call; other bodies go out at once, and so does an XHR that was aborted or opened again while an answer was arriving. The app hears `loadstart` in its `send()` as always, and the browser's own is dropped when the request goes out later (the upload's `loadstart` comes then); a second `send()`, a late `setRequestHeader()` and an error in `send()` throw as in the browser; where the mode permits `retry` (heal), hold the failure events of an asynchronous GET or HEAD (network error, timeout, 502, 503, 504; with Reflex any 5xx, 408 or 429 too, and a write's) and send it once more (with Reflex up to three times). Every other XHR failure is detection only: other modes, methods and statuses, an answer whose headers were good before it broke off or that a listener read while it arrived, a failure without a status when the app has a `readystatechange` listener or handler, `overrideMimeType()`, an XHR with a script's own answer properties or class. After a `coalesce` that brought nothing, `xhr.timeout` holds what is left of the app's own until the request ends | what was held is sent or delivered at once; restored, but `open` and `send` stay as pass-throughs if GenClass put something on an XHR, to take it off when that XHR is opened again |
| `XMLHttpRequest.prototype.overrideMimeType` | replaced on the prototype where it exists | same | that it was called | nothing: the call passes unchanged; such an XHR is never coalesced, sent again or answered from the cache | restored |
| `XMLHttpRequest.prototype.addEventListener`, `removeEventListener` | replaced on the prototype (listeners for `loadstart`, `readystatechange`, `progress`, `load`, `error`, `timeout`, `abort`, `loadend` go through a thin wrapper so a held delivery or failure can queue them; the method below is looked up at each call, so zone.js may load before or after GenClass, and a queued listener runs in its own zone; a wrapper is forgotten once its listener is removed or has run as `once`, or, when its `signal` has aborted, at the next `addEventListener` on that request; GenClass never listens on the app's signal) | same | nothing | the time at which completion listeners run while a delivery or failure is held; promise callbacks of one queued listener then run after the last of them | restored, unless a wrapped listener was added: then both stay as pass-throughs so `removeEventListener` still finds the wrapper |
| `window.WebSocket` | replaced by a subclass of the native constructor | [src/observe/websocket.ts](src/observe/websocket.ts) `installWebSocket` | URL, message data (a text message is JSON-parsed and summarised only when something reads it: the delivery decision of a salient message, a situation, devtools; once, one parse for both), outgoing `send` summaries (likewise when read) | hold an incoming message (and everything after it on the same socket, in order); never changes one; what is held when the app calls `close()` reaches it inside that call, before the native `close()`, and nothing after it (called while the app reads a message that was held, `close()` drops the ones behind it, as natively) | restored; sockets created before stay subclass instances that pass everything through |
| `window.EventSource` | replaced by a subclass | [src/observe/eventsource.ts](src/observe/eventsource.ts) `installEventSource` | URL, event data (parsed and summarised when read, as for WebSocket) | hold an incoming event (order kept; what is held reaches the app inside its `close()` call, as above) | restored, as above |
| `window.setTimeout`, `window.setInterval` | replaced by wrappers that wrap the callback (a lazy op carries the causal context) | [src/observe/timers.ts](src/observe/timers.ts) `installTimers` | the delay (for the op's label) | nothing: the delay, `this`, arguments, return value and the timer id are the native ones | restored |
| `history.pushState`, `history.replaceState` | replaced on the `history` object; the original runs first | [src/observe/nav.ts](src/observe/nav.ts) `installNav` | the new path, query and hash (redacted before the model) | nothing | restored |
| `Storage.prototype.setItem`, `removeItem`, `clear` | replaced on the prototype; the original runs first | [src/observe/storage.ts](src/observe/storage.ts) `installStorage` | the key name only (redacted when it names a secret); never the value | nothing | restored |
| `window.__REACT_DEVTOOLS_GLOBAL_HOOK__` | installed when absent (a minimal DevTools hook); when React DevTools or React Refresh already installed one, its `inject`, `onCommitFiberRoot` and `onCommitFiberUnmount` are chained (theirs run first) | [src/discover/react.ts](src/discover/react.ts) `installReactDiscovery` | see [state discovery](#automatic-state-discovery-react-redux-zustand) | nothing (observed only) | chained functions restored; a hook GenClass installed stays (React keeps a reference to it) and is inert |
| `window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__`, `window.__REDUX_DEVTOOLS_EXTENSION__` | replaced by shims that call the real Redux DevTools extension first when it is installed | [src/discover/redux.ts](src/discover/redux.ts) `installReduxDiscovery` | see state discovery | Redux stores created through them become full adapters (their writes can be held, dropped, rolled back in guard/heal) | restored (deleted when they did not exist) |
| `window.GenClass` | the script-tag API object | [src/cdn/global.ts](src/cdn/global.ts) `install` | nothing | nothing | stays |
| `PerformanceObserver` (an instance, not a patch) | observes `longtask` entries | [src/observe/perf.ts](src/observe/perf.ts) `installPerf` | long task durations | nothing | disconnected |
| `PerformanceObserver`, `MutationObserver` (instances; measured visual checks only) | `layout-shift` and `resource` entries (buffered); child list, text and the `class`, `style`, `hidden`, `src`, `srcset`, `width`, `height`, `open` attributes under `documentElement` | [src/visual/engine.ts](src/visual/engine.ts) `Visual.install` | shift scores and their sources, resource URLs and `responseStatus`; which subtrees changed | nothing | disconnected |
| `MutationObserver` (an instance; interaction analytics only, `InitOptions.analytics`) | child list, attributes and text under `documentElement`, for at most 1 s after a click on a link or button | [src/analytics/index.ts](src/analytics/index.ts) `startAnalytics` | whether anything in the page changed (a dead click is one after which nothing did); changes inside `[data-genclass-ignore]` do not count | nothing | disconnected after 1 s, at the first change, and on `stop()` or `destroy()` |
| `CSSStyleSheet.prototype.insertRule`, `deleteRule` (Live Watch only, `InitOptions.watch`) | replaced on the prototype; the original runs first with the same arguments, and its result or error reaches the page unchanged | [src/watch/index.ts](src/watch/index.ts) `record` | the rule's text and index, for a `<style>` the recording copied (CSS-in-JS writes rules there, not into the DOM) | nothing | restored (left as a pass-through if another script wrapped it after) |
| `MutationObserver` (an instance; Live Watch only) | child list, attributes and text under the document | [src/watch/index.ts](src/watch/index.ts) `record` | what changed on the page, for the recording (LIVE-WATCH.md section 3) | nothing | disconnected on `stop()`, `destroy()` and when a recording ends |
| `MutationObserver` (an instance; only once the same chunk has loaded) | child list, attributes and text under `body`: for at most 0.5 s after the visitor clicks, types, chooses or submits (0.05 s after the read request that follows), and for a moment after an answer that came before an older one | [src/reflex/asked.ts](src/reflex/asked.ts) `Asked.watch` | whether the page waits for an answer (a spinner, a count), and whether an answer took the place of another: in memory only, at most 1,000 changes at a time, forgotten with the action | nothing | disconnected when nothing is watched, and on `destroy()` |
| `document.adoptedStyleSheets` (measured visual checks, guard or heal with `visual: { on: true, fix: true }` only) | one constructed stylesheet appended, one rule per fix and colour (`[data-genclass-fix~="f3"] { color: ... !important }`) and that token in a `data-genclass-fix` attribute on each element of the finding (at most 200) | [src/visual/fix.ts](src/visual/fix.ts) `Fixer.apply` | nothing | a readable text colour for text measured below 1.5:1 | rules and attributes removed |

Not wrapped or observed: `requestAnimationFrame`, `queueMicrotask`, `MessageChannel`, `postMessage`,
`BroadcastChannel`, IndexedDB, Cache Storage reads by the app, `navigator.sendBeacon`, `Worker`, Service Workers,
WebRTC, WebTransport, `document.cookie`, form navigation (a native `<form>` submit is recorded as a user action only).

## Event listeners it adds

All of them are passive observers: none calls `preventDefault`, `stopPropagation` or changes the event. Exceptions: a
second press that `skip` keeps from the page (guard and heal, first row), and the devtools overlay's Alt+Shift+G hotkey
(only when you mount the overlay).

| Target | Events | File, function | Why | Removed by `destroy()` |
|---|---|---|---|---|
| `window` (capture; passive except `click` and `submit`) | `click`, `input`, `change`, `submit`, `keydown` (Enter and Escape only), plus `focusin`, `pointerdown`, `mousedown` to find open shadow roots, plus `keydown`, `keyup`, `pointerdown`, `pointermove`, `pointerup`, `wheel`, `scroll` (trusted events only) to end the causal context | [src/observe/dom-user.ts](src/observe/dom-user.ts) `installDomUser` | user actions: the target's accessible name, the typed value (empty for password, card, one-time-code and secret-named fields: `isSensitiveField`), the option text. The visitor's input starts a new task, so the operation a response left ambient for the rest of its own task is not the cause of what that input's handlers do (the browser may run the input before GenClass's end-of-task callback); nothing is read from these events. Only `skip` ends an event here (guard and heal, 1.0.0): `stopImmediatePropagation()` and `preventDefault()` on a second press, before the page's own listeners | yes (also the per-shadow-root `change`/`submit` listeners) |
| `window` | `error`, `unhandledrejection`, `rejectionhandled` | [src/observe/errors.ts](src/observe/errors.ts) `installErrors` | errors become `error` triggers (message, file name and line) and a report line of their own (name, message without what looks like a secret, place, the request and the action before it: in the page only, not in telemetry). They are only listened to: `preventDefault()` is never called, so the browser's console says what it always says; `rejectionhandled` takes a rejection back that got its handler later | yes |
| `window` | `popstate`, `hashchange` | [src/observe/nav.ts](src/observe/nav.ts) `installNav` | navigation (route scopes are recomputed) | yes |
| `document` (capture; only with `autoState`, for React) | `input` | [src/discover/react.ts](src/discover/react.ts) `installReactDiscovery` | what a password, card or one-time-code field holds (`isSensitiveField`), noted as a hash in memory, so that a copy of it in React state is redacted before it is recorded. Never `preventDefault`, `stopPropagation` or a write; nothing of it reaches the event log | yes |
| `window` (capture, passive; only once the chunk that compares overlapped answers has loaded) | `keydown`, `pointerdown`, `wheel`, `popstate`, `hashchange`, `pointerover`, `click`, `input`, `change`, `submit` (one `addEventListener` site, a loop over two lists) | [src/reflex/late.ts](src/reflex/late.ts) `Late`, which hands the last four and Enter to [src/reflex/asked.ts](src/reflex/asked.ts) `Asked.acted` | whether the visitor may have gone back to an older answer: of the first six only that one of them happened and whether a key types into a field, never which key or where. Of the last four, which control was used, whether the button shows no more than "+" or "−", its classes and `aria-*` and `data-*` attributes, and once a read request follows, what the field says then and when an older answer comes (never a field for a secret: a password, a card number): in memory only, at most 24 actions, forgotten 30 s later, never sent | yes |
| `window` (capture, passive; only once the same chunk has loaded) | `click`, `change`, `submit`, `keydown`, `input`, `pointerdown`, `pointerup`, `pointercancel`, `dragstart`, `dragend`, `drop` (one `addEventListener` site, a loop over the list) | [src/reflex/press.ts](src/reflex/press.ts) `Press` | a change shown before it was saved: which control was pressed, whether a field holds something typed or something is being dragged (then the app is never asked to load again). With a press comes a `MutationObserver` on `<body>` until 50 ms after its request left (600 ms when it sent none), and once more for 120 ms when that request failed: what changed stays in memory, nothing of it is sent or logged | yes |
| `window` (capture, passive; only once the same chunk has loaded) | `pointerdown`, `pointerup`, `pointercancel`, `wheel`, `keydown`, `popstate`, `blur`, `timeupdate`, `progress`, `ended`, `scroll`, `resize` (one `addEventListener` site, a loop over the list) | [src/reflex/second.ts](src/reflex/second.ts) `Second` | whether a press may be the one before it once more: where and when the pointer went down, and that something else was done in between (another key, a drag, a scroll, a way back, another window); and, for the last five, that a request the app sends meanwhile was not asked for by a press. At a press, the words, the state and the class of the control itself, and the words of the buttons around it (a keypad). All of it stays in memory; nothing of it is sent or logged | yes |
| `window` (capture, passive; only once the same chunk has loaded, and not with `visual: false`) | `popstate`, `hashchange`, `focusin`, and what the checks of a visit listen to: `invalid`, `beforetoggle`, `click`, `keydown` | [src/visit/notes.ts](src/visit/notes.ts), [src/visit/index.ts](src/visit/index.ts): report only, nothing is changed. What a field held when the visitor came to it stays in memory (never of a field for a secret); of a key only that one letter was pressed while no field had the focus, never which |
| `window` (`pointerdown` and `keydown` in capture; only once the same chunk has loaded) | `pointerdown`, `keydown`, `blur`, `visibilitychange`, `pagehide`, `pageshow` (one `addEventListener` site, a loop over the list) | [src/reflex/writes.ts](src/reflex/writes.ts) `Writes` | only that one of them happened, never which key or where: a failed write is not sent again once the visitor went on | yes |
| `window` / `document` | `pagehide` / `visibilitychange` | [src/runtime.ts](src/runtime.ts) constructor | the session summary for your `sinks`; in observe (0.3.0), deciding the situations deferred while the tab was hidden; when the page is left, dropping what the model did not come for | yes |
| `window` / `navigation` (1.0.0; the second where the browser has the Navigation API) | `pageshow`, `beforeunload` / `navigate` (these and the two above: one `addEventListener` site) | [src/runtime.ts](src/runtime.ts) constructor | with `pagehide`: the requests a browser breaks off because the page is left are no failures and are not reported; only the time, and whether the document stays the same, is read; never `preventDefault`, and no browser of today keeps a page out of its back/forward cache for it | yes |
| `window` / `document` | `pagehide` / `visibilitychange` | [src/telemetry/client.ts](src/telemetry/client.ts) `TelemetryClient` | the final telemetry flush (only while telemetry is on) | yes |
| `window` | `load` (once) | [src/model/host.ts](src/model/host.ts) `scheduleIdle` | start the text model's download at idle after the page loaded (only with `model.engine: "text"` or a customised `vocabulary`; otherwise it loads when it is first needed, and Reflex loads right after init, both without a listener) | yes |
| `document` | `securitypolicyviolation` (while the text model loads) | [src/model/host.ts](src/model/host.ts) `watchCsp` | name a CSP-blocked model download in one warning | yes, when loading ends |
| `document` | `DOMContentLoaded` (once) | [src/cdn/config.ts](src/cdn/config.ts) `whenBody` | mount the devtools overlay when `<body>` exists | fires once |
| the text model's `Worker` | `message`, `error`, `messageerror` | [src/model/host.ts](src/model/host.ts), [src/cdn/global.ts](src/cdn/global.ts) `blobModuleWorker` | the worker GenClass started | terminated |
| inside the worker | `message`, `securitypolicyviolation` | [src/model/worker.ts](src/model/worker.ts) | the worker's own scope | terminated |
| the devtools overlay (only when mounted) | `keydown` on `document` (capture: Alt+Shift+G toggles the overlay and calls `preventDefault` on that combination only), clicks and keys inside its own shadow root, `matchMedia` theme changes (only with `theme: "auto"`, the default before 0.3.0-beta.1) | [src/devtools/index.ts](src/devtools/index.ts), [src/devtools/ui.ts](src/devtools/ui.ts) | the overlay | on unmount |
| `document` (capture), `window` | `securitypolicyviolation` (at most 50 kept), `load` (once) | [src/visual/start.ts](src/visual/start.ts) `startVisual` | measured visual checks ([VISUAL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md)), only when `InitOptions.visual` is on for this page: violations during page load cannot be queried later; the checks' chunk loads 1.5 s after `load` | `securitypolicyviolation` yes; `load` fires once and is inert after `destroy()` |
| `document`, `window`, `document.fonts` (capture, passive; only once the visual chunk runs) | `document`: `error`, `load`, `securitypolicyviolation`, `click`, `pointerover`, `focusin`, `pointerdown`, `pointerup`, `pointercancel`, `keydown`, `visibilitychange`, `prerenderingchange`; `window`: `wheel`, `touchstart`, `touchmove`, `scroll`, `hashchange`, `popstate`, `resize`, `pageshow`; `document.fonts`: `loadingdone`; `matchMedia("(prefers-color-scheme: dark)")`: `change` | [src/visual/engine.ts](src/visual/engine.ts) `Visual.install` | measured visual checks: failed assets, clicks swallowed by an invisible layer, hover and focus contrast, focus under a sticky header, scroll attempts on a locked page. Read only: never `preventDefault`, `stopPropagation` or a write | yes |
| `window` (capture, passive), `document` (only with `InitOptions.analytics` or `rt.analytics.start()`, once the analytics chunk runs) | `window`: `click`, `pointerdown`, `pointermove`, `keydown`, `focusin`, `popstate`, `wheel`, `touchstart` (capture), `scroll`, `pagehide`, `pageshow`; `document`: `visibilitychange`, `prerenderingchange` (once, on a prerendered page) | [src/analytics/index.ts](src/analytics/index.ts) `startAnalytics` | interaction analytics ([ANALYTICS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/ANALYTICS.md)): page views, engaged time, scroll depth, and clicks, rage clicks and dead clicks per element key, sent as `interactions` telemetry events. Trusted events only; never `preventDefault`, `stopPropagation` or a write; nothing reaches the event log or the model | yes, and on `rt.analytics.stop()` |
| `window`, `document` (capture, passive; only with `InitOptions.watch` or `rt.watch.start()`, once the Live Watch chunk runs and the collector said the app's plan records) | `window`: `pointermove`, `click`, `resize`, `pagehide`, `pageshow`; `document`: `scroll`, `input`, `change`, `paste`, `drop`, `visibilitychange` (one `addEventListener` site, a loop over the list) | [src/watch/index.ts](src/watch/index.ts) `record` | Live Watch and recordings ([LIVE-WATCH.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/LIVE-WATCH.md)): the pointer, clicks, scrolling, typing as dots, the window size, leaving the page. Never `preventDefault`, `stopPropagation` or a write; nothing reaches the event log or the model | yes, and on `rt.watch.stop()` and when a recording ends |

## Objects it instruments after handing them to the app

| Object | What | File | Mode | Effect |
|---|---|---|---|---|
| each `Response` the app receives from `fetch` | own properties `json`, `text`, `arrayBuffer`, `blob`, `formData`, `bytes` and `clone` that call the native methods and then restore the request's causal context | [src/observe/fetch.ts](src/observe/fetch.ts) `instrumentResponse` | all | same results, one extra microtask; `res.json !== Response.prototype.json` |
| a `Response` GenClass made (guard/heal actions only) | a new `Response` with the header `x-genclass: cached`, `coalesced`, `newer` (the newer answer in place of a late one), `held` (the app's own answer, given to it when its `AbortSignal.timeout()` ran out during a hold) or `blocked` (503, empty body) | [src/observe/cache.ts](src/observe/cache.ts) `makeResponse`, `blockedResponse` | guard: `coalesce`, `discard`; heal: `block`, `serve_cached` | the app can tell it apart by that header |
| each `XMLHttpRequest` the app uses | own accessor properties `onloadstart`, `onreadystatechange`, `onprogress`, `onload`, `onerror`, `ontimeout`, `onabort`, `onloadend` (the getter returns the wrapper around the app's function) | [src/observe/xhr.ts](src/observe/xhr.ts) `wrapHandlers` | all | same calls, possibly queued while a delivery or failure is held |
| an `XMLHttpRequest` GenClass answered (`coalesce`, `block`, `serve_cached`) or sent again (`retry`), or whose hold the app aborted | own properties `readyState`, `status`, `statusText`, `response`, `responseText`, `responseXML`, `responseURL`, `getResponseHeader`, `getAllResponseHeaders`, and `responseType` once it is too late to set it (the browser's error); all removed on the next `open()`, also after `destroy()`; a property a script had put there itself is put back. A request that was never sent gets the events of one that was (`loadstart`, the upload's, `readystatechange` 2 to 4, `progress`, `load`, `loadend`), a held one its queued events. While a `retry` is under way the XHR shows `readyState` 1, status 0 and no answer | [src/observe/xhr.ts](src/observe/xhr.ts) `fake`, `through`, `answer`, `flush`, `unfake` | guard, heal | the response carries `x-genclass`, except after `retry`, where the XHR reads through to the second one GenClass sent |
| an `XMLHttpRequest` GET or HEAD while a 502, 503 or 504 is still arriving | the answer properties above (not `readyState`), only while one of the app's listeners runs, to see whether it reads them: such a failure is not sent again | [src/observe/xhr.ts](src/observe/xhr.ts) `gateCall` | guard, heal | same values |
| each `WebSocket` created while installed | an own `send` that records the send (its summary computed when read), then calls the native `send` with the same data; `close` (subclass method) first gives the app the messages GenClass still holds, then calls the native `close` with the same arguments; GenClass's own listeners for `message`, `close`, `error`, `open` | [src/observe/websocket.ts](src/observe/websocket.ts), [src/observe/messages.ts](src/observe/messages.ts) `MessageGate` | all; holding only in guard/heal | a held message is stopped (`stopImmediatePropagation`) and later re-dispatched as a copy (`isTrusted` false, same `data`, `origin`, `lastEventId`, `ports`), in order. In heal with Reflex (`again`, 1.0.0) the newest message is dispatched once more as such a copy |
| each `EventSource` | `addEventListener` (subclass method) makes sure GenClass sees custom event types first; `close` (subclass method) first gives the app the events GenClass still holds, then calls the native `close` | [src/observe/eventsource.ts](src/observe/eventsource.ts) | all; holding only in guard/heal | as WebSocket |

## Automatic state discovery (React, Redux, Zustand)

Installed with `autoState` (on by default for `@genclass/runtime/auto` and the script tag; `GenClass.init` needs
`import "@genclass/runtime/discover"` first), never under `?genclass=off`. Code: [src/discover/](src/discover/).

| Source | Hook point | What GenClass does there | Store kind | May GenClass change it? |
|---|---|---|---|---|
| React ≥ 16.8.6 (all renderers, dev and prod builds) | `__REACT_DEVTOOLS_GLOBAL_HOOK__` (above) | on each commit, looks for the components that changed only among those that re-rendered (it stops looking after 1 ms or 20,000 fibers; recording what it found is not part of that limit) and records their `useState`, `useReducer`, `useSyncExternalStore` and class-component state: of components that have a name, and in production builds, where a bundler may drop it, also of those without one. A `forwardRef` component whose name the build dropped is not recorded, unless it has a `displayName`. Bounds: ≤ 3 instances per component and ≤ 48 component stores, next to these ≤ 16 stores of components without a name, 1 each; ≤ 16 hooks per component. Functions, promises, elements, DOM nodes and class instances are skipped. What a password, card or one-time-code input holds, or held since the page loaded, is redacted where the state has it as a value of its own (among the first 512 parts of a value and 512 more in its lists), and so is from then on all that comes to the same place | `observed` | **No.** Never held, dropped, reverted, rolled back or resynced (`state/hub.ts` `StoreHub.observe` only records; mutation `discard`/`defer` are not offered: `situation/build.ts` `builtinUnavailable`; rollback needs a writable store) |
| React renderers that inject after GenClass, before that React has rendered | the renderer's hooks dispatcher (`ReactSharedInternals.H` in React 19, `ReactCurrentDispatcher.current` before) becomes an accessor that returns an object inheriting from React's dispatcher with own `useState`/`useReducer` whose setters are wrapped; class instances' `updater` is wrapped. When another copy of GenClass put its accessor there first (the app's own, next to the one of a test runner or a script tag), ours goes around what that one hands out, so both see each setter (React DevTools then lists a `useState` as `State(State(State))`); an accessor of anything else (`@preact/signals-react/auto`) is put back as it was. If another library puts its accessor there after React's first render (`@preact/signals-react` 1.x loaded with a later route), GenClass's wrappers are out of use from then on: each setter changes once at that moment, so an effect that depends on one runs again. The dispatcher of `react-dom/server` in the browser is handed through as it is | the wrapper calls the real setter unchanged and first notes which operation (request, timer, user action) called it | none | No. After `destroy()` the wrappers stay (React keeps the setters' identity) and pass through |
| Redux and Redux Toolkit stores created with the Redux DevTools compose or enhancer (RTK's default) | `__REDUX_DEVTOOLS_EXTENSION_COMPOSE__`, `__REDUX_DEVTOOLS_EXTENSION__()` | adds GenClass's Redux enhancer innermost (as the manual `genclassEnhancer`, [src/adapters/redux.ts](src/adapters/redux.ts)); the real extension stays outermost | `adapter` (full) | **Yes, in guard/heal**: like a registered store (a salient async dispatch may be held with `policy.holdWrites`, dropped, late-reverted within 800 ms, rolled back). Redux stores created before a runtime attached are observed only |
| Zustand `devtools()` middleware and other Redux DevTools `connect()` clients | `__REDUX_DEVTOOLS_EXTENSION__.connect` | records every state they send (functions left out), attributed to the operation that made the change | `observed` | **No** |

`test/invariants/discovery.test.ts` checks the "No" rows with a hostile model in heal mode.

## Stores you register

`rt.atom`, `rt.guard`, `rt.adapter`, `useGenClassState` ([src/adapters/react.ts](src/adapters/react.ts)), the Redux
enhancer ([src/adapters/redux.ts](src/adapters/redux.ts): wraps the store's `dispatch` and previews each action
through the reducer once) and the Zustand middleware ([src/adapters/zustand.ts](src/adapters/zustand.ts): replaces the
store's `set` and `api.setState`). These are the only stores GenClass can write: guard may drop or defer a held write
(`policy.holdWrites`, opt-in) or late-revert one within 800 ms; heal may roll back or resync. GenClass writes whole
states back to Redux with the visible action `@@genclass/REPLACE`. Store options: `hold: false` keeps a store's writes
from ever being held.

## Other side effects

| What | Where | When | File |
|---|---|---|---|
| Network: the default decision engine, Reflex (`dist/reflex/index.js`, then `dist/reflex/weights.js`; about 0.7 MB, 0.4 MB compressed), from the same place as the runtime: the app's own bundle, or next to the script tag's file | a dynamic `import()` | right after init with a model (`model.engine: "reflex"`, the default); with `model.preload: "lazy"` at the first salient situation; on small devices and Save-Data too | [src/reflex/start.ts](src/reflex/start.ts) `ReflexProvider` |
| Network, only when the text model is used (`rt.ask`, `rt.decide`, standing questions, custom actions, plugin diagnoses, a customised `vocabulary`, `model.engine: "text"`, or Reflex could not load): the model card, tokenizer, calibration, meta and the model variant (about 10 MB) from `model.baseUrl` (default jsDelivr `@genclass/runtime-model`), and onnxruntime-web's wasm from `model.ortWasmPaths` | with the page's fetch as it was when the module loaded (never through the wrapper) | when one of these first needs it; with `model.engine: "text"` at idle after load; not on devices reporting 2 GB or less nor on Save-Data (`model.loadIf` default, 0.3.0; 0.2.x loads on every device, and on Save-Data only when first needed) | [src/model/loader.ts](src/model/loader.ts), [src/model/backend.ts](src/model/backend.ts) |
| Network (1.0.0): parts of GenClass's own code that only some pages need, from the same place as the runtime: the situation code (`dist/situation/index.js`) for the text model, a decider of your own, or when Reflex's file does not load; the text model's code (`dist/text-model.js` and the files it imports); the flow expectations (`dist/learn/flows.js`) with `learn.expectations: true` | a dynamic `import()` | when one of these first needs it | [src/runtime.ts](src/runtime.ts) `loadSit`, `loadFlows`, [src/model/start.ts](src/model/start.ts) `textCode` |
| Network: anonymous diagnostics to the GenClass collector (`DEFAULT_TELEMETRY_ENDPOINT`, a Cloudflare Worker): a summary about once a minute while decisions continue; every action and veto with its decision record; detections and other non-routine decision records, from 1.0.0 at most 30 a minute (the summary counts all); routine decision records (top diagnosis `expected`, nothing acted) sampled 1 in 4 and capped at 200 per page load (0.3.0; 0.2.x sends every decision record) | native `fetch`/`sendBeacon` captured at module load, `text/plain`, `credentials: "omit"`, `referrerPolicy: "no-referrer"` | `GenClass.init` in a browser unless turned off ([TELEMETRY.md](TELEMETRY.md)); never in `createRuntime()` | [src/telemetry/](src/telemetry/) |
| Network (0.3.0): a webhook sink's batched POSTs of `{ schema: "genclass-sink/1", version, records }` to the URL the app configured, only when the app adds `webhook()` from `@genclass/runtime/sinks/webhook` or names `webhook:<url>` in its config (`init --sink webhook:<url>`) | with `/auto` and a named sink, first a dynamic `import()` of the sink resolver and then of the adapter, both lazy chunks of the app's own bundle; with the script tag, a dynamic `import()` of the adapter, `dist/sinks/webhook.js`, from where the script was loaded (the CDN, or `data-base` when self-hosted); a named `console-json` sink loads its adapter the same way and sends nothing. The POSTs use `navigator.sendBeacon`, else `fetch` with `keepalive`, both looked up at send time; `headers` force the fetch path; when the fetch path is used, list the URL in `requests.ignore` (the zero-code entries do this for `webhook:<url>`) | with the zero-code entries, the imports when the first sink record arrives; then each round of sink records, and on `pagehide` or when the tab is hidden | [src/sinks/webhook.ts](src/sinks/webhook.ts), [src/cdn/sinks.ts](src/cdn/sinks.ts) `namedSinks`, [src/cdn/sinks-load.ts](src/cdn/sinks-load.ts) |
| Cache Storage | `genclass-runtime-v1` cache (`model.cacheName`): the text model's files, each checked against the card's size and sha256 | text model load | [src/model/loader.ts](src/model/loader.ts) `fetchFile` |
| `sessionStorage` | `genclass:bucket` (`sample`: `act@<sample>` or `observe@<sample>`, reused only under the same `sample`; never read or written at `sample` 0 or 1), the breaker's trip state | `sample` < 1; breaker trips | [src/runtime.ts](src/runtime.ts) `sampleBucket`, [src/decide/breaker.ts](src/decide/breaker.ts) |
| `localStorage` / `sessionStorage` | `genclass:learn` (only with `learn.expectations: true` (0.3.0) or `learn.persist`: learned flows, and operation shapes too with `learn.persist`: signatures, routes and field names with id-like parts normalised, counts, hashed action labels; ≤ `learn.maxBytes`), `genclass:learn:probe` (set and removed once at init when a store is wanted, to check storage works), `genclass:learn:session` in sessionStorage (the tab's session ordinal, with a localStorage store), `genclass:learn:late` (what was seen of overlapping answers: up to 200 hashed endpoints with five counts each; no address, text or value) | only with `learn.expectations: true` or `learn.persist` (by default only `genclass:learn:late`, in sessionStorage, once two requests overlapped); with `learn.expectations` alone, not in jsdom / happy-dom; `learn.persist: false` turns it all off; the runtime's own writes are not recorded as storage events | [src/runtime.ts](src/runtime.ts) `saveProfilesSoon`, `startSession`, [docs/runtime/EXPECTATIONS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/EXPECTATIONS.md) |
| `localStorage` | `genclass.analytics.<token>`: the visit id (16 random hex characters), the time of the visit's last page view or event, and a visited-before flag; written with the storage observer muted (`rt.selfStorage`), so it never becomes a `storage` event | interaction analytics on (`InitOptions.analytics`, `rt.analytics.start()`): each page view and each `interactions` event; removed by `rt.analytics.stop()` (every `genclass.analytics.` entry, also when analytics did not run in this page load) | [src/analytics/index.ts](src/analytics/index.ts) `startAnalytics`, [src/analytics/start.ts](src/analytics/start.ts) `stop` |
| Network (Live Watch only): its chunk (`dist/watch/index.js`), one `GET …/api/v1/watch/ok` that asks whether the app's plan records and the visitor's place allows it, then the recording in POSTs to `…/api/v1/watch` ([TELEMETRY.md](TELEMETRY.md)) | a dynamic `import()`, then the page's native `fetch` | only when the app turned it on (`InitOptions.watch`, `rt.watch.start()`) and telemetry is on with the app's token or a custom endpoint | [src/watch/index.ts](src/watch/index.ts) |
| `sessionStorage` | `genclass.watch.<token>`: the tab's recording id and next chunk number, for 30 idle minutes | a page is recorded; removed by `rt.watch.stop()` (every `genclass.watch.` entry, also when nothing recorded in this page load) | [src/watch/index.ts](src/watch/index.ts), [src/watch/start.ts](src/watch/start.ts) `stop` |
| `localStorage` (read only) | `genclass` (kill switch; read only when the URL has no `?genclass=` value, which takes precedence), `genclass.telemetry` (opt-out) | init | [src/index.ts](src/index.ts) `killSwitch`, [src/telemetry/config.ts](src/telemetry/config.ts) |
| A module `Worker` (`genclass-model`) running onnxruntime-web; inline on the main thread only if the worker cannot start (`model.inlineFallback`, default true; `false` (0.3.0; 0.2.x ignores it): no model then, status `skipped` / `worker-unavailable`). Reflex starts no worker: it runs in plain JavaScript on the page's thread | | text model load | [src/model/host.ts](src/model/host.ts) |
| Memory | ≤ 64 response bodies of ≤ 256 KB (last good GET per identity), ≤ 4 MB of recent responses for coalescing, a 500-event history, 200 decisions, 1,000 audit entries; of an XHR answer only its text (≤ 64 KB) for as long as [src/reflex/late.ts](src/reflex/late.ts) compares answers, never the XHR itself; with Reflex, the bodies of recent requests as text (≤ 64 KB each, not redacted: up to 30 writes, and up to 40 writes and 40 reads for the checks of a visit), and for those checks also the answers of these reads (≤ 64 KB each) and the last 40 values typed in each of up to 60 fields (never of a field that may hold a secret), until newer ones replace them or the page goes; while overlapping answers are compared, the words of the page's text nodes are read, those in open shadow roots of custom elements included (at most 200,000 characters, 60,000 nodes and 20 ms per read, about 2% of the time; a bigger page is not read), to see whether an answer's words are on the page: only the yes or no and counts are kept; the same reading, for its numbers, at a write that a press sends (whether the page counted the press before), also before Reflex's files are there ([src/observe/page.ts](src/observe/page.ts); the numbers of the last 16 such writes; then at most 8,000 elements and 5 ms, a bigger page is not read) | always | [src/observe/cache.ts](src/observe/cache.ts) |
| Console | one line per detection or intervention (`report`), the telemetry notice, warnings | `report: "console"` (default) | [src/decide/report.ts](src/decide/report.ts) |
| Network: the measured visual checks' chunk (`dist/visual/index.js`, from the same place as the runtime) | a dynamic `import()` | 1.5 s after `load` when `InitOptions.visual` is on for the page (development hosts by default), or when the devtools overlay mounts or `rt.checkNow()` runs | [src/visual/start.ts](src/visual/start.ts) |
| Network: the interaction analytics chunk (`dist/analytics/index.js`, from the same place as the runtime), then `interactions` events on the telemetry batches | a dynamic `import()` | only when the app turned analytics on (`InitOptions.analytics`, `rt.analytics.start()`) and telemetry is on with the app's token or a custom endpoint | [src/analytics/start.ts](src/analytics/start.ts) |
| Console | `[GenClass] Check (measured): ...`, one collapsed group per finding with its measured values (at most 10 a pass, then one line) | measured visual checks on | [src/visual/bridge.ts](src/visual/bridge.ts) |
| Console | `[GenClass] Interaction analytics are on ...` once per page; `[GenClass] analytics: true needs the app's token; nothing is recorded.` | analytics on; `analytics: true` without a token | [src/analytics/index.ts](src/analytics/index.ts), [src/analytics/start.ts](src/analytics/start.ts) |

## The coding-agent link (development only)

`connectAgent(rt)` from `@genclass/runtime/agent` ([docs/runtime/AGENT.md](../../docs/runtime/AGENT.md)) is not part of
`GenClass.init()`, `/auto` or the script tag: an app imports it in its development build. It returns an inert
connection on any page not served from this machine (localhost, 127.x, `*.localhost`; `anyHost: true`
widens it) and with a non-loopback bridge URL. Connected, it:

| What | Where | When | File |
|---|---|---|---|
| Wraps the runtime's delivery gate (`RuntimeImpl.runDelivery`) | the instance property; `disconnect()` (and `rt.destroy()`) restores it and delivers anything held | always while connected; holds only fetch/XHR responses and only with a schedule (`fifo`, `seeded`, `given`): each at most its `delay` plus `maxHoldMs`; without a schedule a page load's first responses wait for the bridge's hello (at most `helloTimeoutMs`, 600 ms; `hold: false` turns every hold off); failures, aborts, WebSocket/EventSource messages, protected requests and routes in mode "off" are never held | [src/agent/index.ts](src/agent/index.ts), [src/agent/schedule.ts](src/agent/schedule.ts) |
| Wraps the request ignore list (`RuntimeImpl.mIgnore`) | so the fetch observer passes the link's own requests to the bridge straight through (no op, no event) | while connected | [src/agent/index.ts](src/agent/index.ts) |
| Wraps `window.setTimeout` and `window.clearTimeout` (over the runtime's own wrap) | counts pending app timers of at most 1 s (debounces) so a page is not "quiet" before its debounced request starts; every call goes to the original with the same arguments; intervals and longer timers pass untouched | while connected; `disconnect()` restores both if nothing wrapped them since | [src/agent/index.ts](src/agent/index.ts) |
| Listens to `error`, `unhandledrejection` (for stacks) and `pagehide` (final flush) on the page's global | non-capturing, passive reads | while connected | [src/agent/index.ts](src/agent/index.ts) |
| Reads the page's visible text (`document.body.innerText`) and form values (not password, card, one-time-code or secret-named fields) | at quiet points (no event for 400 ms) | while connected, `dom: true` (default) | [src/agent/index.ts](src/agent/index.ts) `snapshot` |
| Network: hello and batched events to the local bridge (`http://127.0.0.1:47357`) | the page's fetch (passed through by the ignore list) and `sendBeacon` on exit; `text/plain`, `credentials: "omit"`, `referrerPolicy: "no-referrer"`; loopback URLs only | while connected | [src/agent/link.ts](src/agent/link.ts) |
| Global | `__GENCLASS_AGENT__` (the connection, for tests); reads `__GENCLASS_SCHEDULE__` and `__GENCLASS_AGENT_URL__` | while connected | [src/agent/index.ts](src/agent/index.ts) |

It never writes to the event log and never feeds a situation, a decision or the model.

## What each mode may change

**observe** (the default) never holds, delays, drops, retries, replays or answers anything, and never writes app state.
In code: `permittedActions` is empty in observe ([src/decide/policy.ts](src/decide/policy.ts) `modeAllows`), so
`trigger()` never waits; `deliveryHoldable` is false, so a response is released synchronously before any body read
(`runDelivery`); `requestHoldable` is false, so a request whose body GenClass reads for its identity is sent first
([src/observe/fetch.ts](src/observe/fetch.ts) `runRequest`); store holds need `mode !== "observe"` (`hub.hooks.mayHold`).
What observe does cost: the wrappers above, a few extra microtask hops, response clones, CPU for situations and the
model (Reflex on the page's thread, the text model in its worker), the model download and, from `GenClass.init`, telemetry. `test/invariants/observe.test.ts`
compares everything the app observes, with virtual timestamps, against a run without GenClass while a hostile model
answers every situation.

**guard** (opt-in) adds holds and the guard-tier actions; **heal** (experimental) adds the heal tier. A hold never
exceeds the hold budget (`policy.holdBudgetMs`; "auto" = 800 ms with an engine that answers at once, such as Reflex, and
1.5 × the model's median latency clamped to 150 to 800 ms with the text model),
including the time spent waiting for a body, deferred re-decisions and `onBeforeAction`
(`test/invariants/network.test.ts`, `test/invariants/state.test.ts` "the hold budget caps ..."). When the model is
not ready, slow, erroring or over its rate limit, the subject proceeds unchanged (fail open). The hold budget bounds the wait
for a decision and `defer`. The other actions have times of their own, in the table below: `delay` (at most 8 s),
`retry`'s pause (at most 5 s; with Reflex up to 8 s where the server asks for it with `Retry-After`) and `coalesce`, which waits for the
identical request's answer (at most 8 s). With Reflex (heal, 1.0.0) a newer write to the same thing waits for the repeat of
an older one that is on its way (at most 8 s, usually one round trip): counted in `rt.summary().heldMs`, and never a request
that must not be held (protected, another origin, a route in observe, `keepalive`), which goes at once while the repeat is
broken off.

**Measured visual checks** ([VISUAL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/VISUAL.md)) only read in every mode. Their runtime fixes need
`visual: { on: true, fix: true }` and guard or heal mode, and only ever do two things: add an owned stylesheet rule
that sets a readable colour on one element (text measured below 1.5:1), or remove one leaked inline
`pointer-events: none` or `overflow: hidden` declaration on `html` or `body` after recording it. Each is re-measured
50 ms later and undone if it did not help, undone by `finding.fix.undo()`, and undone automatically on
`setMode("observe")`, the breaker, `pause()` (within 2 s), `disable()` and `destroy()`
([src/visual/fix.ts](src/visual/fix.ts)).

Every term can only lower the mode: `routes` rules, `sample`, the breaker (after 2 undos or 3 errors following actions,
the session drops to `observe`), a hidden tab (nothing new is held; background decisions are skipped in guard and heal; in observe Reflex decides them there and then, and with the text model
they are deferred until the tab is visible; they can only detect) and
`?genclass-mode` (and `?genclass-aggr`, `?genclass-sample=0`), on every host. Since 0.2.2 no URL or `localStorage`
switch can raise the mode on a production host, and since 0.2.3 and 0.3.0-beta.2 `debug: true` does not change that:
`?genclass=guard` or `heal` raises only on a development host, http(s) on a loopback name with an explicit port or
`*.test` ([src/devhost.ts](src/devhost.ts); never Capacitor, Tauri, Electron, intranet or private-address hosts; see
[THREAT-MODEL.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/THREAT-MODEL.md)).

## What it never does

| Never | How it is ensured | Test |
|---|---|---|
| changes a request's URL, method, headers or body | the native `fetch`/`send` gets the app's own `input`/`init`/`body`; a replay (`retry`, `hedge`) sends the same `init`, or a `Request` rebuilt from the original with the ≤ 64 KB of body bytes read for its identity (larger `Request` bodies are not replayable). A request that goes out after the app's call returned carries the options, headers and body as they were at the call | `test/fetch.test.ts`, `test/invariants/network.test.ts` |
| reads or writes cookies, or changes `credentials` | `document.cookie` is never accessed; `init` is passed through | static: no `cookie` access in `src/` outside redaction name lists |
| sends a non-idempotent request twice without an idempotency key | `retry` and `hedge` are only offered for GET/HEAD/OPTIONS/PUT/DELETE/TRACE or with an `Idempotency-Key`-style header (`policy.idempotencyHeaders`) or opt-in body field (`policy.idempotencyBodyFields`): `situation/build.ts` `repeatUnsafe`. With Reflex a write needs more than its method (`reflex/writes.ts` `unsafe`), and a GraphQL query sent by POST may be repeated, as it only reads; `hedge` is GET only | `test/invariants/network.test.ts` "never sent twice" |
| serves a cached response to anything but an identical GET | `serve_cached` needs `method === "GET"` and a cached body for the same identity (method, URL, headers, body, and `credentials`, `cache`, `mode` and `redirect` where they are not the default), and never for a read with `cache: "no-store"`, `"reload"` or `"no-cache"` | `test/review-fetch.test.ts`, `test/fetch.test.ts` |
| acts on a protected, cross-origin or off/observe-scoped subject | gate steps 1 to 3 (`blockOf` → reason `protected`, `cross-origin`, `scope`), checked before thresholds, `allow`, `eager` and shadow; `onBeforeAction` is not even asked; a protected request is never held and never waits for its body; its response's causal chain is protected too | `test/invariants/network.test.ts`, `test/presets.test.ts` |
| runs an action the runtime did not offer | `top` must be one of `built.actions`; the gate only considers permitted, offered actions | `test/invariants/network.test.ts` "out-of-vocabulary" |
| writes discovered React or Zustand state | observed stores are only recorded (`StoreHub.observe`) | `test/invariants/discovery.test.ts` |
| reorders writes to a store, or messages on a socket | held writes wait in the store's queue (`StoreHub.drain` applies in proposal order); held messages queue behind the head (`MessageGate`) | `test/no-reorder.test.ts`, `test/invariants/network.test.ts` "sync loop" |
| records password, card or one-time-code input values | `isSensitiveField` → empty value; the default redactor runs first and a custom `redact` can only redact more | `test/redaction-v2.test.ts`, `test/review-redaction.test.ts` |
| throws into the app | installers, hooks, listeners, sinks and plugins run in `try/catch`; a failed action runs the passive action | throughout |
| keeps acting after `disable()` | holds are released unchanged, observers uninstalled, the text model's worker terminated | `test/invariants/state.test.ts` "disable" |

## Actions: preconditions and reversibility

Holding (waiting for the decision) is not an action: it only adds latency, within the hold budget, and the subject then
proceeds or the chosen action runs. Every action is recorded (`rt.interventions()`, `rt.explain(id)`, the console,
`sinks`, `rt.audit()`) with one sentence saying exactly what changed. Undo: `record.undo()`, the devtools overlay, or
`rt.disable({ undo: true })` (actions of the last 60 s, newest first). Two undos within 10 minutes trip the breaker.

| Trigger | Action | Tier | What it does | Preconditions (besides the gate) | Undo |
|---|---|---|---|---|---|
| mutation | `discard` | guard | drops a held store write; decided after the write applied (hold budget expired), reverts exactly that write | registered store (not observed-only); held: `policy.holdWrites`; late revert ≤ 800 ms after it applied and nothing written since depends on it (`StoreHub.revertable`) | yes: the write is committed / re-applied |
| mutation | `defer` | guard | holds the write until related in-flight operations finish, then decides again | held write, at most 2 defers, within what is left of the hold budget | not needed: the write applies or is decided again |
| request | `coalesce` | guard | does not send; answers with the response of the identical request in flight or finished ≤ 2 s ago (`x-genclass: coalesced`); never a read that asks past the caches. If that one hangs it stops waiting and sends its own: after 8 s where a repeat would do the work twice, else after 2 × the endpoint's usual p95 (at least 1 s; 3 s without a baseline), counted from the start of the first request, and at least 500 ms. With Reflex (1.0.0) of all writes only the renewal of a login, when both come directly from requests to another address that were refused with a 401 before the new login was there; and never a read whose first answer was asked for before a write of this page to its own origin was done. | fetch with fetch, XHR with XHR; same identity (method, URL, headers, body, and for fetch `credentials`, `cache`, `mode` and `redirect`); a shareable buffered response (≤ 256 KB) that did not lead to another write yet (a reservation that is being paid is not handed out again); not a write the user asked for again after its answer was there, nor one that went through before on this page (+1, +1, +1); not between writes that one piece of code sent in a row or in one go, nor across another write to that address. XHR: same `responseType` (not "blob" or "document") and `withCredentials`; no user or password in `open()`, no `overrideMimeType()`; no body, or a string, `URLSearchParams` or `FormData` without files; no XML read with the default `responseType` | no: the request was not sent. With the text model or a decider of your own any method, POST included (double submits): protect or `deny` it where repeats are deliberate |
| request | `delay` | guard | sends after 250 ms × 2^(recent failure streak), at most 8 s | not with Reflex (1.0.0); fetch; XHR with a body as for `coalesce` | no (latency only) |
| request | `block` | heal | does not send; answers 503 with `x-genclass: blocked` | fetch; XHR with a body as for `coalesce` | no |
| request | `serve_cached` | heal | does not send; answers with the last good response for this identity (`x-genclass: cached`) | GET that does not ask past the caches (`cache` "no-store", "reload" or "no-cache"); a cached body (≤ 256 KB, this page's memory); the endpoint's last answers failed, or the browser is offline; the same request is not already on its way | no |
| delivery | `discard` | guard | delivers the response, then for 10 s drops the writes its causal chain makes over newer data (while interventions stay on: not after `pause()`, observe, `enabled` false or a breaker cap to observe); steps of the app's own bookkeeping (a count that goes down by one, a list that only gets longer or shorter) go through | the response would overwrite newer data; at least one target field in a registered store | yes: the dropped values are restored |
| delivery | `discard` (no visible state) | guard | the app gets the newer answer once more in place of a late older one (`x-genclass: newer`) | fetch GET, no visible state in conflict; both requests started by typing in (or changing) one field, same path and parameter names, exactly one value differs and it names no operation; nothing else happened since the older one (another user action, a key, pointer, wheel, navigation, a request something else started); the newer answer's own words are on the page; for these parameters, since this page loaded, on this route and in this field, a late answer was seen to take a newer one off the page, and the field to ask again, within 2 s, for something the app already had; none was seen to be ignored. Anything unknown counts as no, also a page that may not be read at that moment | no |
| delivery | `defer` | guard | holds the response until related in-flight operations finish, then decides again. A related write that starts or ends sends it to the app first | the response would overwrite newer data; related work in flight; at most 2 defers; within the hold budget | not needed: the response is delivered or decided again |
| failure | `retry` | heal | sends the request again after 200 ms × 2^(attempt − 1) (≤ 5 s); the app gets that attempt's result, but the first failure when the second copy of a write is told that the first one did the work (412; 404 or 410 for a DELETE; event `retry.first`) | fetch: replayable body; fewer than 4 attempts; idempotent method or idempotency key; the app sent no newer write to that address, also none during the pause. With Reflex (1.0.0) a write is sent again only when a second time does the same, and only while the visitor does nothing, twice in 8 s at most (docs/runtime/API.md, "Failed writes with Reflex"). XHR: an asynchronous GET or HEAD, once, after 502, 503 or 504; with Reflex after any 5xx, 408 or 429, at most three times, and the writes a fetch may repeat. Only while the app has seen nothing of the failing answer; after a network error or timeout only when it has no `readystatechange` listener or handler (for a write, no `upload.onerror` either) | no |
| failure | `serve_cached` | heal | answers the failed request with the last good response | fetch; GET that does not ask past the caches; cached body | no |
| stall | `hedge` | heal | sends a second identical request; the first good answer reaches the app | fetch; GET; replayable; with Reflex (1.0.0) only where the server lets its answers be kept (`Cache-Control`) | no |
| stall | `serve_cached` | heal | answers with the cached response; the original continues in the background | fetch; GET that does not ask past the caches; cached body | no |
| inconsistency | `rollback` | heal | restores the involved writable stores to the last consistent snapshot (not what was changed in place inside a class instance or a typed array) | a snapshot exists; an involved store is writable | yes: the replaced values are restored and the violation is muted |
| inconsistency, transition | `resync` | heal | calls the store's `resync` handler (your code) | a `resync` handler | your handler |
| inconsistency (a change shown before it was saved, 1.0.0) | `resync` | heal | calls the store's `resync` handler (your code) | Reflex; a `resync` handler; the write behind a press failed, the app heard of it, and at least half of what the press changed still stands on the page | your handler |
| delivery | `again` | heal | delivers the older data and, when the page falls back to it, hands over the newest once more | Reflex (1.0.0); the page was seen to show the newer data | no |
| press | `skip` | guard | a second press of a button, a checkbox or a form is kept from the page: `stopImmediatePropagation()` and `preventDefault()` in the first listener of `window`, before the event reaches the app: no `click` or `submit` listener behind it hears of it | Reflex (1.0.0), whose answer is there before the listener returns; less than 0.3 s after the press before it (a checkbox or switch: 0.2 s), on the same control or on what stands in its place now, nothing else done in between; the first press sent a request of the page's own origin, none of them failed or was protected; not a key of a keyboard on the page; no modifier key, no drag; not a field, slider, editor, canvas, video or `<summary>`; the app has not acted at `pointerdown` already | not needed: a press 0.3 s later is always heard, and that control is left alone from then on. A skipped press is gone, whatever becomes of the first write: GenClass never presses anything itself |
| transition, error | `rollback` | heal | restores only the fields the operation's own chain wrote (and nobody overwrote since) | such fields exist in writable stores | yes |
| any | custom (`rt.action`, plugins) | heal unless declared `guard` | your code; `ctx.builtin(name)` runs a built-in under the same gate | `on` triggers; `applicable()` | `ctx.onUndo(fn)` |

## Money and identity flows

Automatic intervention in payment, checkout and sign-in flows is not recommended. Keep them observe-only with
`requests.protect`, which is checked before everything else and covers the request, its response and what its
response callbacks cause, as far as the causal context reaches (see the limit below the example):

```js
import { GenClass, protectPreset } from "@genclass/runtime";
GenClass.init({ mode: "guard", requests: { protect: [...protectPreset("payments", "auth"), "/api/cart"] } });
// JSON configs (window.GENCLASS_CONFIG, the options file `init` writes; the meta tag has no key for it):
window.GENCLASS_CONFIG = { requests: { protect: ["preset:payments", "preset:auth"] } };
```

`npx @genclass/runtime init` suggests the second form when the project depends on a payment SDK (Stripe, PayPal,
Braintree, Adyen, Square, Paddle, ...) or has source files named like a checkout or payments page. The presets
([src/presets.ts](src/presets.ts)) match URL words such as `checkout`, `payment(s)`, `payment_intents`, `billing`,
`invoice`, `charge`, `refund`, `subscription`, `order`, `transaction`, `transfer`, `payout`, `wallet` and provider
names (Stripe, PayPal, Braintree, Adyen, Klarna, Square); `auth` matches `login`, `logout`, `sign-in`, `sign-up`,
`oauth`, `token`, `session`, `sso`, `saml`, `oidc`, `mfa`, `otp`, `password`, `verify`. They over-match on purpose
(protection only removes interventions). Cross-origin requests (a payment provider's own API) are never acted on in
any case. Alternatively put the routes under a `routes` rule with `mode: "observe"`.

An entry in `requests.protect` (and in `requests.ignore`) matches the URL as the app sent it or with its path as a
server routes on it: percent-decoded, `;` path parameters dropped, dot segments resolved, repeated slashes collapsed.
So `"/api/checkout"` and the presets also cover `/api/check%6Fut`, `/api/checkout;jsessionid=1` and
`//api/./checkout`. Matching is case-sensitive for your own strings (the presets ignore case), and the query string is
matched as sent.

Where the chain ends: protection follows the causal context, which reaches the response callbacks themselves, their
promise continuations in the same task, and the `setTimeout` / `setInterval` callbacks they schedule. Work a callback
defers through an API GenClass does not wrap (`requestAnimationFrame`, `MessageChannel`, `postMessage` and the others
under "Not wrapped or observed" above) starts a new chain, so a store write made there is an ordinary write: in guard
or heal it can be held or discarded like any other. (Best effort: such work the browser runs in the moment between a
response's task and GenClass's end-of-task callback can still inherit the response's context, protection included.)
If a payment or sign-in page writes its result that way, keep the whole page observe-only with a `routes` rule
(`{ match: "/checkout", mode: "observe" }`), which covers every write made while that page is open.

## Turning it off and restoring the page

| How | Effect | Code |
|---|---|---|
| `?genclass=off` or `localStorage.genclass = "off"` | nothing is installed: no observer, no discovery hooks, no model, no telemetry | [src/index.ts](src/index.ts) `initUnsafe`, [src/cdn/config.ts](src/cdn/config.ts) `isKilled` |
| `enabled: false` | installs nothing | `RuntimeImpl` constructor |
| `enabled` predicate / source turning false | pass-through: held subjects released, nothing decided | `followEnabled` |
| `rt.pause()`, `rt.setMode("observe")` | held subjects released; nothing is held or acted on until `rt.resume()` or another mode | `releaseHolds` |
| `rt.disable()` | releases every held subject unchanged, then `destroy()` | `disable` |
| `rt.disable({ undo: true })` | also undoes the actions of the last 60 s, newest first (not counted by the breaker) | `disable` |
| `rt.destroy()` / `GenClass.destroy()` | telemetry's final flush, every uninstaller in reverse order (the "After `destroy()`" column above), plugins' cleanups, store subscriptions, the text model's worker | `destroy` |

Per-object instrumentation already handed to the app (a `Response`'s methods, an XHR's handler accessors, sockets
created while installed) stays attached and passes through.

## Audit trail

`rt.audit(n?)` returns JSON-serialisable entries for every decision, action, undo, breaker trip and reset, and control
change (`setMode`, `setAggressiveness`, `pause`, `resume`, `enabled`, `disable`), each with a timestamp, sequence
number, session id, the effective and requested mode, the aggressiveness profile, the gate kind, thresholds and their
source, the model's probabilities, the action proposed and the one that ran with the reason, the hold and the model
(name and version; for the text model also variant, device and the sha256 its file was verified against). `InitOptions.audit` sets the in-memory
size (default 1,000) and a `sink` for your own logging. Query values in free text are replaced with "…". The trail is
built from values the runtime already has: it never feeds a decision, never changes what the model reads and is never
sent anywhere by GenClass ([src/decide/audit.ts](src/decide/audit.ts); API: [API.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/API.md)).

## Machine-checked inventory

`test/interception.test.ts` parses this block. `patch` lines name what a runtime with every observer and `autoState`
changes on a browser global, and whether `destroy()` restores it or leaves it in place (inert). `listen` lines are the
listeners it adds to `window` and `document` (all removed by `destroy()`). `sites` lines count the patch sites per file
in `src/` (`addEventListener(` and `addEventListener?.(` calls, `Object.defineProperty(`, `Reflect.set`/`defineProperty`, assignments to
global, prototype and hook objects): a change in a count fails the test until the rows above and this block are
updated. `src/protect.ts` counts two `Object.defineProperty(` calls that are not interceptions: `protect()` sets
`name` and `length` on the wrapper function it returns (its own object, never a page global; nothing to restore).

<!-- inventory:start -->
```text
patch window.fetch restored
patch window.setTimeout restored
patch window.setInterval restored
patch window.WebSocket restored
patch window.EventSource restored
patch window.__REACT_DEVTOOLS_GLOBAL_HOOK__ stays
patch window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ restored
patch window.__REDUX_DEVTOOLS_EXTENSION__ restored
patch XMLHttpRequest.prototype.open restored
patch XMLHttpRequest.prototype.send restored
patch XMLHttpRequest.prototype.abort restored
patch XMLHttpRequest.prototype.setRequestHeader restored
patch XMLHttpRequest.prototype.overrideMimeType restored
patch XMLHttpRequest.prototype.addEventListener restored
patch XMLHttpRequest.prototype.removeEventListener restored
patch history.pushState restored
patch history.replaceState restored
patch Storage.prototype.setItem restored
patch Storage.prototype.removeItem restored
patch Storage.prototype.clear restored
observe PerformanceObserver longtask
listen window click
listen window input
listen window change
listen window submit
listen window keydown
listen window focusin
listen window pointerdown
listen window mousedown
listen window keyup
listen window pointermove
listen window pointerup
listen window wheel
listen window scroll
listen window error
listen window unhandledrejection
listen window rejectionhandled
listen window popstate
listen window hashchange
listen window pagehide
listen window pageshow
listen window beforeunload
listen document visibilitychange
listen document input
sites src/adapters/zustand.ts 1
sites src/agent/index.ts 7
sites src/analytics/index.ts 2
sites src/cdn/config.ts 1
sites src/cdn/global.ts 3
sites src/cdn/worker.ts 1
sites src/devtools/index.ts 7
sites src/devtools/ui.ts 1
sites src/discover/react.ts 6
sites src/discover/redux.ts 2
sites src/model/backend.ts 2
sites src/model/host.ts 5
sites src/model/worker.ts 2
sites src/observe/cache.ts 2
sites src/observe/dom-user.ts 3
sites src/observe/errors.ts 7
sites src/observe/eventsource.ts 4
sites src/observe/fetch.ts 7
sites src/observe/messages.ts 6
sites src/observe/nav.ts 6
sites src/observe/storage.ts 6
sites src/observe/timers.ts 4
sites src/observe/websocket.ts 4
sites src/observe/xhr.ts 17
sites src/protect.ts 2
sites src/reflex/late.ts 1
sites src/reflex/press.ts 1
sites src/reflex/second.ts 1
sites src/reflex/writes.ts 1
sites src/runtime.ts 1
sites src/telemetry/client.ts 2
sites src/visit/index.ts 1
sites src/visit/notes.ts 1
sites src/visual/engine.ts 3
sites src/visual/start.ts 2
sites src/watch/index.ts 1
```
<!-- inventory:end -->
