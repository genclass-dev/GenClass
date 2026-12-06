# GenClass next to Sentry

What the same apps report to each, and what each SDK costs, measured on one machine. Nothing here leaves the machine:
every SDK sends to a local collector (`telemetry-worker/scripts/local-collector.mjs`, the worker's own code on
`node:sqlite` with memory in place of R2) or to a local sink. The Sentry SDKs are the published packages at the
versions in `package.json` (11.23.0), installed in this folder only (`npm install` here), so the repository's lockfile
never carries them.

| script | what it measures |
|---|---|
| `e2e.mjs` | `@sentry/node` and `@genclass/node`, each in its own process, doing the same things (two errors, a span with a database span, a job's check-ins, a log line, a counter, a `node:http` server answering one request and failing another), each into its own collector; prints what each collector kept, side by side. Exits 1 when a kind is missing. |
| `e2e-browser.mjs` | the same shop page with `@sentry/browser` (`browserTracingIntegration`) and with the runtime's script-tag build (`monitor: { traces: 1 }`), in headless Chromium: a slow request, a request answered 500, a click, an uncaught `TypeError`, an unhandled rejection, then the browser leaves the page. Exits 1 when an issue or a trace is missing. |
| `browser-size.mjs` | what each browser SDK adds to an app's JavaScript: one esbuild run per setup (minified, ES modules, code splitting), gzipped at level 9. |
| `server-overhead.mjs` | the same `node:http` app with no SDK, with `@sentry/node` and with `@genclass/node`, under the same load: requests a second, latency, CPU per 1,000 requests, memory, start-up, and what each delivered. |

```bash
cd bench/sentry && npm install && cd ../..
npm run build -w @genclass/runtime && npm run build -w @genclass/node
node bench/sentry/e2e.mjs
node bench/sentry/e2e-browser.mjs          # CHROMIUM_PATH=<chromium> for a browser Playwright did not install
node bench/sentry/browser-size.mjs
node bench/sentry/server-overhead.mjs --repeats 3 && node bench/sentry/server-overhead.mjs --rate 1000 --repeats 3
```

## What each collector kept (2026-12-05, Node 22.23.4, Chromium 159 headless shell, macOS arm64)

Server, `e2e.mjs`:

| kept by the collector | @sentry/node 11.23.0 | @genclass/node |
|---|---|---|
| issues | RangeError, SyntaxError, TypeError, 1 event each | RangeError, SyntaxError, TypeError, 1 event each |
| traces | 1, holding all 6 spans (the two requests, sent from outside any span, joined one trace) | 3, of 2 spans each |
| spans | 6 | 6 |
| server timings | `GET /api/fail`, `GET /api/orders/:id` | `GET /api/fail`, `GET /api/orders/:id` (under the service `api`) |
| monitors, runs | `nightly-report`: ok | `nightly-report`: ok |
| logs, metrics | `order shipped`; `orders.shipped` | `order shipped`; `orders.shipped` |
| releases | `api@1.4.2` | `api@1.4.2` |
| sessions | errored 2, ok 1 (the process's session and one per request) | errored 1, ok 1 (one per request) |

Browser, `e2e-browser.mjs`:

| kept by the collector | @sentry/browser 11.23.0 | @genclass/runtime, monitor on |
|---|---|---|
| issues | RangeError, TypeError (unhandled) | RangeError, TypeError (unhandled); `RequestFailed: GET /api/fail answered 500` (handled) |
| traces | `/sentry.html` (pageload, about 1,235 ms) | `/genclass.html` (pageload, about 1,235 ms) |
| spans | 14 (navigation timing parts, paints, the two requests, the vitals) | 3 (the page load and its two requests) |
| page speed | LCP, CLS, FCP, TTFB; both requests | LCP, CLS, FCP, TTFB, memory; both requests; device |
| releases | `web@1.0.0` | `web@1.0.0` |
| sessions | errored 1 | crashed 1 |

Differences to know, all as measured above:

- The GenClass runtime reports a request answered 5xx as a handled `RequestFailed` issue; Sentry's browser SDK does
  not report it as an error. Its culprit is the message with its numbers evened out (`GET /api/fail answered 0`), as
  the dashboard's older errors list keys it.
- A page with an uncaught error: Sentry 11 sends the session as `unhandled` (counted as errored); the GenClass monitor
  counts it as crashed. Crash-free rates of the two differ for the same page.
- `@genclass/node` counts one session per request; `@sentry/node` also counts the process's own session.
- Repeated identical errors: Sentry's `Dedupe` integration sends one copy of an error that repeats back to back;
  `@genclass/node` sends each (at most 100 errors and 2,000 spans held per send, the rest dropped and counted).
- Before 2026-12-05 the collector dropped Sentry 11's LCP, CLS and INP (sent as spans of their own that name no page)
  and named its page loads "Pageload"; that was found with `e2e-browser.mjs` and fixed in `telemetry-worker`
  (`perf.ts` routeVitals, `sentry-items.ts`).

## Browser bundle size (2026-12-05, esbuild 0.27.7, gzip level 9)

`results/browser-size.json`:

| setup | first load | loaded later |
|---|---|---|
| `@sentry/browser`, errors | 31.5 KB | |
| `@sentry/browser`, tracing | 55.8 KB | |
| `@sentry/browser`, Session Replay | 76.0 KB | |
| `@sentry/browser`, tracing and Replay | 96.8 KB | |
| `@genclass/runtime/auto` (zero-code entry) | 109.6 KB | monitor 9.2 KB; other chunks a page loads with `import()` only when it uses them (the model's host, the visual checks...) 168.1 KB |
| `@genclass/runtime`, `init({ token, monitor: true })` | 101.4 KB | monitor 9.2 KB; other chunks, likewise, 145.1 KB |

GenClass's first load is larger: it is the whole runtime (observation of requests, sockets, timers, stores and user
actions, the situation engine and the policy gate), not error monitoring alone. The monitor itself adds 0.49 KB to
the first load (`docs/runtime/RESULTS.md` section 30) and 9.2 KB loaded after the page starts, only when the app
turns it on.

## Server overhead

Not measured yet on a quiet machine. `server-overhead.mjs` writes `results/server-overhead.json` (as fast as the
server answers) and `results/server-overhead-rate-<N>.json` (paced, the same work for every variant, so CPU per 1,000
requests compares the SDKs' own cost); numbers go here and in `docs/runtime/RESULTS.md` once they are.
