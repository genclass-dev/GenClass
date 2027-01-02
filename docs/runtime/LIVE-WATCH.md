# Live Watch and recordings (beta): design

Live Watch shows every screen on an app's site right now, as rounded phone and desktop screens in rows that always
fit the area; click one to follow that visitor. Recordings replays a visit: every page, click and scroll, with
typed text hidden. The Heatmap adds every recorded visit up: where visitors click most, how fast each page paints
(FCP and LCP on every page), what to fix and a prompt for the developer's coding agent. All three come from one
recorder in `@genclass/runtime`, off by default in the library and turned on by every setup (section 2). A developer reads the same from a terminal (`genclass recordings`,
`recording`, `live`, `heatmap`) and their coding agent through `@genclass/mcp` (`genclass_sessions`,
`genclass_heatmap`), so the app is built around what visitors do (sections 10 to 13).

Status: built 2026-11-29 on branch `feat/live-watch` (the owner's request that day: "a tab called God's Eye View ...
call it Live Watch", a beta, with a Recordings tab where Free keeps 5 recordings and Live Watch is paid with the 7-day
trial). Not released, not deployed. Widening what telemetry sends needs the owner's OK (AGENTS.md rule 8); section 8
lists what this sends for that OK. The heatmap, the stories and the terminal and agent reads were built 2026-12-02 on
branch `feat/heatmap` (the owner's request that day: "a HeatMap page ... where they click the most, and exact LCP and
FCP ... and tells your AI how to fix it", "LCP and FCP should be done on every page"). Not released, not deployed.

| | Free | Solo Dev | Startup | Enterprise |
|---|---|---|---|---|
| Recordings kept a month, per app | 5,000 | 20,000 | no limit | no limit |
| Live Watch | yes | yes | yes | yes |

(`billing/plans.json` version 10, 2026-12-04, `limits.recordings_per_month` and the `live_watch` entitlement; until
then Free kept 5 and saw Live Watch's sample screens behind the trial, and Solo Dev kept 5,000 and Startup 20,000. A
collector you host yourself locks nothing.)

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
  whether the tab is visible, and flags: rage clicks (3 clicks within 1 s and 40 px), errors and GenClass findings;
- from 0.3.0-beta.11, for every page view its paint timings as the browser measured them (section 10), and for every
  click where in its element it landed (two numbers, 0 to 1000, across and down).

Never recorded: scripts, `<noscript>`, `<template>`, objects and embeds, inline handlers (`on*`), `javascript:`
addresses, `nonce` and `integrity`, iframe sources (a grey box instead), video and audio sources (the poster only),
a hidden input's value, anything in a password, card or one-time-code field (`isSensitiveField`: not even its length,
and `data-genclass-unmask` does not show it; a password field that "show password" makes a text field stays one),
`[data-genclass-ignore]` (the devtools overlay). In every text and `title`, `alt`,
`aria-label` and `placeholder`, e-mail addresses and runs of 9 or more digits are dots; a space, a dot or a hyphen
between digits does not end a run. After 0.3.2 brackets around a phone number's area code do not either
(`(416) 555-1234`, `+44 (0)20 7946 0958`), nor do pairs (`01 23 45 67 89`): both were recorded in clear text until
then. A count or a year in brackets followed by a price, an amount or a date (`Shirts (120) 1299.99`) stays readable. A
number split over several elements, or with non-breaking spaces and no brackets, is not found: mask that element.
`data-genclass-mask` turns an element's text into dots, and with it the attributes there that hold text and the paths
of its links; `data-genclass-block` keeps only its box; `watch: { maskText: true }` masks every text so.

**Typed text** is dots of the same length (at most 24) unless the field or an ancestor has `data-genclass-unmask` (which
shows nothing of an editor, a custom element or a code's boxes that are a password's or a code's either). After
0.3.2 (until then only a field's own value was, and the rest of this list was sent as the page had it):

- a field's value, and all text in an editor: `contenteditable`, `role="textbox"` or `"searchbox"`,
  `document.designMode`, the lines that Monaco, CodeMirror, Ace and xterm draw (a read-only one too), and a
  one-time-code field drawn as boxes (`input-otp`: nothing at all). What was typed in an editor stays typed when the app
  closes it;
- in an editor, the attributes that hold text, the addresses of links and pasted pictures, and the names an app makes
  from what is typed: a heading's `id`, a `name`, a `for` and the `aria-*` attributes that refer to an id;
- a custom element's `value`, and what an attribute on, around or next to a field repeats of it
  (`data-replicated-value`);
- what the app shows again of a text typed on this page, in any text or attribute, an error's message, a finding's
  subject, a style and an address. Texts are compared by their letters and digits only, so a line break, a bullet, a
  `**` or one word in bold between them makes no difference; capitals do. Found are: a typed line (3 characters or
  more) that is a line of the text shown; a typed line of two words and 8 letters or more anywhere in it (`You: he
  hits me`), and the first 8 to 11 letters of a longer one, which a list cuts short; and any 12 letters and digits in
  a row of what was typed, anywhere. In an error, a finding and the words of an address also a typed line of one word
  (4 characters or more). In a link a name made of typed text goes too (`/search/winter-tires`); in what the replay
  loads and in the page's own address such a name stays, because it is the site's as often (`/img/winter-tires.jpg`),
  and only words with spaces and a parameter that is nothing else go.

For this the recorder keeps numbers in memory, a hash of every 12 letters in a row and of every shorter line, and the
last text of each field; never a secret field's, never stored or sent. It reads the fields and editors when the
recording begins (consent may come after the typing; what the page itself put in a field nobody has touched is the
page's), then with every change and before that change is recorded, so it does not matter whether the app draws a
preview or the field first. With a change it reads the field that has the focus, and it reads what is pasted, or dropped
where text is typed, for an app that takes it without a field ever holding it. It holds the newest 150,000 letters and
20,000 short lines, and reads at most 100,000 characters of one change. A short line that the next key press made
longer is forgotten about 200 key presses later unless the app showed it, so that a sentence that began with `Home`
does not hide the menu's `Home` for the rest of the visit; a menu that the app draws again while the person types
keeps the word dots until the next page load.

It also hides page text that says the same as someone typed: after a search for `wireless headphones` a product's name
with these words has dots in a replay, and on a page someone has touched, the name of a product that also stands in a
field of its edit form (`data-genclass-unmask` on the field shows both).

Not found, so page text: one typed word (`Results for tires`), or a piece of fewer than 12 letters from the middle of
what was typed, inside a longer text or alone, so also a text drawn with every letter or word in a block of its own; in
a script without spaces a whole sentence of fewer than 12 characters counts as one word, and one of two characters is
never found; the first two characters of a line while it is typed into a live preview, and with a label in the same text
(`You: I have`) the opening up to two words and 8 letters, or 12 letters of one word; a text in other capitals (a
heading's link made of small letters) or translated; one shown after the next page load (a comment read back from the
server); a picture the app made of it; what is typed in an iframe (TinyMCE and CKEditor 4 edit in one) or in a closed
shadow root; what a script puts in a field that has not the focus with no event (dictation can do that; most often it is
the page's own: a picked option, a form's loaded values); and what is
typed into a canvas or drawn by an editor not named above. **A password, a card or a code that the app shows outside its
field** is not found either, because such a field is never read: a card preview, a password shown as text next to its
field. `data-genclass-mask` hides all of those.

**Addresses.** A link and a form's action keep where they lead, without query and fragment; of `mailto:`, `tel:`,
`sms:` and any address that is no page only the scheme is kept. What the replay loads (`src`, `srcset`, `poster`, a
sheet, `url()` in any CSS) keeps its query, which image services read, without the parameters that look secret: by
name (`token`, `sig`, `signature`, `X-Amz-*`, `key`, `auth`, `code`, `session`, `secret`, `password`, `email`, `jwt`
and the like) and by value (an e-mail address, a signed token, a long random string), also in an address inside one
(`/_next/image?url=...`, encoded once or twice, as a parameter or as a part of the path), after a `;` as after a `&`
(in the path too: `;jsessionid=...`), and in an SVG's paint (`fill="url(...)"`). A UUID or an id of 24 hex digits
stays under a parameter named `id` or ending in `Id` or `_id`, which is how an app names a file. An image or a font
that needs a parameter left out does not load in the replay. A user name and password in an address are dropped. A
part of a path that looks like a token (a UUID, a JWT, a long random id, the part after `/invite/` or `/reset/`), an
e-mail address or a long number becomes `•••`, in links and in the page's own address (`:id` in the route). In the
path of what the replay loads only a signed token (JWT), an e-mail address and typed text do: a file whose path is its
only protection can be opened by whoever sees the recording. An address or a key that the page shows as text is page
text and is sent as it is shown (an invite link to copy): `data-genclass-mask` hides it.

**Errors.** In an error's message and place and a finding's subject, typed text, e-mail addresses, long numbers, query
values, what looks like a token and what follows a secret's name (`token: ...`, and so also `code: 500`) are hidden. A
script's file name stays as it is (`index-BkQz3x9a.js:120`); an inline script's place is the last part of the page's
address, and is hidden where it looks like a one-time link's.

**Attributes.** Of `<meta>`, only `charset`, the `name` or `property`, and the contents of `viewport`, `color-scheme`
and `theme-color`. Names and states that styles select on stay (`class`, `id`, `data-state="open"`). In every other
attribute but the ones named below a value under a secret's name and JSON are hidden, and a piece that looks like a
token is `•••`; a secret's names are those of the parameters above, with `otp`, `pin`, `sid`, `pass`, `nonce`, `phone`
and `authorization`, but a state stays (`data-auth-state`), and so does a value without a digit under a name that ends
in `key` or `code` (`data-key="Enter"`, `data-code="CA"`; not under `api-key` or `access-key`); in a `data-*`
attribute (or another one with a hyphen or a colon in its name) a text of more than 32 characters is dots too. An
address in a `title`, an `alt` or a `data-*` value loses its query as one in a link does, and `name=value` pairs under
a secret's name their value (JSON in a `title` or an `alt` is text). Of an `id`, a `class`, a `name`, `for`, `form`,
`list`, `role`, `rel`, the `aria-*` attributes that hold no words, and SVG drawing attributes only an e-mail address
and a signed token (JWT) are hidden, of the `name` of a hidden input any token; the rest is sent as it is. A CSS
comment with an address in it is left out.

What looks like a token is a guess by its shape (letters and digits that change all the time), not a promise: a short
secret under a harmless name is sent. Mask or block the element that has it.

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

**The setup turns it on** (the owner, 2026-12-23: it is part of the whole GenClass). `init` and `connect` write
`watch: true` with an app's first token and say so before they write: what is recorded, what never is, where not, the
privacy page and the way off. The onboarding prompt, the script tags and the Connect window on genclass.dev have the
option too, with a line that says it. `--no-watch` leaves it out; `genclass live off` and `live on` switch it in an app
that has GenClass (off needs no sign-in). The library's own default stays off, and `init` run again on an app that has
a token leaves the option as it is: an update never starts recording a site whose owner did not ask for it.

The first load carries only a stub (`src/watch/start.ts`, 0.14 KB on `/auto`); the recorder is the lazy chunk
`dist/watch/index.js` (6.9 KB minified and gzipped since 0.3.0-beta.9, 9.1 KB with the paint timings and what a flag
was, 16.3 KB with the rules of section 1 for typed text, addresses and attributes; rrweb's recorder is 24.1 KB).
Before a new recording the chunk asks the collector `GET /v1/watch/ok`, so an app past its plan's recordings sends
nothing. A recording is one tab's visit: `sessionStorage["genclass.watch.<token>"]` keeps its id and next chunk number
for 30 idle minutes, so the pages of a multi-page site are one recording, each page load starting with a new copy. One
console line per page says the page is recorded. GenClass records no visit from the EU, the EEA, the UK, Switzerland
or Quebec, whatever the page asks: the collector sees where each request comes from (the runtime cannot tell a
province), answers the check with `rec: false` and stores no chunk (src/watch.ts `consentRegion`; the owner,
2026-11-30). Anywhere else an app asks first, leave it off and call `runtime.watch.start()` once the visitor agrees;
`runtime.watch.stop()` stops and forgets the tab's recording (its `sessionStorage` entry, also when nothing recorded in
that page load). After `disable()` or `destroy()`, `start()` records nothing (`reason: "telemetry-off"`).

## 3. The format (`genclass-watch/1`)

A chunk is a JSON array of events, gzip-compressed by the browser (`CompressionStream`). Each event is an array whose
first item is its type and second its time in ms since the recording started:

| type | rest | what |
|---|---|---|
| `S` | `meta, nodes, [scrollX, scrollY]` | a copy of the page; `meta` = `{ w, h, url, route, dev, dpr, load }`, `again: 1` on a fresh copy of the same page, and from 0.3.5 `g: 1`: this recorder marks live fixes (`G`) |
| `M` | `ops` | changes, in order: `["-", id]`, `["+", parent, before, nodes]`, `["a", id, name, value or null]`, `["t", id, text]` |
| `P` | `x, y` | pointer |
| `C` | `x, y, id[, fx, fy]` | click (the recorded element under it; `fx`, `fy`: where in that element, 0 to 1000 across and down, when it has a box) |
| `W` | `id, x, y` | scroll (`id` 0: the window) |
| `V` | `w, h` | window size |
| `I` | `id, value` | a field: dots, a boolean (checked), a number (selected index) |
| `Ri` / `Rd` | `id, index, rule` / `id, index` | CSS-in-JS rule inserted / deleted on a recorded `<style>` |
| `U` | `route` | page change inside the app |
| `F` | `kind, what?` | flag: `rage`, `error`, `finding`. From 0.3.0-beta.11 an error carries `{ m, s? }` (its name and message, its place as `file:line`) and a finding `{ d, w?, p? }` (its diagnosis, its subject, `p: "1"` for a possible one): section 14 |
| `G` | `{ a, d? }` | from 0.3.5: a live fix that ran: the action (`discard`, `coalesce`, ...) and the diagnosis it answered. Never in `observe`, which fixes nothing |
| `H` | `1` or `0` | tab hidden or visible |
| `X` | | the page is going |
| `T` | `{ n, v, r, fcp?, lcp?, el?, tag?, key?, url?, size?, ttfb?, nt?, rd?, rl?, ed?, ts? }` | the paint timings of one page view (section 10); sent again when a later, larger paint replaces the largest |

A node is `[id, parent, kind, tag or text, attributes]`: kind 1 an HTML element, 2 an SVG element, 3 text (no
attributes). Records come parents first, children in document order. Attributes starting with `:` are state, not
markup: `:value`, `:checked`, `:sel`, `:rules` (a `<style>`'s CSSOM rules), `:block` (`[w, h]`), `:frame`, `:canvas`.
Node ids live in a WeakMap in the recorder; the page is never written to.

The copy runs in idle slices of 8 ms (as the visual checks do), so it never makes a long task of its own; changes the
observer reports meanwhile are applied after it, from the page as it is then. A batch of changes over 3,000 nodes
starts a new sliced copy instead of serialising in the observer callback. A page over 25,000 nodes is not recorded. A
long line of small elements (highlighted code) is read 200 texts at a time, so a slice always gets on.

Nothing in the recorder throws into the page. An element that cannot be read (its properties replaced, a form with a
field named like a DOM method) is left out, a text that cannot be read is `•••`, and the recording goes on; an error
nobody expected in copying the page or sending a chunk ends it with `runtime.watch.reason` `"error"`.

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

- The chunk is checked (at most 1 MB compressed, 8 MB plain, 5,000 events, 500,000 lists and objects, a JSON array of arrays) and stored as it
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
| `GET .../watch/<recording>?story=1` | the recording as a story (`genclass-story/1`, section 11): `{ recording, story, text }` |
| `GET .../watch/heat?days=1\|7\|30&route=&dev=` | the heatmap (`genclass-heat/1`, section 12); `&read=0`: from the visits already read only, so it answers at once |
| `GET .../watch/heat?part=read&days=` | reads visits not read yet (240 chunks at most) and answers with `visits` only |
| `.../shares` | the app's shared clips, for its owner only (section 15) |

`...` is `/api/account/projects/<id>` (the browser session of the app's owner or a team member) or
`/api/projects/<secret>` (a private link: an app without an account, so Free's rules). The sample dashboard answers
`{ sample: true }` and shows made-up screens, labelled "Sample". A terminal reads the list, a story and the heatmap
through `/api/cli/watch` (section 13); it never gets a recording's chunks, the live socket or a delete.

## 6. Retention, the room, the player's frame

Recordings and their rows go after 30 days: `recordingSweep` (`src/watch.ts`) deletes the oldest first, every 20
minutes (about 210 recordings a run, 15,000 a day) and in the daily run (about 500: all there is on a collector with
only the daily trigger). Chunks go before the row that finds them; a recording that cannot be deleted goes to the end of
the queue and never holds up the others. From the thirtieth day no list, read or story answers for a recording,
whether the sweep has come to it or not. An R2 lifecycle rule on `watch/` is a second net. `WatchRoom` keeps nothing: sockets hibernate while idle, `/push` sends a chunk to each, `/watched`
counts them. A viewer that connects reads what came before from R2 and then follows the room; a gap in chunk numbers
is filled from R2.

A recorded page is rebuilt in an iframe of `/dashboard-frame`: an empty document with its own policy (no script
source, no connect, form or frame source, `frame-ancestors 'self'`, no referrer), sandboxed without `allow-scripts`.
The mirror never creates a script, an inline handler, a `javascript:` address, an iframe source, a `<base>` (it sets
its own, to the recorded page's address) or a refresh. Images, styles and fonts load from the app's own addresses;
fonts on hosts without CORS fall back to the browser's. The app's token is public, so anyone can send a made-up
recording to its Live Watch: it cannot run anything in the dashboard, but its styles and images can make the viewer's
browser load addresses of the sender's choice (as an e-mail's images can). Ingest's per-IP limit and the plan's
monthly count (1,000,000 on a plan without one) bound how many. Its words reach the story, the heatmap's findings and the coding agent's prompt only as
data: pages go through the collector's rule for names (`src/names.mjs`; THREAT-MODEL.md T5, forged names), error
messages, findings and element names are on one line inside quotes they cannot close, with nothing hidden in them, an
element's tag is one a page can have or "element", and the story and the prompt start by saying so. Stories made
before that rule, their click, rage-click and typing steps included, are cleaned when they are read.

## 7. The dashboard

`src/watch-ui.ts` and `src/heat-ui.ts`, three views in the app's rail after the overview (the Heatmap is section 12):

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
  reads its chunks in parallel. A screen's events always play in order: what an earlier chunk still has waiting
  plays at once before the next chunk starts (a page's leave landing after the next page's copy counted a visitor
  still browsing as gone; 30 visitors on genclass.dev, 2026-12-04). While a screen is pressed the rows hold still,
  and the click follows the screen that was pressed. Click a screen (or Tab to it and press Enter) to follow it:
  it is shown alone, as large as fits beside a panel that lists the visit and what they do ("Clicked 'Add to cart'",
  from the rebuilt page's own button text), with "2 of 9" and buttons for the previous and next visitor. Esc or
  Everyone goes back, and the arrow keys go to the previous or next visitor, wherever the focus is on the page (not
  while typing in a field, nor under the recording player). A plan without Live Watch (Free until plans.json version
  10; none since) sees sample screens behind a card with the trial; an app that has never recorded is told how to turn
  it on.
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
section 1 (masked as listed), image and stylesheet addresses (cleaned as listed), the page's address without its query, the pointer,
clicks, scrolling, the window size, device class, and field state as dots. It is stored 30 days in R2 and D1, never
fed to a decision or the model, and never forwarded to third-party tools.

Added 2026-12-02 (the owner asked for exact LCP and FCP on every page and for where visitors click): from
0.3.0-beta.11 a recording also carries, per page view, the first and the largest contentful paint in ms, the wait for
the page's first byte, the kind of page load, the largest paint's element as a tag and a short name from its markup
(the same markup the recording already holds), an image's address without its query and its size, and the largest
paint's time in three parts; and per click two numbers saying where in its element it landed. All of it is numbers
and markup the recording already sends; no new text. Only an app with `watch` on sends it, with the same opt-outs.
The collector keeps the timings in D1 (`watch_vitals`) and each recording's story (`watch_stories`) as long as the
recording, and deletes them with it.

Added 2026-12-03 (the owner: "the recordings state that there are problems, 12 problems, 13 problems, but what are
they?"): from 0.3.0-beta.11 a flag says what it was. An error's flag carries the error's name and the first 120
characters of its message (as the runtime's event log already holds them) and its place as `file:line`; a finding's
flag carries its diagnosis (`stale`, `duplicate`, ...), its subject as the runtime words it (`GET /api/search was
answered.`) and whether it was a possible one. **An error's message is text the app wrote, and can hold what the app
put in it.** It goes through the recorder's own masking (e-mail addresses, runs of 9 or more digits and, after 0.3.2, what was typed
on this page become dots, query values become `…`), and with `watch: { maskText: true }` an error is its name and its
place and a finding its diagnosis and whether it was a possible one. Only an app with `watch` on sends it, with the
same opt-outs; it is kept and deleted with the recording, never fed to a decision or the model.

Added 2026-12-25, released in 0.3.5: a live fix that ran is one event, `G`, with two words
from the runtime's own lists (the action and the diagnosis). No page text, nothing about the visitor. Only an app with
`watch` on, in `guard` or `heal`, sends it, with the same opt-outs. And a recording can now leave the account: its
owner can make a public link to a few seconds of one (section 15). Nothing is shared unless they press the button.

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
  the site's pricing page (it reads `plans.json` on its next `lib/` bump), the `genclass` CLI's
  setup step.
- For the heatmap: migration 0029 on production D1, the collector deploy, and `CLI_WATCH_FROM` in
  `src/cli.ts` moved to the deploy's time or later. (Released: runtime 0.3.0-beta.11, `genclass`, `@genclass/mcp`.)
- The heatmap's limits: a page that scrolls inside an element (not the window) shows its first screen only; page
  changes inside a single-page app are measured only where the browser reports soft navigations (recent Chrome and
  Edge), elsewhere such a view has clicks and no timings; a browser that reports no largest contentful paint gives
  FCP only; INP and CLS are not measured. Checked with headless Chrome as the visitor, not with people.

## 10. Paint timings on every page view (0.3.0-beta.11)

The recorder reads the browser's own `PerformanceObserver` entries (`paint`, `largest-contentful-paint` and, where
the browser has it, `soft-navigation`); it never reads a clock itself (rule 5). One `T` event per page view:

| field | what |
|---|---|
| `n`, `v`, `r` | the page load's number in the recording, the view in that load (0 the load itself, 1 and up page changes inside the app), the route |
| `fcp`, `lcp` | first and largest contentful paint, ms from the start of the view |
| `el`, `tag`, `key`, `url`, `size` | the largest paint's element: its recorded node id, tag, a short name from its markup (`elementName`: a `data-genclass-name`, a test id, an id, or the tag with two class names; ids and classes that look generated are left out), an image's address without its query, its painted size in px² |
| `ttfb`, `nt` | page loads only: the wait for the first byte, and the kind of load (`navigate`, `reload`, `back_forward`, `prerender`) |
| `rd`, `rl`, `ed` | page loads only, the largest paint in parts (web.dev, "Optimize LCP"): the wait before its resource was asked for, the resource's download, the wait until it was drawn |
| `ts` | page changes only: when the view started, ms into the recording |

It is sent a second after the last paint entry (`VITALS_MS`), again if a larger element paints later, and with the
last chunk. A view that was in a background tab before it painted reports nothing (the browser's numbers for it mean
nothing). The largest paint stops at the visitor's first click, key or scroll, as the browser defines it. Nothing here
reaches the event log, a situation or the model (the test of section 1 covers it).

At ingest (`src/watch-heat.ts` `saveVitals`) each `T` of a recording that has a row becomes one row of `watch_vitals`
(migration 0029; at most 20 a chunk, values clamped, the route cleaned, the address cut to its origin and path), so the
heatmap reads timings without opening a recording. A recording keeps at most 400 (a page view every 9 seconds for its
hour), and an app at most five a day for each recording its plan has a month, up to 50,000 (Free 25,000), ten times what
a heatmap reads, both checked in the insert: the token is public, so the number of chunks and of recordings is the sender's.

## 11. A recording as a story (`telemetry-worker/src/watch-story.ts`)

`StoryBuilder` reads a recording's events in order, without playing them, and writes what the visitor did as
sentences: each page with its device and window, "Clicked 'Add to cart' (button)", scrolled how far down, typed in a
field (never what, not even as dots), a rage click, an error, and "nothing changed" after a click when nothing the
recorder sees changed for a second (`DEAD_MS`: no change to the page, no scroll, no page change, no typing, the tab in
front; clicks on fields and links are never counted, and a click on the page itself is "an empty part of the page",
never dead). A label is the element's own `aria-label`, `title`, `alt`, `placeholder` or words, as the recorder
masked them, cut to 60 characters. Each click keeps its element's key (a short selector from the markup), tag, label,
position and whether it was dead or part of a rage click. Pure: the same chunks give the same story. Bounded: 400
steps, 800 clicks, 80 pages, 60,000 nodes a page, 400 chunks or 24 MB a recording, and 50 million steps of work
(`MAX_WORK`: a made-up page can make each click cost thousands). `cut: 1` says something was left out.

A story is made the first time something asks for it and kept in `watch_stories` until its recording changes;
`GET .../watch/<recording>?story=1` answers `{ schema: "genclass-story/1", recording, story, text }`, where `text` is
the story as plain lines.

## 12. The heatmap (`src/watch-heat.ts`, `src/heat-ui.ts`)

`GET .../watch/heat?days=&route=&dev=` adds up the newest 200 recordings of the last 1, 7 or 30 days
(`genclass-heat/1`):

- `visits`: how many there are, how many were `read` (are in the numbers), how many are still `pending` (no story
  yet) and how many are `behind` (in the numbers from a story older than the visit). One request builds stories for
  at most 240 chunks, newest visit first;
- `pages`: per route its visits, views, clicks, rage and dead clicks, time on the page, scroll depth, devices, and
  FCP, LCP and first byte each as `{ n, p50, p75, good, mid, poor, rating }`, the usual largest element, the largest
  paint's parts at the middle load, and the same for page changes inside the app (`soft`);
- `page`: for the chosen route and device its click points (5,000 at most), the most clicked elements (40: key, tag,
  label, clicks, visits, rage, dead, share), how far down views got, and the recording to draw the page from;
- `findings`: measured, each with what it counted. A page whose 75th percentile is past web.dev's "good" (FCP 1.8 s,
  LCP 2.5 s, first byte 0.8 s; "poor" past 3 s, 4 s, 1.8 s) once it has 5 measured views (`MIN_VIEWS`; fewer gives
  the numbers and no rating), an element with rage clicks, an element whose clicks changed nothing. No pattern is
  mapped to a diagnosis: every finding is a count or a percentile against a threshold written in the file, and
  nothing is the model's;
- `prompt` and each finding's `fix`: what to do and one prompt for a coding agent, on a plan with the `prompts`
  entitlement (rule 12). Without it the findings come whole and the answer says `locked.prompts`.

The view (`heat-ui.ts`, next to Live Watch and Recordings):

- **Where visitors click**: the chosen page drawn again from one recording in the player's script-free frame, the
  clicks of every read visit on a canvas above it in one blue from light to dark, the most clicked elements numbered
  on the page and in a table (clicks, visits, share, clicks that changed nothing, rage clicks), and how far down
  views got. Page, period (24 hours, 7 days, 30 days) and device are asked of the server.
- **How fast pages paint**: every page, with FCP and LCP at the 75th percentile in exact ms, a word ("Good", "Needs
  work", "Poor") from 5 loads on ("3 loads so far, 5 for a rating" before), the shares of good and poor loads, the
  usual largest element and where its time goes.
- **What to fix**: the findings, each with "Fix:" lines, and Copy prompt for the developer's coding agent; a plan
  without fix prompts sees the findings and the trial. The sample dashboard shows made-up numbers, labelled "Sample
  data", with the copy button off.

Text a visitor's page held is only ever set as text, and an address the server sends becomes a link only when it is
an https one. Tests: `test/watch-heat.test.ts` (stories, timings at ingest, the heatmap's answer) and
`test/heat-ui.test.ts` (the view, in happy-dom).

**Reading visits, and the view staying still.** A story is made from a recording's chunks, so the first read of a
visit costs storage reads. Three rules keep that away from the person looking at the page:

- Stories are made ahead: `storySweep` runs on the worker's 20-minute cron and makes the story of every recording
  that ended or went quiet (no chunk for 90 seconds) and has none of its last chunk, 500 chunks a run, newest first.
  Anyone with an app's public key can send a recording that is slow to read, so a run also counts its work
  (`SWEEP_SPEND`), lets the other apps go first once one app took a quarter of it, and counts each try before it
  starts: a recording that got a run stopped comes last the next time, at most 6 tries a day (`STORY_TRIES`).
- A visit that still goes on keeps the story it has until it goes quiet. Its recording changes with its chunks; making
  its story again each time spent a whole answer's reading on that one visit, and the visits after it were never
  reached.
- The dashboard asks with `read=0`, so its answer comes from the stories already kept, at once. If visits are
  `pending` or `behind` it calls `part=read` in the background (60 reads at most while the view is open, and it stops
  after two that brought nothing in). Meanwhile only the line that counts them changes ("Reading 12 more in the
  background."). When they are in, the view is drawn once more, without dimming and with the same page behind the
  clicks. With no visit read at all, the first ones are shown as soon as one read has them. Only a period, page or
  device the developer picks dims the view, and only when its answer takes longer than a quarter of a second; opening
  the view again never does. `genclass heatmap` and `genclass_heatmap` ask without `read=0`, so one call of theirs
  still reads.

## 13. From a terminal and from a coding agent

`genclass` (`packages/cli/src/watch.mjs`; a sign-in approved from `CLI_WATCH_FROM` on, whose approval page lists
"show your apps' recordings as text"; an older one is asked to sign in again):

| command | route | what |
|---|---|---|
| `genclass recordings` | `GET /api/cli/watch?id=` | the visits, newest first, the month's count against the plan |
| `genclass recording [n \| id \| latest]` | `GET /api/cli/watch/story?id=&rec=` | one visit as its story |
| `genclass live` | `GET /api/cli/watch?id=` | who is on the site now (a plan with Live Watch) |
| `genclass heatmap [/page] [--range 24h\|7d\|30d] [--device]` | `GET /api/cli/watch/heat?id=&days=&route=&dev=` | paint timings per page, clicks on one page, what to fix; `--print` prints the prompt alone, `--json` the answer |

The routes run the dashboard's own code (`watchApi`), so the owner check and the plan cannot differ. `genclass
heatmap` hands the prompt to the developer's own agent on a key press, as `genclass fix` does; GenClass changes no
code.

`@genclass/mcp` (`packages/mcp/src/visits.ts`) reads the same three answers over the app's private link
(`GENCLASS_DASHBOARD`): `genclass_sessions {id?, live?, limit?}` and `genclass_heatmap {days?, route?, device?}`.
A private link shows what the dashboard shows under the app's plan, so the tools say in one line what a plan leaves
out. Everything from a visitor's page is cleaned of control and invisible characters, quoted and marked as data, and
a story's lines sit behind a `|`, so no line of a recording can pass for the tool's own words (AGENT.md section 6).

## 14. What a recording's problems were (`src/watch-story.ts`, `src/watch-heat.ts`)

A recording's row counts its flags (`flags`), which the Recordings list showed as "12 problems" and nothing more.
Its story now holds them as `problems`: one entry per page and kind of problem, with how many times
(`{ t, p, r, k, s, n, d? }`: when it first happened, the page and its address, `rage` | `error` | `finding`, what it
was in words, the count, a finding's diagnosis).

| kind | what it was (`s`) | from |
|---|---|---|
| `rage` | the element's words, as a click's label | every recording: the click before the flag |
| `error` | `TypeError: x is not a function (app.js:120)` | the flag's `{ m, s }`, recorder 0.3.0-beta.11 and later |
| `finding` | `Stale response: GET /api/search was answered.` | the flag's `{ d, w, p }`, the same |

A recorder before 0.3.0-beta.11 sent only the kind: such an error or finding is counted, `s` is empty, and every
screen says "JavaScript error" or "GenClass finding" and from which version it is named. Nothing is guessed. What a
page sent is never trusted: one line, control characters out, 160 characters for a message, a diagnosis only when it
is an id. Dead clicks stay where they were (a measurement of the heatmap, never one of a recording's problems).

Where it shows:

- **Recordings list**: under a row's first page, its three most frequent problems (`recordings[].problems`:
  `{ kind, what, named, count }`, at most 6). The list reads them from the kept stories without the rest of each
  (`json_extract`), and makes the story of a flagged recording that has none, at most `PROBLEM_CHUNKS` (120) chunks
  per answer (`problems_pending`: recordings left for the next read, shown with their count as before). A recording
  with no flag is never read for this, and a visit that still goes on keeps its story's problems until it goes quiet
  (section 12).
- **The replay**: a flag's mark on the timeline and its line in the feed say what it was.
- **Overview and Health**: "Problems in recordings", the last 7 days, the six that the most visits ran into:
  what happened, the page, in how many visits, how many times, and Watch, which opens the newest such visit three
  seconds before it. Read from `GET <api>/watch/heat?part=problems&days=` (the heatmap's `problems` without the
  clicks and the paint timings; only flagged recordings are read). The block stays away for an app with no recording.
- **Heatmap**: the same list in full ("Problems visitors ran into"), and each error and finding as an item of "What
  to fix" with the visit to watch, so the prompt for the coding agent names them too.
- **To fix, Problems and the email report**: each error as a problem of its own, and each finding's card,
  with the visits that met it out of those recorded, how many left within 30 seconds or tried again, and a link that
  opens the recording at that moment (`?rec=<id>&at=<ms>#recordings`). Cluks reads a few of them once a day and says
  which ones stopped a visitor (telemetry-worker/README.md, "Which problems come first").
- **`genclass recordings`, `genclass heatmap`, `genclass_sessions`, `genclass_heatmap`**: the same, as text.

`STORY_VERSION` is 3: an older story is made again when the lists, the heatmap or the sweep read it, and until then
only its controls (buttons and fields) are named, because what someone wrote in an editor could be the name of
anything else. The facts are on every plan; how to fix each one is the `prompts` entitlement, as for every finding
(section 12).

## 15. Shared clips (`telemetry-worker/src/share*.ts`)

The owner of an app can make a public link to a few seconds of a recording: `https://genclass.dev/s/<id>`. **Share**
is in the replay and beside "Watch it" on a problem. Where GenClass fixed the problem live, the clip can stand next to
another visit in which the same problem was not fixed.

| route | who | what |
|---|---|---|
| `POST .../shares/preview` | the owner | the clip as the link would show it; nothing is kept |
| `POST .../shares` | the owner | makes the link; with `id`, changes one |
| `GET .../shares`, `DELETE .../shares/<id>` | the owner | the app's links; ends one at once |
| `POST .../shares/<id>/send` | the owner | the link to the app's own Slack or Discord destination |
| `GET /s/<id>`, `/s/<id>/clip.json`, `/s/<id>/before.json` | anyone with the link | the page and its clips |

A team member and a private dashboard link cannot share. `...` is `/api/account/projects/<id>`.

**What a clip holds.** `src/share-clip.ts` builds a new, short recording (`genclass-clip/1`, a minute at most) from an
allowlist: what it does not name is left out. It starts with the page as it was at the clip's first moment, so nothing
from before it is inside. The recording itself is never linked, copied or read for a viewer.

| | default | the owner can choose |
|---|---|---|
| Words on the page | dots, except on buttons, tabs and field labels | hidden, or shown |
| Images and fonts | grey boxes; the player's frame refuses every address | shown (they load from the app, which says whose it is) |
| The app's name, how often it happened | not said | said |
| What is in a field or an editor | always dots, also where the app unmasked it for its own recordings | |
| The page's address and title, link and form addresses, `<meta>`, `alt` and `aria-label` texts, `data-*` values, when and where the visit was | never | |

What the recorder masked stays masked (section 1). With words shown, a name the app printed on the page is in the clip:
the panel says so, and the preview is what the link will show, cut by the same code with the same options.

**Places GenClass does not record** (section 2) cannot be shared: nothing of such a visit is stored, and one that is
still there from before that rule makes no clip and is no "before" (its row's country; a row does not say Quebec).

**Before and after.** "Before" is a real visit: the same diagnosis on the same page, in which GenClass fixed nothing of
that kind. The owner can pick among five. With none, there is no "before". It shows what another visitor met, not what
this visitor would have met. A visit counts as not fixed only if every page of it came from a recorder that marks its
fixes (`g: 1`) and all of it was read.

**The page** is not indexed, sets no cookie, loads nothing from another site, and says "Fixed live by GenClass" or
"Caught by GenClass" with a link to genclass.dev (`?src=share`). It counts opens and keeps nothing about who opened it.

**The end of a link.** When its owner deletes it, when either recording, the app or the account is deleted, and at the
latest 30 days after the older of its recordings. `shareSweep` deletes ended clips daily. An app has 200 links at most.

**Elsewhere.** "Post on X" and "GitHub issue" open that site's own form, filled in; the person reads it and presses its
button. "Save video" records the preview in the browser (Chromium: it needs `CropTarget` and an MP4 `MediaRecorder`)
and uploads nothing. An invite made from a recording opens that recording once the teammate has joined.

Migration `0048_shares.sql` adds the table; without it the panel says sharing is not set up, and deleting a recording
works as before. The worker needs the route `genclass.dev/s/*` (`wrangler.toml`).
