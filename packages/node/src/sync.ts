// Sending one body from a worker thread: what is used when the process is about to end (a crash, an explicit
// process.exit, the moment the event loop empties), when no async work will run again, and for the reports an
// earlier process kept on disk, so that sending them never keeps this process alive.
//
// Invariants:
// - A worker thread makes the request. `sendSync`: the main thread waits with Atomics.wait for at most `waitMs`, then
//   goes on whatever happened. `sendDetached`: nothing waits; the answer comes back as a message if the process is
//   still running.
// - The worker prints nothing (its stdout and stderr are not piped to the process's), runs no preload (`execArgv: []`,
//   and NODE_OPTIONS without the options that name one), and is unref'd, so it never keeps the process alive.
// - Never throws: any failure is `false` (or status 0).

import { Worker } from "node:worker_threads";

/** Set in the worker's data, so an `init` that runs inside that worker stays off. */
export const WORKER_MARK = "genclass-node-sender";

const CODE = `
const { workerData, parentPort } = require("node:worker_threads");
const flag = new Int32Array(workerData.flag);
const done = (v, status, after) => {
  Atomics.store(flag, 0, v);
  Atomics.notify(flag, 0);
  if (workerData.reply) parentPort.postMessage({ status, after });
};
try {
  fetch(workerData.url, { method: "POST", headers: workerData.headers, body: workerData.body, signal: AbortSignal.timeout(workerData.ms) })
    .then((r) => done(r.status >= 200 && r.status < 300 ? 1 : 2, r.status, r.headers.get("retry-after")), () => done(2, 0, null));
} catch { done(2, 0, null); }
`;

/** Options that make Node run a file of the app's before anything else, with their value after a space or a "=". */
const PRELOAD = /^(?:-r|--require|--import|--loader|--experimental-loader)(=|$)/;

/**
 * NODE_OPTIONS without what loads the app's own files: a worker reads the variable again, and the app's
 * instrumentation file would run a second time while the process ends. The rest stays (a proxy or DNS option decides
 * whether the report arrives). With quotes or escapes in it, nothing is kept: its words cannot be told apart simply.
 */
export function withoutPreloads(options: string | undefined): string {
  if (!options || /["'\\]/.test(options)) return "";
  const out: string[] = [];
  const words = options.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const m = PRELOAD.exec(words[i]!);
    if (!m) out.push(words[i]!);
    else if (!m[1]) i++; // its value is the next word
  }
  return out.join(" ");
}

function start(url: string, headers: Record<string, string>, body: Uint8Array | string, ms: number, reply: boolean): { worker: Worker; flag: Int32Array } {
  const shared = new SharedArrayBuffer(4);
  const flag = new Int32Array(shared);
  const worker = new Worker(CODE, {
    eval: true,
    workerData: { url, headers, body, flag: shared, ms, mark: WORKER_MARK, reply },
    stdout: true,
    stderr: true,
    execArgv: [],
    ...(process.env.NODE_OPTIONS ? { env: { ...process.env, NODE_OPTIONS: withoutPreloads(process.env.NODE_OPTIONS) } } : {}),
  });
  return { worker, flag };
}

/** POSTs `body` and waits for the answer for at most `waitMs`. true when the collector took it (2xx). */
export function sendSync(url: string, headers: Record<string, string>, body: Uint8Array | string, waitMs: number): boolean {
  if (!(waitMs > 0)) return false;
  try {
    const { worker, flag } = start(url, headers, body, waitMs, false);
    worker.on("error", () => undefined);
    worker.unref();
    Atomics.wait(flag, 0, 0, waitMs);
    return Atomics.load(flag, 0) === 1;
  } catch {
    return false;
  }
}

/** What a detached send came to: the answer's status (0: no answer) and its `retry-after`. */
export interface Answer {
  status: number;
  after: string | null;
}

/**
 * POSTs `body` from a worker that does not keep the process alive. Resolves with the answer, or status 0 when there
 * was none within `timeoutMs`. When the process ends first, the promise never settles and nothing is lost but the
 * request.
 */
export function sendDetached(url: string, headers: Record<string, string>, body: Uint8Array | string, timeoutMs: number): Promise<Answer> {
  return new Promise((resolve) => {
    let settled = false;
    const end = (a: Answer): void => {
      if (settled) return;
      settled = true;
      resolve(a);
    };
    try {
      const { worker } = start(url, headers, body, timeoutMs, true);
      worker.on("message", (m: unknown) => {
        const status = (m as { status?: unknown } | null)?.status;
        const after = (m as { after?: unknown } | null)?.after;
        end({ status: typeof status === "number" ? status : 0, after: typeof after === "string" ? after : null });
        void worker.terminate().catch(() => undefined);
      });
      worker.on("error", () => end({ status: 0, after: null }));
      worker.on("exit", () => end({ status: 0, after: null }));
      // after the listeners: a "message" listener refs the worker's port, unref() undoes it
      worker.unref();
    } catch {
      end({ status: 0, after: null });
    }
  });
}
