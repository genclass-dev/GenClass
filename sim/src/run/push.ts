// How messages from the server reach the app: the bookkeeping every pushed message needs (which one is being handed
// over, what the sim knows about it), and the EventSource of the simulated browser. The WebSocket is in runner.ts.

import { pushIds, pushIdsByData } from "../app/env.js";
import type { VirtualLoop } from "../loop.js";
import type { Conn, Sent, StreamHub } from "../net/streams.js";
import type { Knowledge } from "../oracle/knowledge.js";

/** The run's knowledge, for push-id bookkeeping inside the virtual socket. */
export const knowRef: { current: Knowledge | null } = { current: null };

/** What the sim knows about a pushed message, by its push id in this run. */
export const sentRef: { current: Map<number, Sent> } = { current: new Map() };

/** Hand one message to the app's listeners. `handler`: its `onmessage`. */
export function give(target: EventTarget, type: string, data: string, sent?: Sent, handler?: ((e: MessageEvent) => void) | null, lastEventId?: string): void {
  const ev = new MessageEvent(type, { data, ...(lastEventId ? { lastEventId } : {}) });
  const k = knowRef.current;
  const id = k ? k.nextPush++ : 0;
  if (sent) sentRef.current.set(id, sent);
  pushIds.set(ev, id);
  pushIdsByData.set(data, id);
  if (pushIdsByData.size > 2000) pushIdsByData.delete(pushIdsByData.keys().next().value!);
  if (k) k.deliveringPush = id;
  try {
    // `onmessage` is a listener too: one before it can stop the event (GenClass does, to hold a message)
    let stopped = false;
    const stop = ev.stopImmediatePropagation;
    ev.stopImmediatePropagation = () => {
      stopped = true;
      stop.call(ev);
    };
    target.dispatchEvent(ev);
    if (!stopped) handler?.call(target, ev);
  } finally {
    if (k) k.deliveringPush = null;
  }
}

/** EventSource("/api/events/<topic>"): connects again by itself after 1 to 3 s, with the last id it saw. */
export function eventSourceClass(loop: VirtualLoop, hub: StreamHub, ideal: boolean, drops: () => { start: number; end: number }[], retryMs: (n: number) => number): unknown {
  return class EventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly url: string;
    readonly withCredentials = false;
    readyState = 0;
    private conn: Conn | null = null;
    private last = "";
    private tries = 0;
    private readonly on = new Map<string, (e: Event) => void>();
    constructor(url: string | URL) {
      super();
      this.url = String(url);
      this.connect();
    }
    get topic(): string {
      return new URL(this.url, "http://x").pathname.replace(/^.*?\/events\//, "").split("/").map(decodeURIComponent).join("/");
    }
    private connect(): void {
      loop.schedule(ideal ? 0 : 40 + (this.topic.length % 7) * 10, () => {
        if (this.readyState === 2) return;
        const stream = hub.get(this.topic);
        const now = loop.now();
        const away = ideal || !stream ? [] : stream.drops(drops());
        if (!stream || away.some((w) => now >= w.start && now < w.end)) return this.lost();
        const next = away.find((w) => w.start > now);
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
        const c = (this.conn = stream.open(this.last || new URL(this.url, "http://x").searchParams.get("since"), (data, sent, sse) => {
          if (sse?.id !== undefined) this.last = sse.id;
          give(this, sse?.event ?? "message", data, sent, null, this.last);
        }, () => this.lost()));
        c.greet(this.last || null);
        if (next) loop.at(next.start, () => c === this.conn && this.lost(), "net");
      }, "net");
    }
    private lost(): void {
      if (this.readyState === 2) return;
      this.conn?.close();
      this.conn = null;
      this.readyState = 0;
      this.dispatchEvent(new Event("error"));
      loop.schedule(retryMs(++this.tries), () => this.readyState === 0 && this.connect(), "net");
    }
    close(): void {
      this.readyState = 2;
      this.conn?.close();
      this.conn = null;
    }
    // (an `on...` handler is a listener like any other, in the place where it was first set)
    private handler(type: string, fn: ((e: Event) => void) | null): void {
      const old = this.on.get(type);
      if (old) this.removeEventListener(type, old);
      this.on.delete(type);
      if (fn) {
        this.on.set(type, fn);
        this.addEventListener(type, fn);
      }
    }
    get onopen() { return this.on.get("open") ?? null; }
    set onopen(f) { this.handler("open", f); }
    get onerror() { return this.on.get("error") ?? null; }
    set onerror(f) { this.handler("error", f); }
    get onmessage() { return this.on.get("message") ?? null; }
    set onmessage(f) { this.handler("message", f); }
  };
}
