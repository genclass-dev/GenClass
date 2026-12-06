# Changelog

## 0.1.0 (not released yet)

The first version.

- `genclass.init(...)` with the options `key`, `endpoint`, `service`, `release`, `environment`, `enabled`, `debug`,
  `flush_seconds`, `traces_sample_rate`, `propagate_to`, `server_timing` and `checks`, each read from its
  `GENCLASS_*` environment variable when not given. Inert without a key. Returns the client (`flush`, `close`); flushes
  at exit, waiting 2 s at most. The endpoint defaults to `https://genclass.dev/api`, so records go to
  `https://genclass.dev/api/v1/ingest`: genclass.dev sends only `/api/*` to the collector, and the earlier default,
  `https://genclass.dev`, posted to a path that never reached it. An endpoint the app sets is used as before.
- Sends `genclass-ingest/1` to `<endpoint>/v1/ingest` from one daemon thread: bounded queues, the protocol's
  per-request limits, gzip over 1 KiB, back-off on 429 and 503 with `Retry-After`, at most one retry, a stop after
  three failures in a row, no redirects.
- Errors: `capture_exception`, and uncaught exceptions through `sys.excepthook`, `threading.excepthook` and the asyncio
  loop's handler (`install_asyncio`), each chained to the hook that was in place. Frames as function, file and line,
  the caller first; never local variables or source lines. Causes named in the message. An exception that ends the
  process gets 2 s in all (hook and exit flush); the hook does not wait in the interactive interpreter or off the
  main thread. A view's exception that Flask (`got_request_exception`) or Django (`genclass.django.Middleware`)
  answers with a 500 itself is reported too. Fingerprint parts and routes are cut as the collector cuts them.
- Traces: `genclass.wsgi.Middleware` and `genclass.asgi.Middleware` (server spans, `traceparent` continued,
  `Server-Timing` added, sessions counted), route templates from Flask, Django (`genclass.django.Middleware`),
  FastAPI and Starlette, `set_route`, `genclass.span` (context manager and decorator, sync and async, one object
  usable by several threads or tasks at once), `instrument_http` (client spans and `traceparent` for allowed hosts,
  judged by the host the request is for, also through a proxy), `instrument_dbapi` (database spans). Span attributes
  are cut as the collector cuts them (route, host, method, statement).
- Logs: `logging_handler` and `log`. Metrics: `count`, `gauge`, `distribution`. Check-ins: `check_in` and the
  `monitor` decorator.
- Checks: `DuplicateRequest` and `RequestStalled`, measured, with an off switch. The duplicate check looks at 64
  same-key requests at most per arrival.
- Text the app wrote is scrubbed before it is queued, with the collector's own patterns.
