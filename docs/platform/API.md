# The platform's read API

How the dashboard, the `genclass` command, the coding agent (`@genclass/mcp`) and CI read and change what an app
reported through the platform: its issues, traces, page speed, logs, metrics, monitors, releases and source maps, and
the app's own Sentry DSN. How records get in is [PROTOCOL.md](PROTOCOL.md).

The code is the source of truth: `telemetry-worker/src/platform/api.ts` and its tests
(`telemetry-worker/test/platform-api.test.ts`); the terminal's route is in `telemetry-worker/src/cli.ts`.

## 1. Four ways in

The app's public project key (`gc_...`) reads and changes nothing here. Every way below is a check an existing route
already makes.

| way | address | who | what |
|---|---|---|---|
| the browser | `/api/account/projects/<app id>/platform/<resource>` | a signed-in account, by its session cookie | the account's apps and its teams' apps |
| a private link | `/api/projects/<secret>/platform/<resource>` | whoever holds the app's private dashboard link | `GET` and `HEAD` only |
| the `genclass` command | `/api/cli/platform/<resource>?app=<app id>` | a terminal signed in with `genclass login` | the same apps as the browser |
| CI | `POST /api/platform/releases/deploy`, `POST /api/platform/sourcemaps` | the app's secret key as `Authorization: Bearer <secret>` | those two changes only |

**The browser.** The session cookie only: a terminal's bearer token on this route gets 403, with the address it
should use. An app of a team the account belongs to is read like the account's own. Changes are the app owner's: a
team member's change gets 403 with `"code": "owner_only"` ("Only the app's owner can change this."), and a change
must come from GenClass's own pages (the `Origin` header must be genclass.dev's origin, else 403 "cross-origin request
refused"). An app the session cannot read is 404 with `"code": "not_found"`.

**A private link.** The 32-character secret at the end of the app's private dashboard link. Anything but `GET` or
`HEAD` gets 403. A link with a lock needs its unlock cookie first (401, `www-authenticate: GenClass realm="link"`). The
sample dashboard's secret, `sample`, answers `{ "sample": true }` for every resource. The MCP server reads this way
(`genclass_issues`, `genclass_issue`, `genclass_trace`, `genclass_performance`, from `GENCLASS_DASHBOARD`), and only
reads. A `link` or `trace` field in an answer read this way holds the secret.

**The `genclass` command.** The command's own session (a bearer token), never the browser's (403 "this is for the
genclass command"). The session must have been approved on or after `CLI_PLATFORM_FROM` (a setting in
`wrangler.toml`, the time the approval page began to list these reads and changes; while it is empty no terminal gets
in, 403); an older one gets 403 with `"reauth": true` and is asked
to sign in again (AGENTS.md rule 12). The app is `?app=<id>` (`?id=<id>` works too). An app the session cannot read
(missing, deleted or another account's, never told apart) is 404 with `"code": "app_not_found"`. It runs the browser
route's own code, so the app check, the plan's rules and the limits are the same; changes are the owner's here too
(a team member's terminal reads only, and its change gets the same 403 with `"code": "owner_only"`). It never reads or
changes the app's Sentry DSN (403). A plan without the `cli` entitlement gets 402 with `"needs_pro": true` (every
plan has it since plans.json version 10).

**CI.** The app's secret key (the 32 letters and digits of its private dashboard link) as a bearer, only `POST`, only
on the two routes above. The public key gets 401 ("never its public project key"), as does a missing or unknown key
(`www-authenticate: Bearer realm="genclass"`). These two changes are not held back by the app's plan. Anything else
under `/api/platform/` is 404.

## 2. Resources

`GET` unless said; `HEAD` is read as `GET`. Times in a query are epoch milliseconds or ISO strings; one that is
neither is left out, as is a number that is not a whole number. A number outside its range is moved to the nearest
end. `status`, `sort`, `scope`, `device` and `step` take only the words listed: another word is 400. Every JSON answer
carries `cache-control: no-store`.

### overview

What is happening, what is breaking, what caused it, what was resolved, what needs a person.

```
{
  "app": { "id", "name" },
  "generated": ISO time,
  "happening": { "errors24h", "issuesOpen", "newIssues24h", "regressed7d", "tracesKept1h", "sessions24h"? },
  "breaking": [ item ],             // at most 10
  "cause": [ { "issue", "culprit", "traceId", "finding" } ],
  "fixed": { "resolved7d", "resolvedByPerson7d", "closedQuiet7d", "resolved": [ { "id", "title", "culprit", "resolvedAt", "resolvedBy", "release", "link" } ], "corrections7d" },
  "attention": [ item ],
  "carried"?, "unavailable"?, "locked"?
}
```

- `breaking` lists, in this order: uptime checks that are down, jobs that are failing, jobs that missed a run, issues
  that are new in 24 hours, back after a resolve in 7 days, or not caught by the app with an event in 7 days (by
  impact), then the measured regressions. An item is `{ kind, id, slug?, title, detail, since, link, why?, impact?,
  culprit?, check? }`; `kind` is `uptime`, `job`, `issue` or `check`.
- `cause` has one entry per listed issue: where it is raised, its newest sample's trace and the first failed
  step measured in that trace (`type: "check"`, `kind: "failed-span"`), or `null`.
- `fixed` holds what was resolved. `resolved7d` counts the issues resolved in the last 7 days that are still
  resolved; of them, `resolvedByPerson7d` counts the ones a person marked resolved (`resolvedBy: "user"`) and
  `closedQuiet7d` the ones closed by the daily sweep after 14 days without an event (`resolvedBy: "auto"`). All three
  are exact counts. `fixed.resolved` lists at most 10 of them, the newest first; `corrections7d` counts the actions
  the runtime took live (its interventions and the visual-check changes it applied) today and the 6 days before.
- `attention` is the part of `breaking` a person is needed for: sites down, jobs, and issues not caught or back.
- A number is `null` when its store could not be read (`errors24h`, `resolved7d`, `resolvedByPerson7d`,
  `closedQuiet7d` and `corrections7d` when `counts` could not); `unavailable` names those stores (`counts`, `issues`,
  `monitors`, `perf`, `traces`). `sessions24h` is left out when it is 0. `carried` is how many issues the one-time
  copy of the app's older `errors` rows made (section 3).

### issues

`?status=open|resolved|ignored|all` (default `open`), `&sort=impact|recent|new|events` (default `impact`),
`&limit=` (1 to 100, default 50).

`{ "issues": [ issue ], "counts": { "open", "new24h", "regressed7d", "unhandledOpen", "overflow" }, "status", "sort", "carried"? }`

An issue: `id` (16 hex), `title` (the error's type), `culprit` (where it is raised), `message`, `level`, `handled`,
`status`, `source`, `platform`, `release`, `firstSeen`, `lastSeen`, `events`, `sessions`, `events24h`, `events7d`,
`sessions7d`, `trend` (14 daily counts, today last), `isNew`, `regressedAt`, `impact` (0 to 100).

### issues/&lt;id&gt;

`{ "issue", "frames", "mapped", "traceId", "trace", "recording" }`: the issue with its other fields and its samples
(the newest first), the newest sample's frames mapped to the original source with the app's uploaded source maps
(`frames[i].orig`: `file`, `line`, `col`, `fn`, `lib`, and `context` with the lines around), how many frames were
mapped, that sample's trace id and the address of that trace, and its Live Watch recording (`{ id, at }`) or `null`.

`POST issues/<id>` with `{ "status": "open" | "resolved" | "ignored", "release"? }` (JSON) sets its status:
`{ "ok": true, "id", "status" }`. `release` is the release that holds the fix. A change.

### traces

`?since`, `&before`, `&route`, `&minMs` (0 to 86,400,000), `&errorsOnly=1`, `&service`, `&limit` (1 to 100, default
50).

`{ "traces": [ summary ], "usage": { "hour", "kept", "dropped", "budget", "share" } }`. A summary: `traceId`,
`started`, `ms`, `name`, `kind`, `op`, `rootMs`, `route`, `services`, `spans`, `errors`, `dropped`, `parts`, `slow`,
`cut`, `linked`, `received`. `usage` is this hour's budget of new traces and how much of it is used.

### traces/&lt;traceId&gt;

`{ "trace": { "traceId", "summary", "started", "ms", "spans", "linked", "services", "totals", "findings" } }`: the
trace (32 hex) with up to 3 traces linked to it, as a tree in start order. Each span has its place (`depth`,
`offset`, `self`). `findings` are measured checks (`type: "check"`, `kind`, `title`, `detail`, `spanIds`, `ms`,
`share`). Traces are kept 14 days.

### speed

`?days` (1 to 366, default 7), `&route`, `&device=mobile|tablet|desktop` (absent means every device).

`{ "speed": { "days", "device", "from", "to", "routes": [ { "route", "samples", "vitals": [ vital ] } ] } }`. A
vital: `name`, `unit`, `p75`, `rating` (`good`, `needs-improvement`, `poor`, or `null` for a measurement without
standard thresholds), `samples`, `trend` (`null` for a change that chance alone could make), `causes` (at most 3),
`parts`, `dominant`. Only measurements with at least
20 samples are listed; at most 50 routes, the busiest first.

### slow

`?scope=server|browser` (default `server`), `&days` (1 to 366, default 7).

`{ "slow": { "scope", "days", "from", "to", "routes": [ { "key", "service", "route", "p50", "p75", "p95", "count", "errorRate", "previous", "changePct" } ] } }`,
the slowest p75 first, at most 100. `count` and `errorRate` are of the requests the SDKs sent: a sample of the ordinary
ones, and every one that failed or was slow. `changePct` is null for a change that chance alone could make.

### regressions

`?days` (1 to 366, default 30).

`{ "regressions": [ { "kind": "check", "scope", "key", "name"?, "route"?, "device"?, "release", "previous", "before", "after", "changePct", "samples" } ] }`:
what got slower with the newest release, each release with at least 100 samples on the key and by more than chance
makes (4 standard errors); the largest change first, at most 100. A measured check, never a model's finding.

### logs

`?since`, `&until`, `&minLevel` (`fatal`, `error`, `warning`, `info`, `debug`, `trace`, or `warn`, `critical`,
`err`, `log`, `notice` for one of those; another word reads every level), `&traceId` (32 hex; another value finds
nothing), `&service`, `&search` (a plain substring, its first 80 characters), `&cursor` (the `next` of the page
before), `&limit` (1 to 500, default 100).

`{ "lines": [ { "ts", "seq", "level", "body", "attrs"?, "traceId"?, "spanId"?, "service"?, "release"?, "environment"? } ], "next", "usage" }`,
newest first. `next` is `null` on the last page. `usage`: `{ "day", "used", "dropped", "quota" }`, today's lines (UTC) kept
and left out by the daily quota. A filter on the lines themselves reads a bounded number of lines per
call, so a page can hold fewer than `limit` and still have a `next`.

### logs/counts

`?since`, `&until` (default the last 24 hours).

`{ "hours": [ { "t", "fatal", "error", "warning", "info", "debug", "trace" } ] }`: lines per level in each hour,
oldest first, every hour listed, at most 744.

### metrics

`?since` (default 7 days ago).

`{ "metrics": [ { "name", "type", "unit", "tagKeys", "series", "last", "lastTs" } ], "usage" }`, by name, at most 500.
`usage`: `{ "day", "series", "kept", "dropped", "seriesMax" }`, today's points (UTC) kept and left out by the series limit.

### metrics/&lt;name&gt;

`?since`, `&until`, `&step=hour|day` (default `hour`), `&tag.<key>=<value>` (at most 10).

`{ "name", "step", "periods": [ { "t", "count", "sum", "min", "max", "avg", "last", "p50"?, "p75"?, "p95"? } ] }`,
oldest first, only the periods that have points. Without `since`: 24 hours (`hour`) or 30 days (`day`) before
`until`, which is now by default. The percentiles are a distribution's.

### monitors

`{ "monitors": [ monitor ] }`. A monitor: `slug`, `kind` (`cron` or `uptime`), `state` (`ok`, `failing`, `missed`,
`down`, `unknown`), `since`, `schedule` (in words), `cron`, `timezone`, `marginMin`, `maxRuntimeMin`, `url`,
`intervalMin`, `nextExpected`, `overdue`, `fails`, `lastRun`, `runs` (at most 30), `uptime`, `created`.

`POST monitors` with `{ "url", "intervalMin" }` (JSON) adds an uptime check, or changes the interval of the check
that address already has: 201 `{ "ok": true, "slug", "created": true, "monitor" }`, or 200 with `"created": false`.
The address must be https on a public host name, and its host one the app itself reported from (its sessions'
hosts); `intervalMin` is 1 to 60; at most 10 uptime checks per app. A refusal is 400 with the reason. A change.

### monitors/&lt;slug&gt;

`{ "monitor" }`. `DELETE` removes the job's or the uptime check's monitor, and its alert rows: `{ "ok": true }`. A
change.

### releases

`?days` (1 to 90, default 30).

`{ "releases": [ { "release", "firstSeen", "lastSeen", "deployedAt", "environment", "sessions", "counts", "crashFree", "errored", "adoption" } ] }`,
newest first, at most 201 (records that named no release come last).

### releases/deploy

`POST` with `{ "release", "environment"? }` (JSON) marks the release as deployed now: `{ "ok": true, "release" }`
(the name as it is kept). 400 when nothing of the name is left. A change; CI's route takes it too.

### sourcemaps

`{ "maps": [ { "id", "debugId", "file", "release", "size", "raw", "uploaded", "lastUsed" } ], "count", "bytes" }`, the
one uploaded last first.

`POST sourcemaps` with the map's bytes (its JSON, or gzip of it) uploads a map: 201 `{ "ok": true, "id" }`. What it
belongs to comes from `?debugId`, `?file`, `?release`, or the headers `x-genclass-debug-id`, `x-genclass-file`,
`x-genclass-release`. At most 32 MiB a map. An app keeps at most 2,000 maps and 2 GiB: an upload past that removes
the maps used longest ago, and is refused when that is not enough. A map that is refused is 400 with the reason. A
change; CI's route takes it too.

### sourcemaps/&lt;id&gt;

`DELETE` removes one map: `{ "ok": true }`. A change.

### upstream

The app's own Sentry DSN, to which each Sentry envelope GenClass accepts from the app is passed on unchanged (one it
refuses first, too large, not an envelope or over the limit per address, is not; `src/platform/upstream.ts`,
`sentry-tee.ts`). The browser's route only: a terminal gets 403, a private link and CI 404.

- `GET`: `{ "upstream": { "set", "host", "project", "savedAt", "lastSent", "lastError", "lastErrorAt", "available" } }`.
  Never the DSN's key. `available` is false when the server cannot save one (no `INTEGRATIONS_KEY`).
- `PUT` with `{ "dsn" }` (JSON): the owner saves it, stored encrypted; the same answer. A DSN on GenClass's own hosts,
  an IP address or an internal name is 400; without `INTEGRATIONS_KEY` it is 503. A change.
- `DELETE`: the owner removes it, on any plan (the copies go whatever the plan); the same answer.
- A team member's `PUT` or `DELETE` is 403 with `"code": "owner_only"`. The setting is removed when the app moves to
  another account, and when its account is deleted and the app leaves it with its private link.

## 3. Plan rules

- Every read needs a plan with a dashboard. Without one the answer is the stats route's: 402 with
  `{ "ok": false, "error", "locked": true, "upgrade_url" }` through the browser and the command (with
  `"needs_plan": true` when the app is past the apps the plan covers), and `{ "ok": false, "error", "locked": true }`
  through a private link. Changes in the browser and the command are held back the same way, but for two:
  the owner may always delete an uptime check and a source map.
- Issue lists and issues need the `problems` entitlement, as the dashboard's errors list does. Without it `issues`
  answers an empty list with its `counts`, `overview` lists no issue in `breaking`, `cause` or `fixed.resolved`, and
  both carry `locked.problems`: `{ "plan", "upgrade_url", "trial_days", "price" }`, the first plan that has them.
  `issues/<id>` and a status change are 403 with the same `locked.problems`. Errors are never counted as problems
  (AGENTS.md rule 14), so the plan's problems a month do not cut these lists.
- CI's two routes and removing the Sentry DSN are not held back by the plan.
- An app with rows in the older `errors` table (migration 0026) has them copied into issues once, on its first read
  of `issues` or `overview` (`carried` says how many issues it made). A copy that fails is tried again on the next
  read and never keeps the answer back.

## 4. Errors

Every error is JSON: `{ "ok": false, "error": "<a sentence>" }`, with more fields where said.

| status | when |
|---|---|
| 400 | a query word that is not one of its values, a body that is not a JSON object, a status or release of the wrong kind, an uptime check, deploy, source map or DSN that is refused (the reason) |
| 401 | not signed in; a locked private link; CI without the app's secret key |
| 402 | the app's plan has no dashboard (`locked`); the command without the `cli` entitlement (`needs_pro`) |
| 403 | `"code": "owner_only"` ("Only the app's owner can change this."): a team member's change to an app they can read, in the browser or the command; without a code: a change from another origin; a private link asked to change; a session of the wrong kind; a terminal approved before `CLI_PLATFORM_FROM` (`reauth`); an issue on a plan without `problems` (`locked.problems`); the Sentry DSN from a terminal |
| 404 | `"code": "not_found"`: no such resource, or no such thing of the app's (an issue, a trace, a monitor, a map), an app the browser cannot read and a private link that is no app's; `"code": "app_not_found"`: an app the command's session cannot read |
| 405 | a method the resource does not take |
| 413 | a JSON body over 16 KiB, a source map over 32 MiB |
| 415 | a change whose body is not `application/json` (source maps excepted) |
| 503 | a store that failed, the database missing, or a DSN with no `INTEGRATIONS_KEY` |
