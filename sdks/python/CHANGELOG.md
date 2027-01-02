# Changelog

## 0.1.0 (not released yet)

The first version.

- `genclass.init(...)` with the options `key`, `endpoint`, `service`, `release`, `environment`, `enabled`, `debug`,
  `flush_seconds`, `traces_sample_rate`, `propagate_to`, `server_timing` and `checks`. Five of them are read from an
  environment variable when not given: `key` (`GENCLASS_KEY`), `endpoint` (`GENCLASS_ENDPOINT`), `service`
  (`GENCLASS_SERVICE`), `release` (`GENCLASS_RELEASE`) and `environment` (`GENCLASS_ENVIRONMENT`); the others have no
  variable (`GENCLASS_ENABLED` or `GENCLASS_DEBUG`, for example, does nothing). Inert without a key. Returns the
  client (`flush`, `close`); flushes at exit, waiting 2 s at most. The endpoint defaults to
  `https://genclass.dev/api`, so records go to `https://genclass.dev/api/v1/ingest`: genclass.dev sends only `/api/*`
  to the collector, and the earlier default, `https://genclass.dev`, posted to a path that never reached it. An
  endpoint the app sets is used as before.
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
- The SDK's locks are re-entrant. A signal handler that logs (through `logging_handler` or `log`), counts, ends a span,
  flushes or closes no longer hangs when the signal lands while its own thread is inside the SDK. Before, the sender's
  queue lock and the tracer's were plain locks: a SIGTERM handler that logged a warning while the main thread was
  queuing a record waited for ever, and every later SIGTERM ran the same handler, so the process ignored SIGTERM until
  SIGKILL. A call made that way in the middle of a change is held and applied once, when the change ends (at most
  1,000 such calls are held at a time; more are dropped). A flush or close
  made that way cannot wait: flush returns False at once, and close stops the sender when the change ends without
  sending what is held.
- `instrument_dbapi`: the connection and cursor it returns have `__wrapped__`, the real object. A driver function
  written in C that checks the real type (sqlite3's `backup`, psycopg2's `register_type`, `register_uuid`,
  `register_default_json`, `quote_ident`, `as_string`) raises `TypeError` with the stand-in, and needs
  `conn.__wrapped__` (README "Database spans").
- WSGI: a server's file wrapper that is a function (uWSGI) is recognised too. The app gets a per-request stand-in that
  calls the server's function and remembers what it returned; when the app returns that object, the middleware
  returns it as it is, so uWSGI sends the file with sendfile again. Before, only a wrapper that is a class was
  recognised: uWSGI got the middleware's own iterable and read the file through it line by line.
- Database spans: a statement's values go before it is cut, also from a statement given as bytes, a text longer than
  what is read, a dollar-quoted text, and one with an apostrophe in a comment. Nothing is kept after a text whose end
  is not certain. A digit in a column's name stays (`col12`). A statement seen before is shaped once.
- `logging_handler`: an app with no logging of its own still gets its warnings on stderr, with or without a key.
- A process that forks without telling Python (uWSGI) no longer leaves a worker silent or waiting for ever, a child
  forked while another thread entered a span can enter spans, and a `multiprocessing` child sends what it recorded
  last.
- Middlewares: `start_response(..., exc_info=...)` by name; a second middleware on the same request adds nothing; an
  ASGI request's time ends with its response, so background tasks make no slow request and no false
  `DuplicateRequest`; response headers given as an iterator are never lost; a request its worker was stopped in
  (gunicorn's timeout) counts as errored.
- Traces: a request with 300 or more spans keeps its server span. Work that outlives its request sends at most 300
  more spans in that trace, and its errors get the request's route for 10 s only.
- `RequestStalled` is reported at most once a minute per method and route, so long polling does not fill the queue of
  errors. One exception object raised again by a later request is reported again.
- `instrument_dbapi` returns an async connection as it is.
