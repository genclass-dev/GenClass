# Cyber Safe

The patch window for a project's stack. A security fix shows attackers where the bug is, and AI tools now turn a
published fix into a working exploit in hours ([Anthropic, n-days](https://red.anthropic.com/2026/n-days/)). Cyber
Safe checks what a project runs against OSV (exact version matching for npm, PyPI, Maven, Go, crates.io, RubyGems,
Packagist, NuGet) and CISA's Known Exploited Vulnerabilities catalog, and ranks what to fix first: exploited in the
wild, fresh fix inside or past the 24 h AI window, or older known flaw.

- Dashboard: the **Cyber Safe** tab (it took the rail slot of Activity, which is still under Problems). Paste or
  upload a package.json, package-lock.json, CycloneDX SBOM or one product per line; it is saved per project.
- Public checker, no account, nothing stored: `genclass.dev/cyber-safe` (`POST /api/cyber/check`, 60 items).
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
