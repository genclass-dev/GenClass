# Changelog

## 0.1.0 (unreleased)

The first version of `@genclass/node`, GenClass for Node.js servers. No dependencies; Node 20 or later; ES module and
CommonJS builds.

- **`init(options)`** with environment fallbacks (`GENCLASS_KEY`, `GENCLASS_ENDPOINT`, `GENCLASS_SERVICE`,
  `GENCLASS_RELEASE`, `GENCLASS_ENVIRONMENT` or `NODE_ENV`). Without a key it does nothing. A second `init` replaces
  the first. It returns `flush(timeoutMs)` and `close(timeoutMs)`.
- **Errors**: `captureException` with type, message (300 characters, with the `cause` chain's types), up to 50 frames
  from V8's stack (the app's own files marked, paths relative to the working directory), route and trace. Crashes
  through `uncaughtExceptionMonitor`: the report is sent by a worker thread while the main thread waits for at most
  `crashFlushMs` (1500 ms), else written to a spool file under `os.tmpdir()` that the next start sends. The process
  ends with the same exit code and stderr as without the SDK.
- **Tracing** from Node's diagnostics channels, with no module patched: server spans for inbound requests (Express
  route templates, `setRoute` for anything else, an incoming `traceparent` continued), client spans for `fetch` and
  `http.request` with a `traceparent` header for hosts `propagateTo` allows (private names by default),
  `Server-Timing: traceparent;desc="..."` on responses, `withSpan`, `startSpan`, and `instrumentDb` for pg, mysql2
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
- **Ending**: a process that ends by itself sends what is held from a worker thread, waiting at most `crashFlushMs`,
  else it goes to the spool; reports kept from an earlier start are sent from a worker that does not hold a short
  script. The spool directory is used only when it is the user's own and writable by no one else; links in it are
  never read.
