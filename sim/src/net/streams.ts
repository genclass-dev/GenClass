// The server side of live topics that have an order: a log per topic with positions, clocks and unguessable ids, in the
// framings real protocols use, and with their faults: a message sent twice, one that comes late, one that is lost, a
// server that starts again, and what a new connection is given (nothing, what it missed, a few too many, everything).
//
// A topic of this kind belongs to a feature (`hubOf(server).topic(spec)`); topics without one keep the plain push
// channel of network.ts. Which message is a copy is the sim's knowledge (`Sent`), and never part of what is sent
// unless the protocol says so.

import type { VirtualLoop } from "../loop.js";
import { hashAll, Rng } from "../rng.js";
import type { Item, VirtualServer } from "./server.js";

export const FRAMES = ["plain", "wrapped", "socketio", "recover", "pusher", "phoenix", "graphqlws", "actioncable", "signalr", "centrifugo", "discord", "mattermost", "supabase", "sent"] as const;
export type Frame = (typeof FRAMES)[number];

export interface StreamSpec {
  topic: string;
  frame: Frame;
  /** Made-up names for every field of the frame (a minified or home-made protocol), or null: the names below. */
  scramble: number | null;
  /** The app's own names for the marks in the payload; a mark that is not there is not sent. */
  marks: { seq?: string; mid?: string; at?: string };
  atUnit: "ms" | "s" | "iso";
  /** EventSource: what `id:` carries (null: no id; "sticky": one id for the whole connection), and `event:`. */
  sseId: "seq" | "mid" | "sticky" | null;
  sseEvent: string | null;
  /** At most this many messages in one frame, when they come together (plain frames only). */
  batch: number;
  /** What a new connection gets before live messages. */
  onConnect: "nothing" | "since" | "all" | "last" | "snapshot";
  last: number;
  /** "since": how many messages before the cursor are sent again. */
  over: number;
  /** A message that says "that was all" after them. */
  ready: boolean;
  /** Nothing is sent before the client has asked for the topic. */
  subscribe: boolean;
  /** An unanswered message comes again after 3 s. */
  ack: boolean;
  /** The same few bytes every so many ms (0: none). */
  pingMs: number;
  /** Positions the client is not shown: the topic is one part of a longer log ("holes"), or two logs in turn ("two"). */
  seqs: "one" | "holes" | "two";
  faults: Faults;
}

/** All by the message's place in the topic since the start. */
export interface Faults {
  /** Sent twice; the copy after so many ms. */
  copies: { i: number; ms: number }[];
  /** Published twice by its sender: another position, another id, the same words. */
  again: { i: number; ms: number }[];
  /** After the `by` messages behind it. */
  late: { i: number; by: number }[];
  lost: number[];
  /** The server starts again before this message: positions begin at 1. */
  restart: number | null;
  drops: { start: number; end: number }[];
}

export const NO_FAULTS: Faults = { copies: [], again: [], late: [], lost: [], restart: null, drops: [] };

/** What the sim knows about one delivery. */
export interface Sent {
  /** new: first time on this connection's client; copy: marked the same; again: said again by its sender; late: older than one before it; replay: after a reconnect, had before. */
  how: "new" | "copy" | "again" | "late" | "replay" | "other";
  /** Places in the topic of the messages in the frame. */
  at: number[];
  topic?: string;
}

interface Entry {
  i: number;
  seq: number;
  mid: string;
  t: number;
  body: Item;
  /** `i` of the message this one says again. */
  of?: number;
}

export interface Unpacked {
  body: Item;
  seq?: number;
  mid?: string;
}

const HEX = "0123456789abcdef";
export function uuidOf(...k: (string | number)[]): string {
  let s = "";
  for (let i = 0; i < 32; i += 7) {
    let x = hashAll("uuid", ...k, i);
    for (let j = 0; j < 7; j++, x >>>= 4) s += HEX[x & 15];
  }
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20, 32)}`;
}

/** Made-up names, both ways: the server and the client of a topic share them. */
const dicts = new WeakMap<StreamSpec, { to: Map<string, string>; from: Map<string, string> }>();

/** Puts messages into the topic's frames, and takes them out again as the app's client library does. */
export class Codec {
  private readonly to: Map<string, string>;
  private readonly from: Map<string, string>;
  constructor(readonly spec: StreamSpec) {
    let d = dicts.get(spec);
    if (!d) dicts.set(spec, (d = { to: new Map(), from: new Map() }));
    ({ to: this.to, from: this.from } = d);
  }

  private name(k: string): string {
    let n = this.to.get(k);
    if (n === undefined) {
      const r = new Rng(hashAll("scramble", this.spec.scramble!, k));
      do n = Array.from({ length: r.int(2, 8) }, () => String.fromCharCode(97 + r.int(0, 25))).join("");
      while (this.from.has(n));
      this.to.set(k, n);
      this.from.set(n, k);
    }
    return n;
  }
  private rename(v: unknown, f: (k: string) => string): unknown {
    if (Array.isArray(v)) return v.map((x) => this.rename(x, f));
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [f(k), this.rename(x, f)]));
  }
  private text(v: unknown): string {
    return JSON.stringify(this.spec.scramble === null ? v : this.rename(v, (k) => this.name(k)));
  }
  private read(s: string): unknown {
    const v = JSON.parse(s) as unknown;
    return this.spec.scramble === null ? v : this.rename(v, (k) => this.from.get(k) ?? k);
  }

  /** The payload with the marks it carries. */
  private marked(e: Entry): Item {
    const { seq, mid, at } = this.spec.marks;
    const t = SERVER_EPOCH + e.t;
    return {
      ...e.body,
      ...(mid ? { [mid]: e.mid } : {}),
      ...(seq ? { [seq]: e.seq } : {}),
      ...(at ? { [at]: this.spec.atUnit === "ms" ? Math.floor(t) : this.spec.atUnit === "s" ? Math.floor(t / 1000) : new Date(t).toISOString() } : {}),
    };
  }

  /** `n`: how many frames this connection has had (what some protocols count, copies or not). */
  pack(es: Entry[], n: number, conn: string): string {
    const e = es[0]!;
    const b = es.length > 1 ? es.map((x) => this.marked(x)) : this.marked(e);
    const x = this.spec.topic;
    switch (this.spec.frame) {
      case "wrapped":
        return this.text({ type: "event", topic: x, payload: b, offset: e.seq });
      case "socketio":
        return `42${this.text(["message", b])}`;
      case "recover":
        return `42${this.text(["message", b, e.mid.slice(0, 7)])}`;
      case "pusher":
        return JSON.stringify({ event: "new", channel: x, data: this.text(b) });
      case "phoenix":
        return this.text([null, null, x, "new_msg", b]);
      case "graphqlws":
        return this.text({ id: conn, type: "next", payload: { data: { changed: b } } });
      case "actioncable":
        return this.text({ identifier: JSON.stringify({ channel: "RoomChannel", id: x }), message: b });
      case "signalr":
        return `${this.text({ type: 1, target: "Receive", arguments: [b] })}\x1e`;
      case "centrifugo":
        return this.text({ push: { channel: x, pub: { data: b, offset: e.seq } } });
      case "discord":
        return this.text({ op: 0, s: n, t: "UPDATE", d: b });
      case "mattermost":
        return this.text({ event: "posted", data: b, broadcast: { team: "t1" }, seq: n });
      case "supabase":
        return this.text([null, null, x, "postgres_changes", { ids: [104868189], data: { schema: "public", table: "t", commit_timestamp: new Date(SERVER_EPOCH + e.t).toISOString(), type: "INSERT", record: b } }]);
      case "sent":
        return this.text({ sent: SERVER_EPOCH + Math.floor(e.t) + 0.5, data: b });
      default:
        return this.text(b);
    }
  }

  /** Messages of a frame; null: a frame of the protocol itself (a ping, "ready", a snapshot). */
  open(data: string): { type?: string; items?: Item[]; msgs: Unpacked[] } {
    const { frame, marks } = this.spec;
    const s = data.endsWith("\x1e") ? data.slice(0, -1) : data.startsWith("42") ? data.slice(2) : data;
    const v = this.read(s) as Record<string, unknown> & unknown[];
    if (v && !Array.isArray(v) && typeof (v as Item).type === "string" && ["ready", "ping", "snapshot"].includes(String((v as Item).type)) && Object.keys(v).length <= 2)
      return { type: String((v as Item).type), ...(Array.isArray((v as Item).items) ? { items: (v as Item).items as Item[] } : {}), msgs: [] };
    let b: unknown = v;
    let seq: number | undefined;
    if (frame === "wrapped") (b = v.payload), (seq = Number(v.offset));
    else if (frame === "socketio" || frame === "recover") b = v[1];
    else if (frame === "pusher") b = this.read(String(v.data));
    else if (frame === "phoenix") b = v[4];
    else if (frame === "graphqlws") b = (v.payload as { data: { changed: unknown } }).data.changed;
    else if (frame === "actioncable") b = v.message;
    else if (frame === "signalr") b = (v.arguments as unknown[])[0];
    else if (frame === "centrifugo") ({ data: b, offset: seq } = (v.push as unknown as { pub: { data: unknown; offset: number } }).pub);
    else if (frame === "discord") b = v.d;
    else if (frame === "mattermost" || frame === "sent") b = v.data;
    else if (frame === "supabase") b = (v[4] as { data: { record: unknown } }).data.record;
    const msgs = (Array.isArray(b) ? b : [b]).map((x: Item): Unpacked => {
      const body = { ...x };
      const out: Unpacked = { body };
      if (marks.seq && body[marks.seq] !== undefined) (out.seq = Number(body[marks.seq])), delete body[marks.seq];
      else if (seq !== undefined) out.seq = seq;
      if (marks.mid && body[marks.mid] !== undefined) (out.mid = String(body[marks.mid])), delete body[marks.mid];
      if (marks.at) delete body[marks.at];
      return out;
    });
    return { msgs };
  }
  /** What the protocol says itself. */
  own(v: Record<string, unknown>): string {
    return this.spec.frame === "signalr" ? `${this.text(v)}\x1e` : this.text(v);
  }
}

/** The server's clock; the client's is AppEnv.EPOCH (app/env.ts), the same instant. */
const SERVER_EPOCH = Date.UTC(2026, 9, 7, 14, 0, 0);

export type Give = (data: string, sent: Sent, sse?: { id?: string; event?: string }) => void;

export interface Wire {
  loop: VirtualLoop;
  ideal: boolean;
  /** ms from the server to the client, drawn by the keys. */
  delay(...key: (string | number)[]): number;
}

export class Stream {
  readonly codec: Codec;
  readonly log: Entry[] = [];
  private epoch = 0;
  private readonly conns = new Set<Conn>();
  private readonly faults: Faults;
  /** `i` of the messages that wait for others to go first. */
  private readonly held: { e: Entry; left: number }[] = [];
  private seen = 0;
  private seqs = [0, 0];
  opened = 0;
  /** The topic's state, for onConnect "snapshot". */
  snapshot: (() => Item[]) | null = null;

  constructor(readonly spec: StreamSpec, readonly wire: Wire) {
    this.codec = new Codec(spec);
    this.faults = wire.ideal ? NO_FAULTS : spec.faults;
  }

  /** A message of the app's server. `key` makes its id the same in every run in which it is said. */
  publish(body: Item, key: string): void {
    const i = this.seen++;
    if (this.faults.restart === i) this.restart();
    const e = this.add(body, `${key}`, i);
    const again = this.faults.again.find((x) => x.i === i);
    if (again) this.wire.loop.schedule(again.ms, () => this.send(this.add(body, `${key} again`, i, i), "again"), "sim");
    const late = this.faults.late.find((x) => x.i === i);
    if (this.faults.lost.includes(i)) return;
    if (late) this.held.push({ e, left: late.by });
    else {
      this.send(e, "new");
      for (const h of this.held.splice(0)) {
        if (--h.left > 0) this.held.push(h);
        else this.send(h.e, "late");
      }
    }
    const copy = this.faults.copies.find((x) => x.i === i);
    if (copy) this.wire.loop.schedule(copy.ms, () => this.send(e, "copy"), "sim");
  }
  private add(body: Item, key: string, i: number, of?: number): Entry {
    const h = hashAll("seq", this.spec.topic, this.log.length);
    const half = this.spec.seqs === "two" ? h & 1 : 0;
    this.seqs[half] = this.seqs[half]! + (this.spec.seqs === "holes" ? 1 + (h % 7) : 1);
    const e: Entry = { i, seq: this.seqs[half]! + half * 5000, mid: uuidOf(this.spec.topic, key), t: this.wire.loop.now(), body, ...(of === undefined ? {} : { of }) };
    this.log.push(e);
    return e;
  }
  private send(e: Entry, how: Sent["how"]): void {
    for (const c of this.conns) c.send([e], how);
  }
  private restart(): void {
    this.epoch = this.log.length;
    this.seqs = [0, 0];
    for (const c of [...this.conns]) c.cut();
  }

  /** `cursor`: where the client says it is (its last position or id). `cut`: the server closes the connection. */
  open(cursor: string | null, give: Give, cut: () => void): Conn {
    const c = new Conn(this, ++this.opened, give, cut);
    this.conns.add(c);
    if (!this.spec.subscribe) c.greet(cursor);
    return c;
  }
  closed(c: Conn): void {
    this.conns.delete(c);
  }
  /** When connections to the topic fail: the device's bad moments (network.ts) and the topic's own. */
  drops(all: { start: number; end: number }[] = []): { start: number; end: number }[] {
    return [...all, ...this.faults.drops].sort((a, b) => a.start - b.start);
  }

  /** What a connection with this cursor is given first. */
  first(cursor: string | null): Entry[] {
    const { onConnect, last, over } = this.spec;
    const all = this.log;
    const live = all.filter((_, i) => i >= this.epoch);
    if (onConnect === "all") return live;
    if (onConnect === "last") return live.slice(-last);
    if (onConnect === "since" && cursor !== null) {
      const at = live.findIndex((e) => String(e.seq) === cursor || e.mid === cursor);
      return at < 0 ? [] : live.slice(Math.max(0, at + 1 - (this.wire.ideal ? 0 : over)));
    }
    return [];
  }
}

export class Conn {
  private at = 0;
  private frames = 0;
  private live = true;
  private greeted = false;
  private puts = 0;
  private readonly id: string;
  private unanswered = new Map<string, unknown>();

  constructor(
    private readonly stream: Stream,
    private readonly n: number,
    private readonly give: Give,
    private readonly shut: () => void,
  ) {
    this.id = uuidOf(stream.spec.topic, "connection", n);
    const { pingMs } = stream.spec;
    if (pingMs && !stream.wire.ideal) this.ping(pingMs);
  }
  private ping(ms: number): void {
    this.stream.wire.loop.schedule(ms, () => {
      if (!this.live) return;
      this.put(this.stream.codec.own({ type: "ping" }), { how: "other", at: [] });
      this.ping(ms);
    }, "sim");
  }

  greet(cursor: string | null): void {
    if (this.greeted) return;
    this.greeted = true;
    const { spec, codec } = this.stream;
    if (spec.onConnect === "snapshot" && this.stream.snapshot) this.put(codec.own({ type: "snapshot", items: this.stream.snapshot() }), { how: "other", at: [] });
    const es = this.stream.first(cursor);
    const k = spec.frame === "plain" ? Math.max(1, spec.batch) : 1;
    for (let i = 0; i < es.length; i += k) this.send(es.slice(i, i + k), "replay");
    if (spec.ready) this.put(codec.own({ type: "ready" }), { how: "other", at: [] });
  }

  send(es: Entry[], how: Sent["how"]): void {
    if (!this.live || !this.greeted) return;
    const { spec, codec } = this.stream;
    const e = es[es.length - 1]!;
    const id = spec.sseId === "seq" ? String(e.seq) : spec.sseId === "mid" ? e.mid : spec.sseId === "sticky" ? this.id.slice(0, 6) : undefined;
    const data = codec.pack(es, ++this.frames, this.id);
    const go = (h: Sent["how"]) => this.put(data, { how: h, at: es.map((x) => x.of ?? x.i), topic: spec.topic }, { ...(id === undefined ? {} : { id }), ...(spec.sseEvent ? { event: spec.sseEvent } : {}) });
    go(how);
    if (spec.ack && !this.stream.wire.ideal) {
      const k = e.mid;
      this.unanswered.set(k, this.stream.wire.loop.schedule(3000, () => this.unanswered.delete(k) && this.live && go("copy"), "sim"));
    }
  }

  private put(data: string, sent: Sent, sse?: { id?: string; event?: string }): void {
    const { loop, ideal, delay } = this.stream.wire;
    const d = ideal ? 0 : delay(this.stream.spec.topic, this.n, ++this.puts);
    // in order, as one connection is
    this.at = Math.max(loop.now() + d, this.at);
    loop.at(this.at, () => this.live && this.give(data, sent, sse), "app");
  }

  /** From the client: what it wants, where it is, what it has. */
  receive(data: string): void {
    const { loop, ideal, delay } = this.stream.wire;
    loop.schedule(ideal ? 0 : delay(this.stream.spec.topic, this.n, "up", data), () => {
      let m: { type?: string; since?: unknown; id?: unknown };
      try {
        m = JSON.parse(data) as typeof m;
      } catch {
        return;
      }
      if (m.type === "subscribe" || m.type === "resume") this.greet(m.since === undefined || m.since === null ? null : String(m.since));
      else if (m.type === "ack") {
        const e = this.stream.log.find((x) => x.mid === m.id || String(x.seq) === String(m.id));
        const task = e && this.unanswered.get(e.mid);
        if (task) loop.cancel(task), this.unanswered.delete(e.mid);
      }
    }, "sim");
  }
  /** The client went away. */
  close(): void {
    this.live = false;
    this.stream.closed(this);
  }
  /** The server went away. */
  cut(): void {
    if (!this.live) return;
    this.close();
    this.shut();
  }
}

export class StreamHub {
  private readonly specs = new Map<string, { spec: StreamSpec; snapshot?: () => Item[]; stream?: Stream }>();
  private wire: Wire | null = null;
  /** A feature's server brings a topic. */
  topic(spec: StreamSpec, snapshot?: () => Item[]): void {
    this.specs.set(spec.topic, { spec, ...(snapshot ? { snapshot } : {}) });
  }
  wired(w: Wire): this {
    this.wire = w;
    return this;
  }
  get(topic: string): Stream | undefined {
    const s = this.specs.get(topic);
    if (!s || !this.wire) return undefined;
    if (!s.stream) {
      s.stream = new Stream(s.spec, this.wire);
      s.stream.snapshot = s.snapshot ?? null;
    }
    return s.stream;
  }
  publish(topic: string, body: Item, key: string): void {
    this.get(topic)?.publish(body, key);
  }
  /** Work the server does by itself later (an answer it writes word by word). */
  later(ms: number, fn: () => void): void {
    this.wire?.loop.schedule(ms, fn, "sim");
  }
}

const hubs = new WeakMap<VirtualServer, StreamHub>();
export function hubOf(srv: VirtualServer): StreamHub {
  let h = hubs.get(srv);
  if (!h) hubs.set(srv, (h = new StreamHub()));
  return h;
}
