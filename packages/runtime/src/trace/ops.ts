// Ops registry (CONTRACT §3): every async operation, user action and GenClass action is an Op with a causal
// parent, a root, start/end times and the global mutation sequence number at start (used to answer "what was
// the version of field X when this op started").

import type { Op, OpKind, OpScope, OpStatus, TriggerKind } from "../types.js";

/** Writes made by an op's causal chain (for transition profiles). */
export interface ChainWrite {
  /** Value kind of the last write. */
  kind: string;
  /** Array length before the chain's first write (-1 when not an array). */
  len0: number;
  /** Array length after the chain's last write (-1 when not an array). */
  len1: number;
}

export interface OpRec extends Op {
  /** Scope snapshotted when the op was created (OPTIONS-SPEC §3): effective mode, protection, labels. */
  scope?: OpScope;
  /** Global applied-mutation sequence number when the op started. */
  startSeq: number;
  method?: string;
  url?: string;
  /** GraphQL: stands for the operation (a hash), since all of them share one address. */
  part?: string | undefined;
  /** Stands for the login that its headers show: a hash of them all. Undefined: they show none. */
  pass?: string | undefined;
  /** GraphQL: a query, though it is a POST. */
  asks?: boolean | undefined;
  /** The visitor asks for something new with it, though it reads like the write before (src/reflex/late.ts, `asks`). */
  anew?: boolean;
  /** The app read the answer with response.json() and its Content-Type is not JSON (rt.summary().requests, src/visual/requests.ts). */
  nj?: 1;
  /** Error message/name for failed ops. */
  errorText?: string;
  /** Instantaneous op (user action, timer tick, ws message). */
  instant?: boolean;
  /** Number of mutations applied with this op as the direct cause. */
  wrote: number;
  /** Stores written with this op as the direct cause. */
  storesWritten?: Set<string>;
  /** Transition-profile accumulator for this op's causal chain (undefined when not profiled). */
  chain?: Map<string, ChainWrite>;
  chainWrites?: number;
  /** True once the op's transition shape was folded into its profile. */
  profiled?: boolean;
  /** Triggers already raised with this op as the subject. */
  triggered?: Set<TriggerKind>;
  /** Set on the task op of a protect()ed function call: the function's name. */
  fn?: string;
  /** Root op is a GenClass action: never gated, never profiled. */
  genclass?: boolean;
  /** A press that the app never heard of (src/reflex/second.ts): no user action to anyone from then on (its kind is "genclass"). */
  skipped?: boolean;
  /** Children count (diagnostic). */
  children: number;
  /** Delivery gate result for this op's response/message (coverage of its chain's writes). */
  delivery?: {
    patterns: Set<string>;
    known: boolean;
    salient: boolean;
    decided: boolean;
    /** When it reached the delivery gate, and when its body had been read (unset: not yet, or not readable). */
    at: number;
    readAt?: number;
    /** A request its handler started was answered. */
    more?: boolean;
    /** Its causal chain has written state since. */
    wrote?: boolean;
    /** Delivered (passive) despite a newer-data conflict on these fields; `by` names the newer writer. */
    overNewer?: { paths: Set<string>; by: string; kind: "newer" | "pending" };
  };
  /** A fetch that asked past every cache (`cache` "no-store", "reload" or "no-cache"): as a read it gets no other answer. */
  fresh?: boolean;
  /**
   * Called when the app aborts the request while the delivery gate holds its response (fetch): the app never gets it.
   * Set by whoever holds deliveries (the agent's schedule); must not throw.
   */
  onAbandon?: () => void;
  /** delivery `discard`: this op's chain's writes over newer data are dropped until `until`. `body`: the answer (the last few only). */
  discardMark?: { protect: Set<string>; until: number; body?: unknown; dropped: { path: string; after: unknown; removed: boolean }[]; onDrop?: (paths: string[]) => void };
}

export interface StartOpts {
  /** Scope snapshot (network observers pass the request's; others get the current route scope). */
  scope?: OpScope;
  /** A function: computed on first read of `op.detail`, once (a push message's summary parses JSON; most are never read). */
  detail?: string | (() => string);
  cause?: OpRec | null;
  identity?: string;
  attempt?: number;
  meta?: Record<string, unknown>;
  instant?: boolean;
  method?: string;
  url?: string;
  asks?: boolean | undefined;
  part?: string | undefined;
  pass?: string | undefined;
  startSeq: number;
  t: number;
}

/**
 * An op as it is kept: there is one for every message of a socket, so what most of them never need is made on first
 * use: the text of the detail (kept then; empty → undefined, as an unset detail) and the map of field versions.
 */
class Rec {
  declare private map: Map<string, number> | undefined;
  declare private text: string | (() => string) | undefined;
  declare id: number;
  declare kind: OpKind;
  declare name: string;
  declare start: number;
  declare attempt: number;
  declare startSeq: number;
  declare wrote: number;
  declare children: number;
  // (`declare`, and set here: the script-tag build sets each declared field through a helper)
  constructor(id: number, kind: OpKind, name: string, o: StartOpts) {
    this.id = id;
    this.kind = kind;
    this.name = name;
    this.start = o.t;
    this.attempt = o.attempt ?? 1;
    this.startSeq = o.startSeq;
    this.wrote = this.children = 0;
    this.map = undefined;
    this.text = o.detail || undefined;
  }
  get detail(): string | undefined {
    const f = this.text;
    if (typeof f !== "function") return f;
    this.text = undefined;
    try {
      this.text = f() || undefined;
    } catch {
      /* no detail then */
    }
    return this.text as string | undefined;
  }
  set detail(v: string | undefined) {
    this.text = v;
  }
  get reads(): Map<string, number> {
    return (this.map ??= new Map());
  }
}

export const isRead = (method: string): boolean => method === "GET" || method === "HEAD";
/** A request's address without its query. */
export const resource = (url = ""): string => url.replace(/[?#].*/, "").replace(/\/$/, "");

/** Two addresses that are the same, or one above the other. */
const meets = (x: string | undefined, y: string | undefined): boolean => {
  const [a, b] = [`${resource(x)}/`, `${resource(y)}/`];
  return a !== "/" && b !== "/" && (a.startsWith(b) || b.startsWith(a));
};

const MAX_OPS = 2000;
const KEEP_OPS = 1500;

/** Gate steps 1–3 for an op: protected, cross-origin, or created under an off/observe route scope (never acted on). */
export function blockOf(op: OpRec | null | undefined): "protected" | "cross-origin" | "scope" | null {
  const sc = op?.scope;
  if (!sc) return null;
  if (sc.protected) return "protected";
  if (sc.crossOrigin) return "cross-origin";
  if (sc.mode === "off" || sc.mode === "observe") return "scope";
  return null;
}

export class OpRegistry {
  private nextId = 1;
  /** The id the next op will get (tests: situation() must consume none). */
  get peekNextId(): number {
    return this.nextId;
  }
  readonly byId = new Map<number, OpRec>();
  readonly inFlight = new Set<OpRec>();
  private endListeners = new Set<(op: OpRec) => void>();

  start(kind: OpKind, name: string, o: StartOpts): OpRec {
    const cause = o.cause ?? null;
    const id = this.nextId++;
    const op = new Rec(id, kind, name, o) as OpRec;
    if (o.part) op.part = o.part;
    if (o.asks) op.asks = true;
    if (o.identity) op.identity = o.identity;
    if (o.pass) op.pass = o.pass;
    if (o.meta) op.meta = o.meta;
    if (o.method) op.method = o.method;
    if (o.url) op.url = o.url;
    if (cause) {
      op.cause = cause.id;
      op.root = cause.root ?? cause.id;
      cause.children++;
      if (cause.genclass || cause.kind === "genclass") op.genclass = true;
    } else {
      op.root = id;
    }
    if (kind === "genclass") op.genclass = true;
    if (o.instant) {
      op.instant = true;
      op.end = o.t;
      op.status = "ok";
    } else {
      this.inFlight.add(op);
    }
    this.byId.set(id, op);
    if (this.byId.size > MAX_OPS) this.prune();
    return op;
  }

  end(op: OpRec, t: number, status: OpStatus, code?: number | string, errorText?: string): void {
    if (op.end !== undefined && !this.inFlight.has(op)) return;
    op.end = t;
    op.status = status;
    if (code !== undefined) op.code = code;
    if (errorText) op.errorText = errorText;
    this.inFlight.delete(op);
    for (const fn of this.endListeners) {
      try {
        fn(op);
      } catch {
        /* ignore */
      }
    }
  }

  onEnd(fn: (op: OpRec) => void): () => void {
    this.endListeners.add(fn);
    return () => this.endListeners.delete(fn);
  }

  get(id: number | undefined | null): OpRec | undefined {
    return id === undefined || id === null ? undefined : this.byId.get(id);
  }

  /** Ancestors from the direct cause upwards (bounded). */
  ancestors(op: OpRec, max = 12): OpRec[] {
    const out: OpRec[] = [];
    let cur = this.get(op.cause);
    while (cur && out.length < max) {
      out.push(cur);
      cur = this.get(cur.cause);
    }
    return out;
  }

  /** True when `a` is `b` or one of b's ancestors. */
  isAncestorOrSelf(a: OpRec, b: OpRec): boolean {
    if (a === b) return true;
    let cur = this.get(b.cause);
    let n = 0;
    while (cur && n++ < 16) {
      if (cur === a) return true;
      cur = this.get(cur.cause);
    }
    return false;
  }

  /** An identical request led to `op`: its code sends the same thing again on purpose (a loop, a poll). */
  repeats(op: OpRec): boolean {
    return !!op.identity && this.ancestors(op).some((a) => a.identity === op.identity);
  }

  /**
   * Whether another write went out after `since` (and before `until`, when given) to its address, one above it or one
   * below it: what `since` did, or read, may no longer stand.
   */
  overwritten(since: OpRec, until?: OpRec): boolean {
    for (const o of this.byId.values()) {
      if (o.id <= since.id || o.id >= (until?.id ?? Infinity) || !o.method || isRead(o.method)) continue;
      if (o.identity && o.identity === since.identity) continue; // the same write once more
      if (meets(since.url, o.url)) return true;
    }
    return false;
  }

  /** The nearest user op in the chain (self included). */
  userOf(op: OpRec | undefined | null): OpRec | undefined {
    let cur: OpRec | undefined = op ?? undefined;
    let n = 0;
    while (cur && n++ < 16) {
      if (cur.kind === "user") return cur;
      cur = this.get(cur.cause);
    }
    return undefined;
  }

  rootOf(op: OpRec): OpRec {
    return this.get(op.root) ?? op;
  }

  private prune(): void {
    for (const [id, op] of this.byId) {
      if (this.byId.size <= KEEP_OPS) break;
      if (this.inFlight.has(op)) continue;
      this.byId.delete(id);
    }
  }
}
