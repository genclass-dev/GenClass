// @genclass/node: GenClass for Node.js servers. Errors with their stack, traces across inbound and outbound HTTP and
// database calls, logs, metrics, check-ins of scheduled jobs, release health and four measured checks, sent in
// `genclass-ingest/1` (docs/platform/PROTOCOL.md) to POST <endpoint>/v1/ingest.
//
// Invariants:
// - No runtime dependency; only Node's own modules.
// - Every exported function is safe to call before `init`, after `close`, and without a key: it then does nothing
//   (withSpan and withMonitor just call the function they are given).
// - No exported function throws because of the SDK. What the app's own function throws reaches the app unchanged.
// - `init` called again replaces the client it made before; the old one stops its hooks at once and sends what it
//   holds in the background.

import { Client, type CaptureOptions, type CheckInOptions, type Internals, type MetricOptions, type SpanOptions } from "./client.js";
import { registry } from "./context.js";
import type { Options } from "./options.js";
import type { CheckInStatus, Level, MonitorConfig } from "./records.js";
import { NO_SPAN, type Span } from "./trace.js";

export { instrumentDb, sqlShape } from "./db.js";
export { VERSION } from "./version.js";
export type { CaptureOptions, CheckInOptions, MetricOptions, SpanOptions } from "./client.js";
export type { ChecksOption, Options } from "./options.js";
export type { CheckInStatus, Level, MonitorConfig } from "./records.js";
export type { Span, SpanAttrs, SpanAttr } from "./trace.js";
export type { HostRule } from "./hosts.js";

/** What `init` returns. */
export interface GenClassClient {
  /** true when this client reports (a key was found, `enabled` is not false, it is not closed). */
  readonly active: boolean;
  /** Sends what is held. Resolves within `timeoutMs` (default 2000) to true when nothing is left unsent. */
  flush(timeoutMs?: number): Promise<boolean>;
  /** Stops every hook and timer, then sends what is held, like `flush`. */
  close(timeoutMs?: number): Promise<boolean>;
}

const current = (): Client | null => {
  const c = registry.client;
  return c instanceof Client || (c !== null && typeof c === "object" && typeof (c as Client).captureException === "function") ? (c as Client) : null;
};

const facade = (c: Client): GenClassClient => ({
  get active() {
    return c.active;
  },
  flush: (timeoutMs?: number) => c.flush(timeoutMs).catch(() => false),
  close: (timeoutMs?: number) => c.close(timeoutMs).catch(() => false),
});

/**
 * Starts the SDK. Options fall back to environment variables: GENCLASS_KEY, GENCLASS_ENDPOINT, GENCLASS_SERVICE,
 * GENCLASS_RELEASE, GENCLASS_ENVIRONMENT (else NODE_ENV). Without a key it does nothing. Call it once, before the
 * app makes its server; a second call replaces the first.
 */
export function init(options: Options = {}, internals?: Internals): GenClassClient {
  let c: Client | null = null;
  try {
    const prev = current();
    registry.client = null;
    if (prev) void prev.close().catch(() => false);
    c = new Client(options, internals);
    c.start();
    if (c.active) registry.client = c;
  } catch {
    // a start that failed half-way removes what it had added, so no hook runs for a client the app cannot reach
    if (c) void c.close(0).catch(() => false);
    c = new Client({ enabled: false });
  }
  return facade(c);
}

/**
 * Reports an error: its type, message (300 characters, with the types of its `cause` chain) and stack frames. Inside
 * a request it carries the request's trace and route, marks the request's session errored and makes its trace sent.
 * The same error object is reported once.
 */
export function captureException(err: unknown, options?: CaptureOptions): void {
  try {
    current()?.captureException(err, options);
  } catch {
    /* never throws */
  }
}

const log =
  (level: Level) =>
  (message: unknown, attrs?: Record<string, unknown>): void => {
    try {
      current()?.log(level, message, attrs);
    } catch {
      /* never throws */
    }
  };

/** Log lines with the active trace and span ids. `attrs`: at most 16 short values (string, number, boolean). */
export const logger = {
  debug: log("debug"),
  info: log("info"),
  warn: log("warning"),
  error: log("error"),
};

const metric =
  (type: "counter" | "gauge" | "distribution") =>
  (name: string, value: number, options?: MetricOptions): void => {
    try {
      current()?.metric(type, name, value, options);
    } catch {
      /* never throws */
    }
  };

const count = metric("counter");

/**
 * Metrics. Names: letters, digits, `_ . : / -`. Counters with the same name, unit and tags are summed per send; a
 * gauge sends its last value per send; every distribution value is sent.
 */
export const metrics = {
  count: (name: string, value = 1, options?: MetricOptions): void => count(name, value, options),
  gauge: metric("gauge"),
  distribution: metric("distribution"),
};

/**
 * A check-in of a scheduled job. Returns the id it used: `checkIn(slug, "in_progress")` makes one, which the job's
 * "ok" or "error" check-in passes back. `config` creates or changes the job's monitor.
 */
export function checkIn(slug: string, status: CheckInStatus, options?: CheckInOptions): string {
  try {
    const c = current();
    if (c) return c.checkIn(slug, status, options);
  } catch {
    /* never throws */
  }
  return typeof options?.id === "string" ? options.id : "";
}

/**
 * Runs a scheduled job between check-ins: "in_progress" before, then "ok" or "error" with its duration. Returns what
 * `fn` returns (a promise settles the same way; one with methods of its own comes back without them, so that the
 * check-in has its real outcome) and rethrows what it throws.
 */
export function withMonitor<T>(slug: string, fn: () => T, config?: MonitorConfig): T {
  if (typeof fn !== "function") return undefined as T;
  const c = current();
  if (!c) return fn();
  return c.withMonitor(slug, fn, config);
}

/**
 * Runs `fn` in a span of its own, a child of the active span. The span ends when `fn` returns or its promise
 * settles, with status "error" when it throws or rejects. Returns what `fn` returns: a query that runs only when it
 * is awaited is not started here, and a promise with methods of its own keeps them (its span ends at once).
 */
export function withSpan<T>(name: string, fn: (span: Span) => T, options?: SpanOptions): T {
  if (typeof fn !== "function") return undefined as T;
  const c = current();
  if (!c) return fn(NO_SPAN);
  return c.withSpan(name, fn, options);
}

/** A span the app ends itself with `span.end()`; a child of the active span. It does not become the active span. */
export function startSpan(name: string, options?: SpanOptions): Span {
  try {
    const c = current();
    if (c) return c.startSpan(name, options);
  } catch {
    /* never throws */
  }
  return NO_SPAN;
}

/** Names the active request's route as a template ("/users/:id"), for frameworks whose route the SDK cannot read. */
export function setRoute(template: string): void {
  try {
    current()?.setRoute(template);
  } catch {
    /* never throws */
  }
}

/** The active trace's ids (for a log line written by another library); undefined outside a trace. */
export function activeTrace(): { traceId: string; spanId?: string } | undefined {
  try {
    return current()?.activeIds();
  } catch {
    return undefined;
  }
}

/** Sends what the active client holds. Resolves to true when nothing is left unsent (also with no client). */
export function flush(timeoutMs?: number): Promise<boolean> {
  try {
    const c = current();
    return c ? c.flush(timeoutMs).catch(() => false) : Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

/** Closes the active client: stops every hook and timer, then sends what it holds. */
export function close(timeoutMs?: number): Promise<boolean> {
  try {
    const c = current();
    return c ? c.close(timeoutMs).catch(() => false) : Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}
