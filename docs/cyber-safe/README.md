# Cyber Safe

The patch window for a project's stack. A security fix shows attackers where the bug is, and AI tools now turn a
published fix into a working exploit in hours ([Anthropic, n-days](https://red.anthropic.com/2026/n-days/)). Cyber
Safe checks what a project runs against OSV (exact version matching for npm, PyPI, Maven, Go, crates.io, RubyGems,
Packagist, NuGet) and CISA's Known Exploited Vulnerabilities catalog, and ranks what to fix first: exploited in the
wild, fresh fix inside or past the 24 h AI window, or older known flaw.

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
