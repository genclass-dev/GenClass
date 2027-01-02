# The platform ingest protocol (`genclass-ingest/1`)

How an SDK reports errors, traces, logs, metrics, check-ins, sessions and page-speed measurements to a GenClass
collector. GenClass's own SDKs (the browser runtime's monitor chunk, `@genclass/node`, the Python package) speak this
format. A Sentry SDK and an OpenTelemetry exporter are also accepted, in their own formats; the collector maps them to
the same records (section 6).

The code is the source of truth: `telemetry-worker/src/platform/model.ts` defines every record and what is kept of it.
How the dashboard, the command line, the coding agent and CI read the records back is in [API.md](API.md).

## 1. Request

```
POST <collector>/v1/ingest          (also /api/v1/ingest)
content-type: application/json      (text/plain is read the same way, so a browser's sendBeacon needs no preflight)
content-encoding: gzip              (optional; also deflate, br)
authorization: Bearer gc_...        (optional when the body carries `token`)
```

On genclass.dev the address is `https://genclass.dev/api/v1/ingest`: genclass.dev sends only `/api/*` (and a few page
paths) to the collector, so `https://genclass.dev/v1/ingest` never reaches it. GenClass's SDKs post there by default:
`@genclass/node` and the Python package from their default endpoint `https://genclass.dev/api`, the browser runtime's
monitor from its telemetry address `https://genclass.dev/api/v1/events` with `/v1/events` swapped for `/v1/ingest`.

The app's project key (`gc_` and 22 characters) is the only credential. It may stand in the `authorization` header, in
an `x-genclass-key` header or in the body's `token` field. It is a public key: it can only write.

Limits: 1 MiB per request body (4 MiB decoded), and per request at most 20 errors, 500 spans, 500 log lines, 500 metric
points, 20 check-ins, 50 session records and 60 page-speed measurements. What is past a limit is dropped and counted in
the answer.

## 2. Body

```json
{
  "schema": "genclass-ingest/1",
  "token": "gc_...",
  "source": "node",
  "sdk": "genclass-node/0.1.0",
  "service": "api",
  "release": "api@1.4.2",
  "environment": "production",
  "platform": "node",
  "errors": [], "spans": [], "logs": [], "metrics": [], "checkins": [], "sessions": [], "vitals": []
}
```

`source` is one of `browser`, `node`, `python`, `other`. Every list is optional. Times are epoch milliseconds; a time
more than 7 days behind or 5 minutes ahead of the collector's clock is replaced by the collector's.

### 2.1 `errors`

| field | type | notes |
|---|---|---|
| `type` | string | the exception's class; `Error` when only a message is given |
| `message` | string | at most 300 characters are kept, scrubbed (section 4) |
| `level` | `fatal` `error` `warning` `info` `debug` | default `error` |
| `handled` | boolean | `false`: the app did not catch it |
| `frames` | list | the caller first, the frame that raised last; at most 50 are kept. Each: `fn`, `file`, `line`, `col` (1-based), `app` (`true` for the app's own code) |
| `ts` | number | |
| `route` | string | the page route or server route |
| `traceId`, `spanId` | hex | the trace the error happened in |
| `rec`, `recAt` | string, number | browser only: the Live Watch recording id and the milliseconds into it |
| `first` | `true` | the first error of its kind in this page load or request: counts one affected session |
| `crumbs` | list | what happened before, at most 30: `{ ago, kind, label, status?, ms? }` with kind `nav` `click` `input` `request` `log` `error` `other`. The `label` of a `click` or `input` is a short selector (`button#pay`, `button[data-testid="pay"]`), never the element's text: words behind a space are dropped |
| `debugIds` | object | a frame's file to its source-map debug id |
| `fingerprint` | list of strings | grouping set by the app, in place of the default |

**Apple apps** (`sdk` starts with `genclass-apple/`). A release build knows no function names or lines, so a frame of
the app's own code is sent as `file` = the binary's name, `line` = 1, `col` = the instruction's offset in it, divided by
4, plus 1, and `debugIds` maps that name to the build's UUID. `genclass symbols` uploads a source map with the same
UUID, made from the build's dSYM (`x_genclass: "native"`), and the collector fills in function, file, line and the
reason the program stopped before it groups the error. A map uploaded after the error is used when the issue is
opened, but does not change its name in the list.

**Android apps** (`sdk` starts with `genclass-android/`). `fn` is the whole class name and the method
(`dev.harbor.Clinic.saveCard`) and may have 240 characters: the collector shortens it to `Clinic.saveCard`, and puts
Kotlin's names for code inside a function back to that function. In a build that R8 renamed, a frame has the build's
names and line, `file` = `classes.dex`, and `debugIds` maps that to the first 32 digits of R8's `pg_map_id`, written as
a UUID; `type` is then the exception's whole class name. `genclass symbols` uploads the names under the same id, made
from the build's `mapping.txt` (`x_genclass: "r8"`, described in `packages/cli/src/symbols-android.mjs`), and the
collector gives every frame, the exception and the names in its message back by R8's own rules
(`telemetry-worker/src/platform/r8.ts`): one frame can become several, or none. An error that came before its map is
readable when its issue is opened, but keeps the build's names in the list.

For both, `route` and `nav` steps are screen names ("Insurance card"), not paths.

### 2.2 `spans`

`traceId` (32 hex), `spanId` (16 hex), `parentId`, `name`, `kind` (`server` `client` `internal` `producer` `consumer`
`browser`), `op` (a short class: `http`, `db`, `pageload`, `navigation`, `function`, `queue`), `start` (epoch
milliseconds, fractions allowed), `ms` (duration), `status` (`ok` or `error`), `service`, `attrs`, and `link`
`{ traceId, spanId }` for a span of another trace this one continues.

`attrs` holds only these names (any other is dropped): `method`, `route`, `status`, `host`, `db`, `db.op`, `db.query`,
`db.name`, `rows`, `msg.system`, `msg.dest`, `rpc.system`, `rpc.method`, `error`, `bytes`, `cache`, `fn`, `retry`,
`cold`. The OpenTelemetry names for the same things are accepted too. A span with `method` and `route` is named by
them; a database span is named by its statement without its literals.

### 2.3 `logs`

`ts`, `level` (as errors, plus `trace`), `body` (at most 1,000 characters, scrubbed), `attrs` (at most 16 short
values; a name that says it holds a person's identity, the client, a header, a cookie, an address, the machine or a
secret is dropped on a best effort, section 4), `traceId`, `spanId`.

### 2.4 `metrics`

`name` (letters, digits, `_ . : / -`), `type` (`counter`, `gauge`, `distribution`), `value`, `unit`, `tags` (at most 8
short values; the same names are dropped as from a log line's `attrs`), `ts`.

### 2.5 `checkins`

`slug` (the job's name), `status` (`in_progress`, `ok`, `error`), `id` (ties a start to its end), `ms`, `ts`, and
`config` to create or change the monitor: `schedule` (`{ "type": "crontab", "value": "0 3 * * *" }` or
`{ "type": "interval", "value": 15, "unit": "minute" }`), `marginMin`, `maxRuntimeMin`, `timezone`.

### 2.6 `sessions`

`status` (`ok`, `errored`, `crashed`, `abnormal`), `count`, `ts`, `update`, `sid`. They count toward the batch's
`release`.

- Without `sid`, each record is `count` sessions that ended as `status`. `update: true` marks sessions already
  counted as `ok` when they started that turned out worse: they move from `ok` to `status`; they are not new sessions.
- With `sid` (the SDK's own random session id, 32 hex characters; never a user's), each record is one session and
  `count` is ignored. The collector keeps only a one-way digest of the id, for 3 days, so that the session is counted
  once, on the release and day of its first record, and a later record can only move it to a worse outcome
  (`ok` < `errored` < `abnormal`, `crashed`). A Sentry SDK's sessions are read this way. At most 20,000 new ids are kept
  per app and UTC day; past that a session is counted and a later record of it counts again.
- An app's sessions may name at most 30 releases it never named before in a UTC day; past that they count without one.

### 2.7 `vitals`

`name` (`LCP`, `INP`, `CLS`, `FCP`, `TTFB`, `FREEZE`, `MEM`, `RENDERS`), `value` (milliseconds; CLS its score; MEM
megabytes; RENDERS the most renders in one second),
`route`, `ts`, `device`, `target` (a short selector, never text), `file`, `parts` (for LCP `ttfb`, `loadDelay`,
`loadTime`, `renderDelay`; for INP `inputDelay`, `processing`, `presentation`), `scripts` (the scripts that held the
page up: `file`, `fn`, `ms`).

A measurement sent without its `route` may carry `traceId` (the trace it was measured in) instead: the collector
gives it the route of that trace's root span, from the same request or from the trace it already kept, and drops it
when the trace has none. The trace id is used for that only and is not kept with the measurement. A Sentry SDK's LCP,
CLS and INP spans arrive this way.

## 3. Answer

| status | body | meaning |
|---|---|---|
| 202 | `{ "ok": true, "accepted": { "errors": 1, ... }, "dropped": { ... } }` | stored; `dropped` counts what a limit left out (an app's budget of the day among them) or a store that failed, and is never sent again |
| 400 | `{ "ok": false, "error": "..." }` | not JSON, or not this schema |
| 403 | | the key is no app's |
| 413 | | the body is over the limit, in bytes or in values |
| 429 | `retry-after: <seconds>` | slow down; an SDK drops what it holds and waits |
| 503 | `retry-after: <seconds>` | try again later |

An SDK never retries more than once, never blocks the app on a send, and drops records when the collector is not
reachable. Sending must not be able to break the app.

One exception: a kit for phone and desktop apps (`sdks/apple`, `sdks/android`). A phone is often offline, and a crash can only be sent
by the next start, so it keeps what it could not send in files on the device: at most 40, for at most 7 days, the
oldest deleted first and those that say how a run ended (a crash, a freeze) last of all. After a failed send it waits
30 seconds, then twice as long each time, up to an hour, never less than `retry-after` (an hour of it at most), and only while the app is on
screen.

## 4. What is kept

The collector cuts every record down before it stores anything, whatever the SDK sent:

- Text the app wrote (an error's message, a log line, a span's name) is scrubbed on a best effort: addresses, query
  strings, what a secret-named setting is set to, signed tokens, e-mail addresses and the name in a home directory's
  path are taken out. No pattern finds everything.
- A frame's file loses its host, its query and its home directory. A route's parts that name one thing become `:id`.
  A database statement loses its literals.
- Never kept: local variables, source lines, request and response bodies, headers, cookies, IP addresses, a user's
  identity, and span attributes outside the list in 2.2.
- A log line's `attrs` and a metric's `tags` lose, on a best effort, the names that say they hold a person's identity,
  the client, a header, a cookie, a body, an address, the machine or a secret, from every SDK and format
  (`src/platform/model.ts` `privateName`, a pattern on the name; `accessToken` counts as `access_token`): for example `client.address`, `enduser.id`,
  `user.name`, `userId`, `user_agent.original`, `session.id`, `host.name`, `remoteAddress`, `x-forwarded-for`,
  `http.request.header.cookie`, `http.request.header.authorization` and any name with a part such as `ip`, `email`,
  `token`, `password` or `api_key`. A name that does not say what it holds is kept, and its value is scrubbed as text.

SDKs follow the same rules before sending where they can, so less leaves the app in the first place.

How long it is kept, on every plan (`src/platform/lifecycle.ts` `KEEP_DAYS`, swept daily; traces, log lines, metric
points and source maps every hour too):

| kind | kept |
|---|---|
| an issue (a kind of error) and its events | 90 days after it was last seen |
| traces and their spans | 14 days |
| log lines | 7 days |
| metric series' points | 30 days |
| page-speed and server timings, per release | 90 days |
| releases and their sessions | 90 days |
| check-in runs | 90 days |
| a session id's digest | 3 days |
| a source map | 90 days after it was last used |

An app's rows go with the app.

## 5. Linking a browser request to the server's trace

The browser runtime never adds a header to a request (docs/runtime/CONTRACT.md section 13). The link is made from the
answer instead:

- A server SDK adds `Server-Timing: traceparent;desc="00-<trace id>-<span id>-01"` to its response. The browser reads
  it from the request's resource timing entry (same origin, or cross-origin with `Timing-Allow-Origin`) and reports
  its own span of that request with `link` set to the server's span.
- When the app's own code already sends a `traceparent` or `sentry-trace` header (an OpenTelemetry or Sentry SDK in
  the page), the browser span joins that trace.

A server SDK that receives a `traceparent` request header continues that trace (W3C Trace Context).

## 6. Other formats the collector accepts

- **OpenTelemetry**: OTLP over HTTP, JSON or protobuf, with `authorization: Bearer gc_...` (`src/platform/otlp.ts`).
  On genclass.dev:

  ```sh
  OTEL_EXPORTER_OTLP_ENDPOINT=https://genclass.dev/api/v1/otlp
  OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20gc_your_project_key"
  OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta
  ```

  The last line makes counters send what was added since the last export. Without it most exporters send a running
  total since the process started, which can only be kept as a gauge: its chart shows the total's average, not a rate.

  The exporter adds `/v1/traces`, `/v1/logs` and `/v1/metrics` to that address. The collector also takes those three
  paths at its root and under `/api/`, `/otlp/` and `/api/otlp/` (`OTLP_PATH` in `src/platform/ingest.ts`), but on
  genclass.dev only the ones under `/api/` reach it.
- **Sentry SDKs**: a DSN `https://<project key>@<collector host>/1`. Errors, transactions and spans, sessions,
  check-ins, logs and metrics of an envelope are mapped to the records above (`src/platform/sentry-items.ts`).

Both go through the same cleaners as section 4.
