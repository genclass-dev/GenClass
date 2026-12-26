// The world without a browser: the mock server's answers, streams with marks and their troubles, requests that were saved
// but never answered, refused, or sent without a network.

import { describe, expect, it } from "vitest";
import type { NetProfile, ServerSpec, StreamSpec } from "../src/shared/types.js";
import type { VirtualLoop } from "../src/world/loop.js";
import { Network, type Outcome, type Pushed, type SocketLike } from "../src/world/net.js";
import { MockServer } from "../src/world/server.js";
import type { Frame } from "../src/world/streams.js";

/** Virtual time, as much of it as the network needs. */
class Loop {
  now = 0;
  private q: { t: number; n: number; fn: () => void; cancelled: boolean }[] = [];
  private n = 0;
  at(t: number, fn: () => void) {
    const x = { t: Math.max(t, this.now), n: this.n++, fn, cancelled: false };
    this.q.push(x);
    return x;
  }
  schedule(ms: number, fn: () => void) {
    return this.at(this.now + ms, fn);
  }
  run(until: number) {
    for (;;) {
      this.q.sort((a, b) => a.t - b.t || a.n - b.n);
      const x = this.q[0];
      if (!x || x.t > until) break;
      this.q.shift();
      this.now = x.t;
      if (!x.cancelled) x.fn();
    }
    this.now = until;
  }
}

const lat = { median: 100, sigma: 0.2 };
const quiet: NetProfile = { ideal: false, byKind: { read: lat, write: lat, auth: lat, bulk: lat }, latency: {}, spikeP: 0, spikeMul: [2, 3], transientP: 0, postCommitP: 0, netErrP: 0, gatewayMs: 9000, outages: [], slow: [], rateLimits: {}, bugs: [], push: { median: 40, sigma: 0.3 }, wsDrops: [] };

function world(spec: Partial<ServerSpec>, P: Partial<NetProfile> = {}, seed = 1) {
  const loop = new Loop();
  const server = new MockServer({ base: "/api", collections: [{ name: "orders", seed: [{ id: 1, qty: 2, name: "a" }, { id: 2, qty: 1, name: "b" }], live: true }], ...spec }, "t");
  server.now = () => loop.now;
  const net = new Network(loop as unknown as VirtualLoop, server, { ...quiet, ...P }, seed, !!P.ideal, "http://app.test");
  const heard: Pushed[] = [];
  net.onWsMessage = (m) => m && heard.push(m);
  const ask = (method: string, url: string, body?: unknown) => {
    const out: { o?: Outcome; at?: number } = {};
    net.start(method, url, {}, body === undefined ? "" : JSON.stringify(body), "fetch", {}, (o) => Object.assign(out, { o, at: loop.now }));
    return out;
  };
  const answer = (method: string, url: string, body?: unknown) => {
    const x = ask(method, url, body);
    loop.run(loop.now + 60000);
    const o = x.o as Extract<Outcome, { kind: "response" }>;
    return { status: o.status, body: o.body };
  };
  const connect = (topic: string, since?: string) => {
    const got: Frame[] = [];
    const s: SocketLike & { got: Frame[]; data: () => Record<string, unknown>[] } = { readyState: 1, sid: net.nextSocketId(), lastDelivery: 0, ...(since ? { since } : {}), wants: (t) => t === topic, receive: (data, f) => void got.push(f ?? { data }), drop: () => ((s.readyState = 3), net.sockets.delete(s), net.streams?.closed(s)), got, data: () => got.map((f) => JSON.parse(f.data)) };
    net.sockets.add(s);
    net.streams?.opened(s);
    return s;
  };
  const change = (id: number, data: Record<string, unknown>) => server.external("update", "orders", id - 1, data);
  return { loop, server, net, ask, answer, connect, change, heard };
}
const stream = (s: StreamSpec) => ({ streams: { orders: s } });

describe("answers that say less", () => {
  const c = { name: "orders", seed: [{ id: 1, qty: 2, name: "a" }] };
  it("echoes the item, the sent fields, or nothing", () => {
    expect(JSON.parse(world({ collections: [c] }).answer("PATCH", "/api/orders/1", { qty: 5 }).body!)).toMatchObject({ id: 1, name: "a", qty: 5 });
    expect(JSON.parse(world({ collections: [{ ...c, echo: "sent" }] }).answer("PATCH", "/api/orders/1", { qty: 5 }).body!)).toEqual({ qty: 5 });
    expect(world({ collections: [{ ...c, echo: "none" }] }).answer("PATCH", "/api/orders/1", { qty: 5 })).toEqual({ status: 204, body: null });
  });
  it("a create answers the item, its id, or nothing", () => {
    const id = world({ collections: [{ ...c, createEcho: "id" }] }).answer("POST", "/api/orders", { name: "x" });
    expect([id.status, Object.keys(JSON.parse(id.body!))]).toEqual([201, ["id"]]);
    expect(world({ collections: [{ ...c, createEcho: "none" }] }).answer("POST", "/api/orders", { name: "x" })).toEqual({ status: 201, body: null });
  });
  it("adds where the app says so, and rewrites fields", () => {
    const w = world({ collections: [{ ...c, adds: { delta: "qty" }, normal: { name: "lower", price: "round2" } }] });
    w.answer("PATCH", "/api/orders/1", { delta: 3 });
    expect(JSON.parse(w.answer("PATCH", "/api/orders/1", { delta: 3, name: " Ab ", price: "1.239" }).body!)).toMatchObject({ qty: 8, name: "ab", price: 1.24 });
    expect(w.server.snapshot().collections.orders!["1"]).not.toHaveProperty("delta");
  });
});

describe("streams", () => {
  it("a topic without a StreamSpec looks as before", () => {
    const w = world({});
    const s = w.connect("orders");
    w.change(1, { qty: 9 });
    w.loop.run(1000);
    expect(s.data()).toEqual([{ type: "updated", collection: "orders", id: 1, item: expect.objectContaining({ id: 1, qty: 9 }), by: "other" }]);
  });
  it("carries the marks under the app's names, in every shape", () => {
    const one = (spec: StreamSpec) => {
      const w = world(stream(spec), { ideal: true });
      const s = w.connect("orders");
      w.loop.run(1500);
      w.change(1, { qty: 9 });
      w.loop.run(2000);
      return s.got[0]!;
    };
    expect(JSON.parse(one({ seq: "n", mid: "mid", rev: "v", at: "ts" }).data)).toMatchObject({ type: "updated", id: 1, n: 1, mid: expect.any(String), v: 1, ts: 1500 });
    expect(JSON.parse(one({ seq: "n", at: "ts", atUnit: "s", wrap: "body" }).data)).toEqual({ body: expect.objectContaining({ type: "updated" }), n: 1, ts: 1 });
    const str = JSON.parse(one({ seq: "n", wrap: "body", encode: "string" }).data);
    expect(JSON.parse(str.body)).toMatchObject({ type: "updated", id: 1 });
    expect(JSON.parse(one({ seq: "n", at: "ts", atUnit: "iso", encode: "array" }).data)).toEqual(["updated", expect.objectContaining({ id: 1 }), 1, "1970-01-01T00:00:01.500Z"]);
    expect(one({ seq: "n", sseEvent: true })).toMatchObject({ id: "1", event: "updated" });
    expect(JSON.parse(one({ patch: true }).data).item).toEqual({ id: 1, qty: 9, updatedAt: expect.any(String) });
  });
  it("greets a new connection as asked", () => {
    const first = (c: StreamSpec["onConnect"], more: StreamSpec = {}, since?: string) => {
      const w = world(stream({ seq: "n", onConnect: c, ...more }), { ideal: true });
      for (let i = 0; i < 4; i++) w.change(1, { qty: i });
      w.loop.run(100);
      const s = w.connect("orders", since);
      w.loop.run(200);
      return s.data();
    };
    expect(first("nothing")).toEqual([]);
    expect(first("since").length).toBe(0);
    expect(first("since", {}, "2").map((x) => x.n)).toEqual([3, 4]);
    expect(first("all").map((x) => [x.n, x.type])).toEqual([[1, "created"], [2, "created"], [3, "updated"], [4, "updated"], [5, "updated"], [6, "updated"]]);
    expect(first({ last: 2 }).map((x) => x.n)).toEqual([5, 6]);
    const snap = first("snapshot", { ready: true });
    expect(snap[0]).toMatchObject({ type: "snapshot", n: 4, items: [{ id: 1, qty: 3 }, { id: 2 }] });
    expect(snap[1]).toEqual({ type: "ready" });
  });
  it("a first message says where to go on", () => {
    const w = world(stream({ mid: "id", onConnect: "since", wrap: "body" }), { ideal: true });
    const a = w.connect("orders");
    for (let i = 0; i < 4; i++) w.change(1, { qty: i });
    w.loop.run(100);
    const b = w.connect("orders");
    w.net.streams!.heard(b, { type: "resume", since: a.data()[1]!.id });
    w.loop.run(200);
    expect(b.data()).toEqual(a.data().slice(2));
  });
  it("the ideal run gets each message once and in order whatever the profile says", () => {
    const w = world(stream({ seq: "n", ack: true }), { ideal: true, stream: { dupP: 0.5, lateP: 0.3, lostP: 0.2, fillP: 0.5, overlap: 5, restarts: [] } });
    const s = w.connect("orders");
    for (let i = 0; i < 40; i++) w.change(1, { qty: i });
    w.loop.run(60000);
    expect(s.data().map((x) => x.n)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });
  it("sends twice, late and never, and knows which was which", () => {
    const w = world(stream({ seq: "n" }), { stream: { dupP: 0.2, lateP: 0.2, lostP: 0.2, fillP: 0.5, overlap: 0, restarts: [] } });
    const s = w.connect("orders");
    for (let i = 0; i < 200; i++) w.loop.at(i * 300, () => w.change(1 + (i % 2), { qty: i }));
    w.loop.run(90000);
    const ns = s.data().map((x) => x.n as number);
    const copies = ns.length - new Set(ns).size;
    const lost = 200 - new Set(ns).size;
    expect(copies).toBeGreaterThan(20);
    expect(lost).toBeGreaterThan(8);
    expect(ns.some((n, i) => i > 0 && n < ns[i - 1]!)).toBe(true);
    // the facts agree with what the page can count itself
    let top = 0;
    const seen = new Set<number>();
    for (const [i, m] of w.heard.entries()) {
      const f = m.facts!;
      expect(f.copy).toBe(seen.has(ns[i]!));
      expect(f.after > 0).toBe(ns[i]! < top);
      const gone = Array.from({ length: ns[i]! - 1 }, (_, j) => j + 1).filter((n) => !seen.has(n)).length;
      expect(f.missing).toBe(gone);
      expect(f.coming).toBeLessThanOrEqual(gone);
      seen.add(ns[i]!);
      top = Math.max(top, ns[i]!);
    }
    expect(w.heard.some((m) => m.facts!.older && !m.facts!.copy)).toBe(true);
    expect(w.heard.some((m) => m.facts!.coming > 0)).toBe(true);
  });
  it("an unanswered message comes again until it is answered", () => {
    const w = world(stream({ seq: "n", ack: true }));
    const s = w.connect("orders");
    w.change(1, { qty: 5 });
    w.loop.run(4000);
    expect(s.got.length).toBe(2);
    w.net.streams!.heard(s, { type: "ack", n: 1 });
    w.loop.run(20000);
    expect(s.got.length).toBe(2);
  });
  it("a restarted server counts from the beginning and does not know old numbers", () => {
    const w = world(stream({ seq: "n", onConnect: "since" }));
    const a = w.connect("orders");
    for (let i = 0; i < 5; i++) w.change(1, { qty: i });
    w.loop.run(1000);
    expect(a.data().at(-1)!.n).toBe(5);
    w.net.streams!.restart();
    a.drop();
    w.change(1, { qty: 50 });
    const b = w.connect("orders", "5");
    w.loop.run(3000);
    expect(b.data().map((x) => [x.n, (x.item as { qty: number }).qty])).toEqual([[1, 50]]);
    expect(w.heard.at(-1)!.facts).toMatchObject({ copy: false, older: false, missing: 0 });
  });
  it("replays some too many after a reconnect", () => {
    let most = 0;
    for (let seed = 1; seed < 12; seed++) {
      const w = world(stream({ seq: "n", onConnect: "since" }), { stream: { dupP: 0, lateP: 0, lostP: 0, fillP: 0, overlap: 4, restarts: [] } }, seed);
      const a = w.connect("orders");
      for (let i = 0; i < 8; i++) w.change(1, { qty: i });
      w.loop.run(1000);
      a.drop();
      const b = w.connect("orders", "8");
      w.loop.run(2000);
      most = Math.max(most, b.got.length);
      expect(w.heard.slice(8).every((m) => m.facts!.copy)).toBe(true);
    }
    expect(most).toBeGreaterThan(1);
  });
  it("knows that a list read since already has a message", () => {
    const w = world(stream({ seq: "n" }), { push: { median: 3000, sigma: 0 } });
    w.connect("orders");
    w.change(1, { qty: 7 });
    w.ask("GET", "/api/orders");
    w.loop.run(5000);
    expect(w.heard[0]!.facts).toMatchObject({ copy: false, held: true });
  });
});

describe("writes that go wrong", () => {
  it("saved, but the answer never comes", () => {
    for (const code of ["502", "504", "neterr"] as const) {
      const w = world({}, { savedLost: { p: 1, codes: [code] } });
      const x = w.ask("PATCH", "/api/orders/1", { qty: 77 });
      w.loop.run(20000);
      expect(x.o).toMatchObject(code === "neterr" ? { kind: "neterr" } : { kind: "response", status: Number(code) });
      expect(w.net.log[0]).toMatchObject({ committed: true, cause: "saved-lost" });
      expect(w.server.snapshot().collections.orders!["1"]).toMatchObject({ qty: 77 });
    }
  });
  it("a refusal is the same in every run, and saves nothing", () => {
    const refusals = { p: 0.5, kinds: [{ status: 409, message: "No longer available" }] };
    let no = 0;
    for (let seed = 1; seed < 40; seed++) {
      const run = (ideal: boolean, salt?: number) => {
        const w = world({}, { ideal, refusals }, seed);
        w.net.salt = salt;
        const r = w.answer("PATCH", "/api/orders/1", { qty: 77, clientId: Math.random() });
        const again = w.answer("PATCH", "/api/orders/1", { qty: 77 });
        expect(again.status).toBe(r.status);
        expect((w.server.snapshot().collections.orders!["1"] as { qty: number }).qty).toBe(r.status === 409 ? 2 : 77);
        return r.status;
      };
      const s = run(true);
      expect(run(false)).toBe(s);
      expect(run(false, 12345)).toBe(s);
      if (s === 409) no++;
    }
    expect(no).toBeGreaterThan(3);
    expect(no).toBeLessThan(25);
  });
  it("without a network nothing leaves the page, and what was under way gets no answer", () => {
    const slow = { median: 1000, sigma: 0.01 };
    const w = world({}, { offline: [{ start: 600, end: 2000 }], byKind: { ...quiet.byKind, write: slow } });
    const under = w.ask("PATCH", "/api/orders/1", { qty: 77 });
    w.loop.run(600);
    w.net.setOffline(true);
    const sent = w.ask("PATCH", "/api/orders/2", { qty: 78 });
    w.loop.run(700);
    expect([under.o?.kind, sent.o?.kind]).toEqual(["neterr", "neterr"]);
    expect(w.net.log.map((r) => [r.cause, !!r.committed])).toEqual([["offline", true], ["offline", false]]);
    w.net.setOffline(false);
    const later = w.ask("PATCH", "/api/orders/2", { qty: 79 });
    w.loop.run(5000);
    expect(later.o).toMatchObject({ kind: "response", status: 200 });
  });
  it("a revoked token stops working before its time", () => {
    const w = world({ auth: { ttlMs: 1e6, rotate: false }, docs: [{ name: "me", init: { a: 1 }, protected: true }] });
    const { token, refreshToken } = JSON.parse(w.answer("POST", "/api/auth/login", { username: "u", password: "p" }).body!);
    const get = (t: string) => {
      let s = 0;
      w.net.start("GET", "/api/docs/me", { authorization: `Bearer ${t}` }, "", "fetch", {}, (o) => (s = o.kind === "response" ? o.status : 0));
      w.loop.run(w.loop.now + 1000);
      return s;
    };
    expect(get(token)).toBe(200);
    w.server.revoke();
    expect(get(token)).toBe(401);
    expect(get(JSON.parse(w.answer("POST", "/api/auth/refresh", { refreshToken }).body!).token)).toBe(200);
  });
});
