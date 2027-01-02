# Changelog

## 0.1.0 (unreleased)

The first version of `@genclass/node`, GenClass for Node.js servers. No dependencies; Node 20 or later; ES module and
CommonJS builds.

- **`init(options)`** with environment fallbacks (`GENCLASS_KEY`, `GENCLASS_ENDPOINT`, `GENCLASS_SERVICE`,
  `GENCLASS_RELEASE`, `GENCLASS_ENVIRONMENT` or `NODE_ENV`). Without a key it does nothing. A second `init` replaces
  the first. It returns `flush(timeoutMs)` and `close(timeoutMs)`. The endpoint defaults to `https://genclass.dev/api`,
  so records go to `https://genclass.dev/api/v1/ingest`: genclass.dev sends only `/api/*` to the collector, and the
  earlier default, `https://genclass.dev`, posted to a path that never reached it. An endpoint the app sets gets
  `/v1/ingest` after it, as before, unless it already ends in `/v1/ingest`: then it is used as it is, as the Python
  package does, instead of getting the route a second time.
- **Errors**: `captureException` with type, message (300 characters, with the `cause` chain's types), up to 50 frames
  from V8's stack (the app's own files marked, paths relative to the working directory), route and trace. Crashes
  through `uncaughtExceptionMonitor`: the report is sent by a worker thread while the main thread waits for at most
  `crashFlushMs` (1500 ms), else written to a spool file under `os.tmpdir()` that the next start sends. The process
  ends with the same exit code and stderr as without the SDK.
- **Errors the app's own handler takes** (`process.on("uncaughtException")`, `process.on("unhandledRejection")`) are
  reported with `handled: false` and sent on the event loop's next turn, not in the same emit. A handler that calls
  `process.exit()` at once, as Node's documentation suggests, now finds the error still held, and it is sent the way a
  crash report is. Before, its send started at once and took it out of the queue, the exit cut that send off, and the
  report was neither sent nor written to the spool. While the app has its own `unhandledRejection` listener (Node
  then tells `uncaughtExceptionMonitor` nothing), the SDK listens there too, ahead of it; it never listens there alone,
  so whether a rejection ends the process stays Node's decision. A rejection that listener throws again is a crash,
  reported once at level `fatal`.
- **Tracing** from Node's diagnostics channels, with no module patched: server spans for inbound requests (Express
  route templates, `setRoute` for anything else, an incoming `traceparent` continued), client spans for `fetch` and
  `http.request` with a `traceparent` header for hosts `propagateTo` allows (private names by default),
  `Server-Timing: traceparent;desc="..."` on responses (added as the headers are written, to whatever form the app
  gives `writeHead`; every other header arrives unchanged, each `Set-Cookie` included), `withSpan`, `startSpan`, and `instrumentDb` for pg, mysql2
  and clients of that shape (statements sent without their literals). `tracesSampleRate` 0.2; a trace with an error
  or a server span of 1 s or more is always sent.
- **Logs** (`logger.debug/info/warn/error` with trace ids; `captureConsole` for `console.warn` and `console.error`),
  **metrics** (`metrics.count`, `gauge`, `distribution`; counters summed per send), **check-ins** (`checkIn`,
  `withMonitor`) and **release health** (a session per inbound request, `ok` or `errored`; one `crashed` per crash).
- **Measured checks**: `EventLoopBlocked` (200 ms), `DuplicateRequest` (an identical POST, PUT, PATCH or DELETE
  within 2 s while the first is in flight, without an `Idempotency-Key`), `RequestStalled` (no response after 30 s),
  `HeapGrowing` (the heap's low point up 10% or more in each of 6 consecutive 5-minute windows). Each can be turned
  off or given another threshold.
- **Transport**: `genclass-ingest/1` to `<endpoint>/v1/ingest`, the protocol's per-request limits (a body at most
  1 MiB of UTF-8 before gzip), gzip over 1 KiB,
  one request in flight, `retry-after` honoured on 429 and 503, at most one retry, and a pause after 3 failures in a
  row.
- **Requests with `node:http` and `node:https`**, not `fetch`, each module loaded at the first request, through an
  agent of the SDK's own per protocol with the settings of Node's global agent (keep-alive, an idle socket closed
  after 5 s, `NODE_USE_ENV_PROXY` honoured): never the app's pool, so the SDK's socket never counts against the app's
  `maxSockets` or `maxTotalSockets`, and TLS settings the app gave its own agent (`rejectUnauthorized: false`) never
  apply to the SDK's key and records. An agent of another kind the app put on `http.globalAgent` or
  `https.globalAgent` (a proxy agent) is used, with its settings; undici's `setGlobalDispatcher` is not. A 5 s time
  limit covers the whole request, its answer included, and cuts the connection, a connect still under way too, until
  the request has let go of its socket; a server that answers before reading the whole body ends the request at once,
  and a write that fails after it never reaches the app as an unhandled `error`. Redirects are not followed (the
  collector never sends one); the worker's `fetch` below still follows them. Measured on one Mac (Node 22.23.4,
  `--expose-gc`, a GC before each reading, medians of 5 runs each, alternating), resident memory after `init` and 26
  sends of a 20 KB gzipped body to a local sink: in a process with no server, checks off and `tracesSampleRate: 0`,
  56.1 MB with `node:http` and 91.9 MB with `fetch` (39.3 to 39.7 MB before the SDK was imported); in a process that
  already ran a `node:http` server, with the SDK's defaults, 68.4 MB and 88.1 MB (58.4 to 59.1 MB before); in such a
  process that had also made 26 `fetch` calls of its own, 86.5 MB and 89.3 MB (82.3 to 82.5 MB before). Only the
  worker thread of a report sent as the process ends, or of one kept on disk, still uses `fetch`.
- **Ending**: a process that ends by itself sends what is held once, at `exit`, from a worker thread, waiting at most
  `crashFlushMs`, else it goes to the spool. Nothing is started at `beforeExit`, so an app that logs in its own
  `beforeExit` listener ends as it does without the SDK. The worker does not run a preload named in `NODE_OPTIONS`;
  reports kept from an earlier start are sent from a worker that does not hold a short
  script. The spool directory is used only when it is the user's own and writable by no one else; links in it are
  never read.
