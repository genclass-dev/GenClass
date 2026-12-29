// Traces: ids, the W3C `traceparent` header, which traces are sent, and the span handle the app gets.
//
// Invariants:
// - A trace is sent whole or not at all, decided when its first span in this process ends: sent when it was sampled
//   (the caller's sampled flag, or `tracesSampleRate` applied to the trace id, so every service with the same rate
//   picks the same traces), when one of its spans failed or an error was captured in it, or when its server span took
//   SLOW_MS or more. A sampled trace's spans are sent as they end. Any other's finished spans are held until it is
//   decided, at most HELD_MAX of them and HELD_ALL over all traces: past that the trace that has held longest drops
//   what it holds, so many requests that stay open (event streams) cannot fill the memory.
// - An error seen in a trace that was not going to be sent turns sending on from that span on.
// - A span is ended once; ending it again does nothing.

import type { Ids } from "./util.js";
import { cut } from "./util.js";

/** A server span that took this long makes its trace sent whatever the sample rate. */
export const SLOW_MS = 1000;
/** Finished spans held per trace until it is decided. */
export const HELD_MAX = 300;
/** Finished spans held over all undecided traces. */
export const HELD_ALL = 5000;
/** A span made this long after its trace's first span ended starts a trace of its own (Client.span). */
export const DETACH_MS = 60_000;

export type SpanKind = "server" | "client" | "internal" | "producer" | "consumer";

/** The attributes of a span that are sent; the collector keeps no others (docs/platform/PROTOCOL.md 2.2). */
export const SPAN_ATTRS = [
  "method",
  "route",
  "status",
  "host",
  "db",
  "db.op",
  "db.query",
  "db.name",
  "rows",
  "msg.system",
  "msg.dest",
  "rpc.system",
  "rpc.method",
  "error",
  "bytes",
  "cache",
  "fn",
  "retry",
  "cold",
] as const;
export type SpanAttr = (typeof SPAN_ATTRS)[number];
export type SpanAttrs = Partial<Record<SpanAttr, string | number | boolean>>;
const ATTR_NAMES: ReadonlySet<string> = new Set(SPAN_ATTRS);
/** Characters kept of a database statement, and of any other text attribute. */
export const QUERY_MAX = 2000;
const ATTR_MAX = 200;

/** One finished span as it is sent. */
export interface SpanRecord {
  traceId: string;
  spanId: string;
  parentId?: string;
  name: string;
  kind: SpanKind;
  op?: string;
  /** Epoch milliseconds, fractions allowed. */
  start: number;
  ms: number;
  status: "ok" | "error";
  attrs?: SpanAttrs;
}

/** One trace as this process sees it. */
export interface Trace {
  traceId: string;
  /** Picked by the caller's sampled flag or by the sample rate. */
  sampled: boolean;
  /** null until decided; then whether its spans are sent. */
  keep: boolean | null;
  held: SpanRecord[];
  /** When its first span in this process ended. */
  ended?: number;
}

/** A span of the app's own, from `withSpan` or `startSpan`. */
export interface Span {
  readonly traceId: string;
  readonly spanId: string;
  /** Adds attributes; only the names in SPAN_ATTRS are sent. */
  setAttrs(attrs: SpanAttrs): void;
  setStatus(status: "ok" | "error"): void;
  /** Ends the span now. A second call does nothing. */
  end(): void;
}

/** The span handed out when the SDK is off: it holds nothing and does nothing. */
export const NO_SPAN: Span = Object.freeze({ traceId: "", spanId: "", setAttrs() {}, setStatus() {}, end() {} });

export interface Incoming {
  traceId: string;
  parentId: string;
  sampled: boolean;
}

/**
 * A `traceparent` header's trace id, parent id and sampled flag (W3C Trace Context). null for anything that is not
 * valid: wrong length for version 00, version ff, upper-case hex, an id of zeros.
 */
export function parseTraceparent(v: unknown): Incoming | null {
  if (typeof v !== "string" || v.length < 55 || v.length > 512) return null;
  const s = v.trim();
  const m = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-|$)/.exec(s);
  if (!m || m[1] === "ff") return null;
  if (m[1] === "00" && s.length !== 55) return null;
  if (/^0+$/.test(m[2]!) || /^0+$/.test(m[3]!)) return null;
  return { traceId: m[2]!, parentId: m[3]!, sampled: (parseInt(m[4]!, 16) & 1) === 1 };
}

/** A version-00 `traceparent` value. */
export const formatTraceparent = (traceId: string, spanId: string, sampled: boolean): string => `00-${traceId}-${spanId}-${sampled ? "01" : "00"}`;

/** The sampled flag passed on to another service: the trace is sent, or will be unless it stays fast and clean. */
export const sampledFlag = (t: Trace): boolean => t.keep === true || (t.keep === null && t.sampled);

/** Whether a trace id falls under a sample rate: the same id gives the same answer in every process. */
export function inSample(traceId: string, rate: number): boolean {
  if (!(rate > 0)) return false;
  if (rate >= 1) return true;
  return parseInt(traceId.slice(24, 32), 16) / 0x1_0000_0000 < rate;
}

/** The attributes that are sent of what the app gave: known names, short values. */
export function cleanAttrs(into: SpanAttrs, attrs: unknown): void {
  if (attrs === null || typeof attrs !== "object") return;
  for (const [k, v] of Object.entries(attrs as Record<string, unknown>)) {
    if (!ATTR_NAMES.has(k)) continue;
    if (typeof v === "string") into[k as SpanAttr] = cut(v, k === "db.query" ? QUERY_MAX : ATTR_MAX);
    else if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean") into[k as SpanAttr] = v;
  }
}

/** Decides which traces are sent and hands their spans on. */
export class Tracer {
  /** The traces that hold spans, the one that began to hold them first in front, and how many they hold. */
  private readonly holding = new Set<Trace>();
  private heldAll = 0;

  constructor(
    private readonly rate: number,
    readonly ids: Ids,
    private readonly emit: (span: SpanRecord) => void,
    private readonly slowMs: number = SLOW_MS,
  ) {}

  /** A new trace, or the caller's when a valid `traceparent` came in. */
  begin(incoming?: Incoming | null): Trace {
    const traceId = incoming ? incoming.traceId : this.ids.trace();
    const sampled = incoming?.sampled === true || inSample(traceId, this.rate);
    return { traceId, sampled, keep: sampled ? true : null, held: [] };
  }

  /** Takes what a trace holds out of it. */
  private release(trace: Trace): SpanRecord[] {
    const held = trace.held;
    trace.held = [];
    this.heldAll -= held.length;
    this.holding.delete(trace);
    return held;
  }

  /** A span has ended. `root`: it is the trace's first span in this process, so the trace is decided now. */
  end(trace: Trace, span: SpanRecord, root: boolean): void {
    if (root) trace.ended = span.start + span.ms;
    if (span.status === "error") this.force(trace);
    if (trace.keep === true) {
      this.emit(span);
      return;
    }
    if (trace.keep === false) return;
    // the root ends last: it is never the one left out
    if (root || trace.held.length < HELD_MAX) {
      if (this.heldAll >= HELD_ALL) {
        const longest = this.holding.values().next().value;
        if (longest) this.release(longest);
      }
      trace.held.push(span);
      this.heldAll++;
      this.holding.add(trace);
    }
    if (root) {
      const keep = span.kind === "server" && span.ms >= this.slowMs;
      trace.keep = keep;
      const held = this.release(trace);
      if (keep) for (const s of held) this.emit(s);
    }
  }

  /** An error was seen in the trace: what is held is sent, and so is every span that ends from now on. */
  force(trace: Trace): void {
    if (trace.keep === true) return;
    trace.keep = true;
    for (const s of this.release(trace)) this.emit(s);
  }
}

/** A span that is open. Client, database and the app's own spans are of this class. */
export class OpenSpan implements Span {
  status: "ok" | "error" = "ok";
  readonly attrs: SpanAttrs = {};
  /** When the response's headers arrived (a fetch whose body is never read ends there). */
  headersAt?: number;
  private done = false;

  constructor(
    private readonly tracer: Tracer,
    private readonly now: () => number,
    readonly trace: Trace,
    readonly spanId: string,
    readonly parentId: string | undefined,
    private name: string,
    private readonly kind: SpanKind,
    private readonly op: string | undefined,
    private readonly start: number,
    private readonly root: boolean,
  ) {}

  get traceId(): string {
    return this.trace.traceId;
  }

  get ended(): boolean {
    return this.done;
  }

  setAttrs(attrs: SpanAttrs): void {
    try {
      if (!this.done) cleanAttrs(this.attrs, attrs);
    } catch {
      /* an attribute that cannot be read is left out */
    }
  }

  setStatus(status: "ok" | "error"): void {
    if (!this.done && (status === "ok" || status === "error")) this.status = status;
  }

  /** Changes the span's name before it ends (a server span is named once its route is known). */
  rename(name: string): void {
    if (!this.done && typeof name === "string" && name) this.name = name;
  }

  end(at?: number): void {
    if (this.done) return;
    this.done = true;
    try {
      const end = typeof at === "number" ? at : this.now();
      const attrs = this.attrs;
      let has = false;
      for (const _ in attrs) {
        has = true;
        break;
      }
      this.tracer.end(
        this.trace,
        {
          traceId: this.trace.traceId,
          spanId: this.spanId,
          ...(this.parentId ? { parentId: this.parentId } : {}),
          name: cut(this.name, 120),
          kind: this.kind,
          ...(this.op ? { op: this.op } : {}),
          start: this.start,
          ms: Math.max(0, end - this.start),
          status: this.status,
          ...(has ? { attrs } : {}),
        },
        this.root,
      );
    } catch {
      /* a span that cannot be recorded is dropped */
    }
  }
}
