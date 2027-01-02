#!/usr/bin/env node
// End to end with the published OpenTelemetry Node SDK (package.json's versions): an app that sets up NodeSDK the way
// OpenTelemetry documents, configured only through the standard OTEL_* variables, exports to a GenClass collector
// (telemetry-worker/scripts/local-collector.mjs: the worker's own code with node:sqlite and memory) over OTLP/HTTP,
// once in protobuf and once in JSON, each into its own collector. The app makes a server span with a database span
// inside, a failed server span that records an exception, a log line, a counter and a histogram. Then the script
// prints what each collector kept. Nothing leaves this machine.
//
//   cd bench/otel && npm install && cd ../.. && node bench/otel/e2e.mjs [--json]
//
// Exits 1 when a kind the app sent is missing from what a collector kept.

import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../..");
const { startLocalCollector } = await import(pathToFileURL(join(ROOT, "telemetry-worker/scripts/local-collector.mjs")).href);

const APP = `
import { NodeSDK } from "@opentelemetry/sdk-node";
import { trace, logs, metrics, SpanKind, SpanStatusCode, SeverityNumber } from "@opentelemetry/api";
const sdk = new NodeSDK();
sdk.start();
const tracer = trace.getTracer("shop");
await tracer.startActiveSpan("GET /api/orders/:id", { kind: SpanKind.SERVER, attributes: { "http.request.method": "GET", "http.route": "/api/orders/:id", "url.path": "/api/orders/42", "http.response.status_code": 200 } }, async (root) => {
  await tracer.startActiveSpan("SELECT shop.orders", { kind: SpanKind.CLIENT, attributes: { "db.system.name": "postgresql", "db.namespace": "shop", "db.query.text": "SELECT * FROM orders WHERE id = 42" } }, async (db) => {
    await new Promise((r) => setTimeout(r, 15));
    db.end();
  });
  root.end();
});
tracer.startActiveSpan("POST /api/checkout", { kind: SpanKind.SERVER, attributes: { "http.request.method": "POST", "http.route": "/api/checkout", "http.response.status_code": 500 } }, (span) => {
  try { throw new RangeError("order total out of range"); } catch (e) { span.recordException(e); span.setStatus({ code: SpanStatusCode.ERROR, message: e.message }); }
  span.end();
});
logs.getLogger("shop").emit({ severityNumber: SeverityNumber.INFO, severityText: "INFO", body: "order shipped", attributes: { order: 7 } });
const meter = metrics.getMeter("shop");
meter.createCounter("orders.shipped").add(1, { region: "ca" });
meter.createHistogram("checkout.duration", { unit: "ms" }).record(120);
await sdk.shutdown();
`;

function run(env) {
  return new Promise((ok, no) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", APP], { cwd: HERE, env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (c) => (c === 0 ? ok() : no(new Error(`exited with ${c}`))));
  });
}

/** What the collector kept for its one app. */
function kept(c) {
  const q = (sql) => c.sql(sql, c.key);
  return {
    issues: q("SELECT title, message, events FROM issues WHERE token = ? ORDER BY title").map((r) => `${r.title}: ${r.message} (${r.events}x)`),
    traces: q("SELECT name, op, kind, spans, errors FROM traces WHERE token = ? ORDER BY name").map((r) => `${r.name} (${r.kind}, ${r.op ?? "?"}, ${r.spans} spans${r.errors ? `, ${r.errors} failed` : ""})`),
    serverTimings: q("SELECT DISTINCT key FROM perf_hist WHERE token = ? AND scope = 'server' AND release = '' ORDER BY key").map((r) => r.key.replace(/\t/g, " ")),
    // every stored span's JSON, searched for the statement and for the value the app put in it (42)
    dbStatement: q("SELECT spans FROM trace_parts WHERE token = ?").flatMap((r) => (r.spans.match(/"SELECT [^"]*"/g) ?? []).map((s) => JSON.parse(s))),
    valueKept: q("SELECT spans FROM trace_parts WHERE token = ?").some((r) => /orders WHERE id = 42|\/api\/orders\/42/.test(r.spans)) ? "yes" : "no",
    logs: q("SELECT level, body FROM logs WHERE token = ?").map((r) => `${r.level}: ${r.body}`),
    metrics: q("SELECT DISTINCT name, tags, type FROM metric_points WHERE token = ? ORDER BY name").map((r) => `${r.name} ${r.tags} (${r.type})`),
    releases: q("SELECT release FROM releases WHERE token = ?").map((r) => r.release),
  };
}

const results = {};
for (const protocol of ["http/protobuf", "http/json"]) {
  const c = await startLocalCollector({ name: `OTLP ${protocol}` });
  try {
    await run({
      OTEL_EXPORTER_OTLP_ENDPOINT: c.origin,
      OTEL_EXPORTER_OTLP_PROTOCOL: protocol,
      OTEL_EXPORTER_OTLP_HEADERS: `authorization=Bearer ${c.key}`,
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_LOGS_EXPORTER: "otlp",
      OTEL_METRICS_EXPORTER: "otlp",
      OTEL_SERVICE_NAME: "api",
      OTEL_RESOURCE_ATTRIBUTES: "service.version=api@1.4.2,deployment.environment.name=production",
      OTEL_NODE_RESOURCE_DETECTORS: "env",
    });
    await c.settle();
    results[`OTLP ${protocol}`] = kept(c);
  } catch (e) {
    results[`OTLP ${protocol}`] = { error: String(e.message ?? e) };
  } finally {
    await c.close();
  }
}

if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 2));
else {
  const names = Object.keys(results);
  const rows = Object.keys(results[names[0]] ?? {});
  const cell = (v) => (Array.isArray(v) ? (v.length ? v.join("; ") : "none") : String(v));
  console.log(`| kept by the collector | ${names.join(" | ")} |`);
  console.log(`|---|${names.map(() => "---").join("|")}|`);
  for (const r of rows) console.log(`| ${r} | ${names.map((n) => cell(results[n][r])).join(" | ")} |`);
}

const missing = [];
for (const [n, r] of Object.entries(results)) {
  if (r.error) missing.push(`${n}: ${r.error}`);
  else for (const k of ["issues", "traces", "logs", "metrics", "releases"]) if (!r[k]?.length) missing.push(`${n}: ${k}`);
}
if (missing.length) {
  console.error(`\nmissing: ${missing.join(", ")}`);
  process.exit(1);
}
