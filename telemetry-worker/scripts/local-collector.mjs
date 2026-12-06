#!/usr/bin/env node
// A collector on this machine, for end-to-end runs with real SDKs and for the benchmarks: the worker's own code
// (src/collector.ts, bundled with esbuild as Wrangler bundles it) served over HTTP on 127.0.0.1, with node:sqlite in
// place of D1 (every migration applied, in order) and memory in place of R2. Nothing leaves the machine and nothing
// is kept after the process ends.
//
//   node telemetry-worker/scripts/local-collector.mjs [--port 8787] [--name "My app"]
//
// It creates one app and prints one JSON line: { port, origin, key, secret, dashboard, dsn }. `key` is the app's
// project key (what an SDK sends with), `secret` opens its dashboard (`dashboard`), `dsn` is what a Sentry SDK takes.
// As a module: `const c = await startLocalCollector(); ... await c.close()`; `c.sql(query, ...params)` reads the
// database, `c.objects` is the R2 stand-in's Map, `c.tick(cron)` runs the worker's scheduled handler once.

import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..");
const require = createRequire(import.meta.url);

/** node:sqlite as the worker's D1Like, as test/d1.ts does it. */
function database() {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const dir = join(ROOT, "migrations");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  const stmt = (sql, params = []) => ({
    bind: (...v) => stmt(sql, v),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => db.prepare(sql).run(...params),
  });
  // batches run one at a time, as D1 runs them: two stores writing together must not nest transactions
  let last = Promise.resolve();
  const api = {
    prepare: (sql) => stmt(sql),
    batch(stmts) {
      const run = async () => {
        db.exec("BEGIN");
        try {
          const out = [];
          for (const s of stmts) out.push(await s.all());
          db.exec("COMMIT");
          return out;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      };
      const p = last.then(run, run);
      last = p.catch(() => undefined);
      return p;
    },
  };
  return { api, db };
}

/** Memory as the worker's BucketLike. */
function bucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, value) {
      objects.set(key, value instanceof Uint8Array ? value : new Uint8Array(value));
    },
    async get(key) {
      const v = objects.get(key);
      return v ? { arrayBuffer: async () => v.slice().buffer } : null;
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
    async list(o) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(o.prefix) && (!o.startAfter || k > o.startAfter)).sort();
      const lim = o.limit ?? 1000;
      return { objects: keys.slice(0, lim).map((key) => ({ key, size: objects.get(key).length })), truncated: keys.length > lim };
    },
  };
}

/** The worker bundled into one module (its generated docs made first, as Wrangler's build step does). */
async function bundle(dir) {
  const { generate } = await import(pathToFileURL(join(HERE, "cluks-docs.mjs")).href);
  generate();
  const entry = join(dir, "entry.ts");
  writeFileSync(
    entry,
    [
      `export { handle } from ${JSON.stringify(join(ROOT, "src/collector.ts"))};`,
      `export { default as worker } from ${JSON.stringify(join(ROOT, "src/index.ts"))};`,
      `export { createProject } from ${JSON.stringify(join(ROOT, "src/dashboard.ts"))};`,
    ].join("\n"),
  );
  const out = join(dir, "collector.mjs");
  const { build } = await import("esbuild");
  await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", target: "node22", outfile: out, logLevel: "silent" });
  return import(pathToFileURL(out).href);
}

/**
 * Starts the collector. `env` adds bindings or secrets to the worker's env; `now` replaces the clock (a function
 * returning a Date).
 */
export async function startLocalCollector({ port = 0, name = "Local app", env: extra = {}, now } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "genclass-local-"));
  const mod = await bundle(dir);
  const sql = database();
  const r2 = bucket();
  const env = { BUCKET: r2, DB: sql.api, ...extra };
  const waits = new Set();
  const opts = {
    ...(now ? { now } : {}),
    waitUntil: (p) => {
      waits.add(p);
      Promise.resolve(p).finally(() => waits.delete(p)).catch(() => undefined);
    },
  };
  const project = await mod.createProject(sql.api, name, (now ?? (() => new Date()))());

  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      headers.set("cf-connecting-ip", req.socket.remoteAddress ?? "127.0.0.1");
      const request = new Request(`http://localhost:${server.address().port}${req.url}`, {
        method: req.method,
        headers,
        ...(req.method === "GET" || req.method === "HEAD" ? {} : { body }),
      });
      const response = await mod.handle(request, env, opts);
      const out = {};
      response.headers.forEach((v, k) => (out[k] = v));
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(e && e.stack ? e.stack : e));
    }
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  const p = server.address().port;
  const origin = `http://localhost:${p}`;
  return {
    port: p,
    origin,
    key: project.token,
    secret: project.secret,
    projectId: project.id,
    dashboard: `${origin}/dashboard/${project.secret}`,
    dsn: `http://${project.token}@localhost:${p}/1`,
    env,
    objects: r2.objects,
    sql: (query, ...params) => sql.db.prepare(query).all(...params),
    /** Waits for the work the worker put behind its answers (waitUntil). */
    async settle() {
      while (waits.size) await Promise.allSettled([...waits]);
    },
    /** Runs the worker's scheduled handler once for a cron expression. */
    async tick(cron) {
      const held = [];
      await mod.worker.scheduled({ cron }, env, { waitUntil: (w) => held.push(w) });
      await Promise.allSettled(held);
    },
    async close() {
      await new Promise((ok) => server.close(ok));
      server.closeAllConnections?.();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const c = await startLocalCollector({ port: Number(arg("port") ?? 8787), name: arg("name") ?? "Local app" });
  process.stdout.write(`${JSON.stringify({ port: c.port, origin: c.origin, key: c.key, secret: c.secret, dashboard: c.dashboard, dsn: c.dsn })}\n`);
  const stop = () => c.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
