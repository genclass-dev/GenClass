// Test helpers: the stand-in collector (a worker thread, see fixtures/collector-worker.mjs), small HTTP servers on
// 127.0.0.1 with port 0, and waiting for a condition.

import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";

/** One request the collector received. */
export interface Received {
  n: number;
  path: string;
  method: string;
  headers: Record<string, string>;
  text: string;
  body: Record<string, unknown>;
  gzip: boolean;
  rawLength: number;
  status: number;
  maxActive: number;
}

export interface Step {
  status?: number;
  headers?: Record<string, string>;
  delayMs?: number;
  /** Close the connection without an answer: a network error for the SDK. */
  destroy?: boolean;
}

export interface Collector {
  url: string;
  port: number;
  /** Every request answered so far: one whose answer the SDK has is always in it. */
  readonly received: Received[];
  /** The answers to the next requests, in order; after them every request gets 202. */
  plan(steps: Step[]): Promise<void>;
  reset(): Promise<void>;
  /** Every record of one kind in every body received so far. */
  all<T = Record<string, unknown>>(kind: string): T[];
  /** Waits until `pred` holds for the requests received. */
  until(pred: (r: Received[]) => boolean, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

export async function startCollector(): Promise<Collector> {
  // the requests come on a port of their own that is read when a test asks: the worker posts one before it answers it,
  // but an event for that message can come after the answer has, which made a test count one too few and the next one
  // too many
  const requests = new MessageChannel();
  const worker = new Worker(new URL("./fixtures/collector-worker.mjs", import.meta.url), { workerData: { requests: requests.port2 }, transferList: [requests.port2] });
  const seen: Received[] = [];
  const received = (): Received[] => {
    for (let m = receiveMessageOnPort(requests.port1); m; m = receiveMessageOnPort(requests.port1)) {
      const r = m.message as Received;
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(r.text);
      } catch {
        body = {};
      }
      seen.push({ ...r, body });
    }
    return seen;
  };
  const acks = new Map<number, () => void>();
  let ackId = 0;
  const port = await new Promise<number>((resolve, reject) => {
    worker.once("error", reject);
    worker.on("message", (m: { type: string; port?: number; id?: number }) => {
      if (m.type === "ready") resolve(m.port!);
      else if (m.type === "ack") acks.get(m.id!)?.();
    });
  });
  const send = (msg: Record<string, unknown>): Promise<void> =>
    new Promise((resolve) => {
      const id = ++ackId;
      acks.set(id, resolve);
      worker.postMessage({ ...msg, id });
    });
  const c: Collector = {
    url: `http://127.0.0.1:${port}`,
    port,
    get received() {
      return received();
    },
    plan: (steps) => send({ type: "plan", steps }),
    reset: async () => {
      await send({ type: "reset" });
      received().length = 0;
    },
    all: <T>(kind: string) => received().flatMap((r) => (Array.isArray(r.body[kind]) ? (r.body[kind] as T[]) : [])),
    until: (pred, timeoutMs = 5000) => waitFor(() => (pred(received()) ? true : undefined), timeoutMs).then(() => undefined),
    close: async () => {
      worker.postMessage({ type: "close" });
      await worker.terminate();
    },
  };
  return c;
}

/** Polls `fn` until it returns something other than undefined. */
export async function waitFor<T>(fn: () => T | undefined, timeoutMs = 5000, everyMs = 10): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

export interface Served {
  url: string;
  port: number;
  server: http.Server;
  close(): Promise<void>;
}

/** An HTTP server on 127.0.0.1 with a free port. */
export async function serve(handler: http.RequestListener): Promise<Served> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    server,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** A port nothing listens on. */
export async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** Flushes the client until `pred` holds. */
export async function settle(client: { flush(ms?: number): Promise<boolean> }, pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    await client.flush();
    if (pred()) return;
    if (Date.now() > end) throw new Error("settle: timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A clock the test moves. */
export function testClock(start = 1_765_000_000_000): { now: () => number; advance: (ms: number) => void; set: (t: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms), set: (v) => (t = v) };
}

export const KEY = "gc_TESTKEYtestkey0123456";
