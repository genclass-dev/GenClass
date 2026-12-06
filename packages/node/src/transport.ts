// Sending records to the collector: POST <endpoint>/v1/ingest in `genclass-ingest/1` (docs/platform/PROTOCOL.md).
//
// Invariants:
// - One request in flight at a time. A body over GZIP_FROM bytes is gzipped off the main thread (zlib's pool).
// - A request is retried at most once. 429 drops what is held and waits for `retry-after` (60 s without one);
//   503 waits for `retry-after` (10 s without one) and then retries once; a network error or another 5xx retries
//   once after a second. 401 and 403 (the key is refused) drop what is held and wait an hour.
// - After FAILURES_MAX failed requests in a row, sending stops and new records are not kept for a cool-down
//   (BREAK_MS, doubling up to BREAK_MAX_MS); the first request after it decides whether sending goes on.
// - Every request has a time limit, and the SDK's own requests are made in a context the tracing hooks skip.
// - Nothing here throws to its caller: a failure is an outcome.

import { gzip } from "node:zlib";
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

  /** Sends one body and says what came of it. */
  async post(json: string): Promise<Outcome> {
    let status: number;
    let after: string | null = null;
    try {
      const gz = bytesOf(json) > GZIP_FROM;
      const payload = gz ? await gzipAsync(json) : json;
      const res = await this.o.quiet(() =>
        fetch(this.o.url, { method: "POST", headers: this.headers(gz), body: payload, signal: AbortSignal.timeout(this.o.timeoutMs) }),
      );
      status = res.status;
      after = res.headers.get("retry-after");
      try {
        await res.arrayBuffer();
      } catch {
        /* the answer's body is not needed */
      }
    } catch (e) {
      const code = (e as { cause?: { code?: unknown } })?.cause?.code ?? (e as { name?: unknown })?.name;
      return this.failed(`could not reach the collector (${typeof code === "string" ? code : "error"})`, 1000);
    }
    return this.judge(status, after);
  }

  /**
   * Sends one body from a worker thread that does not keep the process alive (sync.ts sendDetached): for the reports
   * an earlier process kept on disk, which a short script must not wait for. Same outcomes as `post`.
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
