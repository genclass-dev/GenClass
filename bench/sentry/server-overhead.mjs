#!/usr/bin/env node
// What a server SDK costs the app: the same node:http app (server-app.mjs) with no SDK, with @sentry/node and with
// @genclass/node, each in its own process, under the same load on this machine. Every SDK sends to one local sink
// that answers 200 at once, so what is measured is the SDK's own cost, not a network's.
//
//   node bench/sentry/server-overhead.mjs [--seconds 8] [--concurrency 32] [--repeats 3] [--rate 0] [--variants none,...]
//
// Two loads: --rate 0 (the default) sends as fast as the server answers, so it measures the most each variant serves;
// --rate N paces the requests at N a second, so every variant does the same work and the CPU time per request is the
// SDK's cost at that load. Measured per variant (median of the repeats): requests a second, latency p50/p95/p99, the
// server process's CPU time per 1,000 requests, its memory after the run (after a GC), the time from spawn to
// listening, what it sent to the sink (requests and bytes) and the records in it (errors; spans or transactions), so a
// variant that sends less because it drops records shows that it delivered less. Writes
// results/server-overhead[-rate-N].json and prints a table. One in 20 requests goes to a route that reports an error.

import { spawn } from "node:child_process";
import { createServer, request, Agent } from "node:http";
import { gunzipSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem, platform, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const SECONDS = Number(arg("seconds", "8"));
const WARMUP = Number(arg("warmup", "2"));
const CONCURRENCY = Number(arg("concurrency", "32"));
const REPEATS = Number(arg("repeats", "3"));
const VARIANTS = arg("variants", "none,sentry-errors,sentry-tracing,genclass-errors,genclass-tracing").split(",");
const RATE = Number(arg("rate", "0"));

/** The records in one body: a GenClass batch's errors and spans, a Sentry envelope's events and transactions' spans. */
function records(url, buf, encoding) {
  try {
    const text = (encoding === "gzip" ? gunzipSync(buf) : buf).toString("utf8");
    if (url.startsWith("/v1/ingest")) {
      const b = JSON.parse(text);
      return { errors: b.errors?.length ?? 0, spans: b.spans?.length ?? 0 };
    }
    // an envelope: a header line, then an item header and its payload per item
    const lines = text.split("\n");
    const r = { errors: 0, spans: 0 };
    for (let i = 1; i < lines.length; i++) {
      let h;
      try {
        h = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (h?.type === "event") (r.errors++, i++);
      else if (h?.type === "span") (r.spans += h.item_count ?? 1, i++);
      else if (h?.type === "transaction") {
        const t = JSON.parse(lines[i + 1] ?? "{}");
        r.spans += 1 + (t.spans?.length ?? 0);
        i++;
      }
    }
    return r;
  } catch {
    return { errors: 0, spans: 0 };
  }
}

/** A sink for every SDK: counts what arrives and the records in it, and answers at once. */
async function sink() {
  const seen = { requests: 0, bytes: 0, errors: 0, spans: 0 };
  const server = createServer((req, res) => {
    const parts = [];
    let n = 0;
    req.on("data", (c) => (parts.push(c), (n += c.length)));
    req.on("end", () => {
      seen.requests++;
      seen.bytes += n;
      const r = records(req.url, Buffer.concat(parts), req.headers["content-encoding"]);
      seen.errors += r.errors;
      seen.spans += r.spans;
      res.writeHead(req.url.startsWith("/v1/ingest") ? 202 : 200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { port: server.address().port, seen, close: () => new Promise((ok) => server.close(ok)) };
}

function percentile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function load(port, seconds, concurrency, rate = 0) {
  const agent = new Agent({ keepAlive: true, maxSockets: concurrency });
  const lat = [];
  let errors = 0;
  let n = 0;
  const t0 = performance.now();
  const end = t0 + seconds * 1000;
  // paced: request k is due at t0 + k / rate; a worker waits for its next one (it falls behind if answers are slower)
  const due = (k) => t0 + (k * 1000) / rate;
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const one = (path) =>
    new Promise((ok) => {
      const t = performance.now();
      const r = request({ host: "127.0.0.1", port, path, agent }, (res) => {
        res.resume();
        res.on("end", () => {
          lat.push(performance.now() - t);
          ok();
        });
      });
      r.on("error", () => {
        errors++;
        ok();
      });
      r.end();
    });
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (performance.now() < end) {
        const k = n++;
        if (rate > 0) {
          const ms = due(k) - performance.now();
          if (ms > 1) await wait(ms);
          if (performance.now() >= end) break;
        }
        await one(k % 20 === 19 ? "/api/fail" : "/api/orders");
      }
    }),
  );
  agent.destroy();
  lat.sort((a, b) => a - b);
  return { count: lat.length, errors, rps: lat.length / seconds, p50: percentile(lat, 0.5), p95: percentile(lat, 0.95), p99: percentile(lat, 0.99) };
}

async function runVariant(name, s) {
  const before = { ...s.seen };
  const child = spawn(process.execPath, ["--expose-gc", "--import", join(HERE, "variants", `${name}.mjs`), join(HERE, "server-app.mjs")], {
    cwd: HERE,
    stdio: ["ignore", "pipe", "inherit", "ipc"],
    env: {
      ...process.env,
      BENCH_T0: String(Date.now()),
      BENCH_SENTRY_DSN: `http://0123456789abcdef0123456789abcdef@127.0.0.1:${s.port}/1`,
      GENCLASS_KEY: "gc_0123456789abcdefghijkl",
      GENCLASS_ENDPOINT: `http://127.0.0.1:${s.port}`,
      GENCLASS_SERVICE: "bench",
      NODE_ENV: "production",
    },
  });
  const ready = await new Promise((ok, no) => {
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) ok(JSON.parse(buf.slice(0, i)));
    });
    child.on("exit", (c) => no(new Error(`${name} exited with ${c}`)));
  });
  const ask = (m) =>
    new Promise((ok) => {
      child.once("message", ok);
      child.send(m);
    });
  await load(ready.port, WARMUP, CONCURRENCY, RATE);
  const atStart = { ...s.seen };
  const cpu0 = await ask("cpu");
  const r = await load(ready.port, SECONDS, CONCURRENCY, RATE);
  const cpu1 = await ask("cpu");
  // what is still queued in the SDK is sent on its own schedule; give it a moment, then read memory
  await new Promise((ok) => setTimeout(ok, 1500));
  const mem = await ask("mem");
  child.kill("SIGTERM");
  await new Promise((ok) => child.once("exit", ok));
  const cpuMs = (cpu1.user + cpu1.system - cpu0.user - cpu0.system) / 1000;
  return {
    ...r,
    cpuMsPer1k: r.count ? (cpuMs / r.count) * 1000 : 0,
    startupMs: ready.startupMs,
    rssMB: mem.rss / 1048576,
    heapMB: mem.heapUsed / 1048576,
    sentRequests: s.seen.requests - before.requests,
    sentKB: (s.seen.bytes - before.bytes) / 1024,
    // records of the measured run's requests (and what was still queued from the warm-up), sent by the time memory is read
    failRequests: Math.floor(r.count / 20),
    deliveredErrors: s.seen.errors - atStart.errors,
    deliveredSpans: s.seen.spans - atStart.spans,
  };
}

const s = await sink();
const runs = Object.fromEntries(VARIANTS.map((v) => [v, []]));
for (let i = 0; i < REPEATS; i++) {
  // the order turns each repeat so that no variant always runs first or last
  const order = VARIANTS.map((_, j) => VARIANTS[(i + j) % VARIANTS.length]);
  for (const v of order) {
    try {
      runs[v].push(await runVariant(v, s));
      process.stderr.write(`  ${v} #${i + 1}: ${Math.round(runs[v].at(-1).rps)} req/s\n`);
    } catch (e) {
      process.stderr.write(`  ${v} #${i + 1}: failed (${e.message})\n`);
    }
  }
}
await s.close();

const keys = ["rps", "p50", "p95", "p99", "cpuMsPer1k", "rssMB", "heapMB", "startupMs", "sentRequests", "sentKB", "failRequests", "deliveredErrors", "deliveredSpans"];
const summary = {};
for (const v of VARIANTS) {
  if (!runs[v].length) continue;
  summary[v] = Object.fromEntries(keys.map((k) => [k, median(runs[v].map((r) => r[k] ?? 0))]));
}
const base = summary.none;
const out = {
  when: new Date().toISOString(),
  machine: { cpus: cpus().length, cpu: cpus()[0]?.model, memGB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version },
  settings: { seconds: SECONDS, warmup: WARMUP, concurrency: CONCURRENCY, repeats: REPEATS, rate: RATE },
  summary,
  runs,
};
mkdirSync(join(HERE, "results"), { recursive: true });
writeFileSync(join(HERE, "results", RATE > 0 ? `server-overhead-rate-${RATE}.json` : "server-overhead.json"), `${JSON.stringify(out, null, 2)}\n`);

const f = (n, d = 1) => (typeof n === "number" ? n.toFixed(d) : "-");
const load_ = RATE > 0 ? `${RATE} requests a second` : "as fast as answered";
console.log(`\n${out.machine.cpu}, ${out.machine.cpus} cores, ${out.machine.node}; ${SECONDS} s at ${CONCURRENCY} connections, ${load_}, median of ${REPEATS}\n`);
console.log("| variant | req/s | vs none | p50 ms | p99 ms | CPU ms / 1k req | RSS MB | startup ms | sent (req, KB) | errors delivered / failed requests | spans delivered |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const [v, r] of Object.entries(summary)) {
  const rel = base ? `${f((r.rps / base.rps - 1) * 100)}%` : "-";
  console.log(`| ${v} | ${Math.round(r.rps)} | ${rel} | ${f(r.p50, 2)} | ${f(r.p99, 2)} | ${f(r.cpuMsPer1k)} | ${f(r.rssMB)} | ${f(r.startupMs, 0)} | ${r.sentRequests}, ${f(r.sentKB)} | ${r.deliveredErrors} / ${r.failRequests} | ${r.deliveredSpans} |`);
}
