// One SDK client: what `init` makes. It holds the queue, the transport, the tracer and the checks, subscribes to
// Node's diagnostics channels and listens to the process events it needs.
//
// Invariants:
// - Without a key (or with `enabled: false`) the client is inert: no channel is subscribed, no listener or timer is
//   added, the console is not touched, and every call returns at once.
// - Every hook and every public method runs in try/catch: the SDK never throws into the app. A function the app
//   passes in (withSpan, withMonitor) is called once, and what it returns or throws reaches the app unchanged.
// - No module or class of the app's or Node's is patched: inbound and outbound HTTP come from diagnostics channels. An
//   inbound request's own response gets a `writeHead` that adds the header below (http.ts serverTimingOn), and on Node
//   24 it and its request an `emit` that keeps the request's context (context.ts keepContext).
//   The only changes to what the app sends are a `traceparent` request header for hosts `propagateTo` allows and a
//   `Server-Timing` response header (option `serverTiming`), each added only while headers are not sent.
// - Timers are unref'd, so the SDK never keeps a process alive; nothing blocks the event loop except the bounded wait
//   for a crash report (`crashFlushMs`) or, at an explicit process.exit with errors or check-ins still held.
// - Crash behaviour is Node's own: the SDK listens on `uncaughtExceptionMonitor`, which changes nothing about how
//   the process ends, and writes nothing to stdout or stderr unless `debug` is on. It listens on `unhandledRejection`
//   only while the app has a listener there too (put first, so it runs before an app listener that exits): a
//   listener of its own alone would stop Node from ending the process on a rejection. A listener of another copy of
//   this package never counts as the app's. A rejection the app's listener throws again is a crash, reported once,
//   at level `fatal`.
// - An error the app's own handler takes (`uncaughtException`, `unhandledRejection`) is sent on a later turn of the
//   event loop, never in the same emit: a handler that ends the process at once (process.exit) finds it still held,
//   and the `exit` listener sends it as it sends a crash report.

import * as dc from "node:diagnostics_channel";
import { gzipSync } from "node:zlib";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "node:util";
import { isMainThread, workerData } from "node:worker_threads";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Checks, type CheckReport } from "./checks.js";
import { activeCtx, keepContext, quiet, registry, type Ctx, type RequestState } from "./context.js";
import { sqlShape } from "./db.js";
import { hostName } from "./hosts.js";
import { errorCode, expressRoute, hasHeader, headerOf, originHost, serverTimingOn } from "./http.js";
import { resolveOptions, type Options, type Resolved } from "./options.js";
import { Queue } from "./queue.js";
import { INGEST_SCHEMA, LEVELS, type CheckInStatus, type ErrorRecord, type Level, type MetricType, type MonitorConfig } from "./records.js";
import { Spool, spoolPrefix } from "./spool.js";
import { describe } from "./stack.js";
import { sendSync, WORKER_MARK } from "./sync.js";
import { DETACH_MS, NO_SPAN, OpenSpan, Tracer, formatTraceparent, parseTraceparent, sampledFlag, type Span, type SpanAttrs, type SpanKind } from "./trace.js";
import { GZIP_FROM, Sender, Transport, bytesOf } from "./transport.js";
import { awaitable, cut, isObject, normRoute, pathOf, prop, randomIds, settled, str, typeName, wallClock, type Ids } from "./util.js";
import { SDK } from "./version.js";

/** Options of `captureException`. */
export interface CaptureOptions {
  /** false: the app did not catch it. Default true. */
  handled?: boolean;
  /** Default "error". */
  level?: Level;
  /** The route it happened on, when it is not the active request's. */
  route?: string;
  /** Groups errors by these strings in place of type and place (at most 4, 80 characters each). */
  fingerprint?: string[];
}

/** Options of a metric. */
export interface MetricOptions {
  unit?: string;
  tags?: Record<string, string | number | boolean>;
}

/** Options of `checkIn`. */
export interface CheckInOptions {
  /** Ties a job's end to its start: pass the id `checkIn(slug, "in_progress")` returned. */
  id?: string;
  /** How long the job ran, in milliseconds. */
  ms?: number;
  config?: MonitorConfig;
}

/** Options of `withSpan` and `startSpan`. */
export interface SpanOptions {
  /** A short operation class: "function", "queue", "render"... */
  op?: string;
  attrs?: SpanAttrs;
}

/**
 * Test seams, not part of the documented options: the clock, the ids, the spool directory, the checks' tick and
 * heap reader, the request time limit, and the directory and environment the options are read from.
 * @internal
 */
export interface Internals {
  now?: () => number;
  ids?: Ids;
  spoolDir?: string;
  tickMs?: number;
  heapUsed?: () => number;
  heapEveryTicks?: number;
  requestTimeoutMs?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Makes the event-loop delay histogram (default: monitorEventLoopDelay at LOOP_RESOLUTION_MS). */
  loopHistogram?: (resolutionMs: number) => LoopHistogram;
}

/** The part of perf_hooks' IntervalHistogram that EventLoopBlocked reads: `max` in nanoseconds. */
export interface LoopHistogram {
  readonly max: number;
  reset(): void;
  enable(): unknown;
  disable(): unknown;
}

type Listener = (message: unknown, name: string | symbol) => void;

/** Client spans waiting for their response's end; past this many, a span ends when its headers arrive. */
const AWAITING_MAX = 5000;
/** Requests watched for an abort or a stall; past this many, a request is still traced but not watched. */
const OPEN_MAX = 10_000;
/** A fetch whose body is not read within this long after its headers ends at its headers. */
const BODY_WAIT_MS = 30_000;
/** The event-loop delay histogram's timer, in milliseconds (EventLoopBlocked). */
const LOOP_RESOLUTION_MS = 20;
/** After `beforeExit`, how long the SDK starts no request of its own on the main thread. */
const QUIET_MS = 2000;
const LOG_ATTRS_MAX = 16;
const METRIC_NAME = /^[A-Za-z_][A-Za-z0-9_.:/-]{0,99}$/;
const METRIC_UNIT = /^[A-Za-z%/_.{}0-9-]{1,24}$/;
const ATTR_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/;
const CHECKIN_ID = /^[0-9a-f-]{8,36}$/i;
/**
 * Marks the SDK's own `unhandledRejection` listener in every copy and version of this package, so that no copy counts
 * another's as the app's: two copies would otherwise keep each other on the process after the app's listener is gone,
 * and Node would stop ending the process on a rejection.
 */
const REJECTION_MARK = Symbol.for("@genclass/node:unhandledRejection");

const isSdkRejectionListener = (fn: unknown): boolean => typeof fn === "function" && (fn as { [REJECTION_MARK]?: unknown })[REJECTION_MARK] === true;

/** A console argument as text without calling the app's inspect hooks: objects become a short tag. */
function argText(v: unknown): string {
  try {
    if (typeof v === "string") return v;
    if (v === null || typeof v !== "object") return typeof v === "function" ? "[Function]" : typeof v === "symbol" ? "[Symbol]" : String(v);
    if (v instanceof Error) return `${typeName(v)}: ${str(v.message)}`;
    if (Array.isArray(v)) return `[Array(${v.length})]`;
    const ctor = (v as { constructor?: { name?: unknown } }).constructor?.name;
    return `[${typeof ctor === "string" && ctor ? cut(ctor, 40) : "Object"}]`;
  } catch {
    return "[?]";
  }
}

export class Client {
  /** true when the SDK reports: a key, enabled, not closed. */
  active = false;
  readonly why: string | null;
  private readonly o: Resolved | null;
  private readonly now: () => number;
  private readonly ids: Ids;
  private readonly cwd: string;
  private readonly internals: Internals;
  private readonly queue = new Queue();
  private transport: Transport | null = null;
  private sender: Sender | null = null;
  private tracer: Tracer | null = null;
  private checks: Checks | null = null;
  private spool: Spool | null = null;
  private readonly open = new Set<RequestState>();
  private readonly responses = new WeakMap<object, RequestState>();
  private readonly clientSpans = new WeakMap<object, OpenSpan>();
  private readonly awaiting = new Set<OpenSpan>();
  private readonly captured = new WeakSet<object>();
  private subs: [string, Listener][] = [];
  private procs: [string, (...a: never[]) => void][] = [];
  private timers: NodeJS.Timeout[] = [];
  private soon: NodeJS.Timeout | null = null;
  private loop: LoopHistogram | null = null;
  /** The request whose code the SDK saw run last (for EventLoopBlocked); only its route once it has ended. */
  private lastSeen: { st: RequestState | null; route: string | null; at: number } | null = null;
  private lastTick = 0;
  private ticks = 0;
  private consoleSaved: [("warn" | "error"), (...a: unknown[]) => void, (...a: unknown[]) => void][] = [];
  private inConsole = false;
  private crashed = false;
  /** The SDK's `unhandledRejection` listener, on the process only while the app has one there (syncRejections). */
  private readonly rejection = Object.assign((reason: unknown): void => this.onRejection(reason), { [REJECTION_MARK]: true });
  /** The rejection that listener took last and its record, until the next turn of the event loop (onMonitor). */
  private rejected: { reason: unknown; rec: ErrorRecord } | null = null;
  /** Until this time the SDK starts no request of its own (the process was about to end; see onBeforeExit). */
  private quietUntil = 0;
  /** `beforeExit` was emitted and the event loop has not turned since: the process is ending by itself. */
  private ending = false;

  constructor(options: Options = {}, internals: Internals = {}) {
    this.internals = internals;
    this.now = internals.now ?? wallClock;
    this.ids = internals.ids ?? randomIds;
    this.cwd = internals.cwd ?? workingDir();
    let o: Resolved | null = null;
    let why: string | null = null;
    if (!isMainThread && (workerData as { mark?: unknown } | null)?.mark === WORKER_MARK) why = "running inside the SDK's own sender";
    else {
      const r = resolveOptions(options, internals.env ?? process.env, this.cwd);
      if ("ok" in r) o = r.ok;
      else why = r.off;
    }
    this.o = o;
    this.why = why;
    if (why !== null && options?.debug === true) this.say(`off: ${why}`);
  }

  private say(msg: string): void {
    try {
      process.stderr.write(`[genclass] ${msg}\n`);
    } catch {
      /* no stderr */
    }
  }

  private debug(msg: string): void {
    if (this.o?.debug) this.say(msg);
  }

  /** Subscribes the hooks and starts the timers. Does nothing for an inert client. */
  start(): void {
    const o = this.o;
    if (!o || this.active) return;
    this.active = true;
    const head = { schema: INGEST_SCHEMA, source: "node", sdk: SDK, service: o.service, release: o.release, environment: o.environment, platform: "node" } as const;
    this.transport = new Transport({ url: o.url, key: o.key, now: this.now, timeoutMs: this.internals.requestTimeoutMs ?? 5000, debug: (m) => this.debug(m), quiet });
    this.sender = new Sender(this.queue, head, this.transport, this.now);
    this.tracer = new Tracer(o.tracesSampleRate, this.ids, (span) => {
      if (this.transport?.accepting() && this.queue.add("spans", span)) this.flushIfFull();
    });
    this.spool = new Spool(this.internals.spoolDir ?? join(tmpdir(), "genclass-node"), spoolPrefix(o.url, o.key));
    const anyCheck = Object.values(o.checks).some((c) => c.on);
    if (anyCheck) this.checks = new Checks(o.checks, this.now, (r) => this.recordCheck(r));

    const sub = (name: string, fn: Listener): void => {
      const wrapped: Listener = (m, n) => {
        try {
          if (this.active) fn.call(this, m, n);
        } catch {
          /* a hook never throws into the app */
        }
      };
      dc.subscribe(name, wrapped);
      this.subs.push([name, wrapped]);
    };
    sub("http.server.request.start", this.onServerStart);
    sub("http.server.response.finish", this.onServerFinish);
    sub("undici:request:create", this.onFetchCreate);
    sub("undici:request:headers", this.onFetchHeaders);
    sub("undici:request:trailers", this.onFetchTrailers);
    sub("undici:request:error", this.onFetchError);
    sub("http.client.request.created", this.onHttpCreated);
    sub("http.client.request.start", this.onHttpStart);
    sub("http.client.response.finish", this.onHttpFinish);
    sub("http.client.request.error", this.onHttpError);

    const on = (event: string, fn: (...a: never[]) => void): void => {
      process.on(event as "exit", fn as () => void);
      this.procs.push([event, fn]);
    };
    on("uncaughtExceptionMonitor", (err: never, origin: never) => this.onMonitor(err, origin));
    on("beforeExit", () => this.onBeforeExit());
    on("exit", () => this.onExit());
    // the app's own unhandledRejection listeners come and go: the SDK's is on the process exactly while one of theirs is
    on("newListener", (event: never, fn: never) => this.onListeners(event, fn, 1));
    on("removeListener", (event: never, fn: never) => this.onListeners(event, fn, 0));
    this.syncRejections(0);

    const every = (ms: number, fn: () => void): void => {
      const t = setInterval(() => {
        try {
          fn();
        } catch {
          /* a timer never throws into the app */
        }
      }, ms);
      t.unref();
      this.timers.push(t);
    };
    every(o.flushMs, () => {
      if (this.sender?.pending() && this.mayStart()) void this.sender.flush();
    });
    this.lastTick = this.now();
    every(this.internals.tickMs ?? 1000, () => this.tick());
    if (o.checks.EventLoopBlocked.on) {
      try {
        this.loop = this.internals.loopHistogram ? this.internals.loopHistogram(LOOP_RESOLUTION_MS) : monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
        this.loop.enable();
      } catch {
        this.loop = null;
      }
    }
    if (o.captureConsole) this.patchConsole();
    const later = setTimeout(() => void this.drainSpool(), 0);
    later.unref();
    this.timers.push(later);
    this.debug(`on: sending to ${o.endpoint} as ${o.service ?? "(no service name)"}${o.release ? ` release ${o.release}` : ""}`);
  }

  /** Stops the hooks and timers, then sends what is held. true when nothing was left unsent. */
  async close(timeoutMs = 2000): Promise<boolean> {
    if (!this.active) return true;
    this.active = false;
    try {
      for (const [name, fn] of this.subs) dc.unsubscribe(name, fn);
      this.subs = [];
      for (const [event, fn] of this.procs) process.removeListener(event as "exit", fn as () => void);
      this.procs = [];
      process.removeListener("unhandledRejection", this.rejection);
      for (const t of this.timers) clearInterval(t);
      this.timers = [];
      if (this.soon) clearTimeout(this.soon);
      this.soon = null;
      this.rejected = null;
      this.loop?.disable();
      this.loop = null;
      this.unpatchConsole();
      if (registry.client === this) registry.client = null;
    } catch {
      /* closing never throws */
    }
    return this.drain(timeoutMs);
  }

  /** Sends what is held; resolves within `timeoutMs` to true when nothing is left unsent. */
  async flush(timeoutMs = 2000): Promise<boolean> {
    if (!this.active) return true;
    return this.drain(timeoutMs);
  }

  private async drain(timeoutMs: number): Promise<boolean> {
    const sender = this.sender;
    if (!sender) return true;
    let timer: NodeJS.Timeout | undefined;
    try {
      const limit = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, Number(timeoutMs) || 0));
        timer.unref();
      });
      return await Promise.race([sender.drain(), limit]);
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private accepting(): boolean {
    return this.active && this.transport !== null && this.transport.accepting();
  }

  /**
   * Whether the SDK may start a request by itself now. Not in the moments after `beforeExit`: an async request then
   * would keep a process that was about to end alive until it is answered (an address that drops packets: the
   * request's time limit, 5 s, which cuts a connect still under way too). What `flush` and `close` send for the app is
   * not held back.
   */
  private mayStart(): boolean {
    return !this.crashed && this.now() >= this.quietUntil;
  }

  private flushIfFull(): void {
    if (this.queue.full()) this.flushSoon();
  }

  /**
   * Starts a send on a later turn of the event loop (an unref'd timer), after what runs now has finished: an app
   * handler that ends the process in the same emit finds the record still held, and onExit sends it.
   */
  private flushSoon(): void {
    if (this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      this.rejected = null;
      try {
        if (this.active && this.mayStart()) void this.sender?.flush();
      } catch {
        /* the next regular send takes it */
      }
    }, 0);
    this.soon.unref();
  }

  // ------------------------------------------------------------------------------------------ spans and routes

  private span(c: Ctx | undefined, name: string, kind: SpanKind, op: string | undefined): OpenSpan {
    const tracer = this.tracer!;
    const t = this.now();
    // A loop a request started (a poller, a cache refresher) keeps that request's context for the life of the process.
    // Well after the trace ended, with no span of it open around this one, its work is not that request's any more.
    const over = c?.trace?.ended !== undefined && t - c.trace.ended > DETACH_MS && (c.span?.ended ?? true);
    const trace = (!over && c?.trace) || tracer.begin(null);
    const root = trace !== c?.trace;
    return new OpenSpan(tracer, this.now, trace, this.ids.span(), root ? undefined : c?.span?.spanId, name, kind, op, t, root);
  }

  private seen(st: RequestState | undefined): void {
    if (st && !st.done) this.lastSeen = { st, route: null, at: this.now() };
  }

  private routeOf(st: RequestState): string {
    if (st.template) return normRoute(st.template);
    const express = expressRoute(st.req);
    return normRoute(express ?? st.path);
  }

  // ------------------------------------------------------------------------------------------ inbound requests

  private onServerStart(m: unknown): void {
    const req = prop(m, "request") as IncomingMessage | undefined;
    const res = prop(m, "response") as ServerResponse | undefined;
    if (!req || !res || this.responses.has(res)) return;
    if (str(headerOf(req, "user-agent")).startsWith("genclass-node/")) return;
    const t = this.now();
    const method = cut(str(req.method), 10).toUpperCase() || "GET";
    const path = pathOf(req.url);
    const incoming = parseTraceparent(headerOf(req, "traceparent"));
    const tracer = this.tracer!;
    const trace = tracer.begin(incoming);
    // named by its method and route when it ends (endRequest), once the route is known
    const span = new OpenSpan(tracer, this.now, trace, this.ids.span(), incoming?.parentId, method, "server", "http", t, true);
    const st: RequestState = {
      req,
      res,
      method,
      path,
      start: t,
      span,
      trace,
      errored: false,
      kinds: new Set(),
      done: false,
      traceId: trace.traceId,
      spanId: span.spanId,
      route: () => this.routeOf(st),
      headersSent: () => prop(res, "headersSent") === true,
    };
    this.responses.set(res, st);
    if (this.open.size < OPEN_MAX) this.open.add(st);
    const ctx: Ctx = { trace, span, req: st };
    registry.als.enterWith(ctx);
    try {
      keepContext(req, ctx);
      keepContext(res, ctx);
    } catch {
      /* an object that takes no change: its late events have no context on Node 24 */
    }
    this.lastSeen = { st, route: null, at: t };
    if (this.o!.serverTiming && !res.headersSent) {
      try {
        serverTimingOn(res, `traceparent;desc="${formatTraceparent(trace.traceId, span.spanId, true)}"`);
      } catch {
        /* a response that takes no header gets none */
      }
    }
    this.checks?.requestStart(st, {
      contentLength: headerOf(req, "content-length") ?? "",
      client: `${str(prop(prop(req, "socket"), "remoteAddress"))}|${headerOf(req, "x-forwarded-for") ?? ""}`,
      idempotencyKey: headerOf(req, "idempotency-key") !== undefined,
    });
  }

  private onServerFinish(m: unknown): void {
    const res = prop(m, "response");
    const st = isObject(res) ? this.responses.get(res) : undefined;
    if (st && !st.done) this.endRequest(st, false);
  }

  /** Ends an inbound request's span and counts its session. `aborted`: the connection closed before the response ended. */
  private endRequest(st: RequestState, aborted: boolean): void {
    st.done = true;
    this.open.delete(st);
    // the last request seen keeps only its route once it ends, so its objects are not held
    if (this.lastSeen?.st === st) this.lastSeen = { st: null, route: this.routeOf(st), at: this.lastSeen.at };
    const route = this.routeOf(st);
    const code = prop(st.res, "statusCode");
    const status = typeof code === "number" && (!aborted || st.headersSent()) ? code : undefined;
    st.span.rename(`${st.method} ${route}`);
    st.span.setAttrs({ method: st.method, route, ...(status !== undefined ? { status } : {}), ...(aborted ? { error: "aborted" } : {}) });
    if (status !== undefined && status >= 500) st.span.setStatus("error");
    st.span.end();
    this.queue.session(st.errored || (status !== undefined && status >= 500) ? "errored" : "ok");
    this.checks?.requestEnd(st);
    // work the request started may keep its context for the life of the process: from here on that holds the route, not
    // the request, its body and its response
    st.template = route;
    st.route = () => route;
    st.headersSent = () => true;
    st.req = null;
    st.res = null;
  }

  // ------------------------------------------------------------------------------------------ outbound requests

  private clientSpan(request: object, method: string, host: string, path: string): OpenSpan | null {
    const c = activeCtx();
    if (c?.quiet || this.clientSpans.has(request)) return null;
    const span = this.span(c, `${method} ${normRoute(path)}`, "client", "http");
    span.setAttrs({ method, ...(host ? { host } : {}), route: normRoute(path) });
    this.clientSpans.set(request, span);
    this.seen(c?.req);
    return span;
  }

  private onFetchCreate(m: unknown): void {
    const request = prop(m, "request");
    if (!isObject(request)) return;
    const host = originHost(prop(request, "origin"));
    const method = cut(str(prop(request, "method")), 10).toUpperCase() || "GET";
    const span = this.clientSpan(request, method, host, pathOf(prop(request, "path")));
    if (!span || !host || !this.o!.propagate(host) || hasHeader(prop(request, "headers"), "traceparent")) return;
    const add = prop(request, "addHeader");
    if (typeof add === "function") Reflect.apply(add, request, ["traceparent", formatTraceparent(span.traceId, span.spanId, sampledFlag(span.trace))]);
  }

  private onFetchHeaders(m: unknown): void {
    const request = prop(m, "request");
    const span = isObject(request) ? this.clientSpans.get(request) : undefined;
    if (!span || span.ended) return;
    const status = prop(prop(m, "response"), "statusCode");
    if (typeof status === "number") {
      span.setAttrs({ status });
      if (status >= 500) span.setStatus("error");
    }
    span.headersAt = this.now();
    if (this.awaiting.size >= AWAITING_MAX) {
      span.end();
      this.clientSpans.delete(request as object);
    } else this.awaiting.add(span);
  }

  private onFetchTrailers(m: unknown): void {
    const request = prop(m, "request");
    const span = isObject(request) ? this.clientSpans.get(request) : undefined;
    if (!span) return;
    this.awaiting.delete(span);
    this.clientSpans.delete(request as object);
    span.end();
  }

  private onFetchError(m: unknown): void {
    const request = prop(m, "request");
    const span = isObject(request) ? this.clientSpans.get(request) : undefined;
    if (!span) return;
    this.awaiting.delete(span);
    this.clientSpans.delete(request as object);
    span.setStatus("error");
    span.setAttrs({ error: errorCode(prop(m, "error")) });
    span.end();
  }

  private httpClientSpan(m: unknown, inject: boolean): void {
    const request = prop(m, "request");
    if (!isObject(request) || this.clientSpans.has(request)) return;
    const host = hostName(str(prop(request, "host")));
    const method = cut(str(prop(request, "method")), 10).toUpperCase() || "GET";
    const span = this.clientSpan(request, method, host, pathOf(prop(request, "path")));
    if (!span || !inject || !host || !this.o!.propagate(host)) return;
    const r = request as { headersSent?: boolean; getHeader?: (n: string) => unknown; setHeader?: (n: string, v: string) => unknown };
    try {
      if (r.headersSent !== true && typeof r.getHeader === "function" && typeof r.setHeader === "function" && r.getHeader("traceparent") === undefined) {
        r.setHeader("traceparent", formatTraceparent(span.traceId, span.spanId, sampledFlag(span.trace)));
      }
    } catch {
      /* a request whose headers are already written gets no header */
    }
  }

  private onHttpCreated(m: unknown): void {
    this.httpClientSpan(m, true);
  }

  /** Node versions without `http.client.request.created` start the span here, when headers are already written. */
  private onHttpStart(m: unknown): void {
    this.httpClientSpan(m, false);
  }

  private onHttpFinish(m: unknown): void {
    const request = prop(m, "request");
    const span = isObject(request) ? this.clientSpans.get(request) : undefined;
    if (!span) return;
    this.clientSpans.delete(request as object);
    const status = prop(prop(m, "response"), "statusCode");
    if (typeof status === "number") {
      span.setAttrs({ status });
      if (status >= 500) span.setStatus("error");
    }
    span.end();
  }

  private onHttpError(m: unknown): void {
    const request = prop(m, "request");
    const span = isObject(request) ? this.clientSpans.get(request) : undefined;
    if (!span) return;
    this.clientSpans.delete(request as object);
    span.setStatus("error");
    span.setAttrs({ error: errorCode(prop(m, "error")) });
    span.end();
  }

  // ------------------------------------------------------------------------------------------ the tick

  private tick(): void {
    const t = this.now();
    for (const s of this.awaiting) {
      if (s.ended) this.awaiting.delete(s);
      else if (t - (s.headersAt ?? t) >= BODY_WAIT_MS) {
        this.awaiting.delete(s);
        s.end(s.headersAt);
      }
    }
    for (const st of this.open) {
      if (st.done) {
        this.open.delete(st);
        continue;
      }
      const res = st.res as { destroyed?: boolean; writableFinished?: boolean };
      const socket = prop(st.req, "socket") as { destroyed?: boolean } | undefined;
      if ((res.destroyed === true || socket?.destroyed === true) && res.writableFinished !== true) this.endRequest(st, true);
    }
    const checks = this.checks;
    if (checks) {
      checks.sweep(this.open);
      if (this.loop) {
        // Read once every timer that is due has run: after a block this tick can run before the histogram's own timer,
        // which has then not recorded the block yet, and the next tick would read it with no request to name.
        const seen = this.lastSeen;
        const since = this.lastTick;
        setImmediate(() => {
          try {
            this.readLoop(seen, since);
          } catch {
            // never into the app
          }
        }).unref();
      }
      if (this.o!.checks.HeapGrowing.on && ++this.ticks % (this.internals.heapEveryTicks ?? 10) === 0) {
        checks.heap(this.internals.heapUsed ? this.internals.heapUsed() : getHeapStatistics().used_heap_size);
      }
    }
    this.lastTick = t;
  }

  /** EventLoopBlocked's reading; `seen` is the request the SDK last saw run, `since` the tick before this one. */
  private readLoop(seen: Client["lastSeen"], since: number): void {
    const { loop, checks } = this;
    if (!loop || !checks) return;
    // The histogram records the time between two runs of its own timer, its resolution included: the delay is
    // what is past the resolution. It is reset only after a reading at the threshold, because a reset also drops
    // the interval that is running, so a reset every tick would lose a block that began just before it.
    const maxMs = Math.max(0, loop.max / 1e6 - LOOP_RESOLUTION_MS);
    if (maxMs < this.o!.checks.EventLoopBlocked.thresholdMs) return;
    loop.reset();
    const route = seen && seen.at >= since ? (seen.st ? seen.st.route() : (seen.route ?? undefined)) : undefined;
    checks.loopDelay(maxMs, route);
  }

  // ------------------------------------------------------------------------------------------ errors

  private errorRecord(err: unknown, opts: CaptureOptions, c: Ctx | undefined): ErrorRecord {
    const d = describe(err, this.cwd);
    const level = LEVELS.includes(opts.level as Level) ? (opts.level as Level) : "error";
    const route = typeof opts.route === "string" && opts.route ? normRoute(opts.route) : c?.req ? this.routeOf(c.req) : undefined;
    const fingerprint = Array.isArray(opts.fingerprint)
      ? opts.fingerprint
          .slice(0, 4)
          .map((p) => cut(str(p), 80))
          .filter(Boolean)
      : [];
    let first = false;
    if (c?.req) {
      const top = d.frames[d.frames.length - 1];
      const kind = `${d.type} ${top?.file ?? ""}:${top?.line ?? ""}`;
      if (!c.req.kinds.has(kind) && c.req.kinds.size < 100) {
        c.req.kinds.add(kind);
        first = true;
      }
    }
    return {
      type: d.type,
      message: d.message,
      level,
      handled: opts.handled !== false,
      frames: d.frames,
      ts: this.now(),
      ...(route ? { route } : {}),
      ...(c?.trace ? { traceId: c.trace.traceId } : {}),
      ...(c?.trace && c.span ? { spanId: c.span.spanId } : {}),
      ...(first ? { first: true as const } : {}),
      ...(fingerprint.length ? { fingerprint } : {}),
    };
  }

  /** Reports an error. See `captureException` in index.ts. */
  captureException(err: unknown, opts: CaptureOptions = {}): void {
    this.capture(err, opts);
  }

  /** captureException's work: the record it put in the queue, or null when it put none. Never throws. */
  private capture(err: unknown, opts: CaptureOptions): ErrorRecord | null {
    try {
      if (!this.accepting()) return null;
      if (isObject(err)) {
        if (this.captured.has(err)) return null;
        this.captured.add(err);
      }
      const c = activeCtx();
      const o = isObject(opts) ? opts : {};
      const rec = this.errorRecord(err, o, c);
      const held = this.queue.add("errors", rec);
      if (held) this.flushIfFull();
      if (rec.level === "error" || rec.level === "fatal") {
        if (c?.req) c.req.errored = true;
        if (c?.trace) this.tracer!.force(c.trace);
      }
      this.seen(c?.req);
      return held ? rec : null;
    } catch {
      /* a report that cannot be made is dropped */
      return null;
    }
  }

  private recordCheck(r: CheckReport): void {
    try {
      if (!this.accepting()) return;
      const rec: ErrorRecord = {
        type: r.type,
        message: r.message,
        level: "warning",
        frames: [],
        ts: this.now(),
        ...(r.route ? { route: r.route } : {}),
        ...(r.traceId ? { traceId: r.traceId } : {}),
        ...(r.traceId && r.spanId ? { spanId: r.spanId } : {}),
        fingerprint: r.fingerprint,
      };
      this.queue.add("errors", rec);
      this.debug(`check ${r.type}: ${r.message}`);
    } catch {
      /* dropped */
    }
  }

  private onMonitor(err: unknown, origin: unknown): void {
    try {
      if (!this.active) return;
      const fatal = process.listenerCount("uncaughtException") === 0 && !process.hasUncaughtExceptionCaptureCallback();
      if (!fatal) {
        // the app's handler runs next and may call process.exit at once: the record stays held until a later turn,
        // so onExit still finds it (a send started now would have taken it out of the queue)
        this.captureException(err, { handled: false });
        this.flushSoon();
        return;
      }
      this.crashed = true;
      const c = activeCtx();
      // a rejection the SDK's unhandledRejection listener took that the app's own listener threw again (a common way
      // to make rejections crash): its record, still held, is the crash's, as it was before the SDK listened there
      const r = this.rejected;
      this.rejected = null;
      const i = r && Object.is(r.reason, err) ? this.queue.errors.indexOf(r.rec) : -1;
      let rec: ErrorRecord | null = null;
      if (r && i >= 0) {
        this.queue.errors.splice(i, 1);
        rec = { ...r.rec, level: "fatal" };
      } else if (!(isObject(err) && this.captured.has(err))) rec = this.errorRecord(err, { handled: false, level: "fatal" }, c);
      const json = this.sender!.last(rec, true);
      if (json) this.sendNow(json);
      this.debug(`crash (${str(origin)}): the report was handed over`);
    } catch {
      /* the process ends as it would without the SDK */
    }
  }

  /**
   * A rejection the app's own `unhandledRejection` listener takes (Node then neither ends the process nor emits
   * `uncaughtExceptionMonitor`): reported like an uncaught exception the app handles, and sent on a later turn.
   */
  private onRejection(reason: unknown): void {
    try {
      if (!this.active) return;
      const rec = this.capture(reason, { handled: false });
      // kept until the next turn, in case the app's listener, which runs next, throws it again (onMonitor)
      this.rejected = rec ? { reason, rec } : null;
      this.flushSoon();
    } catch {
      /* dropped */
    }
  }

  /** A listener was added (`coming` 1, before the add) or removed (0, after it): keeps syncRejections true. */
  private onListeners(event: unknown, fn: unknown, coming: number): void {
    if (event === "unhandledRejection" && !isSdkRejectionListener(fn)) this.syncRejections(coming);
  }

  /**
   * Puts the SDK's `unhandledRejection` listener on the process, first, while the app has a listener there, and takes
   * it off when the app has none or the client is closed. Whether a rejection ends the process stays Node's decision:
   * the SDK's listener is never the only one, and the listener of another copy of this package (another version,
   * with a client of its own) never counts as the app's. `coming`: an app listener about to be added. Never throws:
   * it runs inside the app's own `process.on` and `process.off`.
   */
  private syncRejections(coming: number): void {
    try {
      const all = process.listeners("unhandledRejection");
      const mine = all.includes(this.rejection);
      const theirs = all.filter((fn) => !isSdkRejectionListener(fn)).length + coming;
      if (this.active && theirs > 0) {
        if (!mine) process.prependListener("unhandledRejection", this.rejection);
      } else if (mine) process.removeListener("unhandledRejection", this.rejection);
    } catch {
      /* left as it is */
    }
  }

  /** Sends a body while the main thread waits (at most crashFlushMs); writes it to the spool when that fails. */
  private sendNow(json: string): boolean {
    const o = this.o!;
    let sent = false;
    if (o.crashFlushMs > 0 && this.transport!.accepting()) {
      let payload: string | Uint8Array = json;
      let gz = false;
      if (bytesOf(json) > GZIP_FROM) {
        try {
          payload = gzipSync(json);
          gz = true;
        } catch {
          payload = json;
        }
      }
      sent = sendSync(o.url, this.transport!.headers(gz), payload, o.crashFlushMs);
    }
    if (!sent) this.spool?.writeSync(json);
    return sent;
  }

  /**
   * The event loop is empty and the process is about to end by itself. Nothing is sent here: anything started now (a
   * worker too) turns the loop once more, Node then emits `beforeExit` again, and an app whose own listener logs a line
   * would go round for ever. onExit, which comes next and only once, sends what is held. When the app's listener
   * started work instead, the loop turns, `ending` is taken back, and a later `beforeExit` sets it again (the immediate
   * is unref'd: alone it does not keep the process). No request is started on the main thread in the next QUIET_MS
   * (mayStart): one to an address that drops packets would hold the process until the request's time limit (5 s).
   */
  private onBeforeExit(): void {
    try {
      if (!this.active || this.crashed) return;
      this.quietUntil = this.now() + QUIET_MS;
      this.ending = true;
      setImmediate(() => {
        this.ending = false;
      }).unref();
    } catch {
      /* exits as it would */
    }
  }

  /**
   * The process ends now. What is held leaves the way a crash report does: a worker thread sends it while the main
   * thread waits (at most crashFlushMs), else it goes to the spool. All of it when the process ends by itself; on the
   * app's own `process.exit()` only when errors, check-ins or crashed sessions are held, which are worth the wait.
   */
  private onExit(): void {
    try {
      if (!this.active || this.crashed || !(this.ending || this.queue.urgent())) return;
      const retry = this.ending ? this.sender!.takeRetry() : null;
      const json = this.sender!.last(null, false);
      if (json && retry) this.spool?.writeSync(retry);
      const body = json ?? retry;
      if (body) this.sendNow(body);
    } catch {
      /* exits as it would */
    }
  }

  private async drainSpool(): Promise<void> {
    try {
      const spool = this.spool;
      const sender = this.sender;
      if (!spool || !sender || !this.active || !this.mayStart()) return;
      const n = await spool.drain(async (json) => {
        if (!this.active || !this.mayStart()) return "failed";
        // from a worker that does not keep the process alive: a short script never waits for an earlier report
        const out = await sender.sendRaw(json, true);
        return out === "sent" ? "sent" : out === "drop" ? "refused" : "failed";
      });
      if (n) this.debug(`sent ${n} report(s) kept from an earlier crash`);
    } catch {
      /* kept for the next start */
    }
  }

  // ------------------------------------------------------------------------------------------ logs and metrics

  /** One log line. See `logger` in index.ts. */
  log(level: Level, message: unknown, attrs?: Record<string, unknown>): void {
    try {
      if (!this.accepting()) return;
      const body = cut(typeof message === "string" ? message : argText(message), 1000);
      if (!body) return;
      const kept: Record<string, string | number | boolean> = {};
      let n = 0;
      if (isObject(attrs)) {
        for (const [k, v] of Object.entries(attrs)) {
          if (n >= LOG_ATTRS_MAX) break;
          if (!ATTR_KEY.test(k)) continue;
          if (typeof v === "string") kept[k] = cut(v, 200);
          else if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean") kept[k] = v;
          else continue;
          n++;
        }
      }
      const c = activeCtx();
      if (c?.quiet) return;
      this.queue.add("logs", {
        ts: this.now(),
        level,
        body,
        ...(n ? { attrs: kept } : {}),
        ...(c?.trace ? { traceId: c.trace.traceId } : {}),
        ...(c?.trace && c.span ? { spanId: c.span.spanId } : {}),
      });
      this.flushIfFull();
    } catch {
      /* dropped */
    }
  }

  private patchConsole(): void {
    for (const level of ["warn", "error"] as const) {
      const orig = console[level] as (...a: unknown[]) => void;
      if (typeof orig !== "function") continue;
      const self = this;
      const patched = function (this: unknown, ...args: unknown[]): void {
        Reflect.apply(orig, this, args);
        if (self.inConsole) return;
        self.inConsole = true;
        try {
          self.log(level === "warn" ? "warning" : "error", format(...args.map(argText)));
        } catch {
          /* dropped */
        } finally {
          self.inConsole = false;
        }
      };
      try {
        console[level] = patched;
        this.consoleSaved.push([level, orig, patched]);
      } catch {
        /* a frozen console stays as it is: nothing is captured from it */
      }
    }
  }

  private unpatchConsole(): void {
    for (const [level, orig, patched] of this.consoleSaved) {
      try {
        if (console[level] === patched) console[level] = orig;
      } catch {
        /* left as it is */
      }
    }
    this.consoleSaved = [];
  }

  /** One metric value. See `metrics` in index.ts. */
  metric(type: MetricType, name: unknown, value: unknown, opts?: MetricOptions): void {
    try {
      if (!this.accepting()) return;
      if (typeof name !== "string" || !METRIC_NAME.test(name)) {
        this.debug(`metric name not valid, dropped: ${cut(str(name), 60)}`);
        return;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) return;
      const unit = typeof opts?.unit === "string" && METRIC_UNIT.test(opts.unit) ? opts.unit : undefined;
      let tags: Record<string, string> | undefined;
      if (isObject(opts?.tags)) {
        let n = 0;
        for (const [k, v] of Object.entries(opts!.tags)) {
          if (n >= 8) break;
          if (!ATTR_KEY.test(k) || !(typeof v === "string" || typeof v === "number" || typeof v === "boolean")) continue;
          (tags ??= {})[k] = cut(String(v), 60);
          n++;
        }
      }
      if (this.queue.metric(type, name, value, unit, tags, this.now())) this.flushIfFull();
    } catch {
      /* dropped */
    }
  }

  // ------------------------------------------------------------------------------------------ check-ins

  /** One check-in. See `checkIn` in index.ts. Returns the id used ("" when none). */
  checkIn(slug: unknown, status: CheckInStatus, opts: CheckInOptions = {}): string {
    const given = typeof opts?.id === "string" && CHECKIN_ID.test(opts.id) ? opts.id.toLowerCase().replace(/-/g, "") : undefined;
    const id = given ?? (status === "in_progress" ? this.ids.trace() : "");
    try {
      if (!this.accepting()) return id;
      const s = cut(str(slug).trim().toLowerCase(), 200).replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);
      if (!s || !["in_progress", "ok", "error"].includes(status)) return id;
      const ms = typeof opts?.ms === "number" && Number.isFinite(opts.ms) && opts.ms >= 0 ? Math.round(opts.ms) : undefined;
      const config = cleanMonitorConfig(opts?.config);
      if (this.queue.add("checkins", { slug: s, status, ...(id ? { id } : {}), ...(ms !== undefined ? { ms } : {}), ts: this.now(), ...(config ? { config } : {}) })) this.flushIfFull();
    } catch {
      /* dropped */
    }
    return id;
  }

  /** Runs a scheduled job with check-ins around it. See `withMonitor` in index.ts. */
  withMonitor<T>(slug: string, fn: () => T, config?: MonitorConfig): T {
    if (typeof fn !== "function") return undefined as T;
    let id = "";
    let start = 0;
    try {
      start = this.now();
      id = this.checkIn(slug, "in_progress", { config });
    } catch {
      /* the job runs whatever happens to its check-in */
    }
    const fin = (status: CheckInStatus): void => {
      try {
        this.checkIn(slug, status, { id, ms: this.now() - start, config });
      } catch {
        /* dropped */
      }
    };
    let r: T;
    try {
      r = fn();
    } catch (e) {
      fin("error");
      throw e;
    }
    // `sure`: a check-in must never say "ok" for a job that failed, so a promise always gives its real outcome here
    if (awaitable(r)) return settled(r, () => fin("ok"), () => fin("error"), true);
    fin("ok");
    return r;
  }

  // ------------------------------------------------------------------------------------------ the app's spans

  /** Runs `fn` in a span of its own. See `withSpan` in index.ts. */
  withSpan<T>(name: unknown, fn: (span: Span) => T, opts: SpanOptions = {}): T {
    if (typeof fn !== "function") return undefined as T;
    let span: OpenSpan | null = null;
    let inner: Ctx | null = null;
    try {
      if (this.accepting()) {
        const c = activeCtx();
        if (!c?.quiet) {
          span = this.span(c, cut(str(name), 120) || "span", "internal", typeof opts?.op === "string" ? cut(opts.op, 24) : undefined);
          if (opts?.attrs) span.setAttrs(opts.attrs);
          inner = { trace: span.trace, span, ...(c?.req && span.trace === c.trace ? { req: c.req } : {}) };
          this.seen(c?.req);
        }
      }
    } catch {
      span = null;
    }
    if (!span || !inner) return fn(NO_SPAN);
    const s = span;
    let r: T;
    try {
      r = registry.als.run(inner, fn, s);
    } catch (e) {
      s.setStatus("error");
      s.end();
      throw e;
    }
    if (awaitable(r)) {
      return settled(
        r,
        () => s.end(),
        () => {
          s.setStatus("error");
          s.end();
        },
      );
    }
    s.end();
    return r;
  }

  /** A span the app ends itself. See `startSpan` in index.ts. */
  startSpan(name: unknown, opts: SpanOptions = {}): Span {
    try {
      if (!this.accepting()) return NO_SPAN;
      const c = activeCtx();
      if (c?.quiet) return NO_SPAN;
      const span = this.span(c, cut(str(name), 120) || "span", "internal", typeof opts?.op === "string" ? cut(opts.op, 24) : undefined);
      if (opts?.attrs) span.setAttrs(opts.attrs);
      this.seen(c?.req);
      return span;
    } catch {
      return NO_SPAN;
    }
  }

  /** Names the active request's route. See `setRoute` in index.ts. */
  setRoute(template: unknown): void {
    try {
      const c = activeCtx();
      if (c?.req && typeof template === "string" && template) c.req.template = cut(template, 500);
    } catch {
      /* ignored */
    }
  }

  /** A database span for `instrumentDb`, or null when nothing is traced now. */
  dbSpan(system: string, statement: string): OpenSpan | null {
    if (!this.accepting()) return null;
    const c = activeCtx();
    if (c?.quiet) return null;
    const shaped = sqlShape(statement, system);
    const op = /^\s*([A-Za-z]{2,20})/.exec(shaped)?.[1]?.toUpperCase();
    const span = this.span(c, shaped || system, "client", "db");
    span.setAttrs({ db: system, ...(op ? { "db.op": op } : {}), ...(shaped ? { "db.query": shaped } : {}) });
    this.seen(c?.req);
    return span;
  }

  /** The active trace's ids, for a log line written by another library. */
  activeIds(): { traceId: string; spanId?: string } | undefined {
    const c = activeCtx();
    return c?.trace ? { traceId: c.trace.traceId, ...(c.span ? { spanId: c.span.spanId } : {}) } : undefined;
  }
}

/** The working directory; "" when it was removed under the process (a deploy that deletes the old release). */
function workingDir(): string {
  try {
    return process.cwd();
  } catch {
    return "";
  }
}

function cleanMonitorConfig(v: unknown): MonitorConfig | undefined {
  if (!isObject(v)) return undefined;
  const out: MonitorConfig = {};
  const sch = prop(v, "schedule");
  const type = prop(sch, "type");
  const value = prop(sch, "value");
  if (type === "crontab" && typeof value === "string" && value.trim()) out.schedule = { type, value: cut(value.trim(), 100) };
  else if (type === "interval" && typeof value === "number" && Number.isFinite(value)) {
    const unit = prop(sch, "unit");
    if (unit === "minute" || unit === "hour" || unit === "day" || unit === "week" || unit === "month") out.schedule = { type, value, unit };
  }
  for (const k of ["marginMin", "maxRuntimeMin"] as const) {
    const n = prop(v, k);
    if (typeof n === "number" && Number.isFinite(n) && n > 0) out[k] = n;
  }
  const tz = prop(v, "timezone");
  if (typeof tz === "string" && tz) out.timezone = cut(tz, 64);
  return Object.keys(out).length ? out : undefined;
}
