# Checking a site: what GenClass sends, its limits, and who is responsible

Some GenClass tools send requests to a website: Cyber Safe on genclass.dev, `scan` (in `@genclass/runtime`, the
`genclass` command and the MCP server's `genclass_scan`) and the site facts of `genclass suggest`. This page says what
each one sends, the limits each keeps, what GenClass never checks, and what is yours to decide. The code is the
source of truth: the rules the tools share are in
[packages/runtime/bin/lib/safeguards.mjs](../../packages/runtime/bin/lib/safeguards.mjs), with a test table in
`packages/runtime/test/install/safeguards.test.ts`.

## 1. What each tool sends

| tool | runs on | what it requests from the site | user agent |
|---|---|---|---|
| Cyber Safe ([genclass.dev/cyber-safe](https://genclass.dev/cyber-safe) and a project's Cyber Safe section) | genclass.dev | GET of the home page (at most 1.5 MB, 8 s) and of up to 6 of the site's own scripts (at most 2 MB, 6 s each); redirects followed one hop at a time, at most 5. For a project, also the lockfiles of the GitHub repository linked through the GitHub App. The advisory feeds (OSV, CISA) are asked about the packages found, never about the site. | `GenClass Cyber Safe (+https://genclass.dev/cyber-safe)` |
| `scan` on your computer (the default of `npx @genclass/runtime scan`, `--local` in `genclass scan`, `genclass_scan` without `hosted`) | your computer | headless Chromium loads the page like a browser, at desktop and phone sizes; the page's own requests are a browser's. It presses Tab and scrolls. It never clicks, types or submits. | Chromium's, followed by `GenClassScan/1.0 (+https://genclass.dev/scan)` (`--plain-ua` leaves that out) |
| `scan --hosted` (the default of `genclass scan`, `genclass_scan` with `hosted: true`) | genclass.dev's page check | the address goes to genclass.dev, and its browser loads the page there | the page check's, with `GenClassScan` in it |
| `genclass suggest`, when it knows the app's address | your computer | GET of the home page, the `https://` and `http://` roots, the `www.` or bare twin, `/robots.txt`, the sitemap, `/llms.txt`, a path that should not exist (`/genclass-check-404-b7f3k9q2x`) and `/favicon.ico` when the page names no icon; DNS lookups of the domain's MX and TXT records and of `_dmarc`'s TXT | `genclass-cli (+https://genclass.dev)` |
| `genclass site` (the site check) | genclass.dev's scanner | an active check (section 5): it opens the site's pages, checks their links, clicks buttons, tabs and menus, and can sign in with a test account | the scanner's, with `GenClassScan` in it |

## 2. Limits and their defaults

| tool | requests a run | at once | gap on one host | change it with |
|---|---|---|---|---|
| Cyber Safe | 16, redirect hops included; 6 scripts | 3 script reads | 200 ms | Worker vars `CYBER_MAX_REQUESTS`, `CYBER_MAX_SCRIPTS`, `CYBER_CONCURRENCY`, `CYBER_GAP_MS` (`telemetry-worker/wrangler.toml`) |
| `scan` on your computer | 4 page loads (two sizes, each once more when the page's Content-Security-Policy refused the checks) | 1 | 1 s | `--max-loads`, `--concurrency`, `--delay` |
| `genclass suggest` | 30 (a healthy site takes 10 to 16) | 4 | 100 ms | `collectSiteFacts`' `limits` option in `packages/cli/src/suggest/site.mjs` |

Across users, Cyber Safe reads one site at most 10 times a minute (the `CYBER_LIMIT` rate-limit binding, keyed by a
hash of the host); the next check of it is answered "This site was checked many times in the last minute".

Every tool stops early when the site shows strain: an HTTP 429 or 503, a `Retry-After` header, two timeouts in a row,
or an answer more than 3 times slower than the first one and over 5 seconds. It then asks nothing more, keeps what it
already read, and says: "Stopped early: the site started to slow down or asked us to wait."

The defaults are set so a healthy site gets what it got before these limits, and a slow or busy one gets less. Only
the tool's own requests count; the requests a loaded page makes by itself (its scripts, images and API calls) are a
browser's.

## 3. Government websites

GenClass does not check government websites. Every tool refuses one before it sends anything; a page whose redirects
end on one is dropped, with whatever was read; any other request a tool would make to one (a sitemap on another host,
a link) is skipped and counted as "skipped: government site".

A host is a government's when it is, or ends with a dot and:

- a government top-level domain: `gov`, `mil`, `int`;
- a government label before a country code: `gov.uk`, `gouv.fr`, `gob.mx`, `govt.nz`, `go.jp`, `gv.at`, `gc.ca`,
  `mil.br` (the short labels `go`, `gc` and `gv` before a code sold as a generic name, such as `go.io`, are not);
- a Canadian provincial namespace: `gov.<province>.ca` and `gouv.<province>.ca` for every province and territory;
- a US locality namespace: `<name>.<state>.us`;
- a name on the list `GOV_DOMAINS` in `safeguards.mjs`: canada.ca, the provinces' own names (ontario.ca, quebec.ca and
  others), the largest Canadian cities, Canadian police services, europa.eu, nhs.uk, bund.de and a few more. Add one
  there, one per line.

An ordinary `.ca`, `.com` or `.org` name is never refused because of a word in it: `shopify.ca`, `cbc.ca`,
`gov-tech.com` and `government.ca` are checked like any site.

## 4. Requests that change something on a site

No GenClass tool sends a request that changes something on a site it does not run. Cyber Safe and `genclass suggest`
send GET only. The local `scan` never clicks, types or submits (a page's own scripts still send, on load, what they send
to every visitor, such as analytics). The hosted page check's double-submit probe answers the form's POST inside its
own browser, so nothing reaches the site.

Any GenClass tool that could send such a request (a form post, an order, a checkout, a payment, a sign-up, an account
or cart change) answers it locally or skips it by default. It lets one reach the site only on a run the site's owner
marked as a test environment, and then:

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
