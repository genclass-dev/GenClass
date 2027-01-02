# @genclass/node

GenClass for Node.js servers. It reports errors with their stack, traces across inbound requests, outbound `fetch`
and `http.request` calls and database queries, log lines, metrics, check-ins of scheduled jobs, release health, and
four measured checks, to your GenClass project.

- No dependencies. Node 20 or later.
- It patches no module of yours: requests are read from Node's own diagnostics channels, so it works the same with
  ES modules, CommonJS and bundled servers, and `init` does not have to run before your imports.
- It never changes what your app does. Every hook runs in `try/catch`, a collector that is down costs nothing but
  the records it drops, its timers never keep the process alive, and a crashing app crashes exactly as it would
  without it.

## Install

```sh
npm install @genclass/node
```

## Start

```js
import { init } from "@genclass/node";

init(); // reads GENCLASS_KEY
```

Set `GENCLASS_KEY` to your project's key (`gc_...`, from the dashboard's setup page). Without a key the SDK does
nothing at all: no hook, no listener, no timer.

CommonJS works the same: `require("@genclass/node").init()`.

## Options

`key`, `endpoint`, `service`, `release` and `environment` can also come from the environment variables in the
table; the other options are read from `init` only. An option passed to `init` wins.

| option | environment | default | what it does |
|---|---|---|---|
| `key` | `GENCLASS_KEY` | none | the project key; without it the SDK is off |
| `endpoint` | `GENCLASS_ENDPOINT` | `https://genclass.dev/api` | the collector; records go to `<endpoint>/v1/ingest`, or to the endpoint as it is when it already ends in `/v1/ingest` (as in the Python package) |
| `service` | `GENCLASS_SERVICE` | `name` in `./package.json` | this service's name |
| `release` | `GENCLASS_RELEASE` | none | the version running, such as `api@1.4.2` or a commit; release health is counted per release |
| `environment` | `GENCLASS_ENVIRONMENT`, else `NODE_ENV` | none | `production`, `staging`... |
| `enabled` | | `true` | `false` turns the SDK off |
| `debug` | | `false` | prints what the SDK does and what it drops to stderr, each line starting with `[genclass]` |
| `flushMs` | | `5000` | milliseconds between sends |
| `tracesSampleRate` | | `0.2` | share of traces sent, 0 to 1 (see Tracing) |
| `propagateTo` | | private hosts | hosts whose requests get a `traceparent` header (see Tracing) |
| `serverTiming` | | `true` | adds `Server-Timing: traceparent;desc="..."` to responses |
| `captureConsole` | | `false` | also sends `console.warn` and `console.error` lines as logs |
| `checks` | | `true` | the measured checks; `false` turns all off, or switch each one (see Checks) |
| `crashFlushMs` | | `1500` | how long a crash waits for its report to be sent; `0` writes it to disk at once |

`init` returns `{ active, flush(timeoutMs), close(timeoutMs) }`. `flush` sends what is held and resolves to `true`
when nothing is left; `close` also removes every hook and timer. Calling `init` again replaces the first client.

## Errors

```js
import { captureException } from "@genclass/node";

try {
  await chargeCard(order);
} catch (err) {
  captureException(err, { level: "error", fingerprint: ["payments", "card"] });
}
```

Options: `handled` (default `true`), `level` (`fatal`, `error`, `warning`, `info`, `debug`), `route`, `fingerprint`
(groups errors by these strings in place of type and place).

What is sent of an error: its type, its message cut to 300 characters (an `Error`'s `cause` chain adds the causes'
types and messages, `[cause: TypeError: ...]`), and up to 50 stack frames read from `err.stack`, the caller first.
A frame's file is relative to the working directory, and `app: true` marks your own files (not `node_modules`, not
Node's internals). Inside a request it also carries the request's route and trace, and marks the request's session
as errored. The same error object is reported once.

Errors are not captured inside a framework's own error handler unless you call `captureException` there. For Express:

```js
app.use((err, req, res, next) => {
  captureException(err);
  next(err);
});
```

### Crashes

The SDK listens on `process.on("uncaughtExceptionMonitor")`, which does not change how a process ends. It sees
uncaught exceptions and the unhandled rejections that end the process. A rejection your own
`process.on("unhandledRejection")` listener takes never reaches that monitor, so while your app has such a listener,
the SDK listens there too, ahead of yours. It never listens there alone: a listener of its own would stop Node from
ending the process on a rejection.

When the process is about to end, the report has to leave before it does. A worker thread sends it while the main
thread waits, for at most `crashFlushMs` (1500 ms by default). The report carries the error at level `fatal`, the
records still held, and one crashed session. If it cannot be sent in time, it is written to
`<os.tmpdir()>/genclass-node/` (readable by your user only, at most 20 files, each at most 1 MiB, named by a hash of
the endpoint and key, never the key), and the next start with the same key sends it, from a worker thread that does
not keep a short script running. Files older than 7 days are deleted unread. The directory is used only when it is a
real directory owned by your user that no one else can write to, and a file in it is read only when it is a regular
file (not a link). These sends from a worker thread use the worker's own `fetch`, so they do not go through an agent,
dispatcher or proxy your app set, and they follow a redirect, which the SDK's other requests do not.

Then Node ends the process as it would without the SDK: same exit code, same output on stderr. The SDK writes
nothing to stdout or stderr unless `debug` is on. An error thrown through a response's `writeHead`, or on Node 24 by a
listener on a request or response, has the SDK's own call in its stack.

If your app has its own `process.on("uncaughtException")` or `process.on("unhandledRejection")` handler, Node does
not end the process for what that handler takes, so it is not a crash: the error is reported with `handled: false`
and sent on the event loop's next turn. A handler that ends the process at once with `process.exit()`, as Node's
documentation suggests, still finds it held, and it is sent the way a crash report is (above). A handler that exits
on a later turn can cut that send off while it is under way: `await flush()` before `process.exit()` waits for it.
An `unhandledRejection` listener that throws the rejection again makes it a crash, reported once at level `fatal`.

When the process ends by itself, what is held is sent the way a crash report is: a worker thread sends
it while the main thread waits, for at most `crashFlushMs`, else it goes to the spool. That happens once, at Node's
`exit` event, after your own `beforeExit` listeners and any work they start, so what they log or report is sent too.
A regular send already in flight when the app finishes (every `flushMs`) is waited for:
a collector that never answers, or an address that drops packets, can hold the process up to the 5 s request time
limit, when the request and its connection are cut. On an explicit `process.exit()` with errors or check-ins still
held, they are sent the same way as a crash report, with the same `crashFlushMs` limit.

## Tracing

Every inbound HTTP request becomes a server span; `fetch` (undici) and `http.request` calls become client spans; each
carries its method, route, host and status. The request's context follows its async work (`await`, timers,
promises), so an error, a log line or a span made while handling it belongs to its trace.

- **Routes.** With Express, the route template (`req.baseUrl` + `req.route.path`, such as `/api/users/:id`). Anything
  else: the path with ids replaced by `:id`, or call `setRoute("/users/:id")` in your handler. Query strings are
  never sent.
- **Incoming `traceparent`.** A request that carries a W3C `traceparent` header continues that trace.
- **Outgoing `traceparent`.** Requests to hosts that `propagateTo` allows get a `traceparent` header. By default only
  private names do: `localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`,
  single-label names (`redis`, `orders-svc`) and names under `.localhost`, `.internal`, `.local` and `.svc`. So a
  trace id never leaves your network unless you list a host. `propagateTo: ["api.example.com", "*.corp.example",
  "private", /^svc-\d+$/]` replaces the default; `[]` sends the header nowhere. A request that already has a
  `traceparent` keeps its own. On Node versions without the `http.client.request.created` channel (before 22.12),
  `http.request` calls get their span but not the header, because Node announces them after their headers are
  written; `fetch` gets both on every version. An `http.request` span ends when its response headers arrive (what
  Node's channel announces); a `fetch` span ends when its body has been read.
- **Server-Timing.** Each response gets `Server-Timing: traceparent;desc="00-<trace id>-<span id>-01"`, so the
  GenClass browser runtime can link a page's request to this trace without adding a header to it. It is added at the
  moment the response's headers are written, after what your app set with `setHeader` or `appendHeader`, and in the form
  your app passes to `writeHead` (an object, a flat list, a list of pairs), so everything else arrives as it would
  without the SDK. It is left out when `writeHead` itself is given a `Server-Timing`, a value of another kind, or is
  not Node's own. A cross-origin page needs `Timing-Allow-Origin` from your app to read it. `serverTiming: false`
  turns it off.
- **Sampling.** `tracesSampleRate` (0.2) picks traces by their id, so every service with the same rate picks the same
  ones. A trace is always sent when an error was captured in it, a span in it failed, or its server span took 1 s or
  more. For that, the spans of requests still open are held in memory: 300 for one request, 5,000 in all (past that the
  request that has held longest loses its earlier ones).
- **Work that outlives its request.** A loop a request started (a poller, a cache refresher) belongs to that request's
  trace for a minute after it ended; from then on each of its spans starts a trace of its own, sampled like any other.

Your own spans:

```js
import { withSpan, startSpan } from "@genclass/node";

const total = await withSpan("price-cart", async (span) => {
  span.setAttrs({ fn: "priceCart" });
  return priceCart(cart);
}, { op: "function" });

const span = startSpan("publish", { op: "queue", attrs: { "msg.system": "sqs" } });
// ...
span.end();
```

`withSpan` gives back what your function returns. For a plain promise that is a promise that settles the same way; a query
that runs only when it is awaited, or a promise with methods of its own, comes back as the same object and is never
started by the SDK (the span of a query you never await is not sent).

A span's attributes are kept only under these names: `method`, `route`, `status`, `host`, `db`, `db.op`, `db.query`,
`db.name`, `rows`, `msg.system`, `msg.dest`, `rpc.system`, `rpc.method`, `error`, `bytes`, `cache`, `fn`, `retry`,
`cold`.

### Databases

```js
import pg from "pg";
import { instrumentDb } from "@genclass/node";

const pool = instrumentDb(new pg.Pool(), { system: "postgresql" });
```

`instrumentDb(client, { system })` wraps the `query` and `execute` functions of the object you pass (pg, mysql2 and
anything of that shape; callbacks, promises and query emitters all work). Each call is a span with the statement
without its literals: `SELECT * FROM users WHERE id = $1 AND email = 'a@b.c'` is sent as
`SELECT * FROM users WHERE id = ? AND email = ?`. Bound values are never read.

## Logs

```js
import { logger } from "@genclass/node";

logger.info("order placed", { orderId: 123, plan: "pro" });
```

`debug`, `info`, `warn` and `error`, each with the active trace and span ids. A line is cut to 1000 characters;
`attrs` keeps at most 16 short values (strings of at most 200 characters, numbers, booleans). With
`captureConsole: true`, `console.warn` and `console.error` lines are sent too: the original console method runs
first, objects are sent as a short tag such as `[Object]` (their contents are not read), and `close()` puts the
originals back.

## Metrics

```js
import { metrics } from "@genclass/node";

metrics.count("orders.created", 1, { tags: { plan: "pro" } });
metrics.gauge("queue.depth", 42);
metrics.distribution("checkout.ms", 182, { unit: "millisecond" });
```

Counters with the same name, unit and tags are summed until the next send. A gauge sends its last value. Every
distribution value is sent. Names use letters, digits and `_ . : / -`; at most 8 tags.

## Scheduled jobs

```js
import { withMonitor, checkIn } from "@genclass/node";

await withMonitor("nightly-export", () => exportAll(), {
  schedule: { type: "crontab", value: "0 3 * * *" },
  maxRuntimeMin: 30,
  timezone: "Europe/Paris",
});

// or by hand
const id = checkIn("nightly-export", "in_progress");
checkIn("nightly-export", "ok", { id, ms: 5230 });
```

`withMonitor` reports `in_progress`, then `ok` or `error` with the duration, returns what the job returns and rethrows
what it throws. The schedule creates or changes the job's monitor, so a missed run can be noticed. A short script's
check-ins are sent before it ends.

## Release health

Each inbound request counts as a session of the current `release`: `errored` when its status is 500 or more or an
error was captured in its context, `ok` otherwise. Counts are summed per send. A crash sends one `crashed` session.

## Checks

Four measured checks report things worth a look that raise no exception. Each is a warning-level error record whose
fingerprint starts with `check`. A message says what was measured; it does not say there is a bug.

| check | what is measured | reported when | at most |
|---|---|---|---|
| `EventLoopBlocked` | the event loop's delay (`perf_hooks.monitorEventLoopDelay`, 20 ms resolution; the delay is the longest gap between its timer's runs less those 20 ms), read every second | a delay of 200 ms or more; the route is the request whose code the SDK last saw run in that second, else `(none)` | once a minute per route |
| `DuplicateRequest` | inbound POST, PUT, PATCH and DELETE requests: method, path, `content-length` and the client's address (compared in memory, never sent) | a second identical request arrives while the first is in flight and within 2 s, and neither has an `Idempotency-Key` header: the server's side of a double submit | once a minute per route |
| `RequestStalled` | inbound requests in flight | no response headers 30 s after it arrived (a stream or server-sent events that sent their headers does not count) | once per request |
| `HeapGrowing` | V8's heap in use, read every 10 s | the lowest reading of each 5-minute window rises by 10% or more, six windows in a row (30 minutes) | once an hour |

Switch them off or change a threshold:

```js
init({
  checks: {
    EventLoopBlocked: { thresholdMs: 500 },
    DuplicateRequest: { windowMs: 1000 },
    RequestStalled: { afterMs: 120_000 }, // long polling endpoints
    HeapGrowing: false,
  },
});
```

## What is sent, and what is never sent

Each request is a JSON body in `genclass-ingest/1` (gzipped when over 1 KiB, at most 1 MiB of UTF-8 before gzip, so
within the collector's limits), posted to `<endpoint>/v1/ingest` with the key in the `authorization` header. At most one request is in flight. The collector cuts every record down again
before it stores anything.

The requests are made with `node:http` or `node:https` (by the endpoint's protocol, each loaded at its first
request), not with `fetch`, so the SDK's sends do not load undici into a process that does not use `fetch` itself
(only the worker thread of a report sent as the process ends, or of one kept on disk, uses `fetch`; see Crashes).
They go through an agent of the SDK's own for that protocol, with the settings of Node's global agent: connections
are kept alive, an idle one is closed after 5 s and never keeps the process running, and `NODE_USE_ENV_PROXY` applies
as it does to the global agent. Your app's own pool is not used, so the SDK's connection never counts against the
`maxSockets` or `maxTotalSockets` you set, and TLS settings you gave your own agent (`rejectUnauthorized: false`, a
CA) never apply to the SDK's requests. One exception: if your app replaced `http.globalAgent` or `https.globalAgent`
with an agent of another kind (a proxy agent), the SDK uses it, with all its settings, TLS included. undici's
`setGlobalDispatcher` does not apply to the SDK's requests. Each request has a 5 s time limit that covers the answer
too, and a redirect is not followed. A server that answers before it has read the whole body ends the request at
once.

Sent: errors (type, message, frames, level, route, trace ids), spans (ids, name, kind, duration, status and the
attributes listed under Tracing), log lines and their attributes, metrics, check-ins, session counts, and the
service, release and environment names.

Never sent: request or response bodies, headers, cookies, the query strings of requests, the addresses of your
app's clients, a user's identity, database values, local variables, source lines, environment variables. A client
span's `host` is the host your app called, which can be an IP address. Text your app wrote (an error's message, a
log line, a span's name) is sent as written, cut to its limit, so it carries whatever the app put in it, a URL with
its query string included; the collector then removes addresses, query strings, secret-named
settings, signed tokens, e-mail addresses and home directory names from it on a best effort. No pattern finds
everything, so do not put secrets in error messages or logs.

When the collector answers 429 or 503 the SDK waits for its `retry-after`; a request is retried at most once; after
3 failures in a row it stops sending and keeping records for a minute, twice as long after each try that fails
again, up to 15 minutes. Records past the limits
of a request (20 errors, 500 spans, 500 log lines, 500 metric points, 20 check-ins) wait for the next one; past
what the SDK holds between sends (100 errors, 2000 spans, 2000 lines, 2000 metric series, 100 check-ins) they are
dropped.

## Already using OpenTelemetry?

An app that already exports OTLP over HTTP can send it to GenClass with no SDK. Set two environment variables:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=https://genclass.dev/api/v1/otlp
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20gc_your_project_key"
```

The exporter adds `/v1/traces`, `/v1/logs` and `/v1/metrics` to that address. Traces, logs and metrics are read as
JSON or protobuf and are cut down like every other record.

## Already using Sentry?

Point your Sentry SDK's DSN at GenClass, with your project key in place of Sentry's:

```js
Sentry.init({ dsn: "https://gc_your_project_key@genclass.dev/1" });
```

Errors, transactions and spans, sessions, check-ins, logs and metrics from the envelope are read the same way.

## License

Apache-2.0
