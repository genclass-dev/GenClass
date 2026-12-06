// The queue and the transport against a stand-in collector (PROTOCOL.md sections 1 and 3), and the transport's
// requests over node:http: every answer's outcome, the time limit on the whole request, sockets that fail, a server
// that answers before reading, no unhandled `error` event, the SDK's own agent (never a place in the app's pool,
// never the app's TLS settings), the SDK's own request never traced or counted, and an idle kept-alive socket that
// does not keep a process alive.

import { spawn, spawnSync } from "node:child_process";
import * as dc from "node:diagnostics_channel";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { init, logger } from "../src/index.js";
import { Queue } from "../src/queue.js";
import { INGEST_SCHEMA, LIMITS, type Head, type LogRecord } from "../src/records.js";
import { BREAK_MS, GZIP_FROM, JSON_MAX, Sender, Transport, postHttp, retryAfterMs, type Outcome } from "../src/transport.js";
import { KEY, closedPort, serve, startCollector, testClock, waitFor, type Collector, type Served } from "./helpers.js";

const head: Head = { schema: INGEST_SCHEMA, source: "node", sdk: "genclass-node/test", service: "svc", release: "r1", environment: "test", platform: "node" };
/** The TLS test makes a self-signed certificate with the openssl command; without one it is skipped. */
const hasOpenssl = spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

let collector: Collector;
beforeAll(async () => {
  collector = await startCollector();
});
afterAll(async () => {
  await collector.close();
});
beforeEach(async () => {
  await collector.reset();
});

function make(clock = testClock()) {
  const q = new Queue();
  const debug: string[] = [];
  const t = new Transport({ url: `${collector.url}/v1/ingest`, key: KEY, now: clock.now, timeoutMs: 2000, debug: (m) => debug.push(m), quiet: (fn) => fn() });
  const s = new Sender(q, head, t, clock.now);
  return { q, t, s, clock, debug };
}

const log = (i: number, body = `line ${i}`): LogRecord => ({ ts: 1, level: "info", body });
/** The collector's limits (telemetry-worker/src/platform/ingest.ts MAX_BODY, MAX_DECODED; PROTOCOL.md section 1). */
const COLLECTOR_BODY_MAX = 1024 * 1024;
const COLLECTOR_DECODED_MAX = 4 * 1024 * 1024;

describe("PROTOCOL 1: request limits, gzip, one request in flight", () => {
  it("splits what is held into requests within the per-request limits, and delivers all of it", async () => {
    const { q, s } = make();
    for (let i = 0; i < 1200; i++) q.add("logs", log(i));
    for (let i = 0; i < 45; i++) q.add("errors", { type: "Error", message: `e${i}`, level: "error", handled: true, frames: [], ts: 1 });
    for (let i = 0; i < 30; i++) q.add("checkins", { slug: `job-${i}`, status: "ok", ts: 1 });
    for (let i = 0; i < 700; i++) q.metric("counter", `m.${i}`, 1, undefined, undefined, 1);
    q.session("ok", 7);
    expect(await s.drain()).toBe(true);
    for (const r of collector.received) {
      expect(r.path).toBe("/v1/ingest");
      expect(r.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(r.headers["content-type"]).toBe("application/json");
      expect(r.body).toMatchObject({ schema: "genclass-ingest/1", source: "node", sdk: "genclass-node/test", service: "svc", release: "r1", environment: "test", platform: "node" });
      expect(r.body.token).toBeUndefined();
      for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) expect(((r.body[k] as unknown[]) ?? []).length).toBeLessThanOrEqual(LIMITS[k]);
    }
    expect(collector.all("logs")).toHaveLength(1200);
    expect(collector.all("errors")).toHaveLength(45);
    expect(collector.all("checkins")).toHaveLength(30);
    expect(collector.all("metrics")).toHaveLength(700);
    expect(collector.all("sessions")).toEqual([{ status: "ok", count: 7, ts: expect.any(Number) }]);
    expect(collector.received.length).toBe(3);
  });

  it("gzips a body over 1 KiB and sends a small one as it is", async () => {
    const { q, s } = make();
    q.add("logs", log(1));
    await s.drain();
    const small = collector.received[0]!;
    expect(small.gzip).toBe(false);
    expect(small.headers["content-encoding"]).toBeUndefined();
    expect(Buffer.byteLength(small.text)).toBeLessThanOrEqual(GZIP_FROM);
    for (let i = 0; i < 100; i++) q.add("logs", log(i, "x".repeat(50)));
    await s.drain();
    const big = collector.received[1]!;
    expect(Buffer.byteLength(big.text)).toBeGreaterThan(GZIP_FROM);
    expect(big.gzip).toBe(true);
    expect(big.headers["content-encoding"]).toBe("gzip");
    expect(big.rawLength).toBeLessThan(big.text.length);
    expect((big.body.logs as unknown[]).length).toBe(100);
    // a content-length on both, the bytes as sent: never chunked
    for (const r of [small, big]) {
      expect(Number(r.headers["content-length"])).toBe(r.rawLength);
      expect(r.headers["transfer-encoding"]).toBeUndefined();
      expect(r.method).toBe("POST");
      expect(r.headers["user-agent"]).toMatch(/^genclass-node\//);
    }
  });

  it("never has more than one request in flight", async () => {
    const { q, s } = make();
    await collector.plan([{ status: 202, delayMs: 120 }, { status: 202, delayMs: 120 }, { status: 202, delayMs: 120 }]);
    for (let i = 0; i < 1400; i++) q.add("logs", log(i));
    const runs = [s.flush(), s.flush(), s.sendRaw(JSON.stringify({ ...head, logs: [log(-1)] })), s.flush()];
    await Promise.all(runs);
    await s.drain();
    expect(collector.received.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...collector.received.map((r) => r.maxActive))).toBe(1);
  });

  it("halves a body whose JSON is too long and sends the rest after it", async () => {
    const { q, s } = make();
    for (let i = 0; i < 500; i++) q.add("logs", log(i, "y".repeat(6000)));
    await s.drain();
    const sizes = collector.received.map((r) => Buffer.byteLength(r.text));
    expect(sizes.length).toBeGreaterThan(1);
    for (const r of collector.received) {
      expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(JSON_MAX);
      expect(r.rawLength).toBeLessThanOrEqual(COLLECTOR_BODY_MAX);
    }
    // no needless splitting: every request but the last carries at least half of what one may
    for (const n of sizes.slice(0, -1)) expect(n).toBeGreaterThan(JSON_MAX / 2);
    expect(collector.all("logs")).toHaveLength(500);
  });

  it("text that does not compress and text outside ASCII stay within the collector's limits (1 MiB sent, 4 MiB decoded)", async () => {
    const { q, s } = make();
    // 400 lines of 4,200 random CJK characters each: 1.7 million characters, 5 MB as UTF-8, about 2.5 MB gzipped
    let seed = 7;
    const cjk = (n: number): string => {
      let out = "";
      for (let i = 0; i < n; i++) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        out += String.fromCharCode(0x4e00 + (seed % 20_000));
      }
      return out;
    };
    for (let i = 0; i < 400; i++) q.add("logs", log(i, cjk(4200)));
    expect(await s.drain()).toBe(true);
    for (const r of collector.received) {
      expect(r.rawLength).toBeLessThanOrEqual(COLLECTOR_BODY_MAX);
      expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(COLLECTOR_DECODED_MAX);
    }
    expect(collector.all("logs")).toHaveLength(400);
  });

  it("the body sent at the end of the process carries the crash first and one crashed session", () => {
    const { q, s } = make();
    q.add("errors", { type: "Error", message: "earlier", level: "error", handled: true, frames: [], ts: 1 });
    q.session("ok", 3);
    const json = s.last({ type: "Error", message: "boom", level: "fatal", handled: false, frames: [], ts: 2 }, true)!;
    const b = JSON.parse(json);
    expect(b.errors.map((e: { message: string }) => e.message)).toEqual(["boom", "earlier"]);
    expect(b.sessions).toEqual(expect.arrayContaining([{ status: "ok", count: 3, ts: expect.any(Number) }, { status: "crashed", count: 1, ts: expect.any(Number) }]));
    expect(s.last(null, false)).toBeNull();
  });
});

describe("PROTOCOL 3: back-off, one retry, the breaker", () => {
  it("429 drops what is held and waits for retry-after", async () => {
    const { q, t, s, clock } = make();
    await collector.plan([{ status: 429, headers: { "retry-after": "30" } }]);
    for (let i = 0; i < 10; i++) q.add("logs", log(i));
    await s.drain();
    expect(collector.received.length).toBe(1);
    expect(q.size()).toBe(0);
    expect(s.pending()).toBe(false);
    expect(t.pausedUntil).toBe(clock.now() + 30_000);
    q.add("logs", log(99));
    await s.flush();
    expect(collector.received.length).toBe(1);
    clock.advance(30_000);
    await s.flush();
    expect(collector.received.length).toBe(2);
    expect(collector.received[1]!.body.logs).toEqual([log(99)]);
  });

  it("429 without retry-after waits 60 s", async () => {
    const { q, t, s, clock } = make();
    await collector.plan([{ status: 429 }]);
    q.add("logs", log(1));
    await s.flush();
    expect(t.pausedUntil).toBe(clock.now() + 60_000);
  });

  it("503 waits for retry-after, then retries the same body once, and never a second time", async () => {
    const { q, s, clock } = make();
    await collector.plan([{ status: 503, headers: { "retry-after": "5" } }, { status: 202 }]);
    q.add("logs", log(1));
    await s.flush();
    expect(s.pending()).toBe(true);
    await s.flush();
    expect(collector.received.length).toBe(1);
    clock.advance(5000);
    await s.flush();
    expect(collector.received.length).toBe(2);
    expect(collector.received[1]!.text).toBe(collector.received[0]!.text);
    expect(s.pending()).toBe(false);

    await collector.plan([{ status: 503 }, { status: 503 }]);
    q.add("logs", log(2));
    await s.flush();
    clock.advance(10_000);
    await s.flush();
    clock.advance(10_000);
    await s.flush();
    expect(collector.received.length).toBe(4);
    expect(s.pending()).toBe(false);
  });

  it("a network error retries once after a second", async () => {
    const { q, s, clock } = make();
    await collector.plan([{ destroy: true }]);
    q.add("logs", log(1));
    await s.flush();
    expect(s.pending()).toBe(true);
    clock.advance(1000);
    await s.flush();
    expect(collector.received.length).toBe(2);
    expect(collector.received[1]!.status).toBe(202);
    expect(s.pending()).toBe(false);
  });

  it("stops after 3 failures in a row until the cool-down ends; a success starts over", async () => {
    const { q, t, s, clock, debug } = make();
    await collector.plan([{ status: 500 }, { status: 500 }, { status: 500 }]);
    q.add("logs", log(1));
    await s.flush();
    clock.advance(1000);
    await s.flush();
    q.add("logs", log(2));
    clock.advance(1000);
    await s.flush();
    expect(collector.received.length).toBe(3);
    expect(t.failures).toBe(3);
    expect(t.accepting()).toBe(false);
    expect(t.ready()).toBe(false);
    expect(q.size()).toBe(0);
    expect(debug.some((d) => d.includes("sending stops"))).toBe(true);
    clock.advance(BREAK_MS);
    expect(t.accepting()).toBe(true);
    q.add("logs", log(3));
    await s.flush();
    expect(collector.received.length).toBe(4);
    expect(t.failures).toBe(0);
  });

  it("a refused key (403) drops what is held and waits an hour; a 400 drops one batch", async () => {
    const { q, t, s, clock } = make();
    await collector.plan([{ status: 403 }]);
    q.add("logs", log(1));
    await s.flush();
    expect(t.pausedUntil).toBe(clock.now() + 3_600_000);
    expect(q.size()).toBe(0);

    const m = make();
    await collector.reset();
    await collector.plan([{ status: 400 }]);
    for (let i = 0; i < 600; i++) m.q.add("logs", log(i));
    await m.s.drain();
    expect(collector.received.length).toBe(2);
    expect((collector.received[1]!.body.logs as unknown[]).length).toBe(100);
  });

  it("reads retry-after as seconds or a date, at most an hour", () => {
    const now = Date.parse("2026-12-05T10:00:00Z");
    expect(retryAfterMs("120", now)).toBe(120_000);
    expect(retryAfterMs("Sat, 05 Dec 2026 10:00:30 GMT", now)).toBe(30_000);
    expect(retryAfterMs("999999", now)).toBe(3_600_000);
    expect(retryAfterMs("soon", now)).toBeUndefined();
    expect(retryAfterMs(null, now)).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------ requests over node:http

/** Every `uncaughtException` and `unhandledRejection` while these tests run: there must be none. */
const uncaught: unknown[] = [];
const onUncaught = (e: unknown): void => {
  uncaught.push(e);
};
beforeAll(() => {
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);
});
afterAll(() => {
  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUncaught);
});

const servers: Served[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});
const app = async (handler: http.RequestListener): Promise<Served> => {
  const s = await serve(handler);
  servers.push(s);
  return s;
};

/** A transport of its own (no failures counted yet), to `url`, with its debug lines. */
function single(url = `${collector.url}/v1/ingest`, timeoutMs = 2000) {
  const clock = testClock();
  const debug: string[] = [];
  const t = new Transport({ url, key: KEY, now: clock.now, timeoutMs, debug: (m) => debug.push(m), quiet: (fn) => fn() });
  return { t, clock, debug };
}

const BODY = JSON.stringify({ ...head, logs: [log(1)] });
/** Lets late events (a socket's close, an error after the outcome) fire before the test looks for them. */
const later = (ms = 60) => new Promise((r) => setTimeout(r, ms));
/** Sends one body and times it. */
async function timed(t: Transport, json = BODY): Promise<{ out: Outcome; ms: number }> {
  const t0 = performance.now();
  const out = await t.post(json);
  return { out, ms: performance.now() - t0 };
}

describe("PROTOCOL 3: every answer over node:http and what it means", () => {
  it("maps each status to its outcome and its wait; a redirect is not followed", async () => {
    const cases: [number, Outcome, number][] = [
      [200, "sent", 0],
      [202, "sent", 0],
      [204, "sent", 0],
      [301, "drop", 0],
      [307, "drop", 0],
      [400, "drop", 0],
      [404, "drop", 0],
      [413, "drop", 0],
      [401, "dropAll", 3_600_000],
      [403, "dropAll", 3_600_000],
      [429, "dropAll", 60_000],
      [500, "retry", 1000],
      [502, "retry", 1000],
      [504, "retry", 1000],
      [503, "retry", 10_000],
    ];
    await collector.plan(cases.map(([status]) => ({ status, headers: status >= 300 && status < 400 ? { location: `${collector.url}/v1/elsewhere` } : {} })));
    for (const [status, want, waitMs] of cases) {
      const { t, clock } = single();
      const before = clock.now();
      expect([status, await t.post(BODY)]).toEqual([status, want]);
      expect([status, t.pausedUntil === 0 ? 0 : t.pausedUntil - before]).toEqual([status, waitMs]);
      expect(t.failures).toBe(want === "retry" ? 1 : 0);
    }
    // one request per case: the 3xx answers' locations were never asked for
    expect(collector.received.map((r) => r.path)).toEqual(cases.map(() => "/v1/ingest"));
    expect(collector.received.map((r) => r.status)).toEqual(cases.map(([status]) => status));
  });

  it("reads retry-after from the answer's headers: seconds or an HTTP date", async () => {
    const { clock } = single();
    const date = (ms: number) => new Date(clock.now() + ms).toUTCString();
    const cases: [number, string, Outcome, number][] = [
      [429, "17", "dropAll", 17_000],
      [429, date(45_000), "dropAll", 45_000],
      [503, "7", "retry", 7000],
      [503, date(12_000), "retry", 12_000],
      [429, "not a time", "dropAll", 60_000],
      [503, "999999", "retry", 3_600_000],
    ];
    await collector.plan(cases.map(([status, after]) => ({ status, headers: { "retry-after": after } })));
    for (const [status, after, want, waitMs] of cases) {
      const { t, clock: c } = single();
      expect([after, await t.post(BODY)]).toEqual([after, want]);
      expect([after, t.pausedUntil - c.now()]).toEqual([after, waitMs]);
    }
  });

  it("a collector that never answers: the request ends at its time limit, as a network error, and is destroyed", async () => {
    let closedAt = 0;
    const s = await app((req) => {
      req.resume();
      req.socket.once("close", () => (closedAt = performance.now()));
    });
    const { t, debug } = single(`${s.url}/v1/ingest`, 300);
    const { out, ms } = await timed(t);
    expect(out).toBe("retry");
    expect(debug.at(-1)).toContain("could not reach the collector (TimeoutError)");
    expect(ms).toBeGreaterThanOrEqual(280);
    expect(ms).toBeLessThan(1500);
    await later();
    expect(closedAt).toBeGreaterThan(0);
    expect(uncaught).toEqual([]);
  });

  it("an answer whose body never ends: the request ends at its time limit and counts by its status", async () => {
    let closed = 0;
    const s = await app((req, res) => {
      req.resume();
      req.socket.once("close", () => closed++);
      const status = req.url === "/busy" ? 503 : 202;
      res.writeHead(status, { "content-type": "application/json", "content-length": "1000", ...(status === 503 ? { "retry-after": "5" } : {}) });
      res.write('{"ok":');
    });
    const ok = single(`${s.url}/v1/ingest`, 300);
    const a = await timed(ok.t);
    expect(a.out).toBe("sent");
    expect(a.ms).toBeGreaterThanOrEqual(280);
    expect(a.ms).toBeLessThan(1500);
    const busy = single(`${s.url}/busy`, 300);
    const b = await timed(busy.t);
    expect(b.out).toBe("retry");
    expect(busy.t.pausedUntil - busy.clock.now()).toBe(5000);
    expect(b.ms).toBeLessThan(1500);
    await later();
    // both connections were cut at the limit, not left open
    expect(closed).toBe(2);
    expect(uncaught).toEqual([]);
  });

  it("a socket destroyed in the middle of the answer: its status counts; destroyed before any answer: a network error", async () => {
    const s = await app((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(req.url === "/cut-503" ? 503 : 202, { "content-type": "application/json", "content-length": "1000" });
        res.write('{"ok":');
        setTimeout(() => req.socket.destroy(), 30);
      });
    });
    expect(await single(`${s.url}/v1/ingest`).t.post(BODY)).toBe("sent");
    const cut = single(`${s.url}/cut-503`);
    expect(await cut.t.post(BODY)).toBe("retry");
    expect(cut.t.pausedUntil - cut.clock.now()).toBe(10_000);

    await collector.plan([{ destroy: true }]);
    const gone = single();
    expect(await gone.t.post(BODY)).toBe("retry");
    expect(gone.debug.at(-1)).toMatch(/could not reach the collector \(ECONNRESET\)/);
    expect(gone.t.pausedUntil - gone.clock.now()).toBe(1000);
    await later();
    expect(uncaught).toEqual([]);
  });

  it("a refused connection and a TLS error are network errors", async () => {
    const port = await closedPort();
    const refused = single(`http://127.0.0.1:${port}/v1/ingest`);
    expect(await refused.t.post(BODY)).toBe("retry");
    expect(refused.debug.at(-1)).toContain("could not reach the collector (ECONNREFUSED)");
    // https to a server that speaks plain HTTP: the TLS handshake fails
    const plain = await app((req, res) => {
      req.resume();
      res.end("not tls");
    });
    const tls = single(`https://127.0.0.1:${plain.port}/v1/ingest`);
    expect(await tls.t.post(BODY)).toBe("retry");
    expect(tls.debug.at(-1)).toMatch(/could not reach the collector \([A-Za-z0-9_]+\)/);
    await later();
    expect(uncaught).toEqual([]);
  });

  it("a request settles once with the first thing that decides it", async () => {
    const s = await app((req, res) => {
      req.resume();
      res.writeHead(429, { "retry-after": "3", "content-length": "10" });
      res.write("{");
      setTimeout(() => req.socket.destroy(), 20);
    });
    // the status came first; the cut that follows, the request's close and the time limit change nothing
    expect(await postHttp(`${s.url}/v1/ingest`, { "content-type": "application/json" }, "{}", 200)).toEqual({ status: 429, after: "3" });
    expect(await postHttp(`http://127.0.0.1:${await closedPort()}/`, {}, "{}", 200)).toEqual({ failed: "ECONNREFUSED" });
    expect(await postHttp("not a url", {}, "{}", 200)).toEqual({ failed: "ERR_INVALID_URL" });
    await later(250);
    expect(uncaught).toEqual([]);
  });

  /** A server that answers as soon as it accepts (`answer` gets the socket) and never reads what is sent. */
  const answersFirst = async (answer: (sock: net.Socket) => void) => {
    const peers: net.Socket[] = [];
    const server = net.createServer({ pauseOnConnect: true }, (sock) => {
      peers.push(sock);
      sock.on("error", () => undefined);
      answer(sock);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return {
      port: (server.address() as net.AddressInfo).port,
      close: async () => {
        for (const p of peers) p.destroy();
        await new Promise<void>((r) => server.close(() => r()));
      },
    };
  };
  // far more than the kernel's buffers take from a peer that does not read: the write cannot finish
  const big = Buffer.alloc(32 * 1024 * 1024, 120);

  it("an answer that ends while the body is still being written cuts the request at once", async () => {
    // a 401 at once, and the connection kept open for ever
    const early = await answersFirst((sock) => sock.write("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n"));
    const port = early.port;
    const made: net.Socket[] = [];
    // what the client still had to write when the answer came in, and when its socket closed
    let unsentAtAnswer = -1;
    let closedAt = 0;
    const onSocket = (m: unknown) => {
      const sock = (m as { socket: net.Socket }).socket;
      made.push(sock);
      sock.once("data", () => (unsentAtAnswer = sock.writableLength));
      sock.once("close", () => (closedAt = performance.now()));
    };
    dc.subscribe("net.client.socket", onSocket);
    try {
      const t0 = performance.now();
      const reply = await postHttp(`http://127.0.0.1:${port}/v1/ingest`, {}, big, 3000);
      dc.unsubscribe("net.client.socket", onSocket);
      expect(reply).toEqual({ status: 401, after: null });
      expect(made.length).toBe(1);
      expect(unsentAtAnswer).toBeGreaterThan(0);
      // cut at the answer, long before the 3 s limit (it was never cut before: the process could not end)
      await waitFor(() => (closedAt ? true : undefined), 2500).catch(() => undefined);
      expect(made[0]!.destroyed).toBe(true);
      expect(closedAt - t0).toBeGreaterThan(0);
      expect(closedAt - t0).toBeLessThan(1500);
    } finally {
      dc.unsubscribe("net.client.socket", onSocket);
      await early.close();
    }
    await later();
    expect(uncaught).toEqual([]);
  });

  it("a peer that answers first and then closes while the body is still being written never ends the app (EPIPE)", async () => {
    // a whole 401 at once, then the connection closed (with FIN, or cut 100 ms later): the client's next write fails
    const peers = [await answersFirst((sock) => sock.end("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")), await answersFirst((sock) => {
      sock.write("HTTP/1.1 413 Payload Too Large\r\ncontent-length: 2\r\n\r\n{}");
      setTimeout(() => sock.destroy(), 100);
    })];
    try {
      expect(await postHttp(`http://127.0.0.1:${peers[0]!.port}/v1/ingest`, {}, big, 3000)).toEqual({ status: 401, after: null });
      expect(await postHttp(`http://127.0.0.1:${peers[1]!.port}/v1/ingest`, {}, big, 3000)).toEqual({ status: 413, after: null });
      // past the cut and the write that fails after it
      await later(400);
      // through the transport (a body the kernel takes whole): a 413 drops the batch, and nothing else happens
      const cut = single(`http://127.0.0.1:${peers[1]!.port}/v1/ingest`, 3000);
      expect(await cut.t.post(JSON.stringify({ ...head, logs: [log(1, "q".repeat(GZIP_FROM))] }))).toBe("drop");
      await later(400);
    } finally {
      for (const p of peers) await p.close();
    }
    expect(uncaught).toEqual([]);
  });
});

describe("PROTOCOL 1: the SDK's requests use an agent of their own", () => {
  /** A server that answers 202 after reading the body, and the `connection` header of each request. */
  const sink = async () => {
    const seen: string[] = [];
    const s = await app((req, res) => {
      seen.push(String(req.headers.connection));
      req.resume();
      req.on("end", () => res.writeHead(202).end("{}"));
    });
    s.server.keepAliveTimeout = 60_000;
    return { s, seen };
  };
  /** An app's own GET through http.globalAgent, timed. */
  const appGet = (url: string) =>
    new Promise<number>((resolve, reject) => {
      const t0 = performance.now();
      http
        .get(url, (res) => {
          res.resume();
          res.on("end", () => resolve(performance.now() - t0));
        })
        .on("error", reject);
    });

  it("kept alive, and never a socket in the app's pool: an app that caps maxTotalSockets is not delayed", async () => {
    const { s, seen } = await sink();
    const other = await app((req, res) => {
      req.resume();
      res.end("ok");
    });
    const savedMax = http.globalAgent.maxTotalSockets;
    http.globalAgent.maxTotalSockets = 1;
    try {
      expect(await single(`${s.url}/v1/ingest`).t.post(BODY)).toBe("sent");
      expect(seen).toEqual(["keep-alive"]);
      // the SDK's kept-alive socket to the collector is not one of the global agent's
      const names = [...Object.keys(http.globalAgent.sockets), ...Object.keys(http.globalAgent.freeSockets)];
      expect(names.filter((n) => n.includes(`:${s.port}:`))).toEqual([]);
      // the app's one allowed socket is free for its own request to another host (it waited for the SDK's idle
      // socket to be dropped, 5 s, while that socket was in the global agent)
      expect(await appGet(`${other.url}/api`)).toBeLessThan(1000);
    } finally {
      http.globalAgent.maxTotalSockets = savedMax;
    }
  });

  it("one kept-alive socket for many requests, with no listener left on it from each", async () => {
    const { s, seen } = await sink();
    const made: net.Socket[] = [];
    const onSocket = (m: unknown) => made.push((m as { socket: net.Socket }).socket);
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name);
    process.on("warning", onWarning);
    dc.subscribe("net.client.socket", onSocket);
    const counts: number[] = [];
    try {
      for (let i = 0; i < 15; i++) {
        expect(await single(`${s.url}/v1/ingest`).t.post(BODY)).toBe("sent");
        await later(5);
        counts.push(made[0]!.listenerCount("error"));
      }
    } finally {
      dc.unsubscribe("net.client.socket", onSocket);
      process.off("warning", onWarning);
    }
    expect(made.length).toBe(1);
    expect(seen.length).toBe(15);
    // the same listeners on the idle socket after the 15th request as after the first
    expect(new Set(counts).size).toBe(1);
    expect(warnings).toEqual([]);
  });

  it("a plain agent the app put on http.globalAgent is not used; an agent of another kind (a proxy agent) is", async () => {
    const { s, seen } = await sink();
    const saved = http.globalAgent;
    // a plain http.Agent, as an app makes one for its own settings: its connections are counted on the instance
    const plain = new http.Agent({ keepAlive: false });
    let plainMade = 0;
    const create = plain.createConnection.bind(plain);
    plain.createConnection = ((...args: Parameters<http.Agent["createConnection"]>) => {
      plainMade++;
      return create(...args);
    }) as http.Agent["createConnection"];
    class Proxying extends http.Agent {
      made = 0;
      createConnection(...args: Parameters<http.Agent["createConnection"]>) {
        this.made++;
        return super.createConnection(...args);
      }
    }
    const proxy = new Proxying({ keepAlive: false });
    try {
      http.globalAgent = plain;
      expect(await single(`${s.url}/v1/ingest`).t.post(BODY)).toBe("sent");
      http.globalAgent = proxy;
      expect(await single(`${s.url}/v1/ingest`).t.post(BODY)).toBe("sent");
    } finally {
      http.globalAgent = saved;
      plain.destroy();
      proxy.destroy();
    }
    expect(plainMade).toBe(0);
    expect(proxy.made).toBe(1);
    // the SDK's own agent keeps the connection alive; the proxy agent was made without keep-alive
    expect(seen).toEqual(["keep-alive", "close"]);
  });

  it.skipIf(!hasOpenssl)("certificate checks the app turned off for its own https calls stay on for the SDK's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gc-tls-"));
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=127.0.0.1"], { stdio: "ignore", timeout: 30_000 });
    expect(made.status).toBe(0);
    // a server whose self-signed certificate nothing trusts
    const keys: string[] = [];
    const untrusted = https.createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (req, res) => {
      keys.push(String(req.headers.authorization));
      req.resume();
      req.on("end", () => res.writeHead(202).end("{}"));
    });
    await new Promise<void>((r) => untrusted.listen(0, "127.0.0.1", r));
    const url = `https://127.0.0.1:${(untrusted.address() as net.AddressInfo).port}`;
    const appGets = (): Promise<number> =>
      new Promise((resolve, reject) => {
        https
          .get(`${url}/api`, (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          })
          .on("error", reject);
      });
    const saved = https.globalAgent;
    const savedReject = saved.options.rejectUnauthorized;
    const lax = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
    const outs: { out: Outcome; why: string | undefined }[] = [];
    try {
      // the two shortcuts an app takes: a new global agent, or the option set on Node's own
      https.globalAgent = lax;
      expect(await appGets()).toBe(202);
      const a = single(`${url}/v1/ingest`);
      outs.push({ out: await a.t.post(BODY), why: a.debug.at(-1) });
      https.globalAgent = saved;
      saved.options.rejectUnauthorized = false;
      expect(await appGets()).toBe(202);
      const b = single(`${url}/v1/ingest`);
      outs.push({ out: await b.t.post(BODY), why: b.debug.at(-1) });
    } finally {
      https.globalAgent = saved;
      if (savedReject === undefined) delete saved.options.rejectUnauthorized;
      else saved.options.rejectUnauthorized = savedReject;
      lax.destroy();
      untrusted.closeAllConnections();
      await new Promise<void>((r) => untrusted.close(() => r()));
    }
    for (const o of outs) {
      expect(o.out).toBe("retry");
      expect(o.why).toMatch(/could not reach the collector \((DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|ERR_TLS_CERT_ALTNAME_INVALID)\)/);
    }
    // only the app's own two requests reached the server: the SDK's key never did
    expect(keys).toEqual(["undefined", "undefined"]);
  });
});

describe("PROTOCOL 2.2: the SDK's own requests are not the app's", () => {
  it("never a span, never a traceparent, never a session or a check, while the app's own request is all of these", async () => {
    const ingests: { headers: http.IncomingHttpHeaders; body: Record<string, unknown[]> }[] = [];
    const appHeaders: http.IncomingHttpHeaders[] = [];
    // one server for the app and the collector, in this process, so the SDK's server hooks see both
    const s = await app((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("end", () => {
        if (req.url === "/v1/ingest") {
          const raw = Buffer.concat(parts);
          ingests.push({ headers: req.headers, body: JSON.parse((req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8")) });
          // held past RequestStalled's threshold: were it counted as the app's request, it would be reported
          setTimeout(() => res.writeHead(202).end("{}"), 250);
        } else {
          appHeaders.push(req.headers);
          setTimeout(() => res.end("ok"), req.url === "/slow" ? 250 : 0);
        }
      });
    });
    const client = init(
      { key: KEY, endpoint: s.url, flushMs: 60_000, tracesSampleRate: 1, checks: { EventLoopBlocked: false, HeapGrowing: false, RequestStalled: { afterMs: 100 } } },
      { tickMs: 20, spoolDir: mkdtempSync(join(tmpdir(), "gc-quiet-")) },
    );
    const get = (path: string) =>
      new Promise<void>((resolve, reject) => {
        http
          .get(`${s.url}${path}`, (res) => {
            res.resume();
            res.on("end", () => resolve());
          })
          .on("error", reject);
      });
    // Node announces http.request calls before their headers are written from 22.12 (and 20.x has no such channel):
    // only then does the app's own request get a traceparent
    let announced = false;
    const created = () => (announced = true);
    dc.subscribe("http.client.request.created", created);
    try {
      expect(client.active).toBe(true);
      await get("/app");
      await get("/slow");
      dc.unsubscribe("http.client.request.created", created);
      logger.info("first");
      expect(await client.flush(3000)).toBe(true);
      // a gzipped body next, then a small one: what the hooks saw while each request before it was held
      for (let i = 0; i < 60; i++) logger.info(`second ${i} ${"z".repeat(40)}`);
      expect(await client.flush(3000)).toBe(true);
      logger.info("third");
      expect(await client.flush(3000)).toBe(true);
    } finally {
      dc.unsubscribe("http.client.request.created", created);
      await client.close();
    }
    const all = <T>(k: string) => ingests.flatMap((r) => (r.body[k] ?? []) as T[]);
    expect(ingests.length).toBe(3);
    expect(ingests[1]!.headers["content-encoding"]).toBe("gzip");
    for (const r of ingests) {
      expect(r.headers.traceparent).toBeUndefined();
      expect(r.headers["user-agent"]).toMatch(/^genclass-node\//);
    }
    // the app's requests: a traceparent (a private host) where Node allows it, a client and a server span each, a
    // session each
    const tp = announced ? expect.stringMatching(/^00-[0-9a-f]{32}-/) : undefined;
    expect(appHeaders.map((h) => h.traceparent)).toEqual([tp, tp]);
    const spans = all<{ kind: string; name: string; attrs?: { route?: string } }>("spans");
    expect(spans.map((sp) => `${sp.kind} ${sp.attrs?.route}`).sort()).toEqual(["client /app", "client /slow", "server /app", "server /slow"]);
    expect(spans.filter((sp) => sp.name.includes("/v1/ingest"))).toEqual([]);
    expect(all<{ count: number }>("sessions").reduce((n, x) => n + x.count, 0)).toBe(2);
    // the check ran: the app's slow request is reported, the SDK's held requests are not
    expect(all<{ type: string; route?: string }>("errors").map((e) => `${e.type} ${e.route}`)).toEqual(["RequestStalled /slow"]);
    expect(uncaught).toEqual([]);
  });
});

describe("PROTOCOL 1: an idle kept-alive socket never keeps the process alive", () => {
  it("a script that sends one batch and closes the client ends by itself, at once", async () => {
    const seen: string[] = [];
    const s = await app((req, res) => {
      seen.push(String(req.headers.connection));
      req.resume();
      req.on("end", () => res.writeHead(202, { "content-type": "application/json" }).end("{}"));
    });
    // the server would keep the connection a minute; the SDK's agent drops an idle socket after 5 s
    s.server.keepAliveTimeout = 60_000;
    const dist = pathToFileURL(fileURLToPath(new URL("../dist/index.js", import.meta.url))).href;
    const spoolDir = mkdtempSync(join(tmpdir(), "gc-exit-"));
    const code = [
      `import { init, logger } from ${JSON.stringify(dist)};`,
      `const c = init({ key: ${JSON.stringify(KEY)}, endpoint: ${JSON.stringify(s.url)}, flushMs: 60000, checks: false }, { spoolDir: ${JSON.stringify(spoolDir)} });`,
      `logger.info("one line");`,
      `const sent = await c.flush(3000);`,
      `const closed = await c.close(1000);`,
      `process.stdout.write(JSON.stringify({ sent, closed }) + "\\n");`,
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let printedAt = 0;
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (!printedAt && out.includes("\n")) printedAt = performance.now();
    });
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    const exit = await new Promise<{ code: number | null; at: number }>((resolve) => {
      const kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.on("exit", (c) => {
        clearTimeout(kill);
        resolve({ code: c, at: performance.now() });
      });
    });
    expect(err).toBe("");
    expect(JSON.parse(out)).toEqual({ sent: true, closed: true });
    expect(exit.code).toBe(0);
    // kept alive (the request asked for it), yet the process ended well before the agent's 5 s idle limit
    expect(seen).toEqual(["keep-alive"]);
    expect(exit.at - printedAt).toBeLessThan(2000);
  });
});
