#!/usr/bin/env node
// End to end in a real browser: one small shop page with the published @sentry/browser (package.json's version, with
// browserTracingIntegration) and the same page with this repository's script-tag build of @genclass/runtime (the
// monitor on), each sending to its own local collector (telemetry-worker/scripts/local-collector.mjs). Headless
// Chromium (Playwright) loads each page; the page makes a slow request (1.2 s), a request answered 500, a click, an
// uncaught TypeError and an unhandled rejection, then the browser leaves the page. Then the script reads what each
// collector kept. Nothing leaves this machine.
//
//   npm run build -w @genclass/runtime && node bench/sentry/e2e-browser.mjs [--json]
//   (CHROMIUM_PATH=<a chrome-headless-shell or Chromium> to use a browser Playwright did not install)
//
// Exits 1 when either collector kept no issue or no trace.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../..");
const DIST = join(ROOT, "packages/runtime/dist");
const { startLocalCollector } = await import(pathToFileURL(join(ROOT, "telemetry-worker/scripts/local-collector.mjs")).href);
const { build } = createRequire(join(ROOT, "packages/runtime/package.json"))("esbuild");
const { chromium } = createRequire(join(ROOT, "package.json"))("playwright");

// @sentry/browser as one script, the way an app's bundler would ship it
const sentryJs = (
  await build({
    stdin: {
      contents: `import * as Sentry from "@sentry/browser";
Sentry.init({ dsn: window.DSN, release: "web@1.0.0", environment: "production", integrations: [Sentry.browserTracingIntegration()], tracesSampleRate: 1 });`,
      resolveDir: HERE,
      loader: "js",
    },
    bundle: true,
    format: "iife",
    minify: true,
    write: false,
    platform: "browser",
    logLevel: "silent",
  })
).outputFiles[0].text;

// the app: the same for both pages
const APP = `
document.querySelector("#buy").addEventListener("click", () => { document.querySelector("#out").textContent = "clicked"; });
addEventListener("load", async () => {
  await fetch("/api/orders?id=7").then((r) => r.json());
  await fetch("/api/fail").catch(() => null);
  document.querySelector("#buy").click();
  setTimeout(() => { const order = undefined; order.total; }, 50);
  setTimeout(() => { Promise.reject(new RangeError("order total out of range")); }, 100);
});`;

const page = (head) => `<!doctype html><html><head><meta charset="utf-8"><title>Shop</title>${head}</head>
<body><h1>Orders</h1><p>Your order is on its way.</p><button id="buy">Buy again</button><p id="out"></p>
<script>${APP}</script></body></html>`;

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".map": "application/json" };

async function main() {
  const sentryC = await startLocalCollector({ name: "Sentry page" });
  const genclassC = await startLocalCollector({ name: "GenClass page" });
  const site = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/sentry.html") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(page(`<script>window.DSN = ${JSON.stringify(sentryC.dsn)};</script><script>${sentryJs}</script>`));
    }
    if (url.pathname === "/genclass.html") {
      const config = { token: genclassC.key, telemetry: { endpoint: `${genclassC.origin}/api/v1/events` }, monitor: { traces: 1 }, release: "web@1.0.0" };
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(page(`<script>window.GENCLASS_CONFIG = ${JSON.stringify(config)};</script><script src="/gc/genclass.global.min.js" data-base="/gc/"></script>`));
    }
    if (url.pathname.startsWith("/gc/")) {
      const file = normalize(join(DIST, url.pathname.slice(4)));
      if (!file.startsWith(DIST)) return res.writeHead(403).end();
      try {
        const body = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
        return res.end(body);
      } catch {
        return res.writeHead(404).end();
      }
    }
    if (url.pathname === "/api/orders") {
      await new Promise((r) => setTimeout(r, 1200));
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ orders: [{ id: 7, total: "18.40" }] }));
    }
    if (url.pathname === "/api/fail") return res.writeHead(500, { "content-type": "text/plain" }).end("error");
    res.writeHead(404).end();
  });
  await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${site.address().port}`;

  // CHROMIUM_PATH runs another Chromium than the one this Playwright version installs (a newer one already on the machine)
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const results = {};
  try {
    for (const [name, path, c] of [
      ["@sentry/browser", "/sentry.html", sentryC],
      ["@genclass/runtime (monitor)", "/genclass.html", genclassC],
    ]) {
      const ctx = await browser.newContext();
      const tab = await ctx.newPage();
      const consoleErrors = [];
      tab.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
      await tab.goto(`${base}${path}`, { waitUntil: "load" });
      await tab.waitForTimeout(4000);
      // leaving the page sends what is held (pagehide)
      await tab.goto("about:blank");
      await tab.waitForTimeout(1500);
      await ctx.close();
      await c.settle();
      results[name] = kept(c);
      results[name].pageConsoleErrors = consoleErrors.length;
    }
  } finally {
    await browser.close();
    site.close();
    await sentryC.close();
    await genclassC.close();
  }
  return results;
}

/** What a collector kept for its one app. */
function kept(c) {
  const q = (sql) => c.sql(sql, c.key);
  return {
    issues: q("SELECT title, message, culprit, events FROM issues WHERE token = ? ORDER BY title").map((r) => `${r.title}: ${r.message} (${r.events}x${r.culprit ? `, ${r.culprit}` : ""})`),
    events: q("SELECT i.title, e.data FROM issue_events e JOIN issues i ON i.token = e.token AND i.id = e.issue_id WHERE e.token = ? ORDER BY e.id").map((r) => `${r.title} ${JSON.parse(r.data).handled ? "handled" : "unhandled"}`),
    traces: q("SELECT name, op, ms FROM traces WHERE token = ? ORDER BY started").map((r) => `${r.name} (${r.op ?? "?"}, ${r.ms} ms)`),
    spans: q("SELECT COALESCE(SUM(n), 0) AS n FROM trace_parts WHERE token = ?")[0]?.n ?? 0,
    speed: q("SELECT DISTINCT scope, key FROM perf_hist WHERE token = ? AND release = '' ORDER BY scope, key").map((r) => `${r.scope}: ${r.key.replace(/\t/g, " | ")}`),
    releases: q("SELECT release FROM releases WHERE token = ?").map((r) => r.release),
    sessions: q("SELECT status, SUM(count) AS n FROM release_sessions WHERE token = ? GROUP BY status").map((r) => `${r.status}: ${r.n}`),
  };
}

const results = await main();
if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 2));
else {
  const names = Object.keys(results);
  const cell = (v) => (Array.isArray(v) ? (v.length ? v.join("; ") : "none") : String(v));
  console.log(`| kept by the collector | ${names.join(" | ")} |`);
  console.log(`|---|${names.map(() => "---").join("|")}|`);
  for (const r of Object.keys(results[names[0]])) console.log(`| ${r} | ${names.map((n) => cell(results[n][r])).join(" | ")} |`);
}
const missing = Object.entries(results).flatMap(([n, r]) => [...(!r.issues.length ? [`${n}: issues`] : []), ...(!r.traces.length ? [`${n}: traces`] : [])]);
if (missing.length) {
  console.error(`\nmissing: ${missing.join(", ")}`);
  process.exit(1);
}
