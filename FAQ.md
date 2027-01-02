# GenClass Runtime: questions and answers

Short answers to the questions developers ask about GenClass Runtime, for `@genclass/runtime` 1.0.0 (npm's
`latest` since 2026-12-27). Each answer comes first and the link after it has the details. Every measured number
is from
[RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md) (the compatibility
details from [compat/RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/compat/RESULTS.md)), which
say how and on what each was measured; defaults and limits come from the code. From 1.0.0 GenClass 1, a small network
inside the package, decides (RESULTS.md section 31). The older text model, `@genclass/runtime-model@0.2.0`, decided
everything up to 0.3.6 and now loads only when something needs words.

## What is GenClass Runtime?

GenClass Runtime (`@genclass/runtime`) is an open-source (Apache-2.0) browser library that reports race conditions
in web apps while they happen: stale responses that land over newer data, duplicate requests such as double submits,
inconsistent state and failure storms. A small model runs on the user's device, in plain JavaScript inside the page,
and each report comes with its evidence. By default it only reports (`observe`): it never holds, delays or changes a
request, a response or a state write. The opt-in `guard` mode may act on a few of them
([how often](#can-it-prevent-these-bugs-or-only-report-them)), and `heal` is experimental.

Details: [README](https://github.com/genclass-dev/GenClass#readme),
[package README](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md).

## Does it work in mobile, desktop or server apps?

It needs a web page. Web apps and sites work in any framework or plain HTML, on computers and phones. A web app
packaged for phones or desktops (Capacitor, Tauri, an Electron window) has such a page, so the runtime works in it too.
Those apps serve the page from a local address, where diagnostics are off by default: pass `telemetry: true` with your
token if you want the dashboard to fill. We tested the runtime in a macOS webview at the addresses Capacitor and Tauri
use, not yet in a finished app or on a phone.

A native app (Swift, Kotlin, React Native, Flutter), a server or a script has no web page, so the runtime does not run
there yet. Those platforms get GenClass's own SDKs, and none is released yet.

Details: [packaged apps](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/DASHBOARD.md#does-it-work-in-a-capacitor-tauri-or-electron-app).

## How do I find race conditions in a React app?

Fix the ones you know in code: cancel the previous request in the effect's cleanup (an `AbortController` or an
ignore flag), or compare a request id. To find the rest while the app runs, put `import "@genclass/runtime/auto"`
first in your entry file. React component state is found automatically, and in `observe` each detection prints one
console line with its evidence.

Details: [guide: race conditions in React](https://genclass.dev/guides/race-conditions-react),
[what a detection looks like](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#what-it-looks-like).

## Why does my search box show results for an older query?

The response for an earlier keystroke arrived after the latest one's and overwrote it. Debouncing makes this rarer,
not impossible: cancel the older request, or ignore a response whose query is no longer current. GenClass can report
this as a stale response when it sees the state the response writes: with `/auto` or the script tag, React and Redux
state and Zustand stores with the `devtools` middleware are found automatically; register other state with `rt.atom`
or `rt.guard`. In `guard`, for state it can write, it can drop the stale write when its gate clears.

Details: [guide: stale responses out of order](https://genclass.dev/guides/stale-responses-out-of-order),
[state it can protect](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#state-it-can-protect).

## Is AbortController enough to stop stale responses?

For the requests you wire it to, yes: an aborted request's late response never reaches your state. It does not
cover requests you did not wire, or WebSocket and EventSource messages. GenClass watches fetch, XHR, WebSocket and
EventSource for writes over newer data, but it misses most stale overwrites, so it does not replace the fix.

Details: [How accurate is it?](#how-accurate-is-it)

## How do I stop a double click from submitting a form twice?

Disable the submit button while the request is in flight, and send an idempotency key that the server checks, so a
repeat creates nothing. In `guard`, GenClass can keep an accidental second press from the page: with 1.0.0, on an order
button pressed twice up to 0.19 s apart, no second order reached the server in 62 visits, and in seven framework
apps 70 of 70 double submits came out right with 0 of 439 correct runs changed. Over a wider set of apps it kept 59% of
346 accidental second presses from the page, and 6 of about 176 that were meant (3%). In `observe`, the default, it
only reports the repeat.

Details: [guide: prevent duplicate submissions](https://genclass.dev/guides/prevent-duplicate-submissions),
[RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md).

## Does GenClass change what my app does?

Not in `observe`, the default: it never holds, delays or changes a request, a response or a state write. With 1.0.0,
416 correct test pages in Chromium stayed as they were in `observe`; in `guard` and `heal` 11 got worse, all of them
pages where two login renewals run at once. GenClass's own
work can still shift timing. In the older compatibility matrix (an unpublished 0.1.0-beta.4 build with model 0.2.0,
2026-10-10) it introduced 0 bugs in 3,510 runs. In 4 runs an app's own bug did not
show with GenClass although it took no action (1 in observe, 3 in guard or heal: its own work shifted the timing of
the app's race), and in 38 more guard and heal runs where the bug showed without GenClass, it still showed but the
page or server ended in a different state. `guard` and `heal` act only when their gate clears.

Details: [RESULTS.md §16](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#16-compatibility-matrix-summary)
and §31, [INTERCEPTION.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/INTERCEPTION.md).

## How accurate is it?

GenClass 1, the default from 1.0.0, at `balanced` on held-out moments from apps built with real libraries: it names 53%
of the problems rightly, is right 88% of the time when it names one, and gives 1.2 false names in 100 visits. It is
good at slow and failing requests (97% and 83% named rightly), and weak at duplicates (21%; second presses it handles
better, see above), stale responses (6%) and broken state (2%). When it may act, `guard` takes 32% of the possible
improvement and touches 0.08% of the healthy moments; `heal` takes 55% and touches 0.47%. On simulated apps: 20% at
0.06% and 62% at 1.13%.

The text model, which decided everything up to 0.3.6, was measured another way, so the two sets do not compare: with
the right diagnosis it detected 75% of duplicate submits, 30% of stale overwrites and 6% of broken state on held-out
real apps, with false detections held to at most 2% per clean decision. Its guard acted on 7.5% of the real-app cases
where acting would help, with 0.00% false interventions there. On the same moments as GenClass 1 it named 45% rightly,
with 3.8 false names in 100 visits.

Details: [Measured results](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/OVERVIEW.md#measured-results),
RESULTS.md [§31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md) and, for the text model,
[current numbers in one place](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#current-numbers-in-one-place) (§1, §11).

## Can it prevent these bugs, or only report them?

Both, once you turn fixing on; `observe`, the default, only reports. `guard` (opt-in) can drop a stale write, defer a
response, share the answer of a repeated read, or keep an accidental second press from the page; `heal` (experimental)
can also retry, serve the last good answer, roll back or resync. Each acts only when the model's gate clears.

With 1.0.0 in 910 whole visits to 35 held-out apps, one line installed, `heal` put 21 of 511 visits right that ended
wrong without it and broke 4 of 399 that ended right; `guard` put 8 right and broke 3. So most problems are still only
reported, and double presses are what it prevents best
([above](#how-do-i-stop-a-double-click-from-submitting-a-form-twice)). In the six demos, `guard` made 3 of 43 pages
right that went wrong without it and broke none of 17; `heal` made 4 right and broke 2.

Details: [Modes](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#modes),
[RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md).

## Which frameworks and data libraries does it work with?

It wraps the browser's network APIs, DOM events and timers, so it needs no framework. With 1.0.0, seven apps (React,
Next.js, Vue, SvelteKit, Angular, Solid and plain HTML) ran in Chromium: 0 of 439 correct runs were broken or changed
in `guard` and `heal`. The larger, older compatibility matrix ran React 19, Next.js 16, Vue 3, SvelteKit 3, Angular 22,
Solid 1.9 and plain HTML with 15 data layers in every mode, in Chromium only: 0 bugs introduced in 3,510 runs. It tested an unpublished 0.1.0-beta.4 build with model 0.2.0 on
2026-10-10, and the whole matrix has not been run since. With `/auto` or the script tag, React and Redux state is found
automatically, and so are Zustand stores with the `devtools` middleware (in production builds only with
`devtools(..., { enabled: true })`: found in 240 of 240 runs with it, 0 of 240 without). With `GenClass.init()`,
import `@genclass/runtime/discover` first and pass `autoState: true`. Vue / Pinia, Svelte stores, signals, MobX,
Jotai and Recoil are not discovered: register such state with `rt.atom` / `rt.guard`.

Details: [compat/RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/compat/RESULTS.md),
[automatic state discovery](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#automatic-state-discovery).

## How much does it add to my page?

109 KB of JavaScript (minified, gzip) on every page for `@genclass/runtime/auto` in 1.0.0, 99 KB for the main entry and
112 KB for the script tag. After the start two more files load, about 0.7 MB (0.4 MB compressed): GenClass 1, which
decides in about 0.2 ms, with no worker and no WebAssembly, and adds about 16 MB of memory. On a strict budget, the
[lite install](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#lite-install-after-the-page-has-loaded)
loads GenClass after the page.

The text model loads only for questions, actions and labels of your own, or with `model: { engine: "text" }`: about
13 MB downloaded once on WASM, then cached, and +190 to 280 MB of renderer memory while it is loaded (one pilot app,
runtime 0.1.0-beta.3).

Details: [RESULTS.md §31](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md)
and [§17](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md#17-browser-cost-on-a-pilot-app-2026-10-09-and-2026-10-10),
[Costs](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#costs).

## Does it work without the model, or on phones?

On phones, yes: from 1.0.0 the built-in decisions are plain JavaScript with no worker and no WebAssembly, and they run
on small devices and Save-Data connections too. They were measured in Chromium on a computer, not on a real phone.

With `model: false` nothing is detected by a model and nothing is acted on; it keeps observing (console, `rt.status`,
devtools), and the visual and CSS checks and the opt-in flow expectations, which use no model, still run where they are
on. The text model, when something needs it, is not loaded on devices reporting 2 GB of memory or
less nor on Save-Data connections; `model.loadIf` changes that rule. If no Web Worker can start, the text model runs on
the main thread unless `model: { inlineFallback: false }`; each pass then blocks it (about 180 to 600 ms at 500 to
1,170 tokens on one WASM thread, estimated from runs in Node, not in a browser).

Details: [Costs](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#costs),
[Content-Security-Policy and self-hosting](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#content-security-policy-and-self-hosting).

## Does it send my data anywhere?

Decisions are made in the browser; nothing is sent to make one. Anonymous diagnostics are on by default on public
hosts, sent to the GenClass maintainers to improve the model, and off on local hosts from 0.2.2. They carry
GenClass's decisions and counts (its possible detections too, as `tier: "possible"`), a random per-page
session id, versions, mode, device class, and the app's hostname and id-normalised path; no page text unless the app
opts in. The collector adds a coarse country and stores no IP address or user agent. With an app token they
also carry the token and the names of `protect()`ed functions.

Live Watch is separate: it records visits, with the text on the page and what people type shown as dots, and sends them
to your own dashboard. The setup turns it on for a new app; `--no-watch` leaves it out.

To opt out of the diagnostics for everybody: with the one line (`/auto`),
`<meta name="genclass" content="telemetry=off">` in `<head>`; with the script tag, `data-telemetry="off"`; with your
own start, `GenClass.init({ telemetry: false })` (up to 1.0.0 it does nothing once `/auto` or the script tag has
started GenClass). For one browser: `localStorage.setItem("genclass.telemetry", "off")`, or `?genclass=no-telemetry` for one
page load. Global Privacy Control is honoured.

Details: [TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md),
[PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md).

## What does it cost? Does it need an API key?

The runtime and model are free, open source (Apache-2.0) and need no API key or server. The plans of the optional
genclass.dev service are defined in `billing/plans.json`, which the collector and the pricing page read. Free has
everything for one developer and up to 3 apps: every problem with a fix prompt for your coding agent, the `genclass`
command, asking about your app in plain words, visitor analytics, Live Watch (beta), alerts, export, the GitHub App
on public and private repositories and 90 days of history. Solo Dev, for one developer, adds more apps, longer
history, more recordings and more model runs a day. Startup, sold per seat, adds your team, any number of apps, a
year of history and a custom model trained by GenClass. Enterprise is Startup on agreed terms: a contract,
invoices and self-hosting. Your data is kept at least 90 days on every plan, so an upgrade shows what was counted
before it. A collector you host yourself locks nothing. The pricing page shows the plans in force, with their prices
and limits.

Details: [genclass.dev/pricing](https://genclass.dev/pricing),
[billing/plans.json](https://github.com/genclass-dev/GenClass/blob/main/billing/plans.json).

## How is it different from Sentry, Datadog or my tests?

Error trackers and APM collect exceptions, traces and timings; a stale response or a double submit usually throws
nothing they could collect. Tests usually run on fast, ordered networks, where these bugs rarely show.
GenClass looks for them inside the page while people use it, and its reports can go to your own logging.
Use it next to both.

Details: [How GenClass compares](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/OVERVIEW.md#how-genclass-compares).

## Can it explain flaky Playwright tests?

It can show what the page did while a test ran. `@genclass/playwright` (on npm) puts the runtime on every
page your tests open, holds the app's API calls for a seeded time so that slow-network orders happen the same way
every run, and writes what the runtime saw per test; its reporter turns that into one markdown report for the pull
request. `npx -p @genclass/playwright -p @genclass/runtime genclass-playwright-run` does this for a suite as it is,
with no change to its tests. What it reports is a response applied over newer data or a request sent twice, in which
seeds, not why a test is flaky.

Details: [packages/playwright](https://github.com/genclass-dev/GenClass/blob/main/packages/playwright/README.md).

## How do I turn it off or remove it?

`?genclass=off` in the URL installs nothing on that page load; `localStorage.genclass = "off"` does the same until
you remove it. `enabled: false` installs nothing. `rt.disable()` releases anything held and restores what GenClass
wrapped. `?genclass=no-telemetry` turns off only the diagnostics.

To keep it out for some users, pass a function: `enabled: () => !user.optedOut`. In unit tests, set
`localStorage.genclass = "off"` in the test setup.

To remove it: `npx genclass remove` if you set it up with `npx genclass`; it also takes out the coding agent's link and
the `genclass` command. `npx @genclass/runtime remove` takes out only the lines `init` added to your code and the
package, when nothing else imports or needs it (`@genclass/playwright` keeps it installed; if you edited a marked line,
it changes nothing and lists where). It keeps
`.genclass.local` and its `.gitignore` line. The dashboard stays on genclass.dev either way.

Details: [INTERCEPTION.md, turning it off](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/INTERCEPTION.md#turning-it-off-and-restoring-the-page).

## How was it measured, and does that apply to my app?

On held-out data never used in training: simulated apps, real apps run in headless Chromium, a compatibility matrix
of seven apps (six frameworks and plain HTML) and six demo apps under network chaos. Each recall is reported next
to its false rate. It was not evaluated on your app, so watch `observe` before turning on `guard`.

Details: [RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/RESULTS.md),
[model card](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime-model/MODEL_CARD.md).

## Where can I ask something else?

In [GitHub Discussions](https://github.com/genclass-dev/GenClass/discussions/categories/q-a) or on
[Discord](https://discord.gg/KyKbg6HR76). Report bugs and false detections in
[Issues](https://github.com/genclass-dev/GenClass/issues); the false-detection template asks for the console
group and `rt.explain(id)`.
