// Error monitoring, page speed and traces: the lazy chunk (TELEMETRY.md "Monitor", docs/platform/PROTOCOL.md). Loaded by
// src/monitor/start.ts when the app turned the monitor on (`monitor: true`; off by default) and telemetry runs with the
// app's token (or a custom endpoint). It sends genclass-ingest/1 batches to the collector's /v1/ingest, next to the
// telemetry endpoint.
//
// What it reports, per page load:
// - Errors: unhandled errors and rejections (from the stub's capture listeners), errors passed to runtime.reportError
//   (handled), and failed requests (500 and over, or no answer; never an abort, never a status under 500) as
//   "RequestFailed". Each with its frames, the last CRUMBS_MAX steps before it, the trace it happened in and, while
//   Live Watch records, the recording and the offset into it. At most MAX_ERRORS, the same one at most MAX_SAME times.
// - Page speed: LCP, CLS, FCP and TTFB once per page load (at the first hidden or pagehide), INP once per view (at the
//   first hidden that has interactions, or when a soft navigation leaves the view), FREEZE for each long animation
//   frame of FREEZE_MS or more (at most
//   FREEZE_MAX), MEM (Chrome's heap size) and RENDERS (React commits in the busiest second, when state discovery found
//   React). A page that started hidden reports no LCP or FCP. A page restored from the back/forward cache is a new
//   page load: its FCP and LCP are the time to the second frame after the restore.
// - Spans: one trace per page load (a "pageload" span from navigation start to the load event), one per soft
//   navigation ("navigation"), and a client span for each request that failed, took SLOW_MS or more, has a server
//   span (Server-Timing traceparent), or falls in the traces sample. At most SPANS_MAX.
// - One session per page load: ok, errored (a handled error) or crashed (an unhandled one).
//
// Invariants:
// - Read-only on the page and the runtime (AGENTS.md rules 1 and 3): passive listeners and PerformanceObservers; no
//   header is added and no request, response or page is held, delayed or changed. runtime.scopeOf is wrapped only to
//   read an app-set traceparent or sentry-trace header and returns what it returned. Nothing is written to the event
//   log; rt.user, rt.emit and rt.op are never called; nothing here reaches a situation, a fact, the gate or the model.
// - Never page text or input values: elements are named by selectorOf, requests by method and normalised route,
//   messages are scrubbed (src/monitor/text.ts). The collector cleans every record again.
// - Times come from rt.clock (rule 5); wall time is performance.timeOrigin plus the clock. Ids and the trace sample
//   come from crypto.getRandomValues.
// - Its own sender and back-off (a 429, or a 503 with Retry-After, pauses it; a 403 stops it; FAIL_MAX failed sends
//   in a row end sending for the page): core telemetry never waits for it and is never stopped by it. At most
//   REQUESTS_MAX requests of at most BODY_MAX bytes per page load.
// - Never throws into the app: every listener and callback runs in try/catch.
// - No static imports of runtime code (types only, and its own helpers): the script tag loads it by URL.

import type { RuntimeImpl } from "../runtime.js";
import type { MonitorOptions, RtEvent, TelemetryTransport } from "../types.js";
import type { TelemetryClient } from "../telemetry/client.js";
import type { OpRec } from "../trace/ops.js";
import { fileOf, parseStack, type Frame } from "./stack.js";
import { fitBatch, headerTrace, ingestEndpoint, randomHex, randomUnit, scrubMessage, selectorOf, serverLink, type IngestBody, type TraceRef } from "./text.js";
import { ClsWindows, deviceOf, framesIn, InpTracker, inpParts, inpTarget, lcpParts, LOAF_KEEP, topScripts, type EventEntryLike, type LoafLike, type ShiftEntryLike } from "./vitals.js";

export { fileOf, parseStack } from "./stack.js";
export { fitBatch, headerTrace, ingestEndpoint, parseSentryTrace, parseTraceparent, scrubMessage, selectorOf, serverLink } from "./text.js";
export { ClsWindows, deviceOf, InpTracker, inpParts, inpPick, lcpParts, topScripts } from "./vitals.js";

// the version as a build-time constant (tsup.config.ts), not src/version.ts: this chunk has no static imports
declare const __GENCLASS_PKG_VERSION__: string;
const VERSION: string = typeof __GENCLASS_PKG_VERSION__ === "string" ? __GENCLASS_PKG_VERSION__ : "0.0.0";

/**
 * Said once per page when the monitor starts: src/telemetry/config.ts MONITOR_NOTICE (the same text, checked by
 * test/monitor.test.ts), kept here so the first load does not carry it.
 */
export const NOTICE =
  "[GenClass] Monitoring is on: errors with their stack, page speed and slow or failed requests go to this app's dashboard, scrubbed, never typed text. Opt out: GenClass.init({ monitor: false }) or ?genclass=no-telemetry.";
let noticeShown = false;

/** Tests only: show the console notice again. */
export function resetMonitorNotice(): void {
  noticeShown = false;
}

/** The batch's `sdk`. */
export const SDK = `genclass-runtime/${VERSION}`;
/** Errors per page load, and the same error (type, top frame, message) at most MAX_SAME times. */
export const MAX_ERRORS = 20;
export const MAX_SAME = 3;
/** Steps kept before an error. */
export const CRUMBS_MAX = 30;
/** Spans per page load (page load, navigations and requests); request spans leave VIEW_SPANS of them to the views. */
export const SPANS_MAX = 60;
export const VIEW_SPANS = 10;
/** A batch goes when it holds this many records. */
export const FLUSH_AT = 20;
/** A batch goes this long after the last error. */
export const ERROR_DEBOUNCE_MS = 2_000;
/** Bytes per request (the oldest spans are left out first). */
export const BODY_MAX = 60_000;
/**
 * Bytes of the batch sent as the page is hidden, one per hide. The browser lets a page have 64 KiB of such bodies on
 * their way at a time, the app's own `sendBeacon` and `keepalive` requests included, and refuses what is over: the
 * app's last save has to find room.
 */
export const HIDE_MAX = 16_000;
/** Requests to the collector per page load. */
export const REQUESTS_MAX = 30;
/** A request this slow always becomes a span. */
export const SLOW_MS = 1_000;
/** A frame this long is a freeze; at most FREEZE_MAX per page load. */
export const FREEZE_MS = 200;
export const FREEZE_MAX = 10;
/** A request's span waits this long for its resource timing entry. */
export const SPAN_SETTLE_MS = 2_000;
/** A soft navigation's span covers the requests that start within this long of it. */
export const NAV_SPAN_MS = 10_000;
/** A 429 without a Retry-After pauses sending this long. */
export const BACKOFF_MS = 60_000;
/** Requests in a row that failed (no answer, or an error status) after which the page sends nothing more. */
export const FAIL_MAX = 3;
/** Default share of page loads whose requests all become spans. */
export const TRACES_DEFAULT = 0.1;

/** An error caught before the chunk loaded: [handled, the raw value, clock time, the ErrorEvent if any]. */
export type EarlyError = [handled: boolean, raw: unknown, at: number, ev?: unknown];

/** What the stub (src/monitor/start.ts) holds. */
export interface MonitorController {
  /** A raw error seen at clock time `at`; `handled`: it came through runtime.reportError. */
  error(handled: boolean, raw: unknown, at: number, ev?: unknown): void;
  /** Remove every listener and observer, put runtime.scopeOf back, and send what is queued or drop it. */
  stop(send: boolean): void;
}

/** What the stub hands the chunk. */
export interface MonitorContext {
  t: TelemetryClient;
  /** InitOptions.monitor. */
  opt: unknown;
  /** InitOptions.release. */
  release: unknown;
  transport: TelemetryTransport;
  early: EarlyError[];
  /** The Live Watch registry (src/watch/start.ts): its running recorder's id and offset. */
  watch: { c?: { id: string | null; at?(): number } | null };
  /** The monitor stopped itself (a 403: the key is no app's). */
  done(reason: string): void;
}

export interface MonitorChunk {
  startMonitor(rt: RuntimeImpl, ctx: MonitorContext): MonitorController;
}

/** InitOptions.monitor and .release as used. */
export interface Resolved {
  errors: boolean;
  vitals: boolean;
  requests: boolean;
  sessions: boolean;
  traces: number;
  release?: string;
}

/** The options as used: everything on, traces at TRACES_DEFAULT, release from monitor.release, then `release`, then the page's meta tag. */
export function resolveOptions(opt: unknown, release: unknown, metaRelease?: unknown): Resolved {
  const o = (opt && typeof opt === "object" ? opt : {}) as MonitorOptions;
  const tr = typeof o.traces === "number" && o.traces >= 0 ? Math.min(1, o.traces) : TRACES_DEFAULT;
  let rel: string | undefined;
  for (const r of [o.release, release, metaRelease]) {
    if (typeof r === "string" && r.trim()) {
      rel = r.trim().slice(0, 64);
      break;
    }
  }
  return { errors: o.errors !== false, vitals: o.vitals !== false, requests: o.requests !== false, sessions: o.sessions !== false, traces: tr, ...(rel ? { release: rel } : {}) };
}

/** An error as sent (PROTOCOL.md section 2.1). */
export interface SentError {
  type: string;
  message: string;
  level: "error";
  handled: boolean;
  frames: Frame[];
  ts: number;
  route?: string;
  traceId?: string;
  spanId?: string;
  rec?: string;
  recAt?: number;
  first?: true;
  crumbs?: Crumb[];
  fingerprint?: string[];
}

export interface Crumb {
  ago: number;
  kind: "nav" | "click" | "input" | "request" | "error";
  label: string;
  status?: number;
  ms?: number;
}

const TYPE_RE = /^[A-Za-z_$][\w$.]{0,59}$/;

/** type, message and frames of a raw thrown value; undefined for the browser's empty cross-origin "Script error.". */
export function normalizeError(raw: unknown, ev: unknown, origin: string | undefined): { type: string; message: string; frames: Frame[] } | undefined {
  let type = "Error";
  let message = "";
  let stack: unknown;
  if (raw && typeof raw === "object") {
    const r = raw as { name?: unknown; message?: unknown; stack?: unknown; constructor?: { name?: unknown } };
    const ctor = typeof r.constructor?.name === "string" && r.constructor.name !== "Object" ? r.constructor.name : "";
    if (typeof r.message === "string" || typeof r.stack === "string") {
      type = (typeof r.name === "string" && r.name) || ctor || "Error";
      message = typeof r.message === "string" ? r.message : "";
      stack = r.stack;
      // a value that is not an Error is named by its class only: its own fields (a `name` too) are the app's data
    } else message = `Non-Error value (${TYPE_RE.test(ctor) ? ctor : "object"})`;
  } else if (typeof raw === "string") {
    // the browser's own message (an ErrorEvent with no error value: a cross-origin script) is sent; a string the app
    // threw, rejected with or reported is the app's data, named by its class only (TELEMETRY.md)
    const e = ev && typeof ev === "object" ? (ev as { error?: unknown; message?: unknown }) : undefined;
    message = e && e.error == null && e.message === raw ? raw : "Non-Error value (string)";
  } else message = `Non-Error value (${raw === null ? "null" : typeof raw})`;
  if (!TYPE_RE.test(type)) type = "Error";
  message = scrubMessage(message);
  let frames = parseStack(stack, origin);
  if (!frames.length && ev && typeof ev === "object") {
    const e = ev as { filename?: unknown; lineno?: unknown; colno?: unknown };
    const file = fileOf(typeof e.filename === "string" ? e.filename : undefined);
    if (file) {
      const f: Frame = { file };
      if (typeof e.lineno === "number" && e.lineno > 0) {
        f.line = e.lineno;
        if (typeof e.colno === "number" && e.colno > 0) f.col = e.colno;
      }
      if (origin && origin !== "null" && file.startsWith(`${origin}/`)) f.app = true;
      frames = [f];
    }
  }
  if (!frames.length && /^Script error\.?$/.test(message)) return undefined;
  return { type, message, frames };
}

/** An extension's script, by its address: chrome-, moz-, safari-web-extension:, and what Safari shows in its place. */
const EXTENSION_RE = /^(?:[a-z-]{1,40}-extension:|webkit-masked-url:)/i;

/**
 * What the window reports as an uncaught error although nothing of the app failed. It is no error record and does not
 * make the session a crash. Told by facts of the event, never by a guess:
 * - the browser's own notice that a ResizeObserver's callback changed sizes again: its text, on an event that carries
 *   no thrown value (an app's own error with these words has one, and counts);
 * - a script of a browser extension, which is not the app's code: the frame that raised has an extension's address and
 *   no frame of the stack is a file of the page's own (then the app is part of it, and it counts);
 * - an AbortError or CanceledError: a request the app itself gave up.
 * The runtime's own error lines leave the same three out (src/observe/errors.ts).
 */
export function notTheApps(raw: unknown, n: { type: string; message: string; frames: readonly Frame[] }): boolean {
  // a string the app threw is named by its class only (normalizeError), so this text is the browser's
  if (typeof raw === "string" && /^ResizeObserver loop /.test(n.message)) return true;
  const top = n.frames[n.frames.length - 1];
  if (top?.file && EXTENSION_RE.test(top.file) && !n.frames.some((f) => f.app)) return true;
  return /^(?:Abort|Cancel+ed)Error$/.test(n.type);
}

/** Method, normalised route and (cross-origin) host of a request address. */
export function requestOf(t: Pick<TelemetryClient, "route">, method: string | undefined, url: string | undefined, base: string | undefined): { method: string; route: string; host?: string } | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url, base ?? "http://localhost/");
    const route = t.route(u.pathname);
    if (!route) return undefined;
    const m = (method ?? "GET").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 10) || "GET";
    let host: string | undefined;
    try {
      if (base && new URL(base).origin !== u.origin) host = u.hostname;
    } catch {
      /* no base */
    }
    return { method: m, route, ...(host ? { host } : {}) };
  } catch {
    return undefined;
  }
}

interface Listenable {
  addEventListener?(type: string, fn: (e: never) => void, o?: unknown): void;
  removeEventListener?(type: string, fn: (e: never) => void, o?: unknown): void;
}
interface Doc extends Listenable {
  visibilityState?: string;
  prerendering?: boolean;
  querySelector?(s: string): { getAttribute?(n: string): string | null } | null;
}
interface PerfLike {
  timeOrigin?: number;
  interactionCount?: number;
  memory?: { usedJSHeapSize?: number };
  getEntriesByType?(type: string): PerformanceEntry[];
  getEntriesByName?(name: string, type?: string): PerformanceEntry[];
}
type POCtor = (new (cb: (list: { getEntries(): PerformanceEntry[] }) => void) => { observe(o: Record<string, unknown>): void; disconnect(): void }) & { supportedEntryTypes?: readonly string[] };
interface Glob extends Listenable {
  document?: Doc;
  location?: { origin?: string; href?: string };
  performance?: PerfLike;
  PerformanceObserver?: POCtor;
  crypto?: { getRandomValues?: <T extends Uint8Array | Uint32Array>(a: T) => T };
  matchMedia?(q: string): { matches?: boolean };
  requestAnimationFrame?(fn: () => void): unknown;
}
interface NavEntry {
  responseStart?: number;
  activationStart?: number;
  loadEventEnd?: number;
}
interface ResEntry {
  name: string;
  startTime: number;
  responseEnd?: number;
  requestStart?: number;
  initiatorType?: string;
  transferSize?: number;
  encodedBodySize?: number;
  serverTiming?: readonly { name?: string; description?: string }[];
}

/** A trace's top span: the page load, a soft navigation, or a restore from the back/forward cache. */
interface View {
  traceId?: string;
  spanId?: string;
  op: "pageload" | "navigation";
  route: string;
  start: number;
  sampled: boolean;
  /** End of the last request that started within NAV_SPAN_MS of `start`. */
  lastEnd: number;
  children: number;
  crashed: boolean;
  errors: number;
  sent: boolean;
  /** Its INP was reported (once per view: at the first hidden, or when the app leaves it). */
  inpSent: boolean;
}

/** Per page load (a back/forward cache restore starts a new one). */
interface Load {
  route: string;
  start: number;
  restored: boolean;
  /** FCP and LCP of a restored page: ms to the second frame after the restore. */
  restorePaint?: number;
  errors: number;
  same: Map<string, number>;
  firsts: Set<string>;
  handled: boolean;
  crashed: boolean;
  sends: number;
  spans: number;
  freezes: number;
  reported: boolean;
  sessionSent: boolean;
}

interface Pending {
  op: OpRec;
  req: { method: string; route: string; host?: string };
  view: View;
  traceId?: string;
  parentId?: string;
  spanId?: string;
  force: boolean;
  appSampled: boolean;
  failed: boolean;
  code?: number;
  at: number;
}

/** Start the monitor (called by src/monitor/start.ts once the chunk loaded). */
export function startMonitor(rt: RuntimeImpl, ctx: MonitorContext): MonitorController {
  const g = rt.global as unknown as Glob;
  const doc = g.document;
  const clock = rt.clock;
  const t = ctx.t;
  const perf = g.performance;
  const origin = typeof g.location?.origin === "string" ? g.location.origin : undefined;
  const crypto = (g.crypto ?? (globalThis as { crypto?: Glob["crypto"] }).crypto) as Parameters<typeof randomHex>[0] & Parameters<typeof randomUnit>[0];
  const t0 = typeof perf?.timeOrigin === "number" ? perf.timeOrigin : 0;
  const wall = (x: number): number => Math.round(t0 + x);
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  let metaRelease: string | null | undefined;
  try {
    metaRelease = doc?.querySelector?.('head meta[name="genclass-release"]')?.getAttribute?.("content");
  } catch {
    /* none */
  }
  const o = resolveOptions(ctx.opt, ctx.release, metaRelease);
  if (!noticeShown) {
    noticeShown = true;
    try {
      ((g as { console?: Console }).console ?? console).info(NOTICE);
    } catch {
      /* ignore */
    }
  }
  const url = ingestEndpoint(t.endpoint);
  const here = (): string => t.route() ?? "/";
  let stopped = false;
  let pausedUntil = -Infinity;
  /** Sends in a row that failed (FAIL_MAX). */
  let fails = 0;
  const offs: (() => void)[] = [];

  // ---------------------------------------------------------------------------------------------- the queue

  let q: { errors: SentError[]; spans: Record<string, unknown>[]; vitals: Record<string, unknown>[]; sessions: Record<string, unknown>[] } = { errors: [], spans: [], vitals: [], sessions: [] };
  const queued = (): number => q.errors.length + q.spans.length + q.vitals.length + q.sessions.length;
  let errorTimer: unknown = null;
  let settleTimer: unknown = null;

  const newLoad = (restored: boolean): Load => ({ route: here(), start: restored ? clock.now() : 0, restored, errors: 0, same: new Map(), firsts: new Set(), handled: false, crashed: false, sends: 0, spans: 0, freezes: 0, reported: false, sessionSent: false });
  const newView = (op: View["op"], start: number): View => {
    const traceId = randomHex(crypto, 16);
    return { ...(traceId ? { traceId, spanId: randomHex(crypto, 8) } : {}), op, route: here(), start, sampled: randomUnit(crypto) < o.traces, lastEnd: start, children: 0, crashed: false, errors: 0, sent: false, inpSent: false };
  };
  let L = newLoad(false);
  let view = newView("pageload", 0);
  /** The view before the current one: a request that started there belongs to it. */
  let prev: View | undefined;

  const flush = (beacon: boolean): void => {
    if (errorTimer !== null) {
      clock.clearTimeout(errorTimer);
      errorTimer = null;
    }
    if (!queued()) return;
    const body: IngestBody = {
      schema: "genclass-ingest/1",
      ...(t.token ? { token: t.token } : {}),
      source: "browser",
      sdk: SDK,
      ...(o.release ? { release: o.release } : {}),
      platform: "browser",
      ...(q.errors.length ? { errors: q.errors as unknown as Record<string, unknown>[] } : {}),
      ...(q.spans.length ? { spans: q.spans } : {}),
      ...(q.vitals.length ? { vitals: q.vitals } : {}),
      ...(q.sessions.length ? { sessions: q.sessions } : {}),
    };
    q = { errors: [], spans: [], vitals: [], sessions: [] };
    // paused (a back-off) or over the page load's budget: what is held is dropped, never kept for later
    if (stopped || clock.now() < pausedUntil || L.sends >= REQUESTS_MAX) return;
    const fit = fitBatch(body, beacon ? HIDE_MAX : BODY_MAX);
    if (!fit) return;
    L.sends++;
    try {
      const p = ctx.transport.send(url, fit.json, { beacon });
      if (p && typeof (p as Promise<unknown>).then === "function")
        (p as Promise<unknown>).then(
          () => void (fails = 0),
          (e: unknown) => {
            try {
              const st = (e as { status?: unknown } | null)?.status;
              const ra = (e as { retryAfterMs?: unknown } | null)?.retryAfterMs;
              if (st === 403) {
                stop(false);
                ctx.done("rejected");
              } else if (st === 429 || (st === 503 && typeof ra === "number")) pausedUntil = clock.now() + (typeof ra === "number" ? ra : BACKOFF_MS);
              // a collector that cannot be reached (a CSP, a blocker, a dead address) or keeps failing: stop asking
              else if (++fails >= FAIL_MAX) pausedUntil = Infinity;
            } catch {
              /* never into the app */
            }
          },
        );
    } catch {
      /* a transport that throws loses this batch only */
    }
  };
  /** The page is being hidden: everything goes in the one batch at the end of onHidden. */
  let hiding = false;
  const added = (): void => {
    if (!hiding && queued() >= FLUSH_AT) flush(false);
  };

  // --------------------------------------------------------------------------------------------- crumbs

  const crumbs: { t: number; kind: Crumb["kind"]; label: string; status?: number; ms?: number }[] = [];
  const crumb = (c: (typeof crumbs)[number]): void => {
    crumbs.push(c);
    if (crumbs.length > CRUMBS_MAX) crumbs.shift();
  };
  const crumbsAt = (at: number): Crumb[] => {
    const out: Crumb[] = [];
    for (const c of crumbs) if (c.t <= at) out.push({ ago: Math.max(0, Math.round(at - c.t)), kind: c.kind, label: c.label, ...(c.status !== undefined ? { status: c.status } : {}), ...(c.ms !== undefined ? { ms: c.ms } : {}) });
    return out;
  };

  // --------------------------------------------------------------------------------------------- errors

  const recording = (at: number): { rec?: string; recAt?: number } => {
    try {
      const c = ctx.watch.c;
      const id = c?.id;
      if (!c || typeof c.at !== "function" || typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id) || rt.watch?.recording !== id) return {};
      return { rec: id, recAt: Math.max(0, Math.round(c.at() - (clock.now() - at))) };
    } catch {
      return {};
    }
  };

  const capture = (n: { type: string; message: string; frames: Frame[]; fingerprint?: string[] }, handled: boolean, at: number, trace?: { traceId?: string; spanId?: string }): void => {
    if (handled) L.handled = true;
    else (L.crashed = true), (view.crashed = true);
    if (!o.errors) return;
    const top = n.frames[n.frames.length - 1];
    const kind = n.fingerprint ? n.fingerprint.join("|") : `${n.type}|${top?.file ?? ""}:${top?.line ?? ""}:${top?.col ?? ""}|${top?.fn ?? ""}`;
    const key = `${kind}|${n.message}`;
    const seen = L.same.get(key) ?? 0;
    if (seen >= MAX_SAME || L.errors >= MAX_ERRORS) return;
    L.same.set(key, seen + 1);
    L.errors++;
    view.errors++;
    const first = !L.firsts.has(kind);
    if (first) L.firsts.add(kind);
    const cr = crumbsAt(at);
    const traceId = trace ? trace.traceId : view.traceId;
    const spanId = trace ? trace.spanId : view.spanId;
    q.errors.push({
      type: n.type,
      message: n.message,
      level: "error",
      handled,
      frames: n.frames,
      ts: wall(at),
      route: here(),
      ...(traceId ? { traceId, ...(spanId ? { spanId } : {}) } : {}),
      ...recording(at),
      ...(first ? { first: true as const } : {}),
      ...(cr.length ? { crumbs: cr } : {}),
      ...(n.fingerprint ? { fingerprint: n.fingerprint } : {}),
    });
    crumb({ t: at, kind: "error", label: n.type });
    if (errorTimer !== null) clock.clearTimeout(errorTimer);
    errorTimer = clock.setTimeout(() => {
      errorTimer = null;
      try {
        settle(false);
        flush(false);
      } catch {
        /* never into the app */
      }
    }, ERROR_DEBOUNCE_MS);
    added();
  };

  const error = (handled: boolean, raw: unknown, at: number, ev?: unknown): void => {
    if (stopped) return;
    // nothing more can be sent this page load and the session already knows: an error loop costs no parsing
    if ((!o.errors || L.errors >= MAX_ERRORS) && (handled ? L.handled : L.crashed && view.crashed)) return;
    try {
      const n = normalizeError(raw, ev, origin);
      // what the app reported itself (handled) is always kept
      if (n && (handled || !notTheApps(raw, n))) capture(n, handled, at);
    } catch {
      /* never into the app */
    }
  };

  // ------------------------------------------------------------------------------------------- requests

  const appTraces = new WeakMap<object, TraceRef>();
  const resources: ResEntry[] = [];
  const pending: Pending[] = [];

  const resourceFor = (p: Pending): ResEntry | undefined => {
    const href = p.op.url;
    if (!href) return undefined;
    let list: ResEntry[] = resources.filter((e) => e.name === href);
    if (!list.length) {
      try {
        list = (perf?.getEntriesByName?.(href, "resource") ?? []) as unknown as ResEntry[];
      } catch {
        list = [];
      }
    }
    const end = p.op.end ?? p.op.start;
    let best: ResEntry | undefined;
    for (const e of list) {
      if (e.startTime < p.op.start - 50 || e.startTime > end + 50) continue;
      if (!best || Math.abs(e.startTime - p.op.start) < Math.abs(best.startTime - p.op.start)) best = e;
    }
    return best;
  };

  const pushSpan = (s: Record<string, unknown>, isView = false): boolean => {
    if (L.spans >= (isView ? SPANS_MAX : SPANS_MAX - VIEW_SPANS)) return false;
    L.spans++;
    q.spans.push(s);
    added();
    return true;
  };

  /** Turn the requests that ended at least SPAN_SETTLE_MS ago (all with `all`) into spans where they qualify. */
  const settle = (all: boolean): void => {
    if (settleTimer !== null) {
      clock.clearTimeout(settleTimer);
      settleTimer = null;
    }
    const now = clock.now();
    for (let i = 0; i < pending.length; ) {
      const p = pending[i];
      if (!all && now - p.at < SPAN_SETTLE_MS) {
        i++;
        continue;
      }
      pending.splice(i, 1);
      const e = resourceFor(p);
      const link = serverLink(e);
      if (!(p.force || link || p.appSampled || p.view.sampled) || !p.traceId || !p.spanId) continue;
      const bytes = e ? e.transferSize || e.encodedBodySize : undefined;
      const ms = (p.op.end ?? now) - p.op.start;
      if (
        pushSpan({
          traceId: p.traceId,
          spanId: p.spanId,
          ...(p.parentId ? { parentId: p.parentId } : {}),
          ...(link ? { link } : {}),
          name: `${p.req.method} ${p.req.route}`,
          kind: "client",
          op: "http",
          start: wall(p.op.start),
          ms: r1(Math.max(0, ms)),
          status: p.failed ? "error" : "ok",
          attrs: { method: p.req.method, route: p.req.route, ...(p.code !== undefined ? { status: p.code } : {}), ...(p.req.host ? { host: p.req.host } : {}), ...(bytes && bytes > 0 ? { bytes } : {}) },
        })
      ) {
        p.view.children++;
        // a request of a view that already ended: that view's span goes now, so the request has its parent
        if (p.view !== view) emitView(p.view);
      }
    }
    if (pending.length && !stopped) settleTimer = clock.setTimeout(() => guard(() => settle(false)), SPAN_SETTLE_MS + 50);
  };

  const onEnd = (op: OpRec): void => {
    if (stopped || (op.kind !== "fetch" && op.kind !== "xhr") || op.genclass) return;
    // the collector's own address (an app's telemetry transport may send through the page's fetch): never a crumb or span
    if (op.url && (op.url.startsWith(url) || op.url.startsWith(t.endpoint))) return;
    const req = requestOf(t, op.method, op.url, g.location?.href);
    if (!req) return;
    const end = op.end ?? clock.now();
    const ms = Math.max(0, Math.round(end - op.start));
    const code = typeof op.code === "number" ? op.code : undefined;
    const label = `${req.method} ${req.route}`;
    crumb({ t: end, kind: "request", label, ...(code !== undefined ? { status: code } : {}), ms });
    if (!o.requests || op.status === "aborted" || op.status === "blocked" || op.code === "aborted") return;
    const failed = op.status === "error";
    const app = op.scope ? appTraces.get(op.scope) : undefined;
    const v = op.start < view.start && prev ? prev : view;
    if (op.start - v.start < NAV_SPAN_MS) v.lastEnd = Math.max(v.lastEnd, end);
    const traceId = app?.traceId ?? v.traceId;
    const p: Pending = {
      op,
      req,
      view: v,
      ...(traceId ? { traceId, parentId: app?.spanId ?? v.spanId, spanId: randomHex(crypto, 8) } : {}),
      force: failed || ms >= SLOW_MS,
      appSampled: !!app?.sampled,
      failed,
      ...(code !== undefined ? { code } : {}),
      at: clock.now(),
    };
    pending.push(p);
    if (pending.length > 200) pending.shift();
    // 500 and over, or no answer at all: an error of its own (a status under 500 never is)
    const hard = code !== undefined ? code >= 500 : failed;
    if (hard)
      capture(
        { type: "RequestFailed", message: `${label} ${code !== undefined ? `answered ${code}` : "got no response"}`, frames: [], fingerprint: ["request", label, code !== undefined ? "5xx" : "network"] },
        true,
        end,
        p.traceId ? { traceId: p.traceId, spanId: p.spanId } : {},
      );
    if (settleTimer === null) settleTimer = clock.setTimeout(() => guard(() => settle(false)), SPAN_SETTLE_MS + 50);
  };

  // ------------------------------------------------------------------------------------------ page speed

  const PO = g.PerformanceObserver;
  const supported: readonly string[] = (PO && Array.isArray(PO.supportedEntryTypes) ? PO.supportedEntryTypes : []) as readonly string[];
  const observers: { disconnect(): void }[] = [];
  const observe = (type: string, fn: (e: PerformanceEntry) => void, extra?: Record<string, unknown>): boolean => {
    if (!PO || !supported.includes(type)) return false;
    try {
      const ob = new PO((list) => {
        try {
          for (const e of list.getEntries()) fn(e);
        } catch {
          /* never into the app */
        }
      });
      ob.observe({ type, buffered: true, ...extra });
      observers.push(ob);
      return true;
    } catch {
      return false;
    }
  };
  const navEntry = (): NavEntry | undefined => {
    try {
      return perf?.getEntriesByType?.("navigation")?.[0] as NavEntry | undefined;
    } catch {
      return undefined;
    }
  };

  let firstHidden = doc?.visibilityState === "hidden" && !doc.prerendering ? 0 : Infinity;
  try {
    for (const e of perf?.getEntriesByType?.("visibility-state") ?? []) if (e.name === "hidden") firstHidden = Math.min(firstHidden, e.startTime);
  } catch {
    /* not supported */
  }
  let lcp: (PerformanceEntry & { element?: unknown; url?: string }) | undefined;
  let lcpDone = false;
  let fcp: number | undefined;
  let cls = new ClsWindows();
  let clsOn = false;
  const inp = new InpTracker();
  const loafs: LoafLike[] = [];
  let dev: ReturnType<typeof deviceOf> | undefined;
  const device = (): ReturnType<typeof deviceOf> => {
    if (dev) return dev;
    const mm = (s: string): boolean => {
      try {
        return !!g.matchMedia?.(s).matches;
      } catch {
        return false;
      }
    };
    const has = typeof g.matchMedia === "function";
    return (dev = deviceOf(has ? (mm("(max-width: 767.98px)") ? 767 : mm("(max-width: 1279.98px)") ? 1279 : 1280) : undefined, mm("(pointer: coarse)")));
  };
  const nativeCount = (): number | undefined => (typeof perf?.interactionCount === "number" ? perf.interactionCount : undefined);

  const vital = (name: string, value: number, route: string, extra: Record<string, unknown> = {}, at = clock.now()): void => {
    if (!o.vitals || !Number.isFinite(value) || value < 0) return;
    const out: Record<string, unknown> = { name, value: name === "CLS" ? Math.round(value * 10_000) / 10_000 : r1(value), route, ts: wall(at), device: device() };
    for (const k in extra) if (extra[k] !== undefined) out[k] = extra[k];
    q.vitals.push(out);
    added();
  };

  /** The view's INP, once: at the first hidden with interactions, or when the app leaves the view (then `leaving`). */
  const reportInp = (v: View, leaving: boolean): void => {
    const it = v.inpSent ? undefined : inp.pick(nativeCount());
    if (leaving) inp.reset(nativeCount());
    if (!it) return;
    v.inpSent = true;
    const route = v.route;
    let s = Infinity;
    let e = 0;
    for (const x of it.entries) (s = Math.min(s, x.startTime)), (e = Math.max(e, x.startTime + x.duration));
    const scripts = topScripts(framesIn(loafs, s, e));
    vital("INP", it.latency, route, { target: selectorOf(inpTarget(it)), parts: inpParts(it), ...(scripts.length ? { scripts } : {}) });
  };

  // RENDERS: React commits per second, read from state discovery's own counter (no patching), while visible
  let renderTimer: unknown = null;
  let renderMax = 0;
  let renderLast: number | undefined;
  let renderAt = 0;
  let renderMisses = 0;
  const renderTick = (): void => {
    renderTimer = null;
    // hidden: the next visible tick starts a new count (commits while hidden are not in any one second)
    if (stopped || doc?.visibilityState === "hidden") return void (renderLast = undefined);
    const c = rt.discoveryStats?.()?.react?.commits;
    if (typeof c === "number") {
      const now = clock.now();
      // per second of the time that really passed: a busy page runs this tick late, never more than once a second
      if (renderLast !== undefined) renderMax = Math.max(renderMax, Math.round(((c - renderLast) * 1_000) / Math.max(1_000, now - renderAt)));
      renderLast = c;
      renderAt = now;
    } else if (++renderMisses >= 10) return;
    renderTimer = clock.setTimeout(() => guard(renderTick), 1_000);
  };

  const reportLoad = (): void => {
    if (L.reported) return;
    L.reported = true;
    const route = L.route;
    if (L.restored) {
      if (L.restorePaint !== undefined) {
        vital("FCP", L.restorePaint, route);
        vital("LCP", L.restorePaint, route);
      }
    } else {
      const nav = navEntry();
      const act = nav?.activationStart ?? 0;
      if (nav && typeof nav.responseStart === "number" && nav.responseStart > 0) vital("TTFB", Math.max(0, nav.responseStart - act), route);
      if (fcp !== undefined) vital("FCP", Math.max(0, fcp - act), route);
      if (lcp) {
        // the image's request: the last entry for its address that started before it painted (web-vitals)
        let res: ResEntry | undefined;
        try {
          if (lcp.url) for (const e of (perf?.getEntriesByName?.(lcp.url, "resource") ?? []) as unknown as ResEntry[]) if ((e.requestStart || e.startTime) <= lcp.startTime) res = e;
        } catch {
          /* none */
        }
        vital("LCP", Math.max(0, lcp.startTime - act), route, { target: selectorOf(lcp.element), file: fileOf(lcp.url || undefined), parts: lcpParts(lcp.startTime, nav, res) });
      }
    }
    if (clsOn) vital("CLS", cls.value, route, { target: selectorOf(cls.node()) });
    const heap = perf?.memory?.usedJSHeapSize;
    if (typeof heap === "number" && heap > 0) vital("MEM", heap / 1_048_576, route);
    if (renderMax > 0) vital("RENDERS", renderMax, route);
  };

  const emitView = (v: View): void => {
    if (v.sent || !v.traceId || !v.spanId || !(v.sampled || v.children > 0 || v.errors > 0)) return;
    let end = v.lastEnd;
    if (v.op === "pageload" && !L.restored) {
      const le = navEntry()?.loadEventEnd;
      end = typeof le === "number" && le > 0 ? le : Math.max(end, clock.now());
    }
    if (pushSpan({ traceId: v.traceId, spanId: v.spanId, name: v.route, kind: "browser", op: v.op, start: wall(v.start), ms: r1(Math.max(0, end - v.start)), status: v.crashed ? "error" : "ok", attrs: { route: v.route } }, true)) v.sent = true;
  };

  const session = (): void => {
    if (L.sessionSent || !o.sessions) return;
    L.sessionSent = true;
    q.sessions.push({ status: L.crashed ? "crashed" : L.handled ? "errored" : "ok", count: 1, ts: wall(L.start) });
    added();
  };

  /** The page is hidden or going away: report what this page load has, then send with sendBeacon. */
  const onHidden = (): void => {
    if (stopped) return;
    firstHidden = Math.min(firstHidden, clock.now());
    hiding = true;
    try {
      settle(true);
      reportLoad();
      reportInp(view, false);
      emitView(view);
      session();
    } finally {
      hiding = false;
    }
    flush(true);
  };

  // --------------------------------------------------------------------------------------- the wiring

  const guard = (fn: () => void): void => {
    try {
      fn();
    } catch {
      /* never into the app */
    }
  };
  const listen = (target: Listenable | undefined, type: string, fn: (e: Event) => void, once = false): void => {
    if (typeof target?.addEventListener !== "function") return;
    const lo = { capture: true, passive: true, ...(once ? { once: true } : {}) };
    const h = (e: Event): void => guard(() => fn(e));
    target.addEventListener(type, h as (e: never) => void, lo);
    offs.push(() => target.removeEventListener?.(type, h as (e: never) => void, lo));
  };

  // steps before an error: route changes, clicks and changed fields (a selector, never text or a value), requests
  offs.push(
    rt.on("event", (ev: RtEvent) =>
      guard(() => {
        if (stopped || ev.kind !== "nav") return;
        const raw = typeof ev.data?.route === "string" ? ev.data.route : undefined;
        const r = t.route(raw ? raw.replace(/[?#].*$/, "") || "/" : undefined) ?? "/";
        crumb({ t: ev.t, kind: "nav", label: r });
        if (r === view.route) return;
        // a soft navigation: the view it leaves reports its INP and its span; the next one is a trace of its own
        settle(true);
        reportInp(view, true);
        emitView(view);
        prev = view;
        view = newView("navigation", ev.t);
        view.route = r;
      }),
    ),
  );
  listen(doc, "click", (e) => {
    const s = selectorOf((e as { target?: unknown }).target, true);
    if (s) crumb({ t: clock.now(), kind: "click", label: s });
  });
  // a field the visitor changed (typed into, picked from): the field as a selector, never what it holds
  listen(doc, "change", (e) => {
    const s = selectorOf((e as { target?: unknown }).target);
    if (s) crumb({ t: clock.now(), kind: "input", label: s });
  });
  offs.push(rt.ops.onEnd((op) => guard(() => onEnd(op))));

  if (o.requests) {
    // an app-set traceparent or sentry-trace header: the request's span joins that trace (PROTOCOL.md section 5)
    const own = Object.prototype.hasOwnProperty.call(rt, "scopeOf");
    const scopeOf0 = rt.scopeOf;
    const wrapped = (r: Parameters<RuntimeImpl["scopeOf"]>[0]): ReturnType<RuntimeImpl["scopeOf"]> => {
      const sc = scopeOf0.call(rt, r);
      try {
        if (sc && sc !== "ignore" && r?.headers) {
          const tr = headerTrace(r.headers);
          if (tr) appTraces.set(sc, tr);
        }
      } catch {
        /* never into the app */
      }
      return sc;
    };
    rt.scopeOf = wrapped;
    offs.push(() => {
      if (rt.scopeOf !== wrapped) return;
      if (own) rt.scopeOf = scopeOf0;
      else delete (rt as { scopeOf?: unknown }).scopeOf;
    });
    observe("resource", (e) => {
      const r = e as unknown as ResEntry;
      if (r.initiatorType !== "fetch" && r.initiatorType !== "xmlhttprequest") return;
      resources.push(r);
      if (resources.length > 150) resources.shift();
    });
  }

  if (o.vitals) {
    observe("paint", (e) => {
      if (e.name === "first-contentful-paint" && e.startTime < firstHidden && fcp === undefined) fcp = e.startTime;
    });
    observe("largest-contentful-paint", (e) => {
      if (!lcpDone && e.startTime < firstHidden) lcp = e as typeof lcp;
    });
    clsOn = observe("layout-shift", (e) => cls.add(e as unknown as ShiftEntryLike));
    observe("event", (e) => inp.add(e as unknown as EventEntryLike), { durationThreshold: 40 });
    observe("first-input", (e) => inp.add(e as unknown as EventEntryLike));
    const onFrame = (e: PerformanceEntry, loaf: boolean): void => {
      const f = e as unknown as LoafLike;
      if (loaf) {
        loafs.push(f);
        if (loafs.length > LOAF_KEEP) loafs.shift();
      }
      if (f.duration < FREEZE_MS || L.freezes >= FREEZE_MAX) return;
      L.freezes++;
      const scripts = loaf ? topScripts([f]) : [];
      vital("FREEZE", f.duration, view.route, scripts.length ? { scripts } : {}, f.startTime);
    };
    if (!observe("long-animation-frame", (e) => onFrame(e, true))) observe("longtask", (e) => onFrame(e, false));
    // LCP stops at the first input
    const stopLcp = (): void => void (lcpDone = true);
    listen(g, "keydown", stopLcp, true);
    listen(g, "click", stopLcp, true);
    renderTimer = clock.setTimeout(() => guard(renderTick), 1_000);
  }

  listen(doc, "visibilitychange", () => {
    if (doc?.visibilityState === "hidden") onHidden();
    else if (o.vitals && renderTimer === null && renderMisses < 10) {
      renderLast = undefined;
      renderTimer = clock.setTimeout(() => guard(renderTick), 1_000);
    }
  });
  listen(g, "pagehide", onHidden);
  listen(g, "pageshow", (e) => {
    if (!(e as { persisted?: boolean }).persisted || stopped) return;
    // restored from the back/forward cache: a new page load with a trace and a session of its own (pagehide already
    // reported the one before)
    settle(true);
    emitView(view);
    L = newLoad(true);
    prev = undefined;
    view = newView("navigation", L.start);
    firstHidden = Infinity;
    cls = new ClsWindows();
    inp.reset(nativeCount());
    const at = L.start;
    const load = L;
    const raf = (fn: () => void): void => {
      if (typeof g.requestAnimationFrame === "function") g.requestAnimationFrame(() => guard(fn));
      else clock.setTimeout(() => guard(fn), 16);
    };
    raf(() => raf(() => void (load.restorePaint = clock.now() - at)));
  });

  // errors caught before the chunk loaded
  for (const e of ctx.early.splice(0)) error(e[0], e[1], e[2], e[3]);

  function stop(send: boolean): void {
    if (stopped) return;
    if (send) {
      settle(true);
      flush(false);
    }
    stopped = true;
    for (const off of offs.splice(0)) guard(off);
    for (const ob of observers.splice(0)) guard(() => ob.disconnect());
    for (const h of [errorTimer, settleTimer, renderTimer]) if (h !== null) guard(() => clock.clearTimeout(h));
    errorTimer = settleTimer = renderTimer = null;
    pending.length = 0;
  }

  return { error, stop };
}
