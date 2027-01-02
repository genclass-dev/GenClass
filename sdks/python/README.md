# genclass for Python

Reports a Python app's errors, traces, log lines, metrics and scheduled-job runs to GenClass. It speaks the
`genclass-ingest/1` protocol (`docs/platform/PROTOCOL.md` in the GenClass repository) and posts to
`<endpoint>/v1/ingest`.

- Python 3.9 or later. Standard library only: no dependencies.
- It never changes what the app does and never raises into it, with one exception you opt into: the connection
  `instrument_dbapi` returns is a stand-in that some driver functions refuse (see Database spans). Hooks are chained,
  never replaced. Sending happens in one daemon thread. A collector that is slow or down costs dropped records,
  nothing else.
- Without a project key it does nothing at all: no thread, no hook, no patch.

## Install

It is not on PyPI yet. The name `genclass` there belongs to an unrelated package, so `pip install genclass` installs
someone else's code. Until this package has a name of its own there, install it from a copy of this repository:

```
pip install ./sdks/python
```

## Start

Set `GENCLASS_KEY` to the app's project key (`gc_` and 22 letters or digits) in the environment, or pass `key=`.

Flask:

```python
import genclass, genclass.wsgi
genclass.init(service="shop")
app.wsgi_app = genclass.wsgi.Middleware(app.wsgi_app)
```

Django (`wsgi.py`; for ASGI use `genclass.asgi.Middleware(get_asgi_application())`):

```python
import genclass, genclass.wsgi
genclass.init(service="shop")
application = genclass.wsgi.Middleware(get_wsgi_application())
```

and add `"genclass.django.Middleware"` to `MIDDLEWARE` so spans are named by Django's route (`/orders/<int:pk>/`)
and a view's exception is reported: Django answers it with its 500 page itself, so it never reaches the WSGI or ASGI
middleware. Without it a span is named by its path, with `:id` for a part that names one thing, and a failing view
shows only as a 500.

FastAPI or Starlette:

```python
import genclass, genclass.asgi
genclass.init(service="api")
app.add_middleware(genclass.asgi.Middleware)
```

Any other WSGI or ASGI 3 app: wrap it the same way. A script or a worker needs only `genclass.init()`.

## Options

`genclass.init(...)` returns the client: `client.flush(timeout=2.0)` sends what is held and waits at most `timeout`
seconds (True when nothing is left and nothing was dropped); `client.close(timeout=2.0)` sends what is held and undoes
every hook and patch. At exit the SDK flushes, waiting 2 s at most.

| option | environment | default | what it does |
|---|---|---|---|
| `key` | `GENCLASS_KEY` | none | the project key; without a valid one the SDK is inert |
| `endpoint` | `GENCLASS_ENDPOINT` | `https://genclass.dev/api` | the collector; records go to `<endpoint>/v1/ingest` |
| `service` | `GENCLASS_SERVICE` | none | the service's name (`api`, `worker`) |
| `release` | `GENCLASS_RELEASE` | none | the release (`shop@1.4.2`, a commit), for release health |
| `environment` | `GENCLASS_ENVIRONMENT` | none | `production`, `staging`... |
| `enabled` | | `True` | `False` makes the SDK inert |
| `debug` | | `False` | lines on stderr about sending, failures and records left out |
| `flush_seconds` | | `5` | how long records wait to be sent in a batch; errors and check-ins go within 1 s |
| `traces_sample_rate` | | `0.2` | the share of traces sent (see Traces) |
| `propagate_to` | | private hosts | hosts that get a `traceparent` header on outgoing requests (see Traces) |
| `server_timing` | | `True` | adds `Server-Timing: traceparent;desc="..."` to responses |
| `checks` | | `True` | the measured checks (see Checks) |

## What it reports

Without any call:

- Uncaught exceptions: `sys.excepthook`, `threading.excepthook`, and the running asyncio loop's exception handler when
  `init` is called inside one (`genclass.install_asyncio(loop=None)` for a loop started later). The hook that was in
  place still runs: the traceback prints and the exit code is the same as without GenClass. An exception that ends the
  process is sent before it ends: the hook and the exit flush that follows it wait 2 s at most in all. The hook does
  not wait in the interactive interpreter or when it is called from another thread, since the process goes on.
- With a middleware: a server span per request (method, route, status), an incoming `traceparent` continued, the
  errors the app raises (raised again unchanged), and one session per request: `errored` for an exception or a status
  of 500 or more, else `ok`. Flask and Django catch a view's exception and answer 500 themselves; GenClass gets it
  from Flask's `got_request_exception` signal (when the app has imported Flask) and from `genclass.django.Middleware`,
  and reports it when the request ends with 500 or more (an `Http404` answered with a 404 is not reported).

What the app calls:

```python
genclass.capture_exception(exc=None, handled=True, level="error", route=None, fingerprint=None)
genclass.log("warning", "queue is long", depth=812)            # one log line, up to 16 attributes
logging.getLogger().addHandler(genclass.logging_handler())     # WARNING and above; exc_info also makes an error.
                                                               # After the app's own logging setup (see Log lines)

with genclass.span("charge card", op="payment", cache="miss"):  # also `async with`, and @genclass.span("...")
    ...
genclass.set_route("/orders/{id}")                              # names the current request's route

genclass.instrument_http()                     # client spans for http.client, urllib, urllib3 and requests
conn = genclass.instrument_dbapi(psycopg2.connect(...), "postgresql")   # database spans (see Database spans)

genclass.count("orders.placed", tags={"plan": "pro"})   # summed per name, unit and tags until the next send
genclass.gauge("queue.depth", 12)                        # the last value is sent
genclass.distribution("checkout.ms", 182.5, unit="millisecond")

@genclass.monitor("nightly-export", schedule="0 3 * * *", margin_min=5, max_runtime_min=30)
def export(): ...                                        # in_progress, then ok or error with the duration
run = genclass.check_in("sync", "in_progress"); genclass.check_in("sync", "ok", id=run, ms=1520)

genclass.traceparent()   # the current span as a traceparent value, for a request the app sends itself
```

Span attributes that are kept: `method`, `route`, `status`, `host`, `db`, `db.op`, `db.query`, `db.name`, `rows`,
`msg.system`, `msg.dest`, `rpc.system`, `rpc.method`, `error`, `bytes`, `cache`, `fn`, `retry`, `cold`. Others are
dropped, and these are cut as the collector cuts them: a route keeps its template parts, loses its query and gets
`:id` for a part that names one thing; a host keeps only its name (no address, credentials or port); a method is
letters only. A `schedule` is a crontab text or a pair such as `(15, "minute")`.

### Log lines

Add `logging_handler()` after the app has set its own logging up (`logging.basicConfig`, `dictConfig`, Django's
`LOGGING`): `basicConfig` does nothing once the root logger has a handler, and a `dictConfig` that sets the root
logger up takes off the ones it finds. In an app that sets nothing up, Python prints records at WARNING and above on
stderr only while there is no handler at all; ours hands them on, so they are still printed, with or without a project
key.

### Database spans

A span carries the statement without its values: quoted text, dollar-quoted text, numbers and comments go before
anything is cut. Nothing is kept after a text whose end is not certain (a backslash before a quote ends it in some
databases and not in others), and a statement that is not text or bytes (`psycopg.sql.Composed`) is named `query`.
With `"mysql"` or `"mariadb"` as the system, text in double quotes goes too. A connection whose methods are async is
returned as it is and makes no spans.

`instrument_dbapi(conn, system)` returns a stand-in for the connection: every call goes to the real connection, its
cursors make a span for each `execute`, and `isinstance` sees the real class. A driver function written in C that
checks the real type of the connection or cursor it is given still sees the stand-in and raises `TypeError`. Give
those functions `conn.__wrapped__`, the real connection (a cursor has `__wrapped__` too). Calls made on it directly
make no span. Known cases:

- sqlite3: `Connection.backup(target)` when the target is the stand-in (backing up from it works).
- psycopg2: `extensions.register_type(oid, conn)`, `extras.register_uuid(conn_or_curs=conn)`,
  `extras.register_default_json(conn)`, `extensions.quote_ident(s, conn)`, `sql.Identifier(...).as_string(conn)`.
  SQLAlchemy's psycopg2 dialect calls `register_uuid` on every new connection, so an engine whose `creator` returns
  the stand-in fails to connect: do not hand the stand-in to SQLAlchemy.

```python
conn = genclass.instrument_dbapi(psycopg2.connect(...), "postgresql")
psycopg2.extras.register_uuid(conn_or_curs=conn.__wrapped__)
```

## What is sent, and what is never sent

Sent: an exception's type, its message (300 characters, with the types of its causes), and for each frame the
function, the file and the line. A file is relative to the working directory, to site-packages or to the standard
library; `app` marks the app's own files. Spans: names, timings, status and the attributes above. Log lines: level,
message (1,000 characters), the logger's name and the attributes given. Metrics, check-ins and session counts as
given. The service, release and environment names.

Before anything is queued, text the app wrote (messages, log lines and their attributes, metric tags, span names) has
addresses, query strings, what a secret-named setting is set to, signed tokens, e-mail addresses and the user's name
in a home directory's path taken out. A database statement loses its literals. This is a best effort: no pattern
finds everything. The collector applies the same rules again.

Never read: local variables, source lines, request or response bodies, a log record's `extra` fields, a database
statement's parameters. Never sent: request headers, cookies, query strings, the client's address and a user's
identity. Of a request's headers the SDK reads `traceparent`, and the duplicate-request check compares the content
length, `Idempotency-Key`, `X-Forwarded-For`, `Cookie` and `Authorization` in memory (the last two as a hash).

## Traces

- A trace is sent whole or not at all. It is sent when the caller's `traceparent` says sampled, or when the trace id
  falls under `traces_sample_rate` (the same id gives the same answer in every service with the same rate). It is also
  sent when one of its spans failed, when an error was captured in it, or when its server span took 1 s or more.
- A request's time ends when its response has been sent; what Starlette's `BackgroundTasks` do after that is not part
  of it. At most 300 spans of a trace wait for its root, and work that goes on after the root ended (a task the
  request started) adds at most 300 more. A second middleware on the same request, in a mounted app, adds nothing.
- Spans for outgoing requests and database calls are made only inside a trace: inside a request, or inside
  `genclass.span`.
- `instrument_http()` adds `traceparent` only for the hosts `propagate_to` allows, and never when the app set one
  itself. The host is the one the request is for: through a proxy, the host behind it, never the proxy's own name.
  By default those are private names: `localhost`, loopback and private IP ranges, single-label names
  (`redis`, `orders-api`), and names under `.localhost`, `.internal`, `.local` and `.svc`. A list replaces the
  default: an exact name, `*.example.com` for its subdomains, `"private"` for the default set, or a compiled pattern.
  An empty list sends it nowhere.
- Server-Timing: the response says which server span answered it, so GenClass in the browser can link its own span of
  that request to the server's trace without adding a header to the request. For a page on another origin than the
  API, the API must also send `Timing-Allow-Origin: <page origin>` for the browser to read it.
- Spans follow `contextvars`: asyncio tasks inherit the span that was open when they were made. A new thread does
  not; run its work in `contextvars.copy_context().run(...)` to keep the parent. One `genclass.span(...)` object may
  be entered by several threads or tasks at once; each closes its own span.

## Checks

Measurements, with fixed thresholds, reported as warnings with a fixed fingerprint. They say what was measured, never
what it means. `checks=False` turns them off.

- `DuplicateRequest`: two POST, PUT, PATCH or DELETE requests with the same method, path and query, body length and
  client, the second arriving while the first is still in flight and at most 2 s after it, neither carrying an
  `Idempotency-Key` header. The client is the address (the first `X-Forwarded-For` hop when there is one) and the same
  `Cookie` and `Authorization` headers, compared in memory and never sent. A request with a streamed body, or with a
  `Content-Length` that is not a number, is not compared. Reported when the second request finishes, at most once a
  minute per method and route, with fingerprint `["check", "duplicate-request", "<method> <route>"]`.
- `RequestStalled`: a request that has not started its response 30 s after it arrived. Reported at most once a minute
  per method and route (long polling waits on purpose), with fingerprint `["check", "request-stalled", "<method> <route>"]`. A watchdog in the sender thread looks every
  second while requests are in flight.

## Sending

- Records wait in bounded queues (100 errors and check-ins, 2,000 spans, log lines and metric points) and are sent in
  batches by one daemon thread. What does not fit is dropped and counted.
- A request carries at most 20 errors, 500 spans, 500 log lines, 500 metric points, 20 check-ins and 50 session
  records, and at most 1 MiB (4 MiB before compression). Bodies over 1 KiB are gzip-compressed. A larger batch is
  split; a single record over the limit is dropped.
- 429: what is held is dropped and nothing is sent for `Retry-After` seconds (60 s without one, 300 s at most).
  408, 500, 502, 503, 504 or a network error: the batch is sent once more after `Retry-After` (1 s without one, 60 s
  for a 503), then dropped. Another 4xx: the batch is dropped. Three failures in a row stop the sender for 5 minutes
  (doubling up to an hour); records are dropped meanwhile. Redirects are not followed, so the key goes only to the
  configured endpoint.
- After a fork the child starts with an empty queue and its own sender thread. A `multiprocessing` child sends what it
  holds as it ends, waiting 1 s at most; a child that ends itself with `os._exit` must call `genclass.flush()` first.
- uWSGI runs threads the app starts, and so the sender, only with `enable-threads = true` (or `threads`).
- A signal handler may log (also through `logging_handler`), count, end a span, flush or close. The SDK's locks are
  re-entrant, so the handler never waits on its own thread. When the signal lands while that thread is in the middle
  of a change inside the SDK, the handler's call is held and applied as soon as the change ends. Neither `flush` nor
  `close` can wait there: a `flush` made then returns False at once, and a `close` made then stops the sender when the
  change ends without sending what is held.

## Without this SDK

GenClass also takes what other tools send, with no GenClass package in the app:

- OpenTelemetry: set `OTEL_EXPORTER_OTLP_ENDPOINT=https://genclass.dev/api/v1/otlp` and
  `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20gc_...`; an OTLP/HTTP exporter adds `/v1/traces`, `/v1/logs`
  and `/v1/metrics` to that address.
- Sentry: set the Sentry SDK's DSN to `https://gc_...@genclass.dev/1`. Errors, transactions and spans, sessions,
  check-ins, logs and metrics are read.

Both go through the same cuts as above on the collector. This SDK adds what they do not: the checks, the
Server-Timing link to the browser, and the cuts made before anything leaves the app.

## Development

```
cd sdks/python
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

The tests use only the standard library and a stand-in collector on 127.0.0.1.
