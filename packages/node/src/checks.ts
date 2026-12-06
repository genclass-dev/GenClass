// Measured checks: things worth a look that raise no exception. Each is a measurement against a documented
// threshold (README "Checks"), reported as a warning-level error record with a fingerprint that starts with
// "check". A message says what was measured, never that it is a bug.
//
// Invariants:
// - Pure bookkeeping on what the client hands in (a clock reading, a delay, a heap size, a request's fields): no
//   timers and no I/O here, so a test drives every check with its own clock.
// - Each check reports at most once per its period and key (`everyMs`), and its memory is bounded.

export const CHECK_NAMES = ["EventLoopBlocked", "DuplicateRequest", "RequestStalled", "HeapGrowing"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

/** What one check found, ready to be sent as an error record. */
export interface CheckReport {
  type: CheckName;
  message: string;
  fingerprint: string[];
  route?: string;
  traceId?: string;
  spanId?: string;
}

/** The thresholds; README "Checks" documents the defaults. */
export interface CheckConfig {
  EventLoopBlocked: { on: boolean; thresholdMs: number; everyMs: number };
  DuplicateRequest: { on: boolean; windowMs: number; everyMs: number };
  RequestStalled: { on: boolean; afterMs: number };
  HeapGrowing: { on: boolean; windowMs: number; windows: number; rise: number; everyMs: number };
}

export const DEFAULT_CHECKS: CheckConfig = {
  EventLoopBlocked: { on: true, thresholdMs: 200, everyMs: 60_000 },
  DuplicateRequest: { on: true, windowMs: 2000, everyMs: 60_000 },
  RequestStalled: { on: true, afterMs: 30_000 },
  HeapGrowing: { on: true, windowMs: 5 * 60_000, windows: 6, rise: 0.1, everyMs: 3_600_000 },
};

/** What the checks read of an inbound request. */
export interface CheckedRequest {
  method: string;
  /** The path without its query. */
  path: string;
  start: number;
  /** The route as known now (template, or the path with ids replaced). */
  route(): string;
  headersSent(): boolean;
  traceId?: string;
  spanId?: string;
  /** Set by `requestStart` when this request repeats one in flight. */
  repeatOf?: { gapMs: number };
  stalled?: boolean;
}

/** The fields that make two requests the same submission: never sent, only compared in memory. */
export interface RequestKey {
  contentLength: string;
  /** The client's address and its forwarded-for header. */
  client: string;
  idempotencyKey: boolean;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const OPEN_KEYS_MAX = 5000;
const REPORTED_MAX = 1000;
const MB = 1024 * 1024;

export class Checks {
  private reported = new Map<string, number>();
  private inflight = new Map<string, { start: number; idem: boolean; req: CheckedRequest }[]>();
  private keyOf = new WeakMap<CheckedRequest, string>();
  private winStart = -1;
  private winMin = Infinity;
  private mins: number[] = [];

  constructor(
    readonly cfg: CheckConfig,
    private readonly now: () => number,
    private readonly report: (r: CheckReport) => void,
  ) {}

  private once(key: string, everyMs: number): boolean {
    const t = this.now();
    const last = this.reported.get(key);
    if (last !== undefined && t - last < everyMs) return false;
    if (this.reported.size >= REPORTED_MAX) this.reported.clear();
    this.reported.set(key, t);
    return true;
  }

  /** EventLoopBlocked: the longest event-loop delay seen since the last reading, and the route then active. */
  loopDelay(maxMs: number, route: string | undefined): void {
    const c = this.cfg.EventLoopBlocked;
    if (!c.on || !(maxMs >= c.thresholdMs)) return;
    const r = route ?? "(none)";
    if (!this.once(`loop ${r}`, c.everyMs)) return;
    this.report({
      type: "EventLoopBlocked",
      message: `The event loop was blocked for ${Math.round(maxMs)} ms (threshold ${c.thresholdMs} ms)${route ? ` while ${route} was being handled` : ""}`,
      fingerprint: ["check", "event-loop-blocked", r],
      ...(route ? { route } : {}),
    });
  }

  /** DuplicateRequest, part one: a request came in. Marks it when it repeats one still in flight. */
  requestStart(req: CheckedRequest, key: RequestKey): void {
    const c = this.cfg.DuplicateRequest;
    if (!c.on || !MUTATING.has(req.method)) return;
    const k = `${req.method} ${req.path} ${key.contentLength} ${key.client}`;
    let list = this.inflight.get(k);
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]!;
        const gap = req.start - e.start;
        if (gap >= 0 && gap <= c.windowMs && !e.idem && !key.idempotencyKey) {
          req.repeatOf = { gapMs: gap };
          break;
        }
      }
    } else {
      if (this.inflight.size >= OPEN_KEYS_MAX) return;
      list = [];
      this.inflight.set(k, list);
    }
    if (list.length < 50) {
      list.push({ start: req.start, idem: key.idempotencyKey, req });
      this.keyOf.set(req, k);
    }
  }

  /** DuplicateRequest, part two: a request ended. Reports it when it repeated one, with the route known by now. */
  requestEnd(req: CheckedRequest): void {
    const k = this.keyOf.get(req);
    if (k !== undefined) {
      this.keyOf.delete(req);
      const list = this.inflight.get(k);
      if (list) {
        const i = list.findIndex((e) => e.req === req);
        if (i >= 0) list.splice(i, 1);
        if (!list.length) this.inflight.delete(k);
      }
    }
    if (!req.repeatOf) return;
    const c = this.cfg.DuplicateRequest;
    const what = `${req.method} ${req.route()}`;
    if (!this.once(`dup ${what}`, c.everyMs)) return;
    this.report({
      type: "DuplicateRequest",
      message: `Two ${what} requests with the same path, body length and client, and no Idempotency-Key header, arrived ${Math.round(req.repeatOf.gapMs)} ms apart; the second came while the first was in flight`,
      fingerprint: ["check", "duplicate-request", what],
      route: req.route(),
      ...(req.traceId ? { traceId: req.traceId } : {}),
      ...(req.spanId ? { spanId: req.spanId } : {}),
    });
  }

  /** RequestStalled: the requests in flight, read once a second. Reports each one at most once. */
  sweep(open: Iterable<CheckedRequest>): void {
    const c = this.cfg.RequestStalled;
    if (!c.on) return;
    const t = this.now();
    for (const req of open) {
      if (req.stalled || t - req.start < c.afterMs || req.headersSent()) continue;
      req.stalled = true;
      const route = req.route();
      this.report({
        type: "RequestStalled",
        message: `No response to ${req.method} ${route} after ${Math.round(t - req.start)} ms (threshold ${c.afterMs} ms)`,
        fingerprint: ["check", "request-stalled", `${req.method} ${route}`],
        route,
        ...(req.traceId ? { traceId: req.traceId } : {}),
        ...(req.spanId ? { spanId: req.spanId } : {}),
      });
    }
  }

  /** HeapGrowing: one reading of the heap in use, in bytes. */
  heap(bytes: number): void {
    const c = this.cfg.HeapGrowing;
    if (!c.on || !(bytes > 0)) return;
    const t = this.now();
    if (this.winStart < 0) this.winStart = t;
    if (t - this.winStart >= c.windowMs) {
      if (this.winMin !== Infinity) this.mins.push(this.winMin);
      if (this.mins.length > c.windows) this.mins.shift();
      this.winStart = t;
      this.winMin = Infinity;
      this.judge();
    }
    if (bytes < this.winMin) this.winMin = bytes;
  }

  private judge(): void {
    const c = this.cfg.HeapGrowing;
    if (this.mins.length < c.windows) return;
    for (let i = 1; i < this.mins.length; i++) if (this.mins[i]! < this.mins[i - 1]! * (1 + c.rise)) return;
    if (!this.once("heap", c.everyMs)) return;
    const first = this.mins[0]!;
    const last = this.mins[this.mins.length - 1]!;
    this.report({
      type: "HeapGrowing",
      message: `The lowest heap use rose by ${Math.round(c.rise * 100)}% or more in each of ${c.windows} consecutive ${Math.round(c.windowMs / 60_000)}-minute windows, from ${(first / MB).toFixed(1)} MB to ${(last / MB).toFixed(1)} MB`,
      fingerprint: ["check", "heap-growing"],
    });
  }
}
