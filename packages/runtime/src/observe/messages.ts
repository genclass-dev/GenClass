// The delivery gate for push channels (WebSocket, EventSource). Each incoming message is an instantaneous root op
// created synchronously inside the message dispatch (before any app listener runs). If the delivery decision holds
// it, the event is stopped before the app's listeners and re-dispatched later; messages (and close/error events)
// that arrive while one is held queue behind it, so a channel's order is always kept. Holding is only latency: when the
// app closes the channel, what is still held reaches it first, inside its close() call, as natively it had it by then.
// (An app that closes while it reads a late message gets none of the ones behind it: natively they had not come yet.)
// Off the dispatch path: a text message's summary (JSON.parse + describe) and its parsed body are computed only when
// something reads them (the delivery decision of a salient message, a situation listing the op, devtools), and at
// most once each, sharing one parse. A message that nothing finds salient is never parsed (observe mode's common case).
// The op and its event keep only the summary: never a binary payload or text over 16 KB (their summary is the size,
// taken at once), never the parsed body (reading that makes the summary too, which then drops the text).

import type { OpRec, StartOpts } from "../trace/ops.js";
import type { Context } from "../trace/context.js";
import type { EndOpts } from "../decide/exec.js";
import type { OpScope, OpStatus } from "../types.js";
import { describe, truncate, type Redactor } from "../util.js";
import { parseJsonBody } from "../situation/content.js";

export interface MessageDelivery {
  op: OpRec;
  channel: "websocket" | "eventsource";
  message: { path: string; summary: string };
  queuedAhead: number;
  body?: () => Promise<unknown>;
  bodyNow?: () => unknown;
  /** Set by the delivery gate: release the message now, unchanged; what is decided about it later only reports. */
  letGo?: () => void;
}

export interface MsgHost {
  global: Record<string, unknown>;
  ctx: Context;
  redact(): Redactor;
  baseHref(): string | undefined;
  startOp(name: string, o: Omit<StartOpts, "startSeq" | "t">): OpRec;
  /** The channel's scope (protect, labels), or "ignore" (OPTIONS-SPEC §4.4). */
  scopeOf?(r: { url: string; method: string; channel: "fetch" | "xhr" | "ws" | "sse" }): OpScope | "ignore";
  endOp(op: OpRec, status: OpStatus, o?: EndOpts): void;
  event(name: string, data: Record<string, unknown>, op?: OpRec): void;
  /**
   * The delivery gate (runtime): `release` delivers the message, synchronously when nothing is salient or nothing
   * can be held. `bodyNow` is the parsed message itself (in memory), for an analysis before
   * the app's listeners run.
   */
  deliverMessage(
    o: MessageDelivery,
    release: () => void,
  ): void;
  /** A live channel went down (closed or errored after it was open) or came up (opened). */
  channel?(state: "down" | "up", channel: "websocket" | "eventsource", path: string, code?: number | string): void;
}

const PARSE_MAX = 16 * 1024;

/**
 * The message's one-line summary (op detail, situation text). `parsed`: the message already parsed as JSON
 * (parseJsonBody of the same text), reused instead of parsing it again; the text is the same either way.
 */
export function messageSummary(data: unknown, redact: Redactor, parsed?: () => unknown): string {
  if (typeof data === "string") {
    const t = data.length > PARSE_MAX ? "" : data.trim();
    if (!t) return `${data.length} chars`;
    if (t.startsWith("{") || t.startsWith("[")) {
      try {
        const v = parsed ? parsed() : JSON.parse(t);
        if (v !== undefined) return describe(v, "message", redact, 60);
      } catch {
        /* not JSON */
      }
    }
    return JSON.stringify(truncate(t, 40));
  }
  if (data && typeof (data as Blob).size === "number") return `${(data as Blob).size} bytes`;
  if (data instanceof ArrayBuffer) return `${data.byteLength} bytes`;
  return "binary";
}

/**
 * A message's summary, computed on first use and kept: what the trace keeps of a message, for its last 2,000
 * operations. Text data (immutable) is summarised when somebody asks, and dropped with that; binary data at once (its
 * size, cheap, and a transferred ArrayBuffer would read as empty later), and so is a long text (its length).
 */
class Summary {
  constructor(
    private x: unknown,
    private readonly redact: Redactor,
    /** The summary, when it is there already. */
    public text = typeof x === "string" && x.length <= PARSE_MAX ? undefined : messageSummary(x, redact),
  ) {
    if (text !== undefined) this.x = undefined;
  }
  get(parsed?: () => unknown): string {
    this.text ??= messageSummary(this.x, this.redact, parsed);
    this.x = undefined;
    return this.text;
  }
}

/**
 * A message's summary and parsed body, each computed on first use and kept, from one parse. The op and the event keep
 * the summary only (`detail`, `data`), never this with its message and the parsed body.
 * (A class: an accessor in an object literal takes ten times as long to make, and there is one per message.)
 */
export class LazyMessage {
  declare private parsed: { v: unknown } | undefined;
  private readonly sum: Summary;
  constructor(
    readonly path: string,
    private readonly x: unknown,
    redact: Redactor,
  ) {
    this.sum = new Summary(x, redact);
  }
  /** For the trace: the summary, or what computes it. */
  get detail(): string | (() => string) {
    const { sum } = this;
    return sum.text ?? (() => sum.get());
  }
  /** For an event: `rest` with the path and the summary, which is computed on first use. */
  data(rest?: { type: string }): Record<string, unknown> {
    const { path, sum } = this;
    if (sum.text !== undefined) return { path, summary: sum.text, ...rest };
    return {
      path,
      get summary() {
        return sum.get();
      },
      ...rest,
    };
  }
  get body(): unknown {
    if (!this.parsed) {
      this.parsed = { v: typeof this.x === "string" ? parseJsonBody(this.x) : undefined };
      this.sum.get(() => this.parsed!.v); // now, while there is the parse: the trace need not keep the text for it
    }
    return this.parsed.v;
  }
  get summary(): string {
    return this.sum.text ?? (void this.body, this.sum.get());
  }
}

interface Item {
  ev: Event;
  op: OpRec | null;
  msg: LazyMessage | null;
  /** Ready to be dispatched to the app (decision taken, or a close/error event). */
  ready: boolean;
  /** Its delivery, once the gate was asked. */
  asked?: MessageDelivery;
}

function cloneEvent(ev: Event): Event {
  const M = (globalThis as { MessageEvent?: typeof MessageEvent }).MessageEvent;
  if (M && ev instanceof M) {
    const m = ev as MessageEvent;
    return new M(m.type, { data: m.data, origin: m.origin, lastEventId: m.lastEventId, ports: [...(m.ports ?? [])] });
  }
  const C = (globalThis as { CloseEvent?: typeof CloseEvent }).CloseEvent;
  if (C && ev instanceof C) {
    const c = ev as CloseEvent;
    return new C(c.type, { code: c.code, reason: c.reason, wasClean: c.wasClean });
  }
  return new Event(ev.type);
}

export class MessageGate {
  private queue: Item[] = [];
  private mine = new WeakMap<Event, OpRec | null>();
  private interceptors = new Set<string>();
  /** The app's listeners are reading a message that was held. */
  private giving = false;

  constructor(
    private readonly target: EventTarget,
    private readonly host: MsgHost,
    private readonly channel: "websocket" | "eventsource",
    private readonly path: string,
    private readonly addRaw: (type: string, fn: (e: Event) => void) => void,
    private readonly scope?: OpScope,
  ) {}

  /**
   * The app calls close(), and the channel is still open: what is held or queued arrived before that, so the app gets it
   * now, unchanged and in order, before the `native` close(). Called by a listener that reads one of them, the rest is
   * dropped (natively nothing is dispatched after close()), once the native close() took it: it throws on a code it
   * does not allow, and the channel stays open. Queued close and error events stay, in order.
   */
  close(native: () => void): void {
    const q = this.queue;
    if (this.giving) {
      native();
      q.splice(0, q.length, ...q.filter((i) => !i.msg));
      return;
    }
    try {
      for (let n = q.length; n-- && q.length; ) q[0].asked?.letGo?.();
    } catch {
      /* the app's close() never fails for us */
    }
    native();
  }

  /** Register the gate's first listener for an event type (once). */
  ensure(type: string): void {
    if (this.interceptors.has(type)) return;
    this.interceptors.add(type);
    this.addRaw(type, type === "close" || type === "error" ? this.orderOnly : this.intercept);
  }

  private names = new Map<string, string>();
  private opName(type: string): string {
    let s = this.names.get(type);
    if (s === undefined) this.names.set(type, (s = this.channel === "websocket" ? `WS message ${this.path}` : type === "message" ? `SSE message ${this.path}` : `SSE ${type} ${this.path}`));
    return s;
  }

  /** close/error events keep their place behind held messages. */
  private orderOnly = (e: Event): void => {
    if (this.mine.has(e)) return;
    if (!this.queue.length) return;
    e.stopImmediatePropagation();
    this.queue.push({ ev: e, op: null, msg: null, ready: true });
  };

  private intercept = (e: Event): void => {
    if (this.mine.has(e)) {
      // our own re-dispatch of a released message: the app's listeners run with the message op ambient
      const op = this.mine.get(e);
      if (op) this.host.ctx.stick(op);
      return;
    }
    let item: Item;
    try {
      const msg = new LazyMessage(this.path, (e as MessageEvent).data, this.host.redact());
      const op = this.host.startOp(this.opName(e.type), { cause: null, instant: true, detail: msg.detail, ...(this.scope ? { scope: this.scope } : {}) });
      this.host.event(`${this.channel === "websocket" ? "ws" : "sse"}.message`, msg.data({ type: e.type }), op);
      item = { ev: e, op, msg, ready: false };
    } catch {
      return; // tracing never breaks a channel
    }
    if (this.queue.length) {
      // keep the channel's order: wait behind the held message(s)
      e.stopImmediatePropagation();
      this.queue.push(item);
      return;
    }
    if (this.decide(item, true)) {
      this.host.ctx.stick(item.op!);
      return; // not held: the event continues to the app's listeners now
    }
    e.stopImmediatePropagation();
    this.queue.push(item);
  };

  /** Ask the delivery gate. Returns true when released synchronously. */
  private decide(item: Item, first: boolean): boolean {
    let sync = true;
    let releasedSync = false;
    const msg = item.msg!;
    this.host.deliverMessage(
      (item.asked = {
        op: item.op!,
        channel: this.channel,
        message: msg,
        queuedAhead: first ? 0 : this.queue.indexOf(item),
        body: () => Promise.resolve(msg.body),
        bodyNow: () => msg.body,
      }),
      () => {
        if (sync) {
          releasedSync = true;
          return;
        }
        item.ready = true;
        this.pump();
      },
    );
    sync = false;
    return releasedSync;
  }

  /** Dispatch released messages in order; the next held one gets its own decision when it reaches the head. */
  private pump(): void {
    while (this.queue.length) {
      const head = this.queue[0];
      if (!head.ready) {
        if (head.asked) return;
        if (!this.decide(head, false)) return;
        head.ready = true;
      }
      this.queue.shift();
      const copy = cloneEvent(head.ev);
      this.mine.set(copy, head.op);
      this.giving = true;
      try {
        this.target.dispatchEvent(copy);
      } catch {
        /* a listener threw: the platform reports it */
      }
      this.giving = false;
    }
  }
}
