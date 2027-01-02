#!/usr/bin/env node
// What the examples (this one and sdks/android/harbor) talk to, all on this Mac: the clinic's own server, which fails to
// confirm a booking, and this checkout's collector. Prints the address of its dashboard and the secret key
// `genclass symbols` takes here.
//
//   [PORT=8798] node sdks/apple/Example/serve.mjs [minutes]

import { createServer, request } from "node:http";
import { gunzipSync } from "node:zlib";
import { startLocalCollector } from "../../../telemetry-worker/scripts/local-collector.mjs";

const PORT = Number(process.env.PORT ?? 8798);
/** The key in project.yml and in Harbor's AndroidManifest.xml: this collector lives in memory and takes no other. */
const KEY = "gc_HarborExampleKey000000";
const c = await startLocalCollector({ name: "Harbor" });
c.sql("UPDATE projects SET token = ? WHERE token = ?", KEY, c.key);
/** For the end-to-end checks: what the kits sent, as it came, and an answer to give instead of the collector's. */
let raw = [];
let refuse = 0;
createServer((req, res) => {
  if (req.url.startsWith("/harbor/refuse")) {
    refuse = Number(req.url.split("?")[1] ?? 0);
    res.writeHead(204).end();
    return;
  }
  if (req.url.startsWith("/harbor/raw")) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(raw));
    return;
  }
  if (req.url.startsWith("/harbor/forget")) {
    raw = [];
    for (const t of ["issues", "issue_events", "sourcemaps"]) if (t !== "sourcemaps" || req.url.endsWith("?names")) c.sql(`DELETE FROM ${t}`);
    res.writeHead(204).end();
    return;
  }
  if (req.url.startsWith("/harbor/state")) {
    const rows = { issues: c.sql("SELECT id, title, culprit, message, level, handled, status, events, sessions, platform, release FROM issues"), events: c.sql("SELECT data FROM issue_events").map((r) => JSON.parse(r.data)) };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rows, null, 1));
    return;
  }
  if (req.url.startsWith("/harbor/")) {
    res.writeHead(500, { "content-type": "application/json", "server-timing": `traceparent;desc="00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"` }).end('{"error":"no slot"}');
    return;
  }
  const ingest = req.url.endsWith("/v1/ingest");
  if (ingest) {
    const parts = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => {
      const all = Buffer.concat(parts);
      raw.push({ refused: refuse, body: String(req.headers["content-encoding"] === "gzip" ? gunzipSync(all) : all) });
    });
    if (refuse) {
      req.on("end", () => res.writeHead(refuse, { "retry-after": "5" }).end());
      return;
    }
  }
  const up = request({ host: "127.0.0.1", port: c.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on("error", () => res.writeHead(502).end());
  req.pipe(up);
}).listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`${JSON.stringify({ secret: c.secret, dashboard: c.dashboard.replace(`:${c.port}`, `:${PORT}`) })}\n`);
});
setTimeout(() => process.exit(0), Number(process.argv[2] ?? 60) * 60_000);
