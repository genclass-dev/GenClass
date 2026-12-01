# Live Watch and recordings (beta): design

Live Watch shows every screen on an app's site right now, as rounded phone and desktop screens in rows that always
fit the area; click one to follow that visitor. Recordings replays a visit: every page, click and scroll, with
typed text hidden. Both come from one recorder in `@genclass/runtime`, off by default.

Status: built 2026-11-29 on branch `feat/live-watch` (the owner's request that day: "a tab called God's Eye View ...
call it Live Watch", a beta, with a Recordings tab where Free keeps 5 recordings and Live Watch is paid with the 7-day
trial). Not released, not deployed. Widening what telemetry sends needs the owner's OK (AGENTS.md rule 8); section 8
lists what this sends for that OK.

| | Free | Solo Dev | Startup | Enterprise |
|---|---|---|---|---|
| Recordings kept a month, per app | 5 | 5,000 | 20,000 | no limit |
| Live Watch | sample screens behind the trial | yes | yes | yes |

(`billing/plans.json` `limits.recordings_per_month` and the `live_watch` entitlement; a collector you host yourself
locks nothing.)

## 1. What is recorded

What the screen shows, as structure, not video:

- a copy of the page: its elements, attributes, text and styles (`<style>` text, rules inserted through the CSSOM by
  CSS-in-JS, and the text of each linked stylesheet the page can read, with its address for the url()s in it, sent
  once per recording and named by its key on later pages), image and stylesheet addresses, the window size and the
  page's address without its query. The player resolves every recorded address against that page address before
  the node is in its frame, and plays a carried stylesheet from its text, so a replay does not depend on loading the
  app's CSS again (2026-11-30: Live Watch on a Next.js store showed no CSS until both);
- then its changes (inserted and removed nodes, attributes, text), the pointer (sampled every 50 ms), clicks,
  scrolling (every 100 ms per scroller), the window size, typing as dots, checkbox and select state, page changes,
  whether the tab is visible, and flags: rage clicks (3 clicks within 1 s and 40 px), errors and GenClass findings.

Never recorded: scripts, `<noscript>`, `<template>`, objects and embeds, inline handlers (`on*`), `javascript:`
addresses, `nonce` and `integrity`, iframe sources (a grey box instead), video and audio sources (the poster only),
a hidden input's value, anything in a password, card or one-time-code field (`isSensitiveField`: not even its length),
the query string or fragment, `[data-genclass-ignore]` (the devtools overlay). Typed values are dots of the same
length (at most 24) unless the field or an ancestor has `data-genclass-unmask`. In every text and `title`, `alt`,
`aria-label` and `placeholder`, e-mail addresses and runs of 9 or more digits are dots. `data-genclass-mask` turns an
element's text into dots; `data-genclass-block` keeps only its box; `watch: { maskText: true }` masks every text.

Nothing it records reaches the event log, a situation, a fact, the gate or the model (rules 1 to 3; the test "the
event log and the situation are identical with Live Watch on and off").

## 2. When it records

`watch: true` in `GenClass.init`, `data-watch="on"` on the script tag, `watch=on` in the meta tag, or
`window.GENCLASS_CONFIG.watch`. It needs telemetry on and the app's token (or your own endpoint), so every telemetry
opt-out and Global Privacy Control turn it off. `watch: { sample: 0.25 }` records a share of new visits. Crawlers
(a user agent naming a bot, crawler or spider, Lighthouse, PageSpeed, a headless browser) and browsers driven by
automation (`navigator.webdriver`) start nothing, so a page Googlebot renders uses none of the plan's recordings;
`watch: { automation: true }` records them too, for an app's own end-to-end tests. The owner deletes a recording
from the player (Delete, twice; `DELETE .../watch/<recording>`, our Origin only); deleting the app or the account
deletes every recording with it.

The first load carries only a stub (`src/watch/start.ts`, 0.14 KB on `/auto`); the recorder is the lazy chunk
`dist/watch/index.js` (6.9 KB minified and gzipped since 0.3.0-beta.9; rrweb's recorder is 24.1 KB). Before a new recording the chunk asks
the collector `GET /v1/watch/ok`, so an app past its plan's recordings sends nothing. A recording is one tab's visit:
`sessionStorage["genclass.watch.<token>"]` keeps its id and next chunk number for 30 idle minutes, so the pages of a
multi-page site are one recording, each page load starting with a new copy. One console line per page says the page
is recorded. GenClass records no visit from the EU, the EEA, the UK, Switzerland or Quebec, whatever the page asks:
the collector sees where each request comes from (the runtime cannot tell a province), answers the check with
`rec: false` and stores no chunk (src/watch.ts `consentRegion`; the owner, 2026-11-30). Anywhere else an app asks
first, leave it off and call `runtime.watch.start()` once the visitor agrees; `runtime.watch.stop()` stops and forgets
the tab's recording.

## 3. The format (`genclass-watch/1`)

A chunk is a JSON array of events, gzip-compressed by the browser (`CompressionStream`). Each event is an array whose
first item is its type and second its time in ms since the recording started:

| type | rest | what |
|---|---|---|
| `S` | `meta, nodes, [scrollX, scrollY]` | a copy of the page; `meta` = `{ w, h, url, route, dev, dpr, load }`, and `again: 1` on a fresh copy of the same page |
| `M` | `ops` | changes, in order: `["-", id]`, `["+", parent, before, nodes]`, `["a", id, name, value or null]`, `["t", id, text]` |
| `P` | `x, y` | pointer |
| `C` | `x, y, id` | click (the recorded element under it) |
| `W` | `id, x, y` | scroll (`id` 0: the window) |
| `V` | `w, h` | window size |
| `I` | `id, value` | a field: dots, a boolean (checked), a number (selected index) |
| `Ri` / `Rd` | `id, index, rule` / `id, index` | CSS-in-JS rule inserted / deleted on a recorded `<style>` |
| `U` | `route` | page change inside the app |
| `F` | `kind` | flag: `rage`, `error`, `finding` |
| `H` | `1` or `0` | tab hidden or visible |
| `X` | | the page is going |

A node is `[id, parent, kind, tag or text, attributes]`: kind 1 an HTML element, 2 an SVG element, 3 text (no
attributes). Records come parents first, children in document order. Attributes starting with `:` are state, not
markup: `:value`, `:checked`, `:sel`, `:rules` (a `<style>`'s CSSOM rules), `:block` (`[w, h]`), `:frame`, `:canvas`.
Node ids live in a WeakMap in the recorder; the page is never written to.

The copy runs in idle slices of 8 ms (as the visual checks do), so it never makes a long task of its own; changes the
observer reports meanwhile are applied after it, from the page as it is then. A batch of changes over 3,000 nodes
starts a new sliced copy instead of serialising in the observer callback. A page over 25,000 nodes is not recorded.

A fresh copy of the same page (`again: 1` in its meta, the same node ids, the same `load`) is made once 24 chunks have
gone since the last copy and 4 minutes have passed (`COPY_AFTER`, `COPY_EVERY_MS`), while the tab is in sight and the
recording is under three quarters of its 8 MB (`COPY_ROOM`), so copies never end a recording early. A visitor long on
one page then has a copy near the end of the recording: Live Watch joining the visit starts there instead of replaying
it from the start (2026-12-01). The dashboard never shows such a copy as a page: no "Opened" line, no page mark on the
timeline, and while playing forward it is not rebuilt (the screen already is that page); seeking and joining start
from it.

Chunks go every 10 s, every second while someone watches (the collector's reply says `live: true`), at 400 events, and
when the tab is hidden or the page goes (by `sendBeacon`, plain JSON, at most 60 KB; browsers fire `pagehide` before
`visibilitychange`, so nothing is queued after `pagehide`). A failed chunk is kept and retried with its number;
three failures in a row, an hour or 8 MB end the recording.

## 4. Ingest (`telemetry-worker/src/watch.ts`)

`POST /v1/watch?t=<token>&r=<recording>&s=<chunk>&z=1&d=&n=&c=&g=&dev=&w=&h=&u=` with a `text/plain` body (no CORS
preflight), also under `/api/v1/watch`. The query carries the visit's running summary: duration, page loads, clicks,
flags, device class, window size, the route it started on, `e=1` on the last chunk.

- The chunk is checked (at most 1 MB compressed, 8 MB plain, 5,000 events, a JSON array of arrays) and stored as it
  came in R2 at `watch/<token>/<recording>/<chunk, 6 digits>.json.gz`.
- D1 (`watch_recordings`, migration 0028) gets one row per recording, written with chunk 0 in the same statement that
  checks the plan's monthly count, and updated every 6th chunk and on the last from the summary (values set, never
  added, so a retried chunk never counts twice). A chunk 0 past the limit answers `rec: false` and is not stored; the
  runtime stops. The country (two letters) and the city are Cloudflare's for the request; no IP, user agent, region,
  postal code, coordinates or other header is stored.
- Live: on a plan with Live Watch, ingest asks the app's `WatchRoom` (a Durable Object) whether anyone is watching, at
  most every 10 s per isolate, and forwards the chunk only while someone is. Nobody watching costs one cached question.

## 5. The dashboard's reads

| route | what |
|---|---|
| `GET .../watch` | the plan (`live_watch`, `limit`, `used`, `resets`), the upgrade (plan, trial days, its limit, the URL), the last 30 days of recordings (200 at most), the ones active in the last 90 s (`live`, only on a plan with Live Watch) |
| `GET .../watch/<recording>?from=<chunk>` | its chunks in order, 40 or 6 MB at a time, and `next` |
| `GET .../watch/live` (WebSocket) | the app's room: every forwarded chunk; 402 with the trial on a plan without Live Watch |

`...` is `/api/account/projects/<id>` (the browser session of the app's owner or a team member) or
`/api/projects/<secret>` (a private link: an app without an account, so Free's rules). The sample dashboard answers
`{ sample: true }` and shows made-up screens, labelled "Sample".

## 6. Retention, the room, the player's frame

Recordings and their rows go after 30 days (the daily sweep, 200 recordings a run; add an R2 lifecycle rule on
`watch/` too). `WatchRoom` keeps nothing: sockets hibernate while idle, `/push` sends a chunk to each, `/watched`
counts them. A viewer that connects reads what came before from R2 and then follows the room; a gap in chunk numbers
is filled from R2.

A recorded page is rebuilt in an iframe of `/dashboard-frame`: an empty document with its own policy (no script
source, no connect, form or frame source, `frame-ancestors 'self'`, no referrer), sandboxed without `allow-scripts`.
The mirror never creates a script, an inline handler, a `javascript:` address, an iframe source, a `<base>` (it sets
its own, to the recorded page's address) or a refresh. Images, styles and fonts load from the app's own addresses;
fonts on hosts without CORS fall back to the browser's. The app's token is public, so anyone can send a made-up
recording to its Live Watch: it cannot run anything in the dashboard, but its styles and images can make the viewer's
browser load addresses of the sender's choice (as an e-mail's images can). Ingest's per-IP limit and the plan's
monthly count bound how many.

## 7. The dashboard

`src/watch-ui.ts`, two views in the app's rail after the overview:

- **Live Watch**: a toolbar in the dashboard's own controls (how many visitors are on the site now and on which
  devices, Everyone or Problems, full screen), over an area in the theme's colours with a faint dot grid. Each visitor
  is a phone, tablet or desktop screen at its real window shape in a plain frame with its route above it and device,
  city and country and time on the site below. The screens sit in rows of one height that always fit the area, like
  a gallery (the owner, 2026-11-30: the earlier canvas to drag and zoom was confusing): the height is the largest at
  which every row fits, the rows are split as evenly as arrival order allows, and it is all worked out again when a
  visitor comes or goes, a page changes a screen's size, or the window, full screen or filter changes. Below 64 px of
  screen height the rows scroll instead, and screens scrolled out of sight stop drawing; small screens leave out the
  address bar, narrow ones say only "Phone". Rage clicks, errors and findings give a screen a thin red outline and a
  word in its caption for 20 s; Problems shows only those. A visitor already on the site when the view opens is read
  from the store: a short visit whole; a long one by its first ten chunks (where stylesheets are first sent) and its
  last 30, side by side, starting from the latest copy of the page among them, or looking back 60 chunks at a time
  for it; the screen shows as soon as one copy has come and plays forward as the rest does. The store is read ten
  chunks a request, six requests at once (a Worker keeps at most six storage connections open), and each request
  reads its chunks in parallel. Click a screen (or Tab to it and press Enter) to follow it:
  it is shown alone, as large as fits beside a panel that lists the visit and what they do ("Clicked 'Add to cart'",
  from the rebuilt page's own button text), with "2 of 9" and buttons for the previous and next visitor. Esc or
  Everyone goes back, and the arrow keys go to the previous or next visitor, wherever the focus is on the page (not
  while typing in a field, nor under the recording player). Free sees sample screens behind a card with the trial; an
  app that has never recorded is told how to turn it on.
- **Recordings**: the table the Activity view uses (when, first page, device, location, pages, length, problems, Play),
  this month's count against the plan's limit, and a player: play and pause, 1x to 8x, skip idle time, a timeline
  with page loads, clicks and problems, arrow keys to jump 5 s. An app with no recordings gets the one line to add and
  a "Copy prompt for your coding agent" button that carries its own key.
- **Location**: the city and country Cloudflare names for the request ("Toronto, CA"; owner's OK, 2026-11-29), on
  the screens, the follow panel, the table and the player. No IP address is stored or shown (the collector uses it as
  a rate-limit key in memory and never keeps it), and nothing finer than the city: no region, postal code or
  coordinates. A city Cloudflare cannot name, or a name with other characters than letters, digits, spaces and
  `.,'()-` (at most 64), is left out.

The client is one function serialised into the page (Wrangler's `__name` helper is shimmed around it; the test runs
it from a keepNames bundle).

## 8. What this sends, for the owner's OK (rule 8)

This is the first GenClass feature that sends page text. It is off unless the app turns it on, disclosed on the
console, in TELEMETRY.md and here, and every opt-out applies. It sends: the page's markup and text as listed in
section 1 (masked as listed), image and stylesheet addresses, the page's address without its query, the pointer,
clicks, scrolling, the window size, device class, and field state as dots. It is stored 30 days in R2 and D1, never
fed to a decision or the model, and never forwarded to third-party tools.

## 9. Measured, and not yet

Measured on 2026-11-29 (this Mac, Node 22): the recorder chunk 5.9 KB minified + gzip (rrweb 2.2.2's: 24.1 KB); the
first-load stub +0.14 KB on `/auto` and +0.12 KB on the main entry. Checked end to end in Chrome against `wrangler dev`:
a three-page test shop recorded and replayed (typed text and an e-mail address as dots, a password field empty), and
three headless visitors (desktop, phone, laptop) streamed live and followed.

Not yet:

- Fidelity on real apps: record and replay the demos, templates and `realapps/` in Chromium and compare screenshots
  pixel by pixel; that number goes to RESULTS.md before the beta is announced.
- Shadow DOM, same-origin iframes, `adoptedStyleSheets`, canvas and video content (shown as boxes).
- Fonts on hosts that send no CORS header (a font from another origin needs one; a proxy through the collector would
  fix it), and another site's stylesheets the page cannot read and that are behind a login.
- The R2 lifecycle rule, migration 0028 on production D1, the Durable Object migration (applied by `wrangler deploy`),
  a runtime release, the site's pricing page (it reads `plans.json` on its next `lib/` bump), the `genclass` CLI's
  setup step.
