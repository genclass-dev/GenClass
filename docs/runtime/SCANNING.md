# Checking a site: what GenClass sends, its limits, and who is responsible

Some GenClass tools send requests to a website: Cyber Safe on genclass.dev, `scan` (in `@genclass/runtime`, the
`genclass` command and the MCP server's `genclass_scan`), the site facts of `genclass suggest`, the site check
(`genclass site`) and the visual checks' bench. This page says what each one sends, the limits each keeps, what
GenClass never checks, and what is yours to decide. The code is the source of truth: the rules the tools share are in
[packages/runtime/bin/lib/safeguards.mjs](../../packages/runtime/bin/lib/safeguards.mjs), with a test table in
`packages/runtime/test/install/government-table.ts` and `safeguards.test.ts` next to it.

The hosted page check and the site check run on genclass.dev's scanner, which lives in another repository
(genclass-site, `scan-worker/`). What this page says about them (their government refusal, their own limits, the
scope and `writes` rules of section 5) holds once that scanner's safeguards are deployed; until then the scanner on
genclass.dev may not keep them. Everything else here is in this repository's code.

## 1. What each tool sends

| tool | runs on | what it requests from the site | user agent |
|---|---|---|---|
| Cyber Safe ([genclass.dev/cyber-safe](https://genclass.dev/cyber-safe) and a project's Cyber Safe section) | genclass.dev | GET of the home page (at most 1.5 MB, 8 s) and of up to 6 of the site's own scripts (at most 2 MB, 6 s each); redirects followed one hop at a time, at most 5. For a project, also the lockfiles of the GitHub repository linked through the GitHub App. The advisory feeds (OSV, CISA) are asked about the packages found, never about the site. | `GenClass Cyber Safe (+https://genclass.dev/cyber-safe)` |
| `scan` on your computer (the default of `npx @genclass/runtime scan`, `--local` in `genclass scan`, `genclass_scan` without `hosted`) | your computer | first, for a site this computer does not run, a GET of the address and of each redirect it gives, one hop at a time, at most 20 like Chromium, with the cookies the site set on earlier hops (the body is not read); a hop to a government site is never asked, and an address whose redirects do not end on a page (more than 20, or a redirect to something that is not a web address) is not loaded. Then headless Chromium loads the page like a browser, at desktop and phone sizes; the page's own requests are a browser's. It presses Tab and scrolls. It never clicks, types or submits. | Chromium's, followed by `GenClassScan/1.0 (+https://genclass.dev/scan)` (`--plain-ua` leaves that out); the redirect walk sends the same user agent as the first size the browser loads |
| `scan --hosted` (the default of `genclass scan`, `genclass_scan` with `hosted: true`, and what `npx @genclass/runtime scan` does with a public address when Playwright's Chromium is missing, unless you pass `--local`) | genclass.dev's page check | the address goes to genclass.dev, and its browser loads the page there | the page check's, with `GenClassScan` in it |
| `genclass suggest`, when it knows the app's address | your computer | GET of the home page, the `https://` and `http://` roots, the `www.` or bare twin, `/robots.txt`, the sitemap, `/llms.txt`, a path that should not exist (`/genclass-check-404-b7f3k9q2x`) `/favicon.ico` when the page names no icon, and last the home page's own scripts (the same address only: at most 16 requests, 3 MB of each, 8 MB in all), read for secret keys; DNS lookups of the domain's MX and TXT records and of `_dmarc`'s TXT | `genclass-cli (+https://genclass.dev)` |
| `genclass site` (the site check) | genclass.dev's scanner | an active check (section 5): it opens the site's pages, checks their links, clicks buttons, tabs and menus, and can sign in with a test account | the scanner's, with `GenClassScan` in it |
| the visual checks' bench (`bench/visual/`, maintainers only) | GitHub Actions, on a manual run | headless Chromium loads 35 public home pages (`bench/visual/sites.json`), one load per site and configuration (desktop and phone, light, and dark where the site has one); no clicks, no forms, no crawling | Chromium's headless user agent (a phone's on the phone size, still with `HeadlessChrome` in it) |

The `scan` user agent keeps its `GenClassScan/1.0` token by default, so a site's owner can tell a GenClass scan from
a visitor in their logs, and block it if they want. A firewall rule that blocks user agents with "scan" in them can
then block the local scan too; on your own site, `--plain-ua` leaves the token out.

## 2. Limits and their defaults

| tool | requests a run | at once | gap on one host | change it with |
|---|---|---|---|---|
| Cyber Safe | 16, redirect hops included; 6 scripts | 3 script reads | 200 ms | Worker vars `CYBER_MAX_REQUESTS`, `CYBER_MAX_SCRIPTS`, `CYBER_CONCURRENCY`, `CYBER_GAP_MS` (`telemetry-worker/wrangler.toml`) |
| `scan` on your computer | 4 page loads (two sizes, each once more when the page's Content-Security-Policy refused the checks), plus at most 21 GETs of the redirect walk (one for an address that does not redirect) | 1 | 1 s, the walk's GETs included | `--max-loads` (1 to 20), `--concurrency` (1 to 4), `--delay` (seconds, 0 to 60); `genclass_scan`'s `maxLoads`, `concurrency`, `delay` |
| `genclass suggest` | 30 (a healthy site takes 10 to 16, and one more for each of its home page's own scripts, at most 16) | 4 | 100 ms | `--max-requests` (1 to 200), `--concurrency` (1 to 16), `--gap-ms` (0 to 60000); `collectSiteFacts`' `limits` option in `packages/cli/src/suggest/site.mjs` |
| the visual bench | one load per site and configuration | the runner's | none | `bench/visual/run.mjs` |

Across users, Cyber Safe reads one site at most 10 times a minute (the `CYBER_LIMIT` rate-limit binding, keyed by a
hash of the host without a leading `www.`, so `www.shop.example` and `shop.example` count as one site); the next
check of it is answered "This site was checked many times in the last minute". The public check also answers at most 20
requests a minute from one network (`AUTH_LIMIT`, keyed by a hash of the IP address, which is not stored) and reads a
body of at most 1 MB. A project's check that was cut short
(that limit, the site's strain, or the request budget) is shown with its note but never saved over the project's last
full report: the saved report and its time stay, and the next check tries again.

Cyber Safe, `scan` and `genclass suggest` stop early when the site shows strain: an HTTP 429 or 503, a `Retry-After`
header (`scan`'s redirect walk follows a redirect that carries one, as a browser does), two timeouts in a row, or an
answer more than 3 times slower than the first one and over 5 seconds. Answers are timed to their headers (a
large page on a slow link is not strain), and "the first one" is the home page's own answer: a redirect (3xx) before
it, a script or a robots.txt never sets it. The tool then asks nothing more, keeps what it already read, and says:
"Stopped early: the site started to slow down or asked us to wait." `genclass suggest` reads the home page and its
redirects first, before anything else can stop it; when its budget runs out it says "Stopped at the limit of N
requests to the site." (`--json` has both in `site_stopped`, and why a site could not be read in `site_error`).

A site on your own computer or network is yours: `localhost`, `127.0.0.1`, `::1`, a name ending in `.localhost`,
`.local`, `.internal` or `.test`, a one-word name and the private address ranges (10/8, 172.16/12, 192.168/16, 100.64/10,
169.254/16, `fc00::/7`, `fe80::/10`). `scan` keeps no gap there, never stops for strain (a dev server's 503 while it
compiles is measured, not obeyed) and does not walk the redirects first; the page-load budget still holds.
`genclass suggest` reads public addresses only; of the names above it reads a `.test` one, with no gap and no strain
stop, and its request budget.

The defaults are set so a healthy site gets what it got before these limits, and a slow or busy one gets less. Only
the tool's own requests count; the requests a loaded page makes by itself (its scripts, images and API calls) are a
browser's.

## 3. Government websites

GenClass does not check government websites. Every tool refuses one before it sends anything: `scan` (local and
hosted), `genclass_scan` (the MCP server checks the address itself before it runs anything, with a copy of the rule in
`packages/mcp/src/government.ts`), `genclass suggest`, `genclass fix <address>`, `genclass site` and Cyber Safe, each
with "GenClass does not check government websites." (`genclass fix` and `genclass site` exit with code 2 and ask
genclass.dev nothing). A page whose redirects end on one is dropped, with whatever was read: `scan`, Cyber Safe and
`genclass suggest` follow redirects one hop at a time and check each hop before asking it. Any other request a tool
would make to one (a sitemap on another host, a script, a redirect of a script, a link) is not sent, and is counted as
"skipped: government site". The visual bench lists none, and skips and counts any that is added.

What the local `scan` cannot fully control is its browser, which loads the page as any visitor's would:

- Before the page loads, the scan follows its redirects itself, with the browser's user agent and the cookies the site
  set on the way, and checks each hop. Chromium then follows the same redirects on its own, and Playwright does not
  show those hops to the scan. When the scan could not see where they end (its request failed, the site answers the
  browser differently, or the page's own script sends it on to an address that redirects), a government page can load
  in the browser; it is then dropped, with everything read on the page, and nothing of it is reported.
- In the browser, a navigation of the page, or of a popup it opens, to a government address is aborted and counted.
- An iframe, a script or an image from a government host that the page itself embeds loads as it does for every
  visitor: it is the page's own request, not one the scan makes.
- `genclass_scan` runs a local scan of a site this computer does not run only with a runtime that has these
  safeguards (newer than 0.3.4, the project's own or the one the MCP server pins); with an older one it scans only the
  project's own dev server, and a public page only with `hosted: true`.

One request goes to a government host and is not a check of a site: Cyber Safe reads CISA's list of known exploited
vulnerabilities (`www.cisa.gov`, the KEV feed), a data file kept in Cloudflare's cache for 3 hours, to say which of
the packages it found are exploited. It never asks CISA about the site being checked.

A host is a government's when it is, or ends with a dot and:

- a government top-level domain: `gov`, `mil`, `int`;
- `gov`, `gouv`, `gob`, `govt` or `mil` before any two-letter country code: `gov.uk`, `gouv.fr`, `gob.mx`, `govt.nz`,
  `mil.br`;
- a short label before the country codes whose governments use it, and only those: `go` before `jp`, `kr`, `th`,
  `id`, `ke`, `tz`, `ug`, `cr` and `ci` (`go.jp`); `gv` before `at` and `ao` (`gv.at`); `gc` before `ca` (`gc.ca`).
  Before any other code they are ordinary names: `shop.go.co`, `go.io`, `gc.ai`;
- a Canadian provincial or territorial namespace: `gov.<pp>.ca` and `gouv.<pp>.ca` for every province and territory
  (Yukon as `yk` and `yt`);
- a US locality namespace, `<name>.<state>.us`, and anything under `fed.us`;
- `gov.scot` and `gov.wales`;
- a name on the list `GOV_DOMAINS` in `safeguards.mjs`: canada.ca, the provinces' own names (ontario.ca, quebec.ca and
  others), the largest Canadian cities (london.ca, markham.ca, vaughan.ca, burnaby.ca, richmond.ca, oakville.ca,
  citywindsor.ca and longueuil.quebec among them), Canadian police services, europa.eu, nhs.uk, bund.de and a few
  more. Add one there, one per line.

The same rule, with the same answers, is in genclass.dev's scanner (genclass-site, `scan-worker/src/government.ts`),
and both repositories test it with the same table of refused and passed hosts. An ordinary `.ca`, `.com` or `.org`
name is never refused because of a word in it: `shopify.ca`, `cbc.ca`, `rbc.com`, `example.ca`, `gov-tech.com`,
`government.ca`, `gc.ca.example.com` and `ontario.ca.com` are checked like any site.

## 4. Requests that change something on a site

No GenClass tool sends a request that changes something on a site it does not run. Cyber Safe and `genclass suggest`
send GET only. The local `scan` never clicks, types or submits (a page's own scripts still send, on load, what they send
to every visitor, such as analytics). The hosted page check's double-submit probe answers the form's POST inside its
own browser, so nothing reaches the site.

Any GenClass tool that could send such a request (a form post, an order, a checkout, a payment, a sign-up, an account
or cart change) answers it locally or skips it by default. It lets one reach the site only on a run the site's owner
marked as a test environment (for the site check: `genclass site <address> --allow-writes=test-environment`, on a site
whose scope says `writes: test-environment`, section 5), and then:

- fills every field with synthetic data: names like "GenClass Test", email addresses at example.com, never a card
  number or anything that looks like a real ID number;
- never submits a form with a password, card or payment field unless the owner gave test credentials for exactly
  that.

## 5. Passive checks and active assessments

A **passive check** reads what any visitor's browser reads: public pages, response headers, public scripts,
`robots.txt`, DNS. Cyber Safe, `scan`, `genclass suggest` and the hosted page check are passive. Anyone may run one,
within the limits above, on their own site or one they have permission to check.

An **active assessment** does more than a visit: it clicks through a site, signs in, sends crafted input, or sends
anything that could change the site. The site check (`genclass site`) is one. It needs:

- **proof that you control the site**: genclass.dev looks for a meta tag on its home page, the file
  `/.well-known/genclass-verification.txt`, or GenClass's own script tag with one of your account's app keys; or
  **written authorization** from the site's owner, when the site is not yours;
- **a defined scope**: the hosts it may act on (the proven host and the ones its owner names, no other) and the date
  the authorization ends, when there is one.

The scope goes in the verification file, one line each:

```
hosts: a.example.com, b.example.com
until: YYYY-MM-DD
writes: test-environment
```

or in a meta tag on the home page:

```html
<meta name="genclass-scan-scope" content="hosts=a.example.com, b.example.com; until=YYYY-MM-DD; writes=test-environment">
```

`writes: test-environment` says the site is a test environment where the site check may send requests that change
something (section 4); leave it out on a real site. The site check sends one only when you also run it with
`--allow-writes=test-environment`: `genclass site` takes no other value (it exits with code 2), and without the flag it
asks for no writes. `genclass site` prints these lines when the site is not verified yet.

Outside its scope an active assessment does nothing active: no click, no sign-in, no write.

## 6. Your responsibilities

When you point a GenClass tool at a site, you are its operator. It is yours to:

- have the right to check the site: it is yours, or its owner agreed;
- have written authorization from the owner, naming the hosts and the end date, before anything active on a site that
  is not yours, and keep it;
- respect the site's own rules: its terms, its `robots.txt`, the limits it states, and a request to stop;
- stop when asked, and when a tool says it stopped early, not run it again at once to get around that;
- keep the limits as they are on a site you do not run (raise them only for your own);
- use test accounts, synthetic data and a test environment for anything that could create an order, a payment or an
  account, never a real customer's data.

A tool you run on your computer sends its requests from your computer and your network.

## 7. GenClass's responsibilities

Running a tool on your own computer does not move these to you. GenClass is responsible for:

- the tools' defaults, limits and exclusions: what this page lists, kept in the code with tests;
- the hosted services (Cyber Safe, the page check, the site check): how they behave, their limits across users, and
  the proof of control they ask for before an active assessment;
- honest documentation: this page and each tool's help say what is sent; when the code changes what a tool sends, this
  page changes with it;
- acting on a report of misuse, or of harm a GenClass tool did to a site: report it as
  [SECURITY.md](../../SECURITY.md#reporting-a-vulnerability) says. We answer, and fix what the tools or the hosted
  services did.
