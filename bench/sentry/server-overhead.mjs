#!/usr/bin/env node
// What a server SDK costs the app: the same node:http app (server-app.mjs) with no SDK, with @sentry/node and with
// @genclass/node, each in its own process, under the same load on this machine. Every SDK sends to a local sink that
// answers 200 at once, so what is measured is the SDK's own cost, not a network's.
//
//   node bench/sentry/server-overhead.mjs [--seconds 8] [--warmup 2] [--concurrency 32] [--clients N] [--repeats 3]
//                                         [--rate 0] [--distinct] [--variants none,...]
//
// The load comes from --clients worker threads (4 unpaced, 1 paced, by default) that share the --concurrency
// keep-alive connections; the sink runs on the main thread, so the work it does for what an SDK sends never delays a
// request a client times. Each client's event-loop use over the measured run is recorded (clientLoop: the busiest
// client's share of time busy); a run above 0.9 is marked client-bound, because its requests a second are then the
// clients' limit, not the server's.
//
// Two loads. --rate 0 (the default) sends as fast as the server answers, so requests a second, and "vs none" next to
// the app with no SDK, show what each SDK costs in throughput, as long as no run is client-bound. --rate N paces the
// requests at N a second (exactly N x seconds of them when the server keeps up), so every variant does the same work:
// requests a second is then the offered rate, "vs none" is not shown, and the cost is in CPU per 1,000 requests and in
// latency. One in 20 requests of each client goes to a route that throws and reports an error.
//
// Two kinds of error on that route. By default it is the same TypeError, with the same message and stack, every time:
// Sentry's default Dedupe integration drops an event that repeats the one before (once the event is built), so
// @sentry/node sends about one error in a whole run while @genclass/node sends each. --distinct (or BENCH_DISTINCT=1;
// the app gets BENCH_DISTINCT either way) gives each failed request its own message, so Dedupe drops nothing and both
// SDKs send every error. Run both: the default is the workload of earlier results, --distinct is like for like.
//
// Measured per run: requests a second, latency p50/p95/p99 and the server process's CPU time per 1,000 requests over
// the measured run; its memory (RSS and the JS heap, after a GC) 1.5 s after the run; the time from spawn to
// listening. What each SDK delivered is counted over the process's whole life up to the memory read, warm-up
// included, next to the requests it answered over the same time: requests and bytes the sink received, the errors in
// them next to the failed requests, the spans in them next to all requests. An error is a captured exception:
// @genclass/node's measured-check records (fingerprint "check", ...) go in the same list but are counted apart, as
// `checks`. Each run gets its own sink, so nothing one process sends late is counted for the next. Records an SDK still
// holds when memory is read, or sends after it, are not counted as delivered.
//
// Per variant, the summary and the table give the median of each timed column on its own (the mean of the two middle
// runs when their number is even), and every count from one run: the one with the median requests (the lower of the
// two middle ones when even), so a row's delivered and failed come from the same run. The results file names the SDK
// builds measured: @sentry/node's version; @genclass/node's version, the commit, whether its src or package.json had
// uncommitted changes, and its dist's sha256, read at the start and again at the end of the whole run.
//
// Writes results/server-overhead[-rate-N][-distinct].json and prints a table.

import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, request, Agent } from "node:http";
import { gunzipSync } from "node:zlib";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { cpus, totalmem, platform, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..", "..");
const FAIL = "/api/fail";
/** Above this share of its time busy, a load client is the limit of a run, not the server. */
const CLIENT_BOUND = 0.9;

/**
 * The items of a Sentry envelope: a header line, then per item a header line and its payload, which is `length`
 * bytes when the item header says so and runs to the next newline when it does not (the envelope format). Every
 * item's payload is taken, whatever its type, so a payload is never read as the next item's header.
 */
function envelopeItems(buf) {
  const items = [];
  let p = buf.indexOf(10);
  if (p < 0) return items;
  p++;
  while (p < buf.length) {
    let e = buf.indexOf(10, p);
    if (e < 0) e = buf.length;
    const head = buf.subarray(p, e).toString("utf8");
    p = e + 1;
    if (!head.trim()) continue;
    let h;
    try {
      h = JSON.parse(head);
    } catch {
      items.push({ h: { type: "unreadable" }, payload: null });
      break;
    }
    let payload;
    if (Number.isInteger(h?.length) && h.length >= 0) {
      payload = buf.subarray(p, p + h.length);
      p += h.length;
      if (buf[p] === 10) p++;
    } else {
      let e2 = buf.indexOf(10, p);
      if (e2 < 0) e2 = buf.length;
      payload = buf.subarray(p, e2);
      p = e2 + 1;
    }
    items.push({ h: h ?? {}, payload });
  }
  return items;
}

const json = (payload) => {
  try {
    return payload ? JSON.parse(payload.toString("utf8")) : null;
  } catch {
    return null;
  }
};

/** A measured-check record of @genclass/node: an entry of a batch's `errors` whose fingerprint starts with "check". */
const isCheck = (e) => Array.isArray(e?.fingerprint) && e.fingerprint[0] === "check";

/**
 * The records in one body. A GenClass batch (`/v1/ingest`): its errors, without its measured-check records (counted
 * in `kinds.checks`, never as errors), and its spans. A Sentry envelope: one error per `event` item (an error event;
 * Sentry sends an error as its own event, never inside a transaction or a span, so a transaction or span with an
 * error status counts as spans only); a `span` item's spans (Sentry 11's span streaming: its header's `item_count`,
 * and its payload's `items` only when the header has no count); a `transaction` item's root span and its child spans.
 * `kinds` says what came, for a check: an envelope's items by type, a batch's records by kind; "unreadable" for what
 * could not be read.
 */
export function records(url, buf, encoding) {
  const r = { errors: 0, spans: 0, kinds: {} };
  const kind = (k, n = 1) => (r.kinds[k] = (r.kinds[k] ?? 0) + n);
  try {
    const body = encoding === "gzip" ? gunzipSync(buf) : buf;
    if (url.startsWith("/v1/ingest")) {
      const b = JSON.parse(body.toString("utf8"));
      for (const [k, v] of Object.entries(b)) if (k !== "errors" && Array.isArray(v)) kind(k, v.length);
      if (Array.isArray(b.errors)) {
        const checks = b.errors.filter(isCheck).length;
        r.errors = b.errors.length - checks;
        kind("errors", r.errors);
        if (checks) kind("checks", checks);
      }
      r.spans = Array.isArray(b.spans) ? b.spans.length : 0;
      return r;
    }
    for (const { h, payload } of envelopeItems(body)) {
      const type = typeof h.type === "string" ? h.type : "unknown";
      kind(type);
      if (type === "event") r.errors++;
      else if (type === "span") {
        if (Number.isInteger(h.item_count) && h.item_count >= 0) r.spans += h.item_count;
        else {
          const p = json(payload);
          r.spans += Array.isArray(p?.items) ? p.items.length : 1;
        }
      } else if (type === "transaction") {
        const t = json(payload);
        r.spans += 1 + (Array.isArray(t?.spans) ? t.spans.length : 0);
      }
    }
    return r;
  } catch {
    kind("unreadable");
    return r;
  }
}

/** A sink for one run: counts what arrives and the records in it, and answers at once. */
async function sink() {
  const seen = { requests: 0, bytes: 0, errors: 0, spans: 0, kinds: {} };
  const server = createServer((req, res) => {
    const parts = [];
    let n = 0;
    req.on("data", (c) => (parts.push(c), (n += c.length)));
    req.on("end", () => {
      seen.requests++;
      seen.bytes += n;
      const r = records(req.url ?? "", Buffer.concat(parts), req.headers["content-encoding"]);
      seen.errors += r.errors;
      seen.spans += r.spans;
      for (const [k, v] of Object.entries(r.kinds)) seen.kinds[k] = (seen.kinds[k] ?? 0) + v;
      res.writeHead((req.url ?? "").startsWith("/v1/ingest") ? 202 : 200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    port: server.address().port,
    /** What has arrived so far, as a copy. */
    now: () => ({ ...seen, kinds: { ...seen.kinds } }),
    close: () =>
      new Promise((ok) => {
        server.closeAllConnections?.();
        server.close(() => ok());
      }),
  };
}

function percentile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/** The median: the middle value, or the mean of the two middle values when their number is even; 0 for none. */
export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * One client's share of the load: `connections` keep-alive connections, each sending one request after another.
 * Unpaced (`rate` 0): as fast as answered. Paced: client `index` of `of` takes the requests k = index, index + of, ...
 * of one schedule where request k is due at t0 + k / rate, and stops at the first one due at or after the end, so the
 * clients together send exactly rate x seconds requests when the server keeps up (fewer when it falls behind). Every
 * 20th request of a client goes to the failing route. `loop` is this thread's event-loop use over the run.
 */
export async function load(port, { seconds, connections, rate = 0, index = 0, of = 1 }) {
  const agent = new Agent({ keepAlive: true, maxSockets: connections });
  const lat = [];
  let errors = 0;
  let fails = 0;
  let j = 0;
  const elu0 = performance.eventLoopUtilization();
  const t0 = performance.now();
  const end = t0 + seconds * 1000;
  const due = (k) => t0 + (k * 1000) / rate;
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const one = (path) =>
    new Promise((ok) => {
      const t = performance.now();
      const r = request({ host: "127.0.0.1", port, path, agent }, (res) => {
        res.resume();
        res.on("end", () => {
          lat.push(performance.now() - t);
          if (path === FAIL) fails++;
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
    Array.from({ length: connections }, async () => {
      while (performance.now() < end) {
        const mine = j++;
        if (rate > 0) {
          // a request due before the end is sent, even when its timer fires a little late; none due at the end or after
          const at = due(index + mine * of);
          if (at >= end) break;
          const ms = at - performance.now();
          if (ms > 1) await wait(ms);
        }
        await one(mine % 20 === 19 ? FAIL : "/api/orders");
      }
    }),
  );
  agent.destroy();
  const loop = performance.eventLoopUtilization(elu0).utilization;
  lat.sort((a, b) => a - b);
  // count: requests answered; fails: of them, answered by the failing route (counted, not count / 20)
  return { count: lat.length, fails, errors, loop, lat, rps: lat.length / seconds, p50: percentile(lat, 0.5), p95: percentile(lat, 0.95), p99: percentile(lat, 0.99) };
}

/** The share of `total` connections client `i` of `n` gets. */
const share = (total, n, i) => Math.floor(total / n) + (i < total % n ? 1 : 0);

/**
 * `n` load clients, each a worker thread running this file. `run` gives every client its job at the same moment and
 * merges the answers: counts summed, latencies pooled, `clientLoop` the busiest client's event-loop use.
 */
async function startClients(n) {
  const workers = Array.from({ length: n }, () => new Worker(new URL(import.meta.url), { workerData: { role: "load-client" } }));
  const answer = (w) =>
    new Promise((ok, no) => {
      const off = () => (w.off("message", onMessage), w.off("error", onError), w.off("exit", onExit));
      const onMessage = (m) => {
        off();
        if (m?.failed) no(new Error(m.failed));
        else ok(m);
      };
      const onError = (e) => (off(), no(e));
      const onExit = (c) => (off(), no(new Error(`a load client exited with ${c}`)));
      w.on("message", onMessage);
      w.on("error", onError);
      w.on("exit", onExit);
    });
  await Promise.all(workers.map(answer));
  return {
    n,
    async run(port, seconds, connections, rate) {
      const asked = workers.map((w, i) => {
        const a = answer(w);
        w.postMessage({ port, seconds, connections: share(connections, n, i), rate, index: i, of: n });
        return a;
      });
      const parts = await Promise.all(asked);
      const lat = new Float64Array(parts.reduce((s, p) => s + p.lat.length, 0));
      let o = 0;
      for (const p of parts) (lat.set(p.lat, o), (o += p.lat.length));
      lat.sort();
      const sum = (k) => parts.reduce((s, p) => s + p[k], 0);
      return {
        count: lat.length,
        fails: sum("fails"),
        errors: sum("errors"),
        rps: lat.length / seconds,
        p50: percentile(lat, 0.5),
        p95: percentile(lat, 0.95),
        p99: percentile(lat, 0.99),
        clientLoop: Math.max(...parts.map((p) => p.loop)),
      };
    },
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}

/** Which SDK builds a run measures; read at the start and at the end of the whole run, so a rebuild in between shows. */
function builds() {
  const version = (p) => {
    try {
      return JSON.parse(readFileSync(p, "utf8")).version ?? null;
    } catch {
      return null;
    }
  };
  const git = (...a) => {
    try {
      return execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const dist = join(ROOT, "packages", "node", "dist", "index.js");
  let distSha256 = null;
  let distBuilt = null;
  try {
    distSha256 = createHash("sha256").update(readFileSync(dist)).digest("hex");
    distBuilt = statSync(dist).mtime.toISOString();
  } catch {
    /* not built */
  }
  const changed = git("status", "--porcelain", "--", "packages/node/src", "packages/node/package.json");
  return {
    sentryNode: version(join(HERE, "node_modules", "@sentry", "node", "package.json")),
    genclassNode: {
      version: version(join(ROOT, "packages", "node", "package.json")),
      commit: git("rev-parse", "HEAD"),
      uncommittedChanges: changed === null ? null : changed.length > 0,
      distSha256,
      distBuilt,
    },
  };
}

const TIMED = ["rps", "p50", "p95", "p99", "cpuMsPer1k", "serverCpu", "rssMB", "heapMB", "startupMs", "clientLoop", "sinkLoop"];
const COUNTED = ["requests", "failRequests", "sentRequests", "sentKB", "deliveredErrors", "deliveredSpans"];

/**
 * One variant's summary of its runs: the median of each timed column on its own, and every count (with `kinds`) from
 * one run, the one with the median `requests` (the lower of the two middle ones when their number is even; the
 * earlier run on a tie), named by `countsFrom`, its index in the runs. `runs` is how many runs there were.
 */
export function summarise(runs) {
  const out = { runs: runs.length };
  if (!runs.length) return out;
  for (const k of TIMED) out[k] = median(runs.map((r) => r[k] ?? 0));
  const order = runs.map((r, i) => [r.requests ?? 0, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const pick = order[(order.length - 1) >> 1][1];
  for (const k of COUNTED) out[k] = runs[pick][k] ?? 0;
  out.kinds = runs[pick].kinds ?? {};
  out.countsFrom = pick;
  return out;
}

async function runVariant(name, clients, cfg) {
  const s = await sink();
  try {
    const child = spawn(process.execPath, ["--expose-gc", "--import", join(HERE, "variants", `${name}.mjs`), join(HERE, "server-app.mjs")], {
      cwd: HERE,
      stdio: ["ignore", "pipe", "inherit", "ipc"],
      env: {
        ...process.env,
        BENCH_T0: String(Date.now()),
        // set either way, so an app never throws other errors than the results file says
        BENCH_DISTINCT: cfg.distinct ? "1" : "0",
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
    const warm = await clients.run(ready.port, cfg.warmup, cfg.concurrency, cfg.rate);
    const cpu0 = await ask("cpu");
    const elu0 = performance.eventLoopUtilization();
    const r = await clients.run(ready.port, cfg.seconds, cfg.concurrency, cfg.rate);
    // the main thread runs the sink: how busy it was over the measured run
    const sinkLoop = performance.eventLoopUtilization(elu0).utilization;
    const cpu1 = await ask("cpu");
    // what is still queued in the SDK is sent on its own schedule; give it a moment, then read memory
    await new Promise((ok) => setTimeout(ok, 1500));
    const mem = await ask("mem");
    // what the sink had received when the memory was read: what was delivered; what comes later is not counted
    const got = s.now();
    child.kill("SIGTERM");
    await new Promise((ok) => (child.exitCode !== null || child.signalCode !== null ? ok() : child.once("exit", ok)));
    const cpuMs = (cpu1.user + cpu1.system - cpu0.user - cpu0.system) / 1000;
    return {
      ...r,
      sinkLoop,
      clientBound: r.clientLoop > CLIENT_BOUND,
      cpuMsPer1k: r.count ? (cpuMs / r.count) * 1000 : 0,
      // the server process's CPU time over the measured run, as a share of one core (near 1 or above: server-bound)
      serverCpu: cfg.seconds > 0 ? cpuMs / (cfg.seconds * 1000) : 0,
      startupMs: ready.startupMs,
      rssMB: mem.rss / 1048576,
      heapMB: mem.heapUsed / 1048576,
      // from spawn to the memory read, warm-up included: what the app answered and what the sink received
      requests: warm.count + r.count,
      failRequests: warm.fails + r.fails,
      sentRequests: got.requests,
      sentKB: got.bytes / 1024,
      deliveredErrors: got.errors,
      deliveredSpans: got.spans,
      kinds: got.kinds,
    };
  } finally {
    await s.close();
  }
}

async function main() {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const RATE = Number(arg("rate", "0"));
  const cfg = {
    seconds: Number(arg("seconds", "8")),
    warmup: Number(arg("warmup", "2")),
    concurrency: Number(arg("concurrency", "32")),
    clients: Number(arg("clients", RATE > 0 ? "1" : "4")),
    repeats: Number(arg("repeats", "3")),
    rate: RATE,
    distinct: process.argv.includes("--distinct") || process.env.BENCH_DISTINCT === "1",
    // the tracing variants' sample rate (variants/*-tracing.mjs read BENCH_SAMPLE)
    sample: Number(process.env.BENCH_SAMPLE ?? "1"),
  };
  const VARIANTS = arg("variants", "none,sentry-errors,sentry-tracing,genclass-errors,genclass-tracing").split(",");
  if (!Number.isInteger(cfg.clients) || cfg.clients < 1 || cfg.clients > cfg.concurrency) {
    process.stderr.write(`--clients must be a whole number from 1 to --concurrency (${cfg.concurrency})\n`);
    process.exitCode = 1;
    return;
  }

  const sdks = builds();
  const clients = await startClients(cfg.clients);
  const runs = Object.fromEntries(VARIANTS.map((v) => [v, []]));
  try {
    for (let i = 0; i < cfg.repeats; i++) {
      // the order turns each repeat so that no variant always runs first or last
      const order = VARIANTS.map((_, j) => VARIANTS[(i + j) % VARIANTS.length]);
      for (const v of order) {
        try {
          runs[v].push(await runVariant(v, clients, cfg));
          const r = runs[v].at(-1);
          process.stderr.write(`  ${v} #${i + 1}: ${Math.round(r.rps)} req/s, server CPU ${Math.round(r.serverCpu * 100)}% of a core, busiest load client ${Math.round(r.clientLoop * 100)}% busy\n`);
        } catch (e) {
          process.stderr.write(`  ${v} #${i + 1}: failed (${e.message})\n`);
        }
      }
    }
  } finally {
    await clients.close();
  }
  const atEnd = builds().genclassNode.distSha256;
  if (atEnd !== sdks.genclassNode.distSha256) sdks.genclassNode.distSha256AtEnd = atEnd;

  const summary = {};
  for (const v of VARIANTS) if (runs[v].length) summary[v] = summarise(runs[v]);
  const base = summary.none;
  const out = {
    when: new Date().toISOString(),
    machine: { cpus: cpus().length, cpu: cpus()[0]?.model, memGB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version },
    sdks,
    settings: cfg,
    counting:
      "rps, latency, cpuMsPer1k, serverCpu (the server process's CPU time as a share of one core), clientLoop and sinkLoop (event-loop use of the busiest load client and of the sink's thread): the measured run; rssMB and heapMB: 1.5 s after it, after a GC; requests, failRequests, sent*, delivered* and kinds: from spawn to the memory read, warm-up included. Summary: the median of each timed column on its own (the mean of the two middle runs when even); every count from one run, countsFrom, the one with the median requests (the lower middle when even). deliveredErrors: captured exceptions only; @genclass/node's measured-check records are in kinds.checks.",
    summary,
    runs,
  };
  mkdirSync(join(HERE, "results"), { recursive: true });
  const file = `server-overhead${RATE > 0 ? `-rate-${RATE}` : ""}${cfg.distinct ? "-distinct" : ""}.json`;
  writeFileSync(join(HERE, "results", file), `${JSON.stringify(out, null, 2)}\n`);

  const f = (n, d = 1) => (typeof n === "number" ? n.toFixed(d) : "-");
  const g = sdks.genclassNode;
  const load_ = RATE > 0 ? `paced at ${RATE} requests a second` : "as fast as answered";
  const errs = cfg.distinct ? "each failed request a distinct error" : "the same error on every failed request";
  console.log(
    `\n${out.machine.cpu}, ${out.machine.cpus} cores, ${out.machine.node}; ${cfg.seconds} s at ${cfg.concurrency} connections from ${cfg.clients} load client${cfg.clients > 1 ? "s" : ""}, ${load_}, ${errs}; median of each timed column over ${cfg.repeats} repeat${cfg.repeats === 1 ? "" : "s"}, counts from one run; results/${file}`,
  );
  console.log(
    `@sentry/node ${sdks.sentryNode ?? "?"}; @genclass/node ${g.version ?? "?"} at ${g.commit?.slice(0, 8) ?? "?"}${g.uncommittedChanges ? " with uncommitted changes" : ""}, dist sha256 ${g.distSha256?.slice(0, 12) ?? "?"}${g.distSha256AtEnd !== undefined ? ` (rebuilt during the run: ${g.distSha256AtEnd?.slice(0, 12) ?? "gone"} at the end)` : ""}`,
  );
  console.log("Delivered is what the sink had received when memory was read, counted from spawn (warm-up included), as are the requests next to it.\n");
  console.log("| variant | req/s | vs none | p50 ms | p99 ms | CPU ms / 1k req | RSS MB | JS heap MB | startup ms | sent (req, KB) | errors delivered / failed requests | spans delivered / requests |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const [v, r] of Object.entries(summary)) {
    const rel = RATE > 0 || !base ? "-" : `${f((r.rps / base.rps - 1) * 100)}%`;
    const name = r.runs < cfg.repeats ? `${v} (${r.runs} of ${cfg.repeats} runs)` : v;
    console.log(`| ${name} | ${Math.round(r.rps)} | ${rel} | ${f(r.p50, 2)} | ${f(r.p99, 2)} | ${f(r.cpuMsPer1k)} | ${f(r.rssMB)} | ${f(r.heapMB)} | ${f(r.startupMs, 0)} | ${r.sentRequests}, ${f(r.sentKB)} | ${r.deliveredErrors} / ${r.failRequests} | ${r.deliveredSpans} / ${r.requests} |`);
  }
  if (RATE > 0) console.log("\nPaced: req/s is the offered rate, so there is no \"vs none\"; the cost is in CPU per 1,000 requests and latency.");
  const bound = Object.entries(runs)
    .map(([v, rs]) => [v, rs.filter((r) => r.clientBound).length, rs.length])
    .filter(([, k]) => k > 0);
  if (bound.length) {
    console.log(`\nClient-bound (a load client above ${CLIENT_BOUND * 100}% busy, so req/s there is the clients' limit, not the server's): ${bound.map(([v, k, n]) => `${v} ${k} of ${n}`).join(", ")}. Run again with more --clients.`);
  }
  const checks = Object.entries(summary).filter(([, r]) => r.kinds?.checks);
  if (checks.length) console.log(`\nMeasured-check records, not counted as errors: ${checks.map(([v, r]) => `${v} ${r.kinds.checks}`).join(", ")}.`);
}

// A load client: a worker thread startClients made from this file. It runs each job it is sent and posts the result,
// the latencies as a transferred Float64Array; it never throws past its handler.
if (!isMainThread && workerData?.role === "load-client") {
  parentPort.on("message", async (job) => {
    try {
      const r = await load(job.port, job);
      const lat = Float64Array.from(r.lat);
      parentPort.postMessage({ count: r.count, fails: r.fails, errors: r.errors, loop: r.loop, lat }, [lat.buffer]);
    } catch (e) {
      parentPort.postMessage({ failed: String(e?.message ?? e) });
    }
  });
  parentPort.postMessage({ ready: true });
}

// Run only as the command, so a check can import records(), median(), summarise() and load().
const entry = (() => {
  try {
    return isMainThread && process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url : false;
  } catch {
    return false;
  }
})();
if (entry) await main();
