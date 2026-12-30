# Cyber Safe

Finds the ways into an app, says how often holes of that kind were used in real attacks, and how to close them. Two
parts:

| | reads | where it runs | what leaves |
|---|---|---|---|
| `npx genclass cyber` | the whole repository: code, settings, workflows, containers, database rules, lockfiles, git history, an access log | the owner's computer | package names and versions (OSV, the package registries, deps.dev), CVE numbers (FIRST, the CVE Program). Never code, paths or a key. The account is checked with genclass.dev, as with most commands |
| the **Cyber Safe** tab, `genclass.dev/cyber-safe` | the lockfiles of a linked repository, the public site, a list the owner gives | the collector | package names and versions (OSV) |

## The command: its parts

| part | files |
|---|---|
| Engine: what is flawed, how urgent, which version ends it, what the app ran before | `telemetry-worker/src/cyber-engine.mjs` |
| Lockfiles: npm, pnpm, yarn, bun, PyPI, Cargo, Composer, Bundler, Go | `telemetry-worker/src/cyber-lock.mjs` |
| Real attacks: counts and entries per kind of weakness, public exploits per CVE | `telemetry-worker/src/cyber-exploits.mjs`, `scripts/cyber-kinds.mjs` |
| Rules on the code | `packages/cli/src/cyber/`, joined by `packs`; the sets are listed below |
| Ways in, and who may use them | `packages/cli/src/cyber/doors*.mjs`: `doors` (the ways in of JavaScript, what is said of each), `doors-guard` and `doors-guard-lang` (what a check does with a stranger), `doors-lang`, `doors-jvm`, `doors-words` |
| Shields: what is up, what is not, the text to put it up | `packages/cli/src/cyber/shields.mjs` |
| What already happened: versions from git, marks of known attacks, attempts in an access log | `history`, `logs`, `secrets` (`pastSecrets`) |

## How a finding is made

- **A package.** The exact version is matched by OSV. The upgrade is the lowest published version that ends every known
  flaw of the one installed, never a preview, a withdrawn one or a downgrade. Where no version ends them all, it is the
  one with the fewest left, and the count says so ("Ends 2 of 6"). Where a package that brings it in does not allow that
  version, that is said, and it is in no command. Order: malicious, used in attacks (CISA's list, or CISA's own
  assessment in the CVE record), critical and open to anybody, then severity. A public exploit and a high EPSS chance
  raise it. What only developer tools use, or another package brings in, ranks lower.
- **A hole in the code.** A rule about what a visitor sends names a line when it saw both ends: where the words come in,
  and the place they must not reach as they are; escaping, a check or a fixed list in between ends it. Where it saw only
  that a value is pasted in and not whose it is, it says so and ranks lower. Other rules name what is missing or set
  wrong: a check of who is asking, a signature, a setting. A comment `genclass-ignore <rule>` on the line or above it
  sets one aside, with the rules that say the same of that line in other words, and the count of those is shown. A
  comment that names no rule sets nothing aside, and that is said.
- **The link to attacks.** Every rule carries its kind of weakness (CWE). The entries of CISA's list with that kind are
  counted, and the closest to the app's own stack is named. On 2026-12-29, 161 of the 183 rules had such an entry; the
  others show how many flaws of the kind are published, or an attack that is told in the press, or nothing. It says that
  such holes are used, never that this one was.
- **What was not checked is said**, under "Not checked". When OSV or CISA's list did not answer, a lockfile could not be
  read, a set of rules broke or the folder is the wrong one, the exit code is 2 (1 when there is something to fix now
  all the same). What the project is like (no git, a shallow copy, a very large file, a language no rule reads) is said
  and leaves the exit code as it is. "No hole found" is said only when everything was read.

## The sets of rules

| set | what it looks for | reads |
|---|---|---|
| `web`, `lang` | a visitor's words in a page, a query, a file name, an address or a command, inside one function | JavaScript and TypeScript; Python, PHP, Ruby, Go, Java, Kotlin |
| `flow`, `flow-lang` | the same, when the words pass through other functions and files first, or were saved and read again | the same two groups |
| `whose`, `whose-lang` | who may do it, and to whose record: another customer's order, a staff action open to everybody, a check that is left out or never runs | the same two groups |
| `money` | an amount the shopper sets, a payment message nobody signed, a balance that can be spent twice, a guessable token | all of them |
| `page` | what other people typed shown as HTML, messages from other windows, XML, error pages, open buckets, Firebase rules | pages, templates, settings |
| `logic` | sign-in, sessions, passwords, prices, model calls anybody can make | JavaScript and TypeScript |
| `infra`, `workflows` | database rules, containers, hosting, GitHub workflows, marks of known package attacks | settings files |
| `secrets` | keys in the code and in git's history: the kind, file and line, never the value | everything git tracks, but minified and binary files, lockfiles, and folders of built or copied code |
| `doors` | the ways in, and whether each asks who is there | Next.js, Nuxt, SvelteKit, Astro, Remix, Express, Hono, Fastify, Koa, Nest, tRPC, FastAPI, Flask, Django, Laravel, Rails, Go's routers, Spring, JAX-RS and more |

C# is read by `lang` alone, one function at a time: its ways in are not known. Rust, Elixir, Perl and other languages are
searched for keys and nothing else. Both are said on the screen.

A sign-in is said to stand in front of a way in only where it was read. Each check is followed twice: for a stranger who
sends nothing, and for one who makes up a cookie, a header or a token. One that turns away only the first is none, and
the report says so. A middleware that lets guests through, a rule of Spring Security that could not be read, or two that
disagree, leave the way in as one "in front of which none was seen", with the reason, so somebody looks.

Not listed as ways in yet: about fifty frameworks (`NOT_READ` and `PART_READ` in `check.mjs`: Symfony, Sinatra, Tornado,
gRPC, Starlette's own route lists and more), and the screen names the ones an app uses. Routes made in a loop over a
table, or at an address that is not written out, are not listed either; the screen names the first one in each file.
Servlets that only `web.xml` names are not listed, and nothing says so. Spring Security's rules in XML are not read, and
that is said at the ways in they may cover.

Two sets that name the same hole say it once. Real code in PHP, Go, Java and C# was not at hand: how often the rules are
wrong there on projects of other people is not known.

## A repository that means harm

The command is run on code somebody else wrote, so the project's files are data and nothing else:

- the project's files are read, and nothing of it is started;
- links that lead out of the project are not followed, pipes and devices are not opened;
- a line is cleaned of what repaints a terminal, and of keys, before it is shown; the agent's prompt keeps the project's
  words between two markers, as data;
- every set of rules, every lockfile and all look-ups together have a time limit that also stops a pattern halfway. What
  was left out because of it is named;
- a version to go to is never one that is known to be malicious, and no command that installs is given while something
  malicious is in the project.

`packages/cli/test/cyber-hostile.test.ts` holds most of these.

What it cannot tell is written in PRIVACY.md: when a private package's name is looked up like the others. What it does
not read: files over 1.5 MB, JavaScript and TypeScript files past the first 12,000, and what a helper more than three or
four calls away does. A file over 400,000 characters, or with a line over 20,000, is read by some of the rules only.
Each of these is named when it happens, but the helper.

Rules read code; they do not run it, and they do not replace a penetration test. Nothing here attacks a site.

## Measured

On 2026-12-29, on 21 small made-up apps (about 900 lines each: Next.js, Nuxt, SvelteKit, React Router, Node servers,
Python, PHP, Rails, Go, Spring, hosting and database settings) with 86 holes in them, and a twin of each in which the
same places are safe. The writers had not seen the rules, and nobody who wrote a rule had seen the apps.

| | holes found | false alarms on the safe twins |
|---|---|---|
| the rules alone | 28 of 86 | 5, in 3 of 21 apps |
| `--review`: a coding agent that follows the printed prompt | 69 of 69 in the 17 apps with a result | 0 in the 19 apps with a result |

What to know about these numbers:

- Four of the apps with holes (17 holes) have no result for `--review`: the agent's own safety filter held back three
  reports, and the prompt was empty for the Spring app, whose ways in could not be read then. That is mended and was not
  measured again.
- The apps are small. A real one is larger, and an agent will miss more there.
- No agent was run without the prompt, so how much of its result is the prompt's is not known.
- The five false alarms were mended after the count. The rules find 83 of 84 holes in another set of such apps, which was
  open while they were written: that says nothing about an app they have not seen.

So the rules are the quick first look, and `--review` is the check.

**Who may come in.** The same day, 28 more made-up apps with 260 ways in, whose writers had not seen the rules and wrote
down for each way in whether it asks who is there. The rules were changed after the first count, with 28 other apps open
to whoever wrote them; of these only the totals were looked at.

| | first count | after the changes |
|---|---|---|
| ways in that ask, and are said to | 61 of 149 | 127 of 149 |
| ways in that do not ask, and are said to | 29 of 111 | 3 of 111 |
| ways in that were not listed | 111 of 260 | 25 of 260 |
| false alarms: a hole for strangers named on a way in that asks | 3 | 3 |

Nine more of the 111 are the address of a sign-in itself: "the password or code that is sent" is what the report says of
them, and it is right. So "a check was seen" can still be wrong; `--review` asks the agent to look at each of those
checks too. Two such forms are known. The rules do not read the order, so a check that comes after the work counts as
one. And in front of a route a 401 for another reason, like a quota or a captcha, counts as a check of who is asking.

## The dashboard and the public page

They have look-ups of their own (`telemetry-worker/src/cyber.ts`); the engine files of the command sit next to them so
that both can share one engine later.

- Dashboard: the **Cyber Safe** tab checks the project by itself when it opens: the lockfiles of the GitHub
  repository linked to the project (package-lock.json, pnpm-lock.yaml, yarn.lock or package.json, and
  requirements.txt) and the public site its visits come from (headers, generator tag, script addresses and the
  version strings React, Next.js, jQuery and Bootstrap leave in their bundles). The last check is kept 6 hours
  (migration 0033); "Check again" runs a new one; "Add something we missed" takes a package.json, lockfile, SBOM or
  product lines. Products found only on a site show exploits added in the last 180 days (KEV has no versions).
- Public page `genclass.dev/cyber-safe`: type a website, press Check (`POST /api/cyber/check {site}`, or `{stack}`),
  nothing stored; `?site=` runs it from a link. Only public https host names (no IP address, port or local name).
- API for the CLI and CI: `GET`/`PUT /api/account/projects/<id>/cyber` with the `genclass` token.
- Code: `telemetry-worker/src/cyber.ts`, `src/cyber-ui.ts`; table `cyber_stacks` (migration 0032).
- Standalone, offline-capable tool for networks that cannot send anything out: github.com/MeharPro/patchclock.

## Replay of real attacks (2026-12-07)

No exploit code runs. `test/cyber-replay.live.test.ts` (`CYBER_LIVE=1`) replays documented vulnerable versions
through the live check, uses the newest release of each package as the clean control, and measures lead time
(CISA's date added minus the fix's publication). Raw rows: `replay.json`.

| Measure | Result |
|---|---|
| Known-vulnerable package versions flagged (recall) | 16/16 |
| Of those in CISA KEV, marked "exploited, act now" | 4/4 (Log4Shell, Spring4Shell, Struts CVE-2017-5638, React2Shell) |
| Attacked products flagged (Ivanti, Fortinet, Citrix, MOVEit, SharePoint, Confluence, IOS XE, PaperCut) | 8/8 |
| Newest releases flagged (false alarms) | 0/13 |
| Made-up product names flagged (false alarms) | 0/4 |
| Days the fix alarm came before CISA confirmed exploitation | 0, 1, 3 (median 1; n = 3, too small to generalize) |

Limits: products without a version match by name only, so a listed product shows its KEV history and the owner
checks the version; a package without a pinned version is skipped; OSV details are fetched for at most 60 advisories
per check.

## Detection on public sites (2026-12-11)

`test/cyber-sites.live.test.ts` (`CYBER_LIVE=1`), one page load and up to six scripts per site: nextjs.org (next,
react, react-dom), react.dev (react, react-dom), jquery.com (WordPress, PHP, jquery), wordpress.org (WordPress),
genclass.dev (@genclass/runtime); getbootstrap.com: nothing found. 5 of 6.
