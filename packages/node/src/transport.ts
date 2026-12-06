// Sending records to the collector: POST <endpoint>/v1/ingest in `genclass-ingest/1` (docs/platform/PROTOCOL.md).
//
// Invariants:
// - One request in flight at a time. A body over GZIP_FROM bytes is gzipped off the main thread (zlib's pool).
// - A request is retried at most once. 429 drops what is held and waits for `retry-after` (60 s without one);
//   503 waits for `retry-after` (10 s without one) and then retries once; a network error or another 5xx retries
//   once after a second. 401 and 403 (the key is refused) drop what is held and wait an hour.
// - After FAILURES_MAX failed requests in a row, sending stops and new records are not kept for a cool-down
//   (BREAK_MS, doubling up to BREAK_MAX_MS); the first request after it decides whether sending goes on.
// - Every request has a time limit on the whole of it, the answer's body included: at `timeoutMs` the request is
//   destroyed (its socket too, a connect still under way included) and the outcome is decided. An answer whose status
//   arrived counts by that status even when its body never ends or its socket is cut; no status is a network error.
//   The limit stays until the request lets go of its socket (back to the agent, or destroyed), not only until the
//   outcome is known, and an answer that ends while the body is still being written (a server that answers first and
//   stops reading) cuts the request at once: no socket is ever left writing to a peer that does not read.
// - The SDK's own requests are made in a context the tracing hooks skip (`quiet`): no span, no `traceparent`, and
//   the server hook skips their user agent, so a process that is its own collector never counts them either.
// - Nothing here throws to its caller: a failure is an outcome. The request and its answer each have an `error`
//   listener from before anything can fail, and the request's socket one while the request holds it, so a reset
//   socket, a TLS error, a destroyed answer or a write to a peer that closed never reaches the app as an unhandled
//   `error` event, and each request settles exactly once.
//
// How a request is made: node:http or node:https (by the URL's protocol, each loaded at its first request), not the
// global `fetch`, so a process that never calls `fetch` itself does not load undici for the SDK; undici costs far more
// resident memory than node:http (CHANGELOG has what was measured). So:
// - The request goes through the SDK's own agent for its protocol, made at the first request with the options of
//   Node's global agent (keep-alive, `lifo`, an idle socket dropped after 5 s) and its `proxyEnv` (NODE_USE_ENV_PROXY),
//   never through the app's pool: the SDK's socket never takes a place under the `maxSockets` or `maxTotalSockets`
//   the app set, and TLS options the app gave its own agent (`rejectUnauthorized: false`, a CA) never apply to the
//   SDK's key and records. An agent unrefs an idle socket, so a kept-alive connection never keeps the process alive.
// - One exception: when the app replaced `http.globalAgent` or `https.globalAgent` with an agent of another kind (a
//   proxy agent, which is never a plain `http.Agent` or `https.Agent`), that agent is used, with all its settings,
//   TLS included. undici's `setGlobalDispatcher` no longer applies to the SDK's own requests.
// - Redirects are not followed (fetch followed them): the collector never redirects, so a 3xx is an answer like any
//   other status that is not handled below, and the batch is dropped.
// - `postDetached` and the sends of sync.ts (a worker thread, only when the process is about to end) still use the
//   worker's `fetch`, which follows a redirect: there a 3xx is followed, and its last answer counts.

import type { Agent, AgentOptions, ClientRequest, IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { gzip } from "node:zlib";
import { errorCode } from "./http.js";
import { body as bodyOf, emptyBatch, type Batch, type ErrorRecord, type Head } from "./records.js";
import type { Queue } from "./queue.js";
import { sendDetached } from "./sync.js";
import { SDK } from "./version.js";

/** Bodies larger than this many bytes are gzipped. */
export const GZIP_FROM = 1024;
/**
 * A body is split until its JSON is at most this many UTF-8 bytes. The collector takes 1 MiB as sent and 4 MiB
 * decoded; gzip never grows a body by more than about 0.03% plus a header, so a body of 1 MiB less 4 KiB is within
 * both limits whatever it holds (text that does not compress, text outside ASCII), and within the spool's FILE_MAX.
 */
export const JSON_MAX = 1024 * 1024 - 4096;

/** A body's length in UTF-8 bytes. */
export const bytesOf = (json: string): number => Buffer.byteLength(json, "utf8");
export const FAILURES_MAX = 3;
export const BREAK_MS = 60_000;
export const BREAK_MAX_MS = 15 * 60_000;
const PAUSE_MAX_MS = 3_600_000;
/** Requests one flush may make. */
const ROUNDS_MAX = 10;

export type Outcome = "sent" | "retry" | "drop" | "dropAll";

export interface TransportOptions {
  url: string;
  key: string;
  now: () => number;
  timeoutMs: number;
  debug: (msg: string) => void;
  /** Runs `fn` in the SDK's own context, so its request is not traced. */
  quiet: <T>(fn: () => T) => T;
}

/** `retry-after` in milliseconds: delta seconds or an HTTP date; undefined when it is neither. */
export function retryAfterMs(v: string | null, now: number): number | undefined {
  if (!v) return undefined;
  const s = v.trim();
  if (/^\d{1,9}$/.test(s)) return Math.min(Number(s) * 1000, PAUSE_MAX_MS);
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, Math.min(t - now, PAUSE_MAX_MS)) : undefined;
}

const gzipAsync = (data: string): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    gzip(data, (err, out) => (err ? reject(err) : resolve(out)));
  });

/** What one request came to: the answer's status and `retry-after`, or why there was no answer. */
export type Reply = { status: number; after: string | null } | { failed: string };

/**
 * The part of node:http and node:https used here. `request` and `globalAgent` are read at each call, as an app's own
 * call reads them.
 */
interface HttpModule {
  request(url: URL, options: { method: string; headers: Record<string, string>; agent: Agent }): ClientRequest;
  Agent: new (options: AgentOptions & { scheduling?: "fifo" | "lifo"; proxyEnv?: unknown }) => Agent;
  globalAgent: unknown;
}

/** The `error` listener a request puts on its socket while it holds it (see postHttp). */
const ignore = (): void => undefined;

/** The SDK's own agent for each protocol, and the global agent's `proxyEnv` it was made with. */
const own = new Map<string, { agent: Agent; proxyEnv: unknown }>();

/**
 * The agent of the SDK's requests for `protocol` (see the header): the app's global agent when the app replaced it
 * with an agent of another kind (a proxy agent), else the SDK's own, made with the options of Node's global agent and
 * its `proxyEnv`, and made again when that `proxyEnv` changes (the app put a new plain agent there).
 */
function agentFor(mod: HttpModule, protocol: string): Agent {
  const g = mod.globalAgent;
  const isAgent = typeof g === "object" && g !== null && typeof (g as { addRequest?: unknown }).addRequest === "function";
  if (isAgent && Object.getPrototypeOf(g) !== mod.Agent.prototype) return g as Agent;
  const proxyEnv = isAgent ? (g as { options?: { proxyEnv?: unknown } }).options?.proxyEnv : undefined;
  const had = own.get(protocol);
  if (had && had.proxyEnv === proxyEnv) return had.agent;
  // the agent it replaces is not destroyed: its idle socket is unref'd and dropped after 5 s
  const agent = new mod.Agent({ keepAlive: true, scheduling: "lifo", timeout: 5000, ...(proxyEnv ? { proxyEnv } : {}) });
  own.set(protocol, { agent, proxyEnv });
  return agent;
}

/**
 * node:http and node:https, each loaded at its first request, so an SDK that sends nothing (no key) loads neither:
 * `process.getBuiltinModule` (Node 20.16 and 22.3 on, the same in the ES module and CommonJS builds), else `import()`.
 */
let httpMod: Promise<HttpModule> | null = null;
let httpsMod: Promise<HttpModule> | null = null;
const httpModule = (protocol: string): Promise<HttpModule> => {
  const tls = protocol === "https:";
  const had = tls ? httpsMod : httpMod;
  if (had) return had;
  const load = async (): Promise<HttpModule> => {
    const get = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    const m = typeof get === "function" ? get.call(process, tls ? "node:https" : "node:http") : undefined;
    if (typeof (m as Partial<HttpModule> | undefined)?.request === "function" && typeof (m as Partial<HttpModule>).Agent === "function") return m as HttpModule;
    return (tls ? (await import("node:https")).default : (await import("node:http")).default) as unknown as HttpModule;
  };
  const p = load();
  // a load that failed is tried again at the next request
  p.catch(() => {
    if (tls) httpsMod = null;
    else httpMod = null;
  });
  if (tls) httpsMod = p;
  else httpMod = p;
  return p;
};

/**
 * POSTs `body` to `url` with node:http or node:https (the agent of `agentFor`) and resolves once with what came of it;
 * never rejects. The answer is read to its end (and dropped) so its socket goes back to the agent. At `timeoutMs`
 * after the start the request is destroyed if it still holds its socket, whether or not the outcome is known: an
 * answer whose status had arrived counts by that status, else the reply is `TimeoutError`. An answer that ends while
 * the body is still being written destroys the request at once. `run` wraps the request's creation and its start (the
 * SDK's quiet context).
 */
export async function postHttp(url: string, headers: Record<string, string>, body: Buffer | string, timeoutMs: number, run: <T>(fn: () => T) => T = (fn) => fn()): Promise<Reply> {
  let u: URL;
  let mod: HttpModule;
  try {
    u = new URL(url);
    mod = await httpModule(u.protocol);
  } catch (e) {
    return { failed: errorCode(e) };
  }
  return new Promise<Reply>((resolve) => {
    let req: ClientRequest | null = null;
    let res: IncomingMessage | null = null;
    let answer: { status: number; after: string | null } | null = null;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    // the time limit is not cleared here: it stays until the request lets go of its socket (its `close`)
    const settle = (r: Reply): void => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const destroy = (): void => {
      try {
        res?.destroy();
        req?.destroy();
      } catch {
        /* already gone */
      }
    };
    // once the status is known, every way the exchange ends counts by it
    const ended = (): void => settle(answer ?? { failed: "closed" });
    const failed = (e: unknown): void => settle(answer ?? { failed: errorCode(e) });
    try {
      const n = typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.length;
      timer = setTimeout(() => {
        settle(answer ?? { failed: "TimeoutError" });
        destroy();
      }, Math.max(1, timeoutMs));
      // the request's socket keeps the process alive while it is open; the timer never does
      timer.unref();
      const agent = agentFor(mod, u.protocol);
      run(() => {
        const r = mod.request(u, { method: "POST", headers: { ...headers, "content-length": String(n) }, agent });
        req = r;
        // the answer is over: when the body is still being written (the server answered first and does not read
        // it), the socket can never go back to the agent and would wait on the peer for ever, so it is cut now
        const over = (): void => {
          ended();
          if (!r.writableFinished) destroy();
        };
        // listeners first: nothing the request, its socket or its answer emits can go unhandled
        r.on("error", failed);
        // the socket too: Node takes its own listener off a socket it hands back to the agent, and a write that failed
        // on it (EPIPE: the answer ended while the body was still being written, then the peer closed) can hand it
        // back already destroyed with its `error` event still to come, which with no listener would end the app.
        // Taken off when the request lets go of a socket that is still open (back to the agent), so listeners never
        // pile up on a kept-alive socket; a destroyed one keeps it, as it is never used again.
        let held: Socket | null = null;
        let closed = false;
        r.on("socket", (s: Socket) => {
          if (closed) return;
          held = s;
          s.on("error", ignore);
        });
        r.on("close", () => {
          closed = true;
          if (held && !held.destroyed) held.removeListener("error", ignore);
          held = null;
          // the request let go of its socket (back to the agent, or destroyed): the time limit has nothing left to cut
          if (timer) clearTimeout(timer);
          ended();
        });
        r.on("response", (m: IncomingMessage) => {
          res = m;
          m.on("error", ended);
          m.on("aborted", ended);
          m.on("end", over);
          m.on("close", over);
          const ra = m.headers["retry-after"];
          answer = { status: typeof m.statusCode === "number" ? m.statusCode : 0, after: typeof ra === "string" ? ra : null };
          if (settled) m.destroy();
          else m.resume();
        });
        r.end(body);
      });
    } catch (e) {
      failed(e);
      destroy();
    }
  });
}

export class Transport {
  /** No request before this time (a 429, a 503, a refused key, a retry's wait). */
  pausedUntil = 0;
  /** No request and no new records before this time (the breaker is open). */
  openUntil = 0;
  /** Failed requests in a row. */
  failures = 0;
  private cooldown = BREAK_MS;

  constructor(private readonly o: TransportOptions) {}

  /** Whether a request may be made now. */
  ready(): boolean {
    const t = this.o.now();
    return t >= this.pausedUntil && t >= this.openUntil;
  }

  /** Whether new records are kept: false while the breaker is open. */
  accepting(): boolean {
    return this.o.now() >= this.openUntil;
  }

  /** The request's headers. The user agent lets a server running this SDK skip the SDK's own requests. */
  headers(gzipped: boolean): Record<string, string> {
    return {
      "content-type": "application/json",
      "user-agent": SDK,
      authorization: `Bearer ${this.o.key}`,
      ...(gzipped ? { "content-encoding": "gzip" } : {}),
    };
  }

  /** Sends one body (node:http or node:https, see the header) and says what came of it. */
  async post(json: string): Promise<Outcome> {
    let reply: Reply;
    try {
      const gz = bytesOf(json) > GZIP_FROM;
      const payload = gz ? await gzipAsync(json) : json;
      reply = await postHttp(this.o.url, this.headers(gz), payload, this.o.timeoutMs, this.o.quiet);
    } catch (e) {
      reply = { failed: errorCode(e) };
    }
    if ("failed" in reply) return this.failed(`could not reach the collector (${reply.failed})`, 1000);
    return this.judge(reply.status, reply.after);
  }

  /**
   * Sends one body from a worker thread that does not keep the process alive (sync.ts sendDetached): for the reports
   * an earlier process kept on disk, which a short script must not wait for. Same outcomes as `post`, but for a 3xx:
   * the worker's `fetch` follows a redirect and its last answer counts, where `post` drops the batch.
   */
  async postDetached(json: string): Promise<Outcome> {
    try {
      let gz = bytesOf(json) > GZIP_FROM;
      let payload: string | Uint8Array = json;
      if (gz) {
        try {
          payload = await gzipAsync(json);
        } catch {
          payload = json;
          gz = false;
        }
      }
      const a = await sendDetached(this.o.url, this.headers(gz), payload, this.o.timeoutMs);
      return a.status === 0 ? this.failed("could not reach the collector", 1000) : this.judge(a.status, a.after);
    } catch {
      return this.failed("could not reach the collector", 1000);
    }
  }

  /** What an answer means for sending, and the waits it sets. */
  private judge(status: number, after: string | null): Outcome {
    const now = this.o.now();
    if (status >= 200 && status < 300) {
      this.failures = 0;
      this.cooldown = BREAK_MS;
      return "sent";
    }
    if (status === 429) {
      this.pausedUntil = now + (retryAfterMs(after, now) ?? 60_000);
      this.o.debug(`the collector asked to slow down (429); held records are dropped and sending waits ${Math.round((this.pausedUntil - now) / 1000)} s`);
      return "dropAll";
    }
    if (status === 503) return this.failed("the collector is not available (503)", retryAfterMs(after, now) ?? 10_000);
    if (status >= 500) return this.failed(`the collector answered ${status}`, 1000);
    if (status === 401 || status === 403) {
      this.pausedUntil = now + PAUSE_MAX_MS;
      this.o.debug(`the collector refused the key (${status}); held records are dropped and sending waits an hour`);
      return "dropAll";
    }
    this.o.debug(`the collector answered ${status}; the batch is dropped`);
    return "drop";
  }

  private failed(why: string, waitMs: number): Outcome {
    const now = this.o.now();
    this.failures++;
    if (this.failures >= FAILURES_MAX) {
      this.openUntil = now + this.cooldown;
      this.o.debug(`${why}; ${this.failures} failures in a row, sending stops for ${Math.round(this.cooldown / 1000)} s`);
      this.cooldown = Math.min(this.cooldown * 2, BREAK_MAX_MS);
      return "dropAll";
    }
    this.pausedUntil = Math.max(this.pausedUntil, now + Math.min(waitMs, PAUSE_MAX_MS));
    this.o.debug(`${why}; the batch is tried once more`);
    return "retry";
  }
}

const KINDS = ["errors", "spans", "logs", "metrics", "checkins", "sessions"] as const;

/** Takes records from the queue and sends them, one request at a time. */
export class Sender {
  private inflight: Promise<void> | null = null;
  private retryJson: string | null = null;

  constructor(
    private readonly q: Queue,
    private readonly head: Head,
    readonly t: Transport,
    private readonly now: () => number,
  ) {}

  /** Whether records wait to be sent. */
  pending(): boolean {
    return this.retryJson !== null || this.q.size() > 0;
  }

  /** The body waiting for its one retry, handed over (the process is ending); null when there is none. */
  takeRetry(): string | null {
    const json = this.retryJson;
    this.retryJson = null;
    return json;
  }

  /** Sends what is held, unless a send is in flight (then it is that one). Never rejects. */
  flush(): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.run()
        .catch(() => undefined)
        .finally(() => {
          this.inflight = null;
        });
    }
    return this.inflight;
  }

  /**
   * Sends a body made elsewhere (a spooled crash report) in the one request slot; "paused" when sending waits.
   * `detached`: from a worker that does not keep the process alive (Transport.postDetached).
   */
  async sendRaw(json: string, detached = false): Promise<Outcome | "paused"> {
    for (let i = 0; i < 20 && this.inflight; i++) await this.inflight;
    if (this.inflight || !this.t.ready()) return "paused";
    let out: Outcome = "drop";
    const p = (detached ? this.t.postDetached(json) : this.t.post(json))
      .then((o) => {
        out = o;
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.inflight === p) this.inflight = null;
      });
    this.inflight = p;
    await p;
    return out;
  }

  /** Waits for the send in flight, then sends what is still held. true when nothing is left. */
  async drain(): Promise<boolean> {
    for (let i = 0; i < 20; i++) {
      if (this.inflight) await this.inflight;
      if (!this.pending() || !this.t.ready()) break;
      await this.flush();
    }
    return !this.pending();
  }

  private async run(): Promise<void> {
    for (let round = 0; round < ROUNDS_MAX; round++) {
      if (!this.t.ready()) return;
      const again = this.retryJson;
      this.retryJson = null;
      const json = again ?? this.next();
      if (json === null) return;
      const out = await this.t.post(json);
      // another request at once only while a whole request's worth is held; the rest waits for the next send
      if (out === "sent" || out === "drop") {
        if (this.q.full()) continue;
        return;
      }
      if (out === "retry" && again === null) this.retryJson = json;
      if (out === "dropAll") {
        this.q.clear();
        this.retryJson = null;
      }
      return;
    }
  }

  /** The next request's body from the queue; null when nothing is held. */
  next(): string | null {
    const b = this.q.take(this.now());
    return b ? this.fit(b) : null;
  }

  /**
   * The body of everything that can still go in one request, with `extra` first among the errors and one crashed
   * session when `crashed`: what is sent when the process is about to end.
   */
  last(extra: ErrorRecord | null, crashed: boolean): string | null {
    const b = this.q.take(this.now()) ?? emptyBatch();
    if (extra) {
      b.errors.unshift(extra);
      if (b.errors.length > 20) b.errors.length = 20;
    }
    if (crashed) {
      const had = b.sessions.find((s) => s.status === "crashed");
      if (had) had.count++;
      else b.sessions.push({ status: "crashed", count: 1, ts: this.now() });
    }
    if (!KINDS.some((k) => b[k].length)) return null;
    return this.fit(b);
  }

  /** The body of a batch, halving its lists (the rest goes back to the queue) until it is at most JSON_MAX bytes. */
  private fit(b: Batch): string {
    let json = bodyOf(this.head, b);
    for (let i = 0; i < 12 && bytesOf(json) > JSON_MAX; i++) {
      const rest = emptyBatch();
      for (const k of KINDS) (rest[k] as unknown[]) = (b[k] as unknown[]).splice(Math.ceil(b[k].length / 2));
      this.q.putBack(rest);
      json = bodyOf(this.head, b);
    }
    return json;
  }
}
