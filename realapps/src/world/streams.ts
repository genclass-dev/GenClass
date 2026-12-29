// Live topics with a StreamSpec: the messages carry marks (number, id, version, time) under the app's own names, a new
// connection is greeted (what it missed, everything, a snapshot, "ready"), and things go wrong between the server and
// one connection: a message comes twice, some places late, or never; a server replays too much after a reconnect, or
// restarts and counts from the beginning. The ideal run gets every message once, in order. Topics without a StreamSpec
// are sent by net.ts as ever.

import type { RunConfig, RunResult, StreamSpec } from "../shared/types.js";
import type { Network, SocketLike } from "./net.js";
import { contentKey, hashAll, type MockServer, type Publish } from "./server.js";

/** One message of a topic, as the server keeps it. */
interface Entry {
  /** Place in the topic since the start of the run (never begins again). */
  i: number;
  seq: number;
  mid: string;
  rev: number;
  t: number;
  payload: Record<string, unknown>;
  /** The thing it is about. */
  thing: string;
}

interface Topic {
  name: string;
  spec: StreamSpec;
  log: Entry[];
  next: number;
  seq: number;
  restarts: number;
  revs: Map<string, number>;
  occ: Map<string, number>;
  /** What the page got: the messages' places, those a list it read since already held, and the latest per thing. */
  seen: Set<number>;
  held: Set<number>;
  latest: Map<string, number>;
  /** First entry the page can be expected to know. */
  from: number;
  /** Connections so far. */
  conns?: number;
  /** Entries on their way to the page or kept back for later. */
  coming: Map<number, number>;
}

/** One connection's subscription to one topic. */
interface Conn {
  topic: Topic;
  open: number;
  greeted: boolean;
  /** A connection after the first one, and which one. */
  again: boolean;
  nth: number;
  cursor?: string;
  late: { e: Entry; after: number }[];
  unacked: Map<string, number>;
}

/** What the harness knows about a message at the moment the page gets it (labels, src/world/diagnose.ts). */
export interface MessageFacts {
  /** The page already got this very message. */
  copy: boolean;
  /** A list the page read since already has it. */
  held: boolean;
  /** The page already has a later one about the same thing. */
  older: boolean;
  /** Later messages of the topic that came before it. */
  after: number;
  /** Earlier messages the page does not have, and how many of them are still coming. */
  missing: number;
  coming: number;
}

const ACK_MS = 3000;

export class Streams {
  private topics = new Map<string, Topic>();
  private conns = new Map<SocketLike, Map<string, Conn>>();
  private met = new Set<string>();
  /** Copies and older messages so far; those the page does not get (RunConfig.visit.without). */
  readonly odd: NonNullable<RunResult["odd"]> = [];
  without?: NonNullable<RunConfig["visit"]>["without"];

  constructor(
    private readonly net: Network,
    private readonly server: MockServer,
  ) {
    for (const [name, spec] of Object.entries(server.spec.streams ?? {})) {
      const t: Topic = { name, spec, log: [], next: 0, seq: 0, restarts: 0, revs: new Map(), occ: new Map(), seen: new Set(), held: new Set(), latest: new Map(), from: 0, coming: new Map() };
      this.topics.set(name, t);
      this.fill(t);
    }
  }

  has(topic: string): boolean {
    return this.topics.has(topic);
  }

  private u(...k: (string | number)[]): number {
    return hashAll(this.net.seed, this.net.salt ?? 0, "stream", ...k) / 4294967296;
  }

  /** A topic that is replayed whole begins with what is there already. */
  private fill(t: Topic): void {
    const c = t.spec.onConnect;
    if (c !== "all" && typeof c !== "object") return;
    for (const it of this.server.topicItems(t.name).items) this.add(t, { type: "created", collection: t.name, id: it.id, item: it });
  }

  private add(t: Topic, payload: Record<string, unknown>): Entry {
    const thing = String(payload.id ?? "");
    const rev = Number((payload.item as { version?: number } | null)?.version ?? (t.revs.get(thing) ?? 0) + 1);
    t.revs.set(thing, rev);
    const ck = contentKey(payload);
    const n = (t.occ.get(ck) ?? 0) + 1;
    t.occ.set(ck, n);
    const h = (x: number) => hashAll(this.server.seedKey, "mid", t.name, ck, n, t.restarts, x).toString(36);
    const e: Entry = { i: t.next++, seq: ++t.seq, mid: `${h(1)}${h(2)}`, rev, t: this.net.loop.now, payload, thing };
    t.log.push(e);
    return e;
  }

  /** A change on the server. */
  publish(p: Publish): void {
    const t = this.topics.get(p.topic)!;
    if (t.spec.log && p.msg.type !== "created") return;
    const msg = { ...p.msg };
    if (t.spec.patch && p.prev && msg.item && msg.type === "updated") {
      const now = msg.item as Record<string, unknown>;
      msg.item = Object.fromEntries(Object.entries(now).filter(([k, v]) => k === "id" || JSON.stringify(v) !== JSON.stringify(p.prev![k])));
    }
    const e = this.add(t, msg);
    for (const [s, m] of this.conns) {
      const c = m.get(t.name);
      if (c?.greeted) this.live(s, c, e);
    }
  }

  // -------------------------------------------------------------------------------------------- connections
  /** A connection opened (or subscribed to one more topic). */
  opened(s: SocketLike, only?: string): void {
    for (const t of this.topics.values()) {
      if (only !== undefined ? t.name !== only : !s.wants(t.name)) continue;
      let m = this.conns.get(s);
      if (!m) this.conns.set(s, (m = new Map()));
      if (m.has(t.name)) continue;
      const c: Conn = { topic: t, open: t.next, greeted: false, again: this.met.has(t.name), nth: (t.conns = (t.conns ?? 0) + 1), late: [], unacked: new Map(), ...(s.since ? { cursor: s.since } : {}) };
      if (!c.again) t.from = t.next;
      this.met.add(t.name);
      m.set(t.name, c);
      if ((t.spec.onConnect ?? "nothing") === "nothing" && !t.spec.ready && !this.repeats(c)) c.greeted = true;
      else this.net.loop.schedule(this.net.ideal ? 0 : 5 + Math.floor(this.u("greet", s.sid) * 50), () => this.greet(s, c), "ws");
    }
  }

  closed(s: SocketLike): void {
    this.conns.delete(s);
  }

  /** A message of the page: resume, ack. */
  heard(s: SocketLike, m: Record<string, unknown>): void {
    for (const [name, c] of this.conns.get(s) ?? []) {
      if (m.topic !== undefined && m.topic !== name) continue;
      if (m.type === "resume" && m.since !== undefined && m.since !== null) {
        c.cursor = String(m.since);
        if (c.greeted && c.topic.spec.onConnect === "since") for (const e of this.missed(c)) if (e.i < c.open) this.send(s, c, e);
      } else if (m.type === "ack") {
        const k = c.topic.spec.seq ?? c.topic.spec.mid;
        if (k) c.unacked.delete(String(m[k]));
      }
    }
  }

  /** What came after the page's cursor; a cursor the server does not know (it restarted): all it has. */
  private missed(c: Conn): Entry[] {
    const { log, spec, seq } = c.topic;
    if (c.cursor === undefined) return [];
    let from = 0;
    if (spec.seq) from = Number(c.cursor) <= seq ? log.findIndex((e) => e.seq > Number(c.cursor)) : 0;
    else {
      const at = log.findIndex((e) => e.mid === c.cursor);
      from = at < 0 ? 0 : at + 1 < log.length ? at + 1 : -1;
    }
    if (from < 0) from = log.length;
    const more = this.net.ideal || !c.again ? 0 : Math.floor(this.u("overlap", c.topic.name, c.cursor) * ((this.net.P.stream?.overlap ?? 0) + 1));
    return log.slice(Math.max(0, from - more));
  }

  /** A broker that did not hear that its last messages arrived sends them again on the next connection. */
  private repeats(c: Conn): number {
    const n = this.net.ideal || !c.again ? 0 : (this.net.P.stream?.again ?? 0);
    return n && Math.floor(this.u("again", c.topic.name, c.nth) * (n + 1));
  }

  private greet(s: SocketLike, c: Conn): void {
    if (s.readyState !== 1 || c.greeted) return;
    c.greeted = true;
    const { log, spec, seq } = c.topic;
    const rule = spec.onConnect ?? "nothing";
    let out: Entry[] = log.filter((e) => e.i >= c.open);
    if (rule === "all") out = log.slice();
    else if (typeof rule === "object") out = log.slice(-Math.max(rule.last, out.length));
    else if (rule === "since" && c.cursor !== undefined) out = this.missed(c);
    else if (rule === "nothing") out = log.filter((e) => e.i >= c.open - this.repeats(c));
    else if (rule === "snapshot") {
      const snap = this.server.topicItems(c.topic.name);
      const last = log[log.length - 1];
      this.control(s, c, { type: "snapshot", ...snap }, { seq, ...(last ? { mid: last.mid } : {}), t: this.net.loop.now });
      for (const e of log) this.know(c.topic, e);
      out = [];
    }
    if (out.length && !c.again) c.topic.from = Math.min(c.topic.from, out[0]!.i);
    for (const e of out) this.send(s, c, e);
    if (spec.ready) this.control(s, c, { type: "ready" }, {});
  }

  /** The server restarted: it counts from the beginning and remembers nothing it sent. */
  restart(): void {
    for (const t of this.topics.values()) {
      t.restarts++;
      t.seq = 0;
      t.log = [];
      t.revs.clear();
      this.fill(t);
    }
  }

  /** The page got a list of this topic's things, as the server had them at time `t`: what came before is in it. */
  read(topic: string, t: number): void {
    const x = this.topics.get(topic);
    if (!x) return;
    for (const e of x.log)
      if (e.t <= t && e.i >= x.from) {
        x.from = e.i + 1;
        x.latest.set(e.thing, Math.max(e.i, x.latest.get(e.thing) ?? -1));
        x.held.add(e.i);
      }
  }

  // -------------------------------------------------------------------------------------------- sending
  /** A new message to one connection, with what can go wrong on the way. */
  private live(s: SocketLike, c: Conn, e: Entry): void {
    const F = this.net.ideal || this.net.whatif?.has("feed-ok") ? undefined : this.net.P.stream;
    if (F) {
      const k = [c.topic.name, e.mid, s.sid] as const;
      const x = this.u("what", ...k);
      if (x < F.lateP) {
        // later ones overtake it; it does not wait for ever when none come
        const l = { e, after: 1 + Math.floor(this.u("places", ...k) * 5) };
        c.late.push(l);
        this.expect(c.topic, e, 1);
        this.net.loop.schedule(1500 + this.u("patience", ...k) * 3000, () => this.release(s, c, l), "ws");
        return;
      }
      if (x < F.lateP + F.lostP) {
        if (this.u("fill", ...k) < F.fillP) {
          this.expect(c.topic, e, 1);
          this.net.loop.schedule(800 + this.u("filled", ...k) * 6000, () => {
            this.expect(c.topic, e, -1);
            this.send(s, c, e);
          }, "ws");
        } else if (c.topic.spec.ack) this.awaitAck(s, c, e, 0);
        return;
      }
      this.send(s, c, e);
      if (x < F.lateP + F.lostP + F.dupP) this.net.loop.schedule(20 + this.u("again", ...k) ** 2 * 4000, () => this.send(s, c, e), "ws");
    } else this.send(s, c, e);
    for (const l of c.late.slice()) if (--l.after <= 0) this.release(s, c, l);
  }

  private release(s: SocketLike, c: Conn, l: Conn["late"][number]): void {
    const at = c.late.indexOf(l);
    if (at < 0) return;
    c.late.splice(at, 1);
    this.expect(c.topic, l.e, -1);
    this.send(s, c, l.e);
  }

  private expect(t: Topic, e: Entry, d: number): void {
    const n = (t.coming.get(e.i) ?? 0) + d;
    if (n > 0) t.coming.set(e.i, n);
    else t.coming.delete(e.i);
  }

  private send(s: SocketLike, c: Conn, e: Entry, tries = 0): void {
    if (s.readyState !== 1) return;
    this.expect(c.topic, e, 1);
    this.net.toSocket(s, `${c.topic.name}|${e.mid}`, () => {
      this.expect(c.topic, e, -1);
      if (s.readyState !== 1) return;
      const f = this.facts(c.topic, e);
      this.know(c.topic, e);
      if ((f.copy || f.older) && this.keeps(c, e, f)) return;
      this.net.hand(s, { topic: c.topic.name, msg: e.payload, facts: f }, this.frame(c.topic.spec, e.payload, e));
    }, [c.topic.name, e.thing]);
    if (c.topic.spec.ack && !this.net.ideal) this.awaitAck(s, c, e, tries);
  }

  /** Whether the page is spared this copy or older message. */
  private keeps(c: Conn, e: Entry, f: MessageFacts): boolean {
    const w = this.without;
    const kept = Array.isArray(w) ? w.includes(this.odd.length) : w === "both" || (f.copy ? w === "copies" : w === "older");
    this.odd.push({ t: Math.round(this.net.loop.now), topic: c.topic.name, type: String(e.payload.type), id: e.thing, copy: f.copy, older: f.older, after: f.after, conn: c.nth, kept });
    return kept;
  }

  private awaitAck(s: SocketLike, c: Conn, e: Entry, tries: number): void {
    const { spec } = c.topic;
    const k = String(spec.seq ? e.seq : e.mid);
    c.unacked.set(k, tries);
    this.net.loop.schedule(ACK_MS, () => {
      if (c.unacked.get(k) !== tries || tries >= 4 || s.readyState !== 1) return;
      this.send(s, c, e, tries + 1);
    }, "ws");
  }

  private control(s: SocketLike, c: Conn, payload: Record<string, unknown>, m: { seq?: number; mid?: string; t?: number }): void {
    this.net.toSocket(s, `${c.topic.name}|${String(payload.type)}|${s.sid}`, () => {
      if (s.readyState === 1) this.net.hand(s, { topic: c.topic.name, msg: payload }, this.frame(c.topic.spec, payload, m));
    });
  }

  private know(t: Topic, e: Entry): void {
    t.seen.add(e.i);
    t.latest.set(e.thing, Math.max(e.i, t.latest.get(e.thing) ?? -1));
  }

  private facts(t: Topic, e: Entry): MessageFacts {
    let after = 0;
    let missing = 0;
    let coming = 0;
    for (const i of t.seen) if (i > e.i) after++;
    for (let i = Math.max(t.from, e.i - 200); i < e.i; i++)
      if (!t.seen.has(i)) {
        missing++;
        if (t.coming.has(i)) coming++;
      }
    return { copy: t.seen.has(e.i), held: t.held.has(e.i), older: (t.latest.get(e.thing) ?? -1) > e.i, after, missing, coming };
  }

  /** The message as it goes over the wire. */
  private frame(spec: StreamSpec, payload: Record<string, unknown>, m: { seq?: number; mid?: string; rev?: number; t?: number }): Frame {
    const marks: [string, unknown][] = [];
    if (spec.seq && m.seq !== undefined) marks.push([spec.seq, m.seq]);
    if (spec.mid && m.mid !== undefined) marks.push([spec.mid, m.mid]);
    if (spec.rev && m.rev !== undefined) marks.push([spec.rev, m.rev]);
    if (spec.at && m.t !== undefined) {
      const ms = Math.round(this.server.epoch + Math.max(0, m.t));
      marks.push([spec.at, spec.atUnit === "s" ? Math.floor(ms / 1000) : spec.atUnit === "iso" ? new Date(ms).toISOString() : ms]);
    }
    const type = String(payload.type);
    const id = spec.seq ? m.seq : spec.mid ? m.mid : undefined;
    let data: unknown;
    if (spec.encode === "array") data = [type, payload, ...marks.map((x) => x[1])];
    else if (spec.wrap || spec.encode === "string") data = { [spec.wrap ?? "data"]: spec.encode === "string" ? JSON.stringify(payload) : payload, ...Object.fromEntries(marks) };
    else data = { ...payload, ...Object.fromEntries(marks) };
    return { data: JSON.stringify(data), ...(id !== undefined ? { id: String(id) } : {}), ...(spec.sseEvent ? { event: type } : {}) };
  }
}

export interface Frame {
  data: string;
  /** EventSource: `id:` and `event:`. */
  id?: string;
  event?: string;
}
