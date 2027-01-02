#!/usr/bin/env node
// End to end with real SDKs: the published @sentry/node (package.json's version) and this repository's @genclass/node
// each send to their own local collector (telemetry-worker/scripts/local-collector.mjs: the worker's own code with
// node:sqlite and memory), from their own process, doing the same things: two different errors, a span with a
// database span inside, a scheduled job's two check-ins, a log line, a counter, then a node:http server answering one
// request and failing another (each SDK traces and counts them as it does by default). Then the script
// reads what the collector kept and prints it side by side. Nothing leaves this machine.
//
//   npm run build -w @genclass/node && node bench/sentry/e2e.mjs [--json]
//
// Exits 1 when a kind an SDK sent is missing from what the collector kept, so it can run as a check. What Sentry's
// SDK sends at all depends on its own options (logs need `enableLogs`); the scenario sets what its documentation says
// each feature needs and nothing more.

import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../..");
const { startLocalCollector } = await import(pathToFileURL(join(ROOT, "telemetry-worker/scripts/local-collector.mjs")).href);

const SENTRY = `
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.DSN, release: "api@1.4.2", environment: "production", tracesSampleRate: 1, enableLogs: true });
try { JSON.parse("{"); } catch (e) { Sentry.captureException(e); }
Sentry.captureException(new TypeError("Cannot read properties of undefined (reading 'total')"));
await Sentry.startSpan({ name: "GET /api/orders/:id", op: "http.server" }, () =>
  Sentry.startSpan({ name: "SELECT * FROM orders WHERE id = ?", op: "db.query" }, () => new Promise((r) => setTimeout(r, 15))));
const id = Sentry.captureCheckIn({ monitorSlug: "nightly-report", status: "in_progress" }, { schedule: { type: "crontab", value: "0 3 * * *" }, checkinMargin: 5, maxRuntime: 30 });
Sentry.captureCheckIn({ checkInId: id, monitorSlug: "nightly-report", status: "ok" });
Sentry.logger.info("order shipped", { order: 7 });
Sentry.metrics.count("orders.shipped", 1);
const http = await import("node:http");
const srv = http.createServer((req, res) => {
  if (req.url === "/api/fail") {
    try { throw new RangeError("order total out of range"); } catch (e) { Sentry.captureException(e); }
    res.writeHead(500); res.end(); return;
  }
  res.writeHead(200, { "content-type": "application/json" }); res.end("{}");
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
for (const p of ["/api/orders/7", "/api/fail"]) await fetch("http://127.0.0.1:" + srv.address().port + p).then((r) => r.arrayBuffer());
await new Promise((r) => srv.close(r));
await Sentry.flush(5000);
await Sentry.close(5000);
`;

const GENCLASS = `
import * as G from ${JSON.stringify(pathToFileURL(join(ROOT, "packages/node/dist/index.js")).href)};
const c = G.init({ release: "api@1.4.2", environment: "production", tracesSampleRate: 1, flushMs: 500 });
try { JSON.parse("{"); } catch (e) { G.captureException(e); }
G.captureException(new TypeError("Cannot read properties of undefined (reading 'total')"));
await G.withSpan("GET /api/orders/:id", async () => {
  G.setRoute("/api/orders/:id");
  await G.withSpan("SELECT * FROM orders WHERE id = ?", () => new Promise((r) => setTimeout(r, 15)), { op: "db.query" });
}, { op: "http.server" });
const id = G.checkIn("nightly-report", "in_progress", { config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5, maxRuntimeMin: 30 } });
G.checkIn("nightly-report", "ok", { id });
G.logger.info("order shipped", { order: 7 });
G.metrics.count("orders.shipped", 1);
const http = await import("node:http");
const srv = http.createServer((req, res) => {
  if (req.url === "/api/fail") {
    try { throw new RangeError("order total out of range"); } catch (e) { G.captureException(e); }
    res.writeHead(500); res.end(); return;
  }
  res.writeHead(200, { "content-type": "application/json" }); res.end("{}");
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
for (const p of ["/api/orders/7", "/api/fail"]) await fetch("http://127.0.0.1:" + srv.address().port + p).then((r) => r.arrayBuffer());
await new Promise((r) => srv.close(r));
await c.close(5000);
`;

function run(code, env) {
  return new Promise((ok, no) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: HERE, env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (c) => (c === 0 ? ok() : no(new Error(`exited with ${c}`))));
  });
}

/** What the collector kept for its one app. */
function kept(c) {
  const q = (sql) => c.sql(sql, c.key);
  const one = (sql) => Object.values(q(sql)[0] ?? {})[0] ?? 0;
  return {
    issues: q("SELECT title, message, culprit, events FROM issues WHERE token = ? ORDER BY title").map((r) => `${r.title}: ${r.message} (${r.events}x${r.culprit ? `, ${r.culprit}` : ""})`),
    traces: one("SELECT COUNT(*) FROM traces WHERE token = ?"),
    traceNames: q("SELECT name, op, spans, services FROM traces WHERE token = ? ORDER BY name").map((r) => `${r.name} (${r.op ?? "?"}, ${r.spans} spans)`),
    spans: one("SELECT COALESCE(SUM(n), 0) FROM trace_parts WHERE token = ?"),
    serverTimings: q("SELECT DISTINCT key FROM perf_hist WHERE token = ? AND scope = 'server' AND release = '' ORDER BY key").map((r) => r.key),
    monitors: q("SELECT slug FROM monitors WHERE token = ?").map((r) => r.slug),
    monitorRuns: q("SELECT slug, status FROM monitor_runs WHERE token = ? ORDER BY slug").map((r) => `${r.slug}: ${r.status}`),
    logs: q("SELECT body FROM logs WHERE token = ?").map((r) => r.body),
    metrics: q("SELECT DISTINCT name FROM metric_series WHERE token = ?").map((r) => r.name),
    releases: q("SELECT release FROM releases WHERE token = ?").map((r) => r.release),
    sessions: q("SELECT status, SUM(count) AS n FROM release_sessions WHERE token = ? GROUP BY status").map((r) => `${r.status}: ${r.n}`),
  };
}

const results = {};
for (const [name, code, envOf] of [
  ["@sentry/node", SENTRY, (c) => ({ DSN: c.dsn })],
  ["@genclass/node", GENCLASS, (c) => ({ GENCLASS_KEY: c.key, GENCLASS_ENDPOINT: c.origin, GENCLASS_SERVICE: "api" })],
]) {
  const c = await startLocalCollector({ name });
  try {
    await run(code, envOf(c));
    await c.settle();
    results[name] = kept(c);
  } catch (e) {
    results[name] = { error: String(e.message ?? e) };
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

// a kind sent but not kept is a failure; a kind the SDK did not send is reported, not failed
const missing = [];
for (const [n, r] of Object.entries(results)) {
  if (r.error) missing.push(`${n}: ${r.error}`);
  else for (const k of ["issues", "traces", "monitorRuns", "releases"]) if (!r[k] || (Array.isArray(r[k]) && !r[k].length)) missing.push(`${n}: ${k}`);
}
if (missing.length) {
  console.error(`\nmissing: ${missing.join(", ")}`);
  process.exit(1);
}
