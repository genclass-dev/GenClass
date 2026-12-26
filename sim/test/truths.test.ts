// One test per truth of the virtual world: what a server, a browser and an app really do when things go wrong.

import { describe, expect, it } from "vitest";
import type { UserStep } from "../src/app/feature.js";
import { FEATURES } from "../src/app/features/index.js";
import type { BookingSpec } from "../src/app/features/booking.js";
import type { RecordSpec } from "../src/app/features/record.js";
import { pointCosts } from "../src/gen/trajectory.js";
import { VirtualLoop } from "../src/loop.js";
import { IDEAL_PROFILE, Network, type NetProfile } from "../src/net/network.js";
import { Db, VirtualServer, type Item } from "../src/net/server.js";
import { makeXHR, viaXHR } from "../src/net/xhr.js";
import { deliveryVerdict } from "../src/oracle/delivery.js";
import { Knowledge } from "../src/oracle/knowledge.js";
import { createFakeRuntime } from "../src/run/fake-runtime.js";
import type { RunResult } from "../src/run/runner.js";
import { buildScenario, splitOf } from "../src/world/scenario.js";
import { mini, runBoth, step, testFactory } from "./helpers.js";

const still = { median: 100, sigma: 0 };
const CALM: NetProfile = { ...IDEAL_PROFILE, ideal: false, byKind: { read: still, write: still, auth: still, upload: still, bulk: still }, gatewayMs: 30000 };

/** A small shop: a list that is there from the start, and orders that can be made. */
function shop(profile: Partial<NetProfile> = {}, seed = 1) {
  const loop = new VirtualLoop();
  const db = new Db("num", "t");
  const server = new VirtualServer(db);
  const meta = { feature: "f0", kind: "read" as const, idempotent: true, resource: "c:items" };
  for (const name of ["lamp", "chair"]) db.insert("items", { name });
  server.route("GET", "/items", () => ({ status: 200, body: db.list("items") }), meta);
  server.route("GET", "/other", () => ({ status: 200, body: [] }), { ...meta, resource: "c:other" });
  server.route("POST", "/items", (q) => ({ status: 201, body: db.insert("items", q.body as Item, undefined, q.t) }), { ...meta, kind: "write", idempotent: false });
  const net = new Network(loop, server, { ...CALM, ...profile }, seed);
  /** Requests started at their times; what each got, and when. */
  const run = async (reqs: { t: number; url: string; init?: RequestInit; via?: (url: string, init?: RequestInit) => Promise<Response> }[]) => {
    const out: { status?: number; body?: unknown; error?: string; at: number }[] = [];
    reqs.forEach((q, i) =>
      loop.at(q.t, () => {
        (q.via ?? net.fetch)(q.url, q.init).then(
          async (r) => {
            const at = loop.now();
            const text = await r.text();
            out[i] = { status: r.status, body: text ? JSON.parse(text) : undefined, at };
          },
          (e: Error) => (out[i] = { error: e.name, at: loop.now() }),
        );
      }, "app"),
    );
    await loop.runUntil(60000);
    return out;
  };
  return { loop, db, net, run };
}
const post = (name: string): RequestInit => ({ method: "POST", body: JSON.stringify({ name }) });
const names = (body: unknown) => (body as Item[]).map((x) => x.name);

describe("the server", () => {
  it("a list that lags shows what was there before the last change, never an empty shop at the start", async () => {
    const w = shop({ replicaLag: { ms: 2000, p: 1 } });
    const [first, , after, later] = await w.run([{ t: 0, url: "/items" }, { t: 1000, url: "/items", init: post("desk") }, { t: 1500, url: "/items" }, { t: 5000, url: "/items" }]);
    expect(names(first!.body)).toEqual(["lamp", "chair"]);
    expect(names(after!.body)).toEqual(["lamp", "chair"]);
    expect(names(later!.body)).toEqual(["lamp", "chair", "desk"]);
  });

  it("a write answered 502, 503, 504 or not at all was carried out in 5 to 20% of cases; without a word for the client", async () => {
    for (const mode of ["502", "503", "hang", "neterr"] as const) {
      const w = shop({ gatewayCommitP: 0.12, outages: [{ start: 0, end: 1e6, endpoints: "*", mode }] });
      const got = await w.run(Array.from({ length: 400 }, (_, i) => ({ t: 1 + i, url: "/items", init: post(`n${i}`) })));
      expect(got.every((x) => (x.status ?? 599) >= 502 || x.error === "TypeError")).toBe(true);
      const saved = w.db.list("items").length - 2;
      expect(saved / 400).toBeGreaterThan(0.05);
      expect(saved / 400).toBeLessThan(0.2);
      expect(w.net.log.filter((e) => e.committed)).toHaveLength(saved);
    }
  });

  it("a write turned away before it was looked at (429, 500 of an outage, no network) changed nothing", async () => {
    for (const p of [{ outages: [{ start: 0, end: 1e6, endpoints: "*" as const, mode: "500" as const }] }, { offline: [{ start: 0, end: 1e6 }] }, { rateLimits: { "POST /items": { perSec: 0, retryAfter: true } } }]) {
      const w = shop({ gatewayCommitP: 1, ...p });
      await w.run(Array.from({ length: 50 }, (_, i) => ({ t: 1 + i, url: "/items", init: post(`n${i}`) })));
      expect(w.db.list("items")).toHaveLength(2);
    }
  });
});

describe("the browser", () => {
  const twice = (init?: RequestInit) => [{ t: 0, url: "/items" }, { t: 10, url: "/items", ...(init ? { init } : {}) }];

  it("one GET per address: the second waits for the first, another address and `reload` do not", async () => {
    const slow = { latencyFn: (_m: string, _p: string, n: number) => (n === 0 ? 3000 : 100) };
    const [a, b, c] = await shop({ ...slow, oneGetPerUrl: true }).run([...twice(), { t: 10, url: "/other?x=1" }]);
    expect(a!.at).toBeCloseTo(3000, 0);
    expect(b!.at).toBeCloseTo(3100, 0);
    expect(c!.at).toBeCloseTo(3010, 0);
    for (const cache of ["reload", "no-store"] as const) expect((await shop({ ...slow, oneGetPerUrl: true }).run(twice({ cache })))[1]!.at).toBeCloseTo(110, 0);
    expect((await shop(slow).run(twice()))[1]!.at).toBeCloseTo(110, 0);
  });

  it("it waits 20 s at most, and no longer than the first one lives", async () => {
    const hang = { oneGetPerUrl: true, latencyFn: (_m: string, _p: string, n: number) => (n === 0 ? 28000 : 100) };
    expect((await shop(hang).run(twice()))[1]!.at).toBeCloseTo(20110, 0);
    const w = shop(hang);
    const ctl = new AbortController();
    w.loop.at(500, () => ctl.abort(), "app");
    const [a, b] = await w.run([{ t: 0, url: "/items", init: { signal: ctl.signal } }, { t: 10, url: "/items" }]);
    expect(a!.error).toBe("AbortError");
    expect(b!.at).toBeCloseTo(600, 0);
    expect(w.net.log[1]!.waited).toBeCloseTo(490, 0);
  });

  it("XMLHttpRequest: the events and properties of a browser, the same answers as fetch", async () => {
    const w = shop({ outages: [{ start: 3000, end: 4000, endpoints: "*", mode: "neterr" }] });
    const { XMLHttpRequest: X } = makeXHR(w.loop, w.net) as { XMLHttpRequest: new () => XMLHttpRequest };
    const heard: string[] = [];
    const via = (url: string, init?: RequestInit) => viaXHR(X, url, init, 5000);
    w.loop.at(0, () => {
      const x = new X();
      for (const t of ["loadstart", "readystatechange", "progress", "load", "loadend", "error"]) x.addEventListener(t, () => heard.push(t === "readystatechange" ? `${x.readyState}` : t));
      x.responseType = "json";
      x.open("POST", "/items");
      x.setRequestHeader("content-type", "application/json");
      x.onload = () => heard.push(`${x.status} ${(x.response as Item).name} ${x.getResponseHeader("content-type")}`);
      x.send(JSON.stringify({ name: "desk" }));
      expect(() => x.send()).toThrow(/OPENED/);
      expect(Object.keys(x)).toEqual(["timeout", "withCredentials", "upload"]);
    }, "app");
    const ctl = new AbortController();
    w.loop.at(5050, () => ctl.abort(), "app");
    const got = await w.run([{ t: 1000, url: "/items", via }, { t: 3000, url: "/items", via }, { t: 5000, url: "/items", init: { signal: ctl.signal }, via }]);
    expect(heard).toEqual(["1", "loadstart", "2", "3", "progress", "4", "load", "201 desk application/json", "loadend"]);
    expect(names(got[0]!.body)).toEqual(["lamp", "chair", "desk"]);
    expect(got[1]!.error).toBe("TypeError");
    expect(got[2]!.error).toBe("AbortError");
    const slow = shop({ latencyFn: () => 9000 });
    const { XMLHttpRequest: Y } = makeXHR(slow.loop, slow.net) as { XMLHttpRequest: new () => XMLHttpRequest };
    const late = await slow.run([{ t: 0, url: "/items", via: (u, i) => viaXHR(Y, u, i, 5000) }]);
    expect(late[0]).toEqual({ error: "TimeoutError", at: 5000 });
    expect(slow.net.log[0]!.abortReason).toBe("TimeoutError");
  });
});

/** The name of the answer to the n-th GET of `path`: what the app did with it. */
function nameOf(r: RunResult, path: RegExp, n = 0): string {
  const op = r.know.ops.filter((o) => o.method === "GET" && path.test(o.url))[n]!;
  return deliveryVerdict(r.know, { op: op.id }, op.tEnd!, r.weights);
}

describe("the name of an answer that came late", () => {
  /** Two rows opened one after the other: the first one's answer comes last. */
  async function rows(guard: "none" | "check") {
    const items = ["lamp", "chair", "desk"].map((title) => ({ title, notes: title }));
    const pick = (t: number, idx: number) => step(t, "select", { kind: "click", target: `row "${idx}"` }, { key: "f0.selected", mode: "replace" }, { idx });
    let n = 0;
    const scn = mini("masterdetail", { guard, items, nameField: "title", notesField: "notes" }, { steps: [pick(1000, 0), pick(1200, 1)], latency: (_m, p) => (/\/[^/]*\d[^/]*$/.test(p) ? (n++ % 2 ? 100 : 900) : 50) });
    return (await runBoth(scn, createFakeRuntime)).base;
  }
  const row = /\/[^/]*\d[^/]*$/;

  it("record pages: stale when the older record was shown, though the first thing it wrote was `loading`", async () => {
    const r = await rows("none");
    const op = r.know.ops.find((o) => o.role === "detail")!;
    const writes = r.know.writes.filter((w) => w.op === op.id);
    expect(writes.map((w) => [w.role, w.diag])).toEqual([["loading", "expected"], ["load", "stale"]]);
    expect(nameOf(r, row)).toBe("stale");
    expect(nameOf(r, row, 1)).toBe("expected");
  });

  it("healthy when the app dropped it", async () => {
    const r = await rows("check");
    expect(nameOf(r, row)).toBe("expected");
  });

  it("views that wait for several answers: each of them has the name of what they became", async () => {
    const view = (route: string, names: string[]) => ({ route, resources: names.map((name) => ({ name, path: `/api${route}/${name}`, items: [{ name }] })) });
    const go = (t: number, to: string) => step(t, "nav", { kind: "nav", target: `link "${to}"`, value: to }, { key: "f0.route", mode: "replace" });
    for (const mode of ["all", "allSettled", "chain"] as const) {
      for (const routeGuard of [false, true]) {
        const scn = mini("nav", { views: [view("/home", ["news"]), view("/team", ["people", "teams"]), view("/files", ["files"])], mode, routeGuard, abortOnNav: false, onError: "banner", swr: false }, {
          steps: [go(1000, "/team"), go(1200, "/files")],
          latency: (_m, p) => (p.includes("/team/") ? 700 : 100),
        });
        const { base } = await runBoth(scn, createFakeRuntime);
        for (const path of [/people/, /teams/]) expect(nameOf(base, path), `${mode} ${path}`).toBe(routeGuard ? "expected" : "stale");
        expect(nameOf(base, /files/)).toBe("expected");
      }
    }
  });

  it("not stale for what the visitor did only later", () => {
    const know = new Knowledge();
    let t = 0;
    know.now = () => t;
    const first = know.intent({ feature: "f0", kind: "open", key: "k", mode: "replace", accidental: false });
    const op = know.beginOp({ feature: "f0", role: "load", method: "GET", url: "/a", idempotent: true, background: false, intent: first.id });
    t = 200;
    know.intent({ feature: "f0", kind: "open", key: "k", mode: "replace", accidental: false });
    t = 300;
    const w = know.write({ store: "s", feature: "f0", role: "view-data", op: op.id, intent: first.id, fields: ["rows", "loading"] });
    w.diag = "stale";
    const weights = new Map([["s", { rows: 1, loading: 0.1 }]]);
    expect(deliveryVerdict(know, { op: op.id }, 100, weights)).toBe("expected");
    expect(deliveryVerdict(know, { op: op.id }, 250, weights)).toBe("stale");
    // the worst of all it did, not the first
    know.write({ store: "s", feature: "f0", role: "view-data", op: op.id, fields: ["rows"] }).diag = "duplicate";
    know.writes.reverse();
    expect(deliveryVerdict(know, { op: op.id }, 250, weights)).toBe("stale");
    know.writes.shift();
    // asked in the background, after the app had written
    op.tEnd = 290;
    expect(deliveryVerdict(know, { op: op.id }, 420, weights)).toBe("stale");
    // what was written before the answer came is not its work
    op.tEnd = 350;
    expect(deliveryVerdict(know, { op: op.id }, 420, weights)).toBe("expected");
    op.tEnd = 290;
    // the same words as before, or only a flag
    w.changed = ["loading"];
    expect(deliveryVerdict(know, { op: op.id }, 250, weights)).toBe("expected");
  });
});

/** The routes of one feature, asked directly. */
function routes(kind: "record" | "booking", spec: object) {
  const db = new Db("num", "t");
  const server = new VirtualServer(db);
  FEATURES[kind]!.server({ id: "f0", api: "bare", path: "/api/x", login: null, ...spec }, server, db);
  const ask = (t: number, method: string, path: string, body?: object, headers: Record<string, string> = {}) =>
    server.handle({ t, method, path, query: new URLSearchParams(), headers: new Map(Object.entries(headers)), body, rawBody: JSON.stringify(body ?? ""), identity: "" }).res;
  return { db, server, ask };
}

describe("apps that write", () => {
  const rec: Partial<RecordSpec> = { items: [{ name: "lamp", qty: 3, status: "new", paid: false }], num: "qty", pick: "status", mark: "paid", method: "PATCH", add: "value", echo: "item", ownWay: false };
  const one = (r: ReturnType<typeof routes>) => r.db.list("f0:records")[0]!;

  it("a PATCH that sets a value can come twice, one that adds cannot", () => {
    for (const [add, body, qty] of [["value", { qty: 4 }, 4], ["delta", { by: 1 }, 5], ["op", { op: "add", field: "qty", value: 1 }, 5]] as const) {
      const r = routes("record", { ...rec, add, addWord: "by" });
      const path = `/api/x/${one(r).id}`;
      r.ask(1, "PATCH", path, body);
      r.ask(2, "PATCH", path, body);
      expect(one(r).qty, add).toBe(qty);
    }
  });

  it("answers: the whole record, what was changed, what was sent, next to nothing, nothing; and values written the server's way", () => {
    const got = (over: Partial<RecordSpec>, body: object) => {
      const r = routes("record", { ...rec, addWord: "by", ...over });
      const id = one(r).id;
      const { status, body: b } = r.ask(1, "PATCH", `/api/x/${id}`, body);
      return [status, b && Object.fromEntries(Object.entries(b).filter(([k]) => k !== "id"))];
    };
    expect(got({ echo: "item" }, { status: "paid" })).toEqual([200, { name: "lamp", qty: 3, status: "paid", paid: false, version: 2 }]);
    expect(got({ echo: "changed", add: "delta" }, { by: 1 })).toEqual([200, { qty: 4 }]);
    // it looks as if it set `by`
    expect(got({ echo: "body", add: "delta" }, { by: 1 })).toEqual([200, { by: 1 }]);
    expect(got({ echo: "meta" }, { status: "paid" })).toEqual([200, { version: 2 }]);
    expect(got({ echo: "none" }, { status: "paid" })).toEqual([204, undefined]);
    expect(got({ echo: "changed", ownWay: true }, { status: "paid" })).toEqual([200, { status: "PAID" }]);
  });

  const book: Partial<BookingSpec> = { seed: [{ room: "a" }, { room: "b" }], fields: [{ name: "room", label: "Room", options: ["a", "b", "C "] }], extra: {}, nested: null, createEcho: "item", page: 0, newest: "last", behind: 0, ownWay: false };
  const rooms = (res: { body?: unknown }) => (res.body as Item[]).map((x) => x.room);

  it("the list shows a new entry at once, later, or never on its first page", () => {
    const now = routes("booking", book);
    expect(now.ask(1000, "POST", "/api/x", { room: "C " }).status).toBe(201);
    expect(rooms(now.ask(1001, "GET", "/api/x"))).toEqual(["a", "b", "C "]);
    const first = routes("booking", { ...book, newest: "first", page: 2, ownWay: true });
    first.ask(1000, "POST", "/api/x", { room: "C " });
    expect(rooms(first.ask(1001, "GET", "/api/x"))).toEqual(["c", "b"]);
    const last = routes("booking", { ...book, page: 2 });
    last.ask(1000, "POST", "/api/x", { room: "C " });
    expect(rooms(last.ask(9000, "GET", "/api/x"))).toEqual(["a", "b"]);
    const behind = routes("booking", { ...book, behind: 2000 });
    behind.ask(1000, "POST", "/api/x", { room: "C " });
    const seen = Array.from({ length: 40 }, (_, i) => rooms(behind.ask(1001 + i * 100, "GET", "/api/x")).length);
    expect(new Set(seen.slice(0, 10))).toEqual(new Set([2, 3]));
    expect(new Set(seen.slice(20))).toEqual(new Set([3]));
    behind.server.exact = true;
    expect(rooms(behind.ask(1001, "GET", "/api/x"))).toHaveLength(3);
  });

  it("a login that changes: 401 after its time, one renewal, the request once more with the new one", async () => {
    const login = { path: "/api/token", ttlMs: 1500, shared: true, ahead: false };
    const set = (t: number, value: string) => step(t, "pick", { kind: "change", target: "status", value }, { key: "f0.0.pick", mode: "replace" }, { rec: 0, what: "pick", value, n: t });
    const scn = mini("record", { ...rec, nameField: "name", labels: ["lamp"], login, optimistic: true, onFail: "rollback", retry: 0, keys: false, reread: false, online: false, path: "/api/x" }, { steps: [set(1000, "sent"), set(4000, "paid")] });
    const { ideal, base } = await runBoth(scn, createFakeRuntime);
    const log = base.netLog.map((e) => `${e.method} ${e.path.replace(/x\/.+/, "x/1")} ${e.status}`);
    expect(log).toEqual(["GET /api/x 200", "PATCH /api/x/1 200", "PATCH /api/x/1 401", "POST /api/token 200", "PATCH /api/x/1 200"]);
    expect(base.server).toEqual(ideal.server);
    expect(base.shownErrors).toBe(0);
    // a key replays what was done, not that somebody was signed out
    const keyed = mini("record", { ...scn.features[0]!.spec as object, keys: true }, { steps: scn.steps });
    expect((await runBoth(keyed, createFakeRuntime)).base.netLog.map((e) => e.status)).toEqual([200, 200, 401, 200, 200]);
  });

  it("a visitor presses again after an error: twice booked when the first one was saved after all", async () => {
    const press = (t: number, when?: string): UserStep => ({ ...step(t, "create", { kind: "submit", target: "Book" }, { key: "f0.create" }, { entry: 1 }), ...(when ? { when } : {}) });
    const run = async (saved: boolean) => {
      const scn = mini("booking", { ...book, path: "/api/x", key: "none", retry: 0, after: "reload", guard: true, login: null }, { steps: [press(1000), press(4000, "failed:1"), press(5000, "failed:1")], outages: [{ start: 900, end: 2000, endpoints: "*", mode: "504" }] });
      if (saved) scn.net.gatewayCommitP = 1;
      const { ideal, base } = await runBoth(scn, createFakeRuntime);
      return [ideal, base].map((r) => Object.keys(r.server.collections["f0:entries"]!).length);
    };
    expect(await run(false)).toEqual([3, 3]);
    expect(await run(true)).toEqual([3, 4]);
  });

  it("no network: nothing arrives, the page hears `offline` and `online`, and reads its list again when it wants to", async () => {
    const press = step(2000, "create", { kind: "submit", target: "Book" }, { key: "f0.create" }, { entry: 1 });
    const scn = mini("booking", { ...book, path: "/api/x", key: "none", retry: 0, after: "reload", guard: true, online: true, login: null }, { steps: [press] });
    scn.net.offline = [{ start: 1500, end: 3000 }];
    const { base } = await runBoth(scn, createFakeRuntime);
    expect(base.netLog.map((e) => [e.method, e.cause, Math.round(e.t0)])).toEqual([["GET", "ok", 0], ["POST", "offline", 2000], ["GET", "ok", 3000]]);
    expect(base.netLog[1]!.ta).toBeUndefined();
  });
});

describe("an app that sends with XMLHttpRequest", () => {
  it("the same visit, and the runtime sees the failures there, of reads and of writes", async () => {
    const { factory, name } = await testFactory();
    if (name !== "real") return;
    const spec: Partial<RecordSpec> = { items: [{ name: "lamp", qty: 3, status: "new", paid: false }], nameField: "name", labels: ["lamp"], num: "qty", pick: "status", mark: "paid", method: "PUT", add: "value", echo: "item", ownWay: false, login: null, optimistic: true, onFail: "rollback", retry: 0, wait: 0, keys: false, reread: true, online: false, guard: true, queue: false, path: "/api/x" };
    const set = (t: number, value: string) => step(t, "pick", { kind: "change", target: "status", value }, { key: "f0.0.pick", mode: "replace" }, { rec: 0, what: "pick", value, n: t });
    const run = async (transport: "fetch" | "xhr", from: number, endpoint: string) => {
      const scn = mini("record", spec, { steps: [set(1000, "sent"), set(3000, "paid")], outages: [{ start: from, end: from + 900, endpoints: [endpoint], mode: "503" }] });
      scn.transport = transport;
      const r = (await runBoth(scn, factory)).base;
      return { r, asked: r.decisions.filter((x) => x.trigger === "failure") };
    };
    for (const [from, endpoint] of [[0, "GET /api/x"], [2900, "PUT /api/x/:id"]] as const) {
      const [a, b] = [await run("fetch", from, endpoint), await run("xhr", from, endpoint)];
      expect(b.r.netLog.map((e) => [e.identity, e.status])).toEqual(a.r.netLog.map((e) => [e.identity, e.status]));
      expect([b.r.final, b.r.server]).toEqual([a.r.final, a.r.server]);
      expect([a.asked.length, b.asked.length]).toEqual([1, 1]);
      expect(a.asked[0]!.notOffered?.serve_cached).not.toMatch(/XMLHttpRequest/);
      expect(b.asked[0]!.notOffered?.serve_cached).toMatch(/XMLHttpRequest/);
      // (a write that an XMLHttpRequest sent: src/reflex/writes.ts of the runtime)
      if (from === 0) for (const x of [a, b]) expect(x.asked[0]!.actions).toContain("retry");
    }
  });
});

describe("the network goes away", () => {
  it("while a write is on its way: a network error at once, and what had arrived is saved", async () => {
    const book: Partial<BookingSpec> = { seed: [], fields: [{ name: "room", label: "Room", options: ["a", "b"] }], extra: {}, nested: null, createEcho: "item", page: 0, newest: "last", behind: 0, ownWay: false, path: "/api/x", key: "none", retry: 0, wait: 0, after: "reload", guard: true, inOrder: true, online: false, login: null };
    // half of the way there takes 350 ms
    for (const [away, saved] of [[1200, 0], [1600, 1]] as const) {
      const scn = mini("booking", book, { steps: [step(1000, "create", { kind: "submit", target: "Book" }, { key: "f0.create" }, { entry: 1 })], latency: () => 1000 });
      scn.net.offline = [{ start: away, end: away + 3000 }];
      const { base } = await runBoth(scn, createFakeRuntime);
      const e = base.netLog.find((x) => x.method === "POST")!;
      expect([e.cause, e.outcome, Math.round(e.td!), e.committed]).toEqual(["offline", "neterr", away + 3, saved === 1]);
      expect(Object.keys(base.server.collections["f0:entries"] ?? {})).toHaveLength(saved);
    }
  });

  it("`online` comes when the last of several windows is over", async () => {
    const scn = mini("booking", { path: "/api/x", seed: [], fields: [{ name: "room", label: "Room", options: ["a"] }], extra: {}, page: 0, behind: 0, wait: 0, inOrder: true, online: true, login: null }, { steps: [] });
    scn.net.offline = [{ start: 1000, end: 5000 }, { start: 2000, end: 3000 }];
    const { base } = await runBoth(scn, createFakeRuntime);
    expect(base.netLog.map((e) => [e.cause, Math.round(e.t0)])).toEqual([["ok", 0], ["ok", 5000]]);
  });
});

describe("what an action after a failure is judged by", () => {
  it("the end 15 s later, or 5 s after a longer time without a network is over", async () => {
    const { factory, name } = await testFactory();
    if (name !== "real") return;
    const spec: Partial<RecordSpec> = { items: [{ name: "lamp", qty: 3, status: "new", paid: false }], nameField: "name", labels: ["lamp"], num: "qty", pick: "status", mark: "paid", method: "PUT", add: "value", echo: "item", ownWay: false, login: null, optimistic: true, onFail: "rollback", retry: 0, wait: 0, keys: false, reread: false, online: false, guard: true, queue: false, path: "/api/x" };
    const pay = step(3000, "pick", { kind: "change", target: "status", value: "paid" }, { key: "f0.0.pick", mode: "replace" }, { rec: 0, what: "pick", value: "paid", n: 1 });
    for (const [end, stop] of [[5000, 18000], [27000, 32000], [59000, 38000]] as const) {
      const scn = mini("record", spec, { steps: [pay], duration: 90000 });
      scn.net.offline = [{ start: 2000, end }];
      const { ideal, base } = await runBoth(scn, factory);
      const p = base.decisions.find((d) => d.trigger === "failure")!;
      const { results } = await pointCosts(scn, ideal, base, p, factory, 1);
      for (const r of Object.values(results)) expect(Math.abs(r.tStop - stop)).toBeLessThan(200);
    }
  });
});

describe("the draw", () => {
  it("the later kinds have a draw of their own: every other seed keeps its visit", () => {
    let extra = 0;
    let xhr = 0;
    let one = 0;
    const plain = (s: ReturnType<typeof buildScenario>) => JSON.stringify([s.features, s.steps, s.net, s.chaos, s.tEnd]);
    for (let seed = 1; seed <= 300; seed++) {
      const was = buildScenario(seed);
      const s = buildScenario(seed, { extra: 0.25 });
      expect(was.features.some((f) => f.kind === "record" || f.kind === "booking")).toBe(false);
      if (/record|booking/.test(s.family)) extra++;
      else expect(plain(s)).toBe(plain(was));
      if (was.transport === "xhr") xhr++;
      if (was.net.oneGetPerUrl) one++;
      expect(["train", "dev", "test"]).toContain(splitOf(s));
    }
    for (const [n, p] of [[extra, 0.25], [xhr, 0.25], [one, 0.7]] as const) expect(Math.abs(n / 300 - p)).toBeLessThan(0.1);
  });
});
