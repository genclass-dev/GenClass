// Response buffering for coalesce/serve_cached (CONTRACT §7): the last good response per GET identity
// (≤ 256 KB each, ≤ 64 entries, memory only) and, for coalescing, the buffered result of identical requests that
// are in flight or finished within the last 2 s (≤ 64 entries and ≤ 4 MB, expired entries dropped). The app always
// reads its own Response object; we read a clone, so no body is ever consumed twice. Opaque / status-0 responses
// (no readable body) are shared as clones. A body still streaming after 1 s is not shared.

import type { Clock } from "../types.js";
import { isRead, type OpRec, type OpRegistry } from "../trace/ops.js";
import { renews, usedUp } from "./renewal.js";

export const MAX_BODY = 256 * 1024;
export const MAX_ENTRIES = 64;
export const COALESCE_WINDOW_MS = 2000;
/** A response body that is still streaming after this long is not buffered (not shareable). That of a renewed login gets longer: what waits for it cannot be sent any more. */
export const BUFFER_WAIT_MS = 1000;
const MAX_RECENT = 64;
const MAX_RECENT_BYTES = 4 * 1024 * 1024;

export type Buffered =
  | { kind: "body"; status: number; statusText: string; headers: [string, string][]; body: ArrayBuffer; url: string; redirected?: boolean; type?: ResponseType; t: number }
  | { kind: "opaque"; res: Response; status: number; t: number };

export interface RecentEntry {
  op: OpRec;
  /** Resolves with the buffered response, or null when it could not be buffered / failed. */
  body: Promise<Buffered | null>;
  settledAt?: number;
  bytes: number;
  /** How the request reads its answer (see `reads`); undefined for a fetch. */
  how?: string;
  /** The app can break it off (an AbortSignal). */
  loose?: boolean;
  /** The renewal of a login that a refused request asked for. */
  renews?: boolean;
  /** The renewal of a login: its answer says that the token it was made with is used up (src/observe/renewal.ts). */
  spent?: boolean;
}

/** A write (not a GraphQL query, which is a POST too). */
const changes = (o: OpRec): boolean => !!o.method && !isRead(o.method) && !o.asks;

/** Its address; of a GraphQL operation, which share one, the operation. */
const at = (o: OpRec): string => o.part ?? o.name;

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

export class ResponseCache {
  private good = new Map<string, Buffered>();
  readonly recent = new Map<string, RecentEntry[]>();
  /**
   * How an XMLHttpRequest reads its answer, by op id, while its situation is built: it shares only with requests that
   * read theirs the same way, never with a fetch (src/observe/xhr.ts).
   */
  readonly reads = new Map<number, string>();

  /** Requests that got one answer between them (coalesce): op id -> the request that was sent. */
  private joined = new Map<number, number>();

  /** Addresses where logins are renewed: whether each renewal so far used up the token it was made with. Once false, always false. */
  private spends = new Map<string, boolean>();
  /** Logins (OpRec.pass) and how many requests were answered with each: one that did for two is not good for one call only. */
  private served = new Map<string, number>();

  constructor(
    private readonly clock: Clock,
    private readonly ops: OpRegistry,
    /** When the visitor did it (src/trace/acts.ts). */
    private readonly when = (user: OpRec): number => user.start,
    /** Whether the second press of two is asked about (src/reflex/second.ts). */
    private readonly pressesAsked = (): boolean => false,
  ) {}

  /** `op` gets the answer of `e` too. */
  join(op: OpRec, e: RecentEntry): void {
    const sent = this.joined.get(e.op.id) ?? e.op.id;
    for (const id of [e.op.id, op.id]) this.joined.set(id, sent);
    while (this.joined.size > MAX_RECENT) this.joined.delete(this.joined.keys().next().value!);
  }

  /**
   * Whether the answer of `twin` can stand for the one `op` would get. Not when the same code sent both, one after the
   * other (a loop that waits for each) or in one go (two rows to add); not when another write to that address came in
   * between (on, off, on); not a write whose answer led to another write already (a reservation that is paid): getting
   * it again would repeat that step. Nor a write the visitor asked for again after its answer was here, or one they
   * sent before the two on this page (+1, +1, +1), or one the page or their typing shows to be new (`anew`): there a repeat
   * is meant.
   */
  private stands(twin: RecentEntry, op: OpRec | undefined): boolean {
    if (!op) return true;
    const { ops } = this;
    const t = twin.op;
    if (op.anew || ops.repeats(op) || ops.isAncestorOrSelf(t, op) || ops.overwritten(t, op)) return false;
    // (nor the answer to what was asked before this caller's own write was done)
    if (ops.ancestors(op).some((a) => changes(a) && !this.joined.has(a.id) && (a.end ?? Infinity) > t.start)) return false;
    if (!changes(t)) return true;
    if (t.cause !== undefined && t.cause === op.cause) return false;
    const by = ops.userOf(op);
    const first = ops.userOf(t);
    if (by && by !== first) {
      if (this.when(by) >= (twin.settledAt ?? Infinity)) return false;
      for (const o of ops.byId.values()) if (o.id < t.id && o.identity === t.identity && o.status === "ok" && ops.userOf(o) && ops.userOf(o) !== first) return false;
    }
    if (twin.settledAt === undefined) return true;
    for (const o of ops.byId.values()) if (o.id > t.id && changes(o) && ops.ancestors(o).some((a) => a === t || this.joined.get(a.id) === t.id)) return false;
    return true;
  }

  /** Last good GET response for an identity (`op`: who is to get it). */
  get(identity: string, op?: OpRec): Buffered | undefined {
    const b = op?.fresh ? undefined : this.good.get(identity);
    if (b) {
      this.good.delete(identity);
      this.good.set(identity, b);
    }
    return b;
  }

  peek(identity: string): Buffered | undefined {
    return this.good.get(identity);
  }

  put(identity: string, b: Buffered): void {
    if (b.kind !== "body") return;
    this.good.delete(identity);
    this.good.set(identity, b);
    while (this.good.size > MAX_ENTRIES) {
      const first = this.good.keys().next().value;
      if (first === undefined) break;
      this.good.delete(first);
    }
  }

  /** Drop expired coalescing entries and keep the rest within the entry and byte bounds. */
  prune(now: number): void {
    let count = 0;
    let bytes = 0;
    const settled: { id: string; e: RecentEntry }[] = [];
    for (const [id, list] of this.recent) {
      const keep = list.filter((e) => e.settledAt === undefined || now - e.settledAt <= COALESCE_WINDOW_MS);
      if (keep.length) this.recent.set(id, keep);
      else this.recent.delete(id);
      for (const e of keep) {
        count++;
        bytes += e.bytes;
        if (e.settledAt !== undefined) settled.push({ id, e });
      }
    }
    settled.sort((a, b) => a.e.settledAt! - b.e.settledAt!);
    for (const { id, e } of settled) {
      if (count <= MAX_RECENT && bytes <= MAX_RECENT_BYTES) break;
      const list = this.recent.get(id);
      if (!list) continue;
      const i = list.indexOf(e);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) this.recent.delete(id);
      count--;
      bytes -= e.bytes;
    }
  }

  /** Register a request whose response may be shared. */
  track(identity: string, op: OpRec, body: Promise<Buffered | null>, how?: string, sent?: () => unknown, loose = false): RecentEntry {
    this.prune(this.clock.now());
    const e: RecentEntry = { op, body, bytes: 0, how, loose };
    if (sent && changes(op) && this.refused(op)) e.renews = renews(sent());
    body.then((b) => {
      e.bytes = b && b.kind === "body" ? b.body.byteLength : 0;
      if (b?.kind !== "body" || b.status >= 300) return;
      if (op.pass) {
        this.served.set(op.pass, (this.served.get(op.pass) ?? 0) + 1);
        if (this.served.size > MAX_RECENT) this.served.delete(this.served.keys().next().value!);
      }
      if (!sent || !changes(op)) return;
      e.spent = usedUp(sent(), b.body);
      // (two answers to one token: the server did not use it up with the first)
      const twice = e.spent && this.recent.get(identity)?.some((x) => x !== e && x.spent);
      if (e.spent !== undefined) this.spends.set(at(op), e.spent && !twice && this.spends.get(at(op)) !== false);
    });
    const list = this.recent.get(identity) ?? [];
    list.push(e);
    if (list.length > 8) list.shift();
    this.recent.set(identity, list);
    return e;
  }

  /**
   * The newest identical request, read the same way, that is in flight or settled within the coalescing window, when
   * nothing says that this one is another (`stands`).
   */
  twin(identity: string, selfId: number, now: number, how = this.reads.get(selfId)): RecentEntry | undefined {
    this.prune(now);
    const e = this.recent.get(identity)?.filter((x) => x.op.id < selfId && x.how === how && (x.settledAt === undefined || now - x.settledAt <= COALESCE_WINDOW_MS)).pop();
    return e && this.stands(e, this.ops.get(selfId)) ? e : undefined;
  }

  /**
   * That request, when its answer may be shared. Where Reflex decides, a write is not merged: two equal rows of one
   * import, two tickets from one press or two presses may all be meant, and nothing in the page tells. (A double click is
   * asked about at the press, src/reflex/second.ts.) One write may be: the renewal of a login that ran out, which each
   * refused part of a page asks for, and where the second one often ends the session that the first one got. Only at an
   * address where each renewal so far was seen to use up its token (`spends`), and for a login that did for more than one
   * request before it ran out (`served`): anywhere else each part may need a renewal of its own.
   * Nor does a read get an answer that was asked for before a write of this page was done, whatever address that went to:
   * the balance before a payment is not the one after it. Nor one that asked past every cache (`fresh`).
   */
  shareable(identity: string, selfId: number, now: number, how?: string): RecentEntry | undefined {
    const { ops } = this;
    const e = this.twin(identity, selfId, now, how);
    const op = e && ops.get(selfId);
    if (!op) return e;
    if (op.fresh && !changes(op)) return undefined;
    if (this.refused(op) || this.refused(e.op)) {
      // (refused before the new login was there: one that is refused with it is another matter. And it was not this
      // write itself, which is sent again with a new token.)
      const before = e.settledAt ?? Infinity;
      // Nor does it wait for one that the app may break off: it would be sent too late then.
      return e.renews && !e.loose && this.spends.get(at(op)) && [op, e.op].every((o) => (this.served.get(this.refused(o, before)?.pass ?? "") ?? 0) > 1) ? e : undefined;
    }
    if (!this.pressesAsked()) return e;
    if (changes(op)) return undefined;
    for (const o of ops.byId.values()) if (changes(o) && !o.genclass && !o.scope?.crossOrigin && (o.end ?? Infinity) > e.op.start) return undefined;
    return e;
  }

  /** The request that this one comes directly from, where that was refused for want of a login and sent before `t`. */
  private refused(o: OpRec, t = Infinity): OpRec | undefined {
    const c = this.ops.get(o.cause);
    return c?.code === 401 && c.name !== o.name && c.start < t ? c : undefined;
  }

  /** Whether the answer `b` that `e` got does for an identical request too: that of a renewal only where it used up the token. */
  does(e: RecentEntry, b: Buffered | null): boolean {
    return !!b && (!this.refused(e.op) || !!e.spent);
  }

  clear(): void {
    this.good.clear();
    this.spends.clear();
    this.served.clear();
    this.recent.clear();
    this.joined.clear();
  }
}

/** Whether a response has no readable body to buffer (opaque, opaqueredirect, error, status 0). */
export function isOpaque(res: Response): boolean {
  const t = (res as { type?: string }).type;
  return t === "opaque" || t === "opaqueredirect" || t === "error" || res.status === 0 || res.status < 200 || res.status > 599;
}

/** Read a clone of `res` into memory (bounded in size and time). Never throws. */
export async function bufferResponse(res: Response, clock: Clock, wait = BUFFER_WAIT_MS): Promise<Buffered | null> {
  try {
    if (isOpaque(res)) return { kind: "opaque", res: res.clone(), status: res.status, t: clock.now() };
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("text/event-stream")) return null;
    const len = Number(res.headers.get("content-length") ?? "NaN");
    if (Number.isFinite(len) && len > MAX_BODY) return null;
    const clone = res.clone();
    const stream = clone.body as ReadableStream<Uint8Array> | null;
    let body: ArrayBuffer;
    if (stream && typeof stream.getReader === "function") {
      const reader = stream.getReader();
      let timedOut = false;
      const timer = clock.setTimeout(() => {
        timedOut = true;
        reader.cancel().catch(() => undefined);
      }, wait);
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (timedOut) return null;
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_BODY) {
              reader.cancel().catch(() => undefined);
              return null;
            }
            chunks.push(value);
          }
        }
      } finally {
        clock.clearTimeout(timer);
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      body = out.buffer;
    } else {
      body = await clone.arrayBuffer();
      if (body.byteLength > MAX_BODY) return null;
    }
    const headers: [string, string][] = [];
    res.headers.forEach((v, k) => headers.push([k, v]));
    return { kind: "body", status: res.status, statusText: res.statusText, headers, body, url: res.url, redirected: res.redirected, type: res.type, t: clock.now() };
  } catch {
    return null;
  }
}

function dress(R: typeof Response, res: Response, b: Extract<Buffered, { kind: "body" }>): Response {
  try {
    for (const k of ["url", "redirected", "type"] as const) if (b[k] !== undefined) Object.defineProperty(res, k, { value: b[k], configurable: true });
    Object.defineProperty(res, "clone", { value: () => dress(R, R.prototype.clone.call(res), b), configurable: true, writable: true });
  } catch {
    /* ignore */
  }
  return res;
}

/** A fresh Response from a buffered one, marked with `x-genclass` (opaque responses are cloned unmarked). */
export function makeResponse(R: typeof Response, b: Buffered, mark: string): Response {
  if (b.kind === "opaque") return b.res.clone();
  const h = new Headers(b.headers);
  h.set("x-genclass", mark);
  const res = new R(NULL_BODY.has(b.status) ? null : b.body.slice(0), { status: b.status, statusText: b.statusText, headers: h });
  return dress(R, res, b);
}

export function blockedResponse(R: typeof Response): Response {
  return new R(null, { status: 503, statusText: "Blocked by GenClass", headers: { "x-genclass": "blocked" } });
}
