# OpenTelemetry into GenClass

`e2e.mjs` runs an app on the published OpenTelemetry Node SDK (`@opentelemetry/sdk-node` 0.302.0 and
`@opentelemetry/api` 1.10.0, pinned in this folder's own lockfile, so the repository's lockfile never carries them).
The app sets up `NodeSDK` with no options and is configured only through the standard variables
(`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_HEADERS` with
`authorization=Bearer <project key>`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`). It exports over OTLP/HTTP,
once in protobuf and once in JSON, each into its own local collector (`telemetry-worker/scripts/local-collector.mjs`,
the worker's own code on `node:sqlite`). Nothing leaves the machine. Exits 1 when a kind is missing.

```bash
cd bench/otel && npm install && cd ../..
node bench/otel/e2e.mjs
```

What each collector kept (2026-12-05, Node 22.23.4, macOS arm64):

| kept by the collector | OTLP http/protobuf | OTLP http/json |
|---|---|---|
| issues | RangeError: order total out of range (1 event, from the span's `exception` event) | the same |
| traces | `GET /api/orders/:id` (server, http, 2 spans); `POST /api/checkout` (server, http, 1 span, failed) | the same |
| server timings | `api GET /api/orders/:id`, `api POST /api/checkout` | the same |
| database statement | `SELECT * FROM orders WHERE id = ?` (the app sent `id = 42`; the value is in no stored span) | the same |
| logs | info: order shipped | the same |
| metrics | `orders.shipped` with its tag `region`; the histogram `checkout.duration` as `.count`, `.sum`, `.min`, `.max`; all gauges (cumulative temporality, below) | the same |
| releases | `api@1.4.2` (from `service.version`) | the same |

How OTLP maps to GenClass's records is in `docs/platform/PROTOCOL.md` section 6 and the header of
`telemetry-worker/src/platform/otlp.ts`. The SDK's default metric temporality is cumulative, so its counter is kept
as a gauge of the running total, not added up again; an exporter set to delta temporality gives counters.

`OTEL_NODE_RESOURCE_DETECTORS=env` keeps the run to the variables above; `none` would also turn off the detector that
reads `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES`.
