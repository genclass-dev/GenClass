// Yardsticks for the design of a sense (docs/runtime/REFLEX-NEXT.md): what a visit would have been with one trouble
// taken out of the world, or with one repair always done by a network that knows the truth. Ceilings, never a result:
// GenClass knows less than the world does and may not always act. Off unless a run names them (NetProfile.whatif).
//
//   causes   writes-ok, reads-ok   requests of that kind never fail
//            steady                every request takes its usual time
//            instant               every request takes 3 ms: no two overlap
//            feed-ok               every pushed message comes once and in order
//   repairs  look        a failed PUT, PATCH or DELETE that the server has not done is sent again, at most twice
//            look-post   the same for POST
//            careful     (with either) not after a 500, which the server's own code gave: it may have done half of it
//            reads       a failed read is sent again, at most three times
//            hold-push   a pushed message about a thing waits while the visitor's own write about it is under way (3 s)
//            reread      a read that a write of the page overlapped is asked again before the page gets it
//            fresh       a read says what is true when it arrives, not when the server answered
//            queue       a second write to one address waits for the first (3 s)
//            hedge       a read that takes three times as long as usual is asked a second time; the first answer counts
//            hedge-known the same, when GenClass would ask (4 times the usual time, five answers known), and only for a read
//                        that gave the same things twice in a row on this page

import type { Network, Outcome, Pending, SendCtx, SocketLike } from "./net.js";

const LOOK_MS = [400, 800];
const READ_MS = [300, 700, 1500];
const HOLD_MS = 3000;

type Start = Network["start"];
type Args = Parameters<Start>;

interface Open {
  coll: string;
  id: string | undefined;
  url: string;
  t0: number;
  ta?: number;
  td?: number;
  method: string;
  wait: (() => void)[];
}

/** "/api/todos/12/done" -> ["todos", "12"]. */
function thing(net: Network, path: string): [string, string | undefined] {
  const B = net.server.B + "/";
  const at = path.indexOf(B);
  const [coll = "", id] = (at < 0 ? path : path.slice(at + B.length)).split("?")[0]!.split("/");
  return [coll, id];
}

export class WhatIf {
  private readonly open: Open[] = [];
  private readonly lines = new Map<SocketLike, (() => void)[]>();
  /** Reads: the last answer, and whether two in a row were one; and how long an endpoint takes. */
  private readonly said = new Map<string, { last: string; same: boolean }>();
  private readonly took = new Map<string, number[]>();
  constructor(
    private readonly net: Network,
    private readonly on: ReadonlySet<string>,
  ) {}

  has(rule: string): boolean {
    return this.on.has(rule);
  }

  start(send: Start, ...a: Args): Pending {
    const [method0, url, headers, raw, transport, ctx, deliver] = a;
    const { net } = this;
    const { loop } = net;
    const method = method0.toUpperCase();
    const write = method !== "GET" && method !== "HEAD";
    const [coll, id] = thing(net, new URL(url, net.origin + "/").pathname);
    let gone = false;
    let now: Pending | undefined;
    const go = (c: SendCtx, f: (o: Outcome, p: Pending) => void): Pending => {
      let p: Pending | undefined;
      p = send.call(net, method, url, headers, raw, transport, c, (o) => f(o, p!));
      return p;
    };
    const me: Open = { coll, id, url, t0: loop.now, method, wait: [] };
    const end = (o: Outcome) => {
      me.td = loop.now;
      deliver(o);
      for (const w of me.wait.splice(0)) w();
    };
    if (write) {
      this.open.push(me);
      if (this.open.length > 60) this.open.shift();
    }
    const spoiled = (o: Outcome) => write && this.has("careful") && o.kind === "response" && o.status === 500;
    const failed = (o: Outcome) => o.kind === "neterr" || (o.kind === "response" && (o.status >= 500 || o.status === 429 || o.status === 408));
    const again = write ? (method === "POST" ? this.has("look-post") : this.has("look")) : this.has("reads");
    const waits = write ? LOOK_MS : READ_MS;
    const heard = (n: number) => (o: Outcome, p: Pending): void => {
      if (gone) return;
      if (again && failed(o) && !spoiled(o) && n < waits.length && !(write && p.rec.committed)) {
        loop.schedule(waits[n]!, () => {
          if (gone) return;
          // (somebody wrote there since: his word counts)
          if (write && this.open.some((x) => x !== me && x.url === url && x.t0 > me.t0)) return end(o);
          now = go({}, heard(n + 1));
        }, "net");
        return;
      }
      if (!write && this.has("reread") && o.kind === "response" && o.status < 300 && n < 90) {
        const from = p.rec.ta ?? me.t0;
        if (this.open.some((x) => x.coll === coll && (x.td === undefined || x.td >= from) && x.t0 <= loop.now)) {
          const done = () => (now = go({}, heard(99)));
          const busy = this.open.find((x) => x.coll === coll && x.td === undefined);
          if (busy) busy.wait.push(() => !gone && done());
          else done();
          return;
        }
      }
      if (!write && o.kind === "response" && o.status === 200 && this.has("hedge-known")) {
        const x = this.said.get(url);
        const text = o.body ?? "";
        this.said.set(url, { last: text, same: x?.last === text ? /"id":/.test(text) : (x?.same ?? false) });
        const l = this.took.get(p.rec.sig) ?? [];
        l.push(loop.now - p.rec.t0);
        this.took.set(p.rec.sig, l.slice(-20));
      }
      end(o);
    };
    const first = (): Pending => {
      const p = go(ctx, heard(0));
      const l = [...(this.took.get(p.rec.sig) ?? [])].sort((a, b) => a - b);
      const known = !write && this.has("hedge-known") && l.length >= 5 && this.said.get(url)?.same;
      if (known || (!write && this.has("hedge"))) {
        const lat = net.P.latency[p.rec.sig] ?? net.P.byKind.read;
        loop.schedule(known ? Math.max(500, 4 * l[l.length >> 1]!, 2 * l[Math.floor(l.length * 0.95)]!) : 3 * lat.median, () => {
          if (gone || p.rec.td !== undefined) return;
          go({}, (o) => {
            if (p.rec.td !== undefined || gone || failed(o)) return;
            gone = true;
            p.abort();
            end(o);
          });
        }, "net");
      }
      return p;
    };
    const before = write && this.has("queue") ? this.open.filter((x) => x !== me && x.url === url && x.td === undefined).pop() : undefined;
    if (before) {
      // (the page has its request at once; it leaves later)
      let sent = false;
      const leave = () => {
        if (sent || gone) return;
        sent = true;
        now = first();
      };
      before.wait.push(leave);
      loop.schedule(HOLD_MS, leave, "net");
    } else now = first();
    const rec = now?.rec;
    return {
      rec: rec!,
      abort: (timeout) => {
        if (gone) return;
        gone = true;
        me.td = loop.now;
        if (now && now.rec.td === undefined) now.abort(timeout);
        deliver({ kind: "aborted", ...(timeout ? { timeout: true } : {}) });
        for (const w of me.wait.splice(0)) w();
      },
    };
  }

  /** A message has reached the socket: now, or when the visitor's own write about the same thing is through. */
  message(s: SocketLike, topic: string, id: string | undefined, then: () => void): void {
    if (!this.has("hold-push")) return then();
    const line = this.lines.get(s) ?? [];
    this.lines.set(s, line);
    const own = this.open.find((x) => x.td === undefined && (topic === x.coll || topic === `${x.coll}/${x.id}`) && (x.method === "POST" || x.id === undefined || id === undefined || x.id === id));
    if (!own && !line.length) return then();
    line.push(then);
    const flush = () => {
      const i = line.indexOf(then);
      if (i >= 0) for (const f of line.splice(0, i + 1)) f();
    };
    if (own) {
      own.wait.push(flush);
      this.net.loop.schedule(HOLD_MS, flush, "ws");
    }
  }
}
