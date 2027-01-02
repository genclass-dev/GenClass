// Failed writes sent again (src/reflex/writes.ts). The model says yes to everything here: what these tests check is that a
// write that could hurt a correct app is never offered, or not sent when its turn comes.
import { describe, expect, it, vi } from "vitest";
import { SENSES } from "../src/reflex/senses.js";
import { reflexFeatures } from "../src/reflex/features.js";
import type { SitEnv, SubjectSpec } from "../src/situation/env.js";
import type { EvaluateRequest } from "../src/types.js";
import { makeXHR, Progress, type Net } from "./fake-xhr.js";
import { defaultScript, setup, type FakeServer, type Setup } from "./helpers.js";

type Handler = Extract<Parameters<FakeServer["on"]>[2], (...a: never[]) => unknown>;
type Reply = ReturnType<Handler>;

interface Hit {
  t: number;
  method: string;
  path: string;
  body: string;
}

function app(action: "retry" | "deliver" = "retry", extra: Record<string, unknown> = {}, more: Parameters<typeof setup>[0] = {}) {
  const win = new EventTarget();
  const nav = { onLine: true };
  /** What was asked of the browser's fetch. */
  const raw: { url: string; init: RequestInit }[] = [];
  const fetch = (u: string, init: RequestInit = {}) => (raw.push({ url: u, init }), s.server.fetch(u, init as Record<string, unknown>));
  const on = { fetch, addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win) };
  const s: Setup = setup({ mode: "heal", triage: "always", policy: { actionLimits: { perMinute: 1e6, perSubject: 1e6, perSession: 1e6 } }, script: defaultScript({ failure: { diagnosis: "transient", action } }), extraGlobal: { navigator: nav, ...on, ...extra }, ...more });
  /** The numbers the model got about the last failure. */
  let numbers: Record<string, unknown> = {};
  Object.assign(s.decider, {
    senses: true,
    now: (_r: EvaluateRequest, raw: { env: SitEnv; spec: SubjectSpec }) => {
      if (raw.spec.trigger === "failure") numbers = Object.fromEntries(Object.entries(reflexFeatures(raw.env, raw.spec)).filter(([k]) => k.startsWith("w.")));
      return null;
    },
  });
  s.rt.useSenses(SENSES);
  /** What reached the server, in order. */
  const hits: Hit[] = [];
  const failures = () => s.decider.calls.filter((c) => c.trigger === "failure");
  const why = (name = "retry", c: EvaluateRequest | undefined = failures().at(-1)) => {
    const offered = Object.keys((c?.questions.action as { criteria: object } | undefined)?.criteria ?? {});
    return offered.includes(name) ? "offered" : (c?.notOffered?.[name] ?? "nobody asked");
  };
  return {
    ...s,
    hits,
    raw,
    failures,
    why,
    numbers: () => numbers,
    /** Requests that arrive answer with `h`; while the browser is offline none does. */
    on(method: string, path: string, h: (hit: Hit, n: number) => Reply) {
      s.server.on(method, path, ({ body, url, n }) => {
        if (!nav.onLine) return { error: "network", latency: 2 };
        const hit = { t: s.clock.now(), method, path: url.pathname + url.search, body: body ?? "" };
        hits.push(hit);
        return { latency: 20, ...h(hit, n) };
      });
    },
    online(yes: boolean) {
      nav.onLine = yes;
      win.dispatchEvent(new Event(yes ? "online" : "offline"));
    },
    say: (type: string) => win.dispatchEvent(new Event(type)),
    /** The app reads this, at no time. */
    async reads(path: string, body: unknown) {
      const got = { body };
      s.server.on("GET", path, () => ({ status: 200, body: got.body, latency: 0 }));
      void s.fetch(path);
      await s.clock.advance(0);
      return (next: unknown) => ((got.body = next), void s.fetch(path), s.clock.advance(0));
    },
    /** Send it; what the app hears is written down. */
    go(method: string, path: string, body?: unknown, init: RequestInit = {}) {
      const out: { status?: number; body?: unknown; at?: number; error?: string; mark?: string | null } = {};
      const text = typeof body === "string" || body === undefined || (typeof body === "object" && body !== null && Object.getPrototypeOf(body) !== Object.prototype) ? body : JSON.stringify(body);
      s.fetch(path, { method, ...(text === undefined ? {} : { body: text as BodyInit }), ...init }).then(
        async (r) => {
          out.at = s.clock.now();
          out.status = r.status;
          out.mark = r.headers.get("x-genclass");
          out.body = await r.json().catch(() => undefined);
        },
        (e: Error) => {
          out.at = s.clock.now();
          out.error = e.name;
        },
      );
      return out;
    },
  };
}

const sent = (a: { hits: Hit[] }, method: string) => a.hits.filter((h) => h.method === method);
/** (Retry-After is shorter than the pause, so that it changes no time here.) */
const BAD = { status: 503, body: { error: "busy" }, headers: { "retry-after": "0.1" } };
const key = (k: string) => ({ headers: { "idempotency-key": k } });
const ITEM = { id: 1, name: "a", done: false, qty: 3 };

describe("a failed write is sent again where that cannot hurt", () => {
  it("a PUT after a 503: the app gets the good answer, 400 ms after the failure", async () => {
    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PUT", "/api/items/1", (h, n) => (n === 1 ? BAD : { status: 200, body: JSON.parse(h.body) }));
    const r = a.go("PUT", "/api/items/1", { name: "b" });
    await a.clock.advance(3000);
    expect(r).toMatchObject({ status: 200, body: { name: "b" } });
    expect(a.hits.map((h) => h.t)).toEqual([1000, 1420]);
  });

  it("at most two more, 400 and 800 ms after a failure; then the app gets the first failure", async () => {
    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PUT", "/api/items/1", (_h, n) => ({ ...BAD, body: { n } }));
    const r = a.go("PUT", "/api/items/1", { name: "b" });
    await a.clock.advance(30_000);
    expect(r).toMatchObject({ status: 503, body: { n: 1 } });
    const gaps = a.hits.slice(1).map((h, i) => h.t - a.hits[i].t - 20);
    expect(gaps).toEqual([400, 800]);
  });

  it("the app has its answer 8 s after the failure at the latest, also when a repeat gets none", async () => {
    const slow = app();
    await slow.reads("/api/items/1", ITEM);
    slow.on("PUT", "/api/items/1", () => ({ ...BAD, latency: 5000 }));
    const late = slow.go("PUT", "/api/items/1", { name: "b" });
    await slow.clock.advance(60_000);
    expect(slow.hits.map((h) => h.t - 6000)).toEqual([-5000, 400, 6200]);
    expect([late.status, late.at! - 6000]).toEqual([503, 8000]);

    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PUT", "/api/items/1", (_h, n) => (n === 1 ? BAD : { status: 200, body: {}, latency: 1e9 }));
    const r = a.go("PUT", "/api/items/1", { name: "b" });
    await a.clock.advance(20_000);
    expect([r.status, r.at! - 1020, a.hits.length]).toEqual([503, 8000, 2]);
    // the repeat is broken off then
    expect((a.raw.at(-1)!.init.signal as AbortSignal).aborted).toBe(true);
  });

  it("only what may pass, and without a key only what the server did not take on, or did not do as a look shows: anything else may have been done, with a mail to the customer", async () => {
    // 2: also without a key; 1: only with one. (Whoever looks finds the thing as it was here.)
    for (const [status, ok, after] of [[503, 2, "1"], [429, 2, "1"], [503, 2], [503, 0, "Wed, 21 Oct 2026 07:28:00 GMT"], [502, 2, "1"], [429, 0], [500, 1], [502, 2], [504, 1], [408, 1], [522, 2], [524, 1], [0, 2], [501, 0], [505, 0], [507, 0], [508, 0], [400, 0], [409, 0]] as const) {
      for (const [method, k] of [["PATCH", false], ["PUT", false], ["DELETE", false], ["POST", true]] as const) {
        const a = app();
        await a.reads("/api/items", [ITEM, { id: 2 }]);
        a.on(method, "/api/items/1", (_h, n) => (n > 1 ? { status: 200, body: {} } : status ? { status, body: {}, headers: after ? { "retry-after": after } : {} } : { error: "network" as const }));
        a.go(method, "/api/items/1", method === "DELETE" ? undefined : { name: "b" }, k ? key("k") : {});
        await a.clock.advance(10_000);
        expect([status, after, method, a.hits.length]).toEqual([status, after, method, (k ? ok > 0 : ok > 1) ? 2 : 1]);
        if (!k && ok === 1) expect(a.why()).toBe(`a ${method} may have been done already`);
      }
    }
  });

  it("nor again once a repeat itself may have been done", async () => {
    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PUT", "/api/items/1", (_h, n) => ({ ...(n === 1 ? BAD : { status: 503 }), body: { n } }));
    const x = a.go("PUT", "/api/items/1", { name: "b" });
    await a.clock.advance(10_000);
    expect([a.hits.length, x.status, x.body]).toEqual([2, 503, { n: 1 }]);
  });

  it("a 429 with Retry-After: then, and not at all where it asks for more than 8 s or says nothing", async () => {
    for (const [after, hits] of [["3", 2], ["9", 1], [undefined, 1], ["Wed, 21 Oct 2026 07:28:00 GMT", 1]] as const) {
      const a = app();
      await a.reads("/api/items/1", ITEM);
      a.on("PUT", "/api/items/1", (_h, n) => (n === 1 ? { status: 429, body: {}, headers: after ? { "retry-after": after } : {} } : { status: 200, body: {} }));
      const r = a.go("PUT", "/api/items/1", { name: "b" });
      await a.clock.advance(20_000);
      expect([after, a.hits.length, r.status]).toEqual([after, hits, hits > 1 ? 200 : 429]);
      if (hits > 1) expect(a.hits[1].t - a.hits[0].t).toBe(3020);
      // (and not offered where nothing would come of it)
      else expect([after, a.why()]).toEqual([after, "not after such an answer"]);
    }
  });

  it("a read that failed waits as long as Retry-After says, 8 s at most", async () => {
    for (const [after, ms] of [["3", 3000], ["60", 8000], [undefined, 200], ["Wed, 21 Oct 2026 07:28:00 GMT", 200]] as const) {
      const a = app();
      a.on("GET", "/api/list", (_h, n) => (n === 1 ? { status: 429, body: {}, headers: after ? { "retry-after": after } : {} } : { status: 200, body: {} }));
      a.go("GET", "/api/list");
      await a.clock.advance(20_000);
      expect([after, a.hits.length, a.hits[1]!.t - a.hits[0]!.t]).toEqual([after, 2, ms + 20]);
    }
  });

  it("a POST with its own key, a DELETE", async () => {
    const a = app();
    await a.reads("/api/items", [ITEM, { id: 2 }]);
    a.on("POST", "/api/orders", (_h, n) => (n === 1 ? BAD : { status: 201, body: { id: 7 } }));
    a.on("DELETE", "/api/items/1", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
    const p = a.go("POST", "/api/orders", { sku: "a" }, key("k1"));
    const d = a.go("DELETE", "/api/items/1");
    await a.clock.advance(3000);
    expect([p.status, d.status, a.hits.length]).toEqual([201, 200, 4]);
  });
});

describe("whether the server did it is not known: GenClass looks before it sends it again", () => {
  /** A server that keeps one thing, and answers `fail` to the first `bad` writes; `does`: it does them all the same. */
  async function shop({ fail = { error: "network" }, does = false, bad = 1, path = "/api/items/1", list = false, method = "PATCH", look = undefined as ((state: unknown) => Reply) | undefined, headers = {} as Record<string, string>, body = { name: "b" } as unknown, ms = 3000 }: Partial<{ fail: Reply; does: boolean; bad: number; path: string; list: boolean; method: string; look: (state: unknown) => Reply; headers: Record<string, string>; body: unknown; ms: number }> = {}, during?: (a: ReturnType<typeof app>) => void) {
    const a = app();
    let state: unknown = list ? [ITEM, { id: 2, name: "z" }] : { ...ITEM };
    const mails: string[] = [];
    let reads = 0;
    a.on("GET", list ? "/api/items" : path, () => (reads++ && look ? look(state) : { status: 200, body: state, latency: 5 }));
    a.on(method, path, (h, n) => {
      if (n > bad || does) {
        mails.push(h.body);
        const set = h.body ? JSON.parse(h.body) : {};
        if (method === "DELETE") state = list ? (state as { id: number }[]).filter((x) => x.id !== 1) : null;
        else state = list ? (state as { id: number }[]).map((x) => (x.id === 1 ? { ...x, ...set } : x)) : { ...(state as object), ...set };
      }
      return n > bad ? { status: 200, body: state } : fail;
    });
    void a.fetch(list ? "/api/items" : path);
    await a.clock.advance(50);
    const r = a.go(method, path, method === "DELETE" ? undefined : body, { headers });
    if (during) {
      await a.clock.advance(1100);
      during(a);
    }
    await a.clock.advance(ms);
    return { a, r, mails, looks: reads - 1, writes: sent(a, method).length, why: a.why() };
  }

  it("nothing of it was done: it is sent again, once", async () => {
    for (const fail of [{ error: "network" as const }, { status: 503, body: {} }, { status: 502, body: {} }, { status: 521, body: {} }]) {
      for (const [method, list] of [["PATCH", false], ["PUT", false], ["PATCH", true], ["PUT", true], ["DELETE", true]] as const) {
        const x = await shop({ fail, method, list });
        expect([method, list, x.looks, x.writes, x.mails.length, x.r.status]).toEqual([method, list, 1, 2, 1, 200]);
        expect(x.a.numbers()["w.look"]).toBe(1);
      }
    }
  });

  it("it was done, and only its answer was lost: no second mail to the customer, and the app gets its failure", async () => {
    for (const [method, list] of [["PATCH", false], ["PUT", false], ["PATCH", true], ["DELETE", true]] as const) {
      const x = await shop({ does: true, method, list });
      expect([method, list, x.looks, x.writes, x.mails.length, x.r.error]).toEqual([method, list, 1, 1, 1, "TypeError"]);
      expect(x.r.at! - 1050).toBeLessThan(1100);
    }
  });

  it("some of it was done, or somebody else changed it", async () => {
    const x = await shop({ body: { name: "b", qty: 4 }, look: (s) => ({ status: 200, body: { ...(s as object), qty: 4 } }) });
    expect([x.looks, x.writes, x.r.error]).toEqual([1, 1, "TypeError"]);
    const y = await shop({ look: (s) => ({ status: 200, body: { ...(s as object), name: "somebody else's" } }) });
    expect([y.looks, y.writes, y.r.error]).toEqual([1, 1, "TypeError"]);
  });

  it("a server that keeps the entry and marks it, or notes that it was asked: it was done", async () => {
    for (const [method, list, mark] of [["DELETE", true, { status: "cancelled" }], ["PATCH", false, { askedAt: 1 }], ["PUT", true, { version: 2 }]] as const) {
      const x = await shop({ method, list, look: (s) => ({ status: 200, body: list ? (s as { id: number }[]).map((i) => (i.id === 1 ? { ...i, ...mark } : i)) : { ...(s as object), ...mark } }) });
      expect([method, x.looks, x.writes, x.r.error]).toEqual([method, 1, 1, "TypeError"]);
    }
  });

  it("the look says nothing: it is not sent", async () => {
    for (const look of [{ status: 500, body: {} }, { status: 401, body: {} }, { error: "network" as const }, { status: 200, body: [] }, { status: 200, body: "<p>Please sign in</p>" }, { status: 200, body: { data: null } }]) {
      const x = await shop({ look: () => look });
      expect([look, x.looks, x.writes, x.r.error]).toEqual([look, 1, 1, "TypeError"]);
    }
  });

  it("a look that takes too long: the app has its failure 8 s after it at the latest", async () => {
    const x = await shop({ look: (s) => ({ status: 200, body: s, latency: 60_000 }), ms: 20_000 });
    expect([x.writes, x.r.error, x.r.at! <= 1050 + 20 + 8000]).toEqual([1, "TypeError", true]);
  });

  it("before each send, not only the first", async () => {
    const x = await shop({ bad: 2, ms: 6000 });
    expect([x.looks, x.writes, x.mails.length, x.r.status]).toEqual([2, 3, 1, 200]);
  });

  it("not after a 500 (its code ran, and may have sent the mail), nor after a time limit: the server may still be at it", async () => {
    for (const status of [500, 504, 408, 524]) {
      const x = await shop({ fail: { status, body: {} } });
      expect([status, x.looks, x.writes, x.r.status, x.why]).toEqual([status, 0, 1, status, "a PATCH may have been done already"]);
    }
  });

  it("never a POST, whose twin is a second order", async () => {
    const x = await shop({ method: "POST" });
    expect([x.looks, x.writes, x.why]).toEqual([0, 1, "a POST may have been done already"]);
  });

  it("not where it says by how much, or nothing new, or holds for one version", async () => {
    for (const [body, headers] of [[{ delta: 1 }, {}], [{ name: "a" }, {}], [{ other: 1 }, {}], [{ name: "b" }, { "if-match": "x" }]] as const) {
      const x = await shop({ body, headers });
      expect([body, x.looks, x.writes]).toEqual([body, 0, 1]);
    }
  });

  it("with a key of its own it needs no look", async () => {
    const x = await shop({ headers: { "idempotency-key": "k" } });
    expect([x.looks, x.writes, x.a.numbers()["w.look"]]).toEqual([0, 2, undefined]);
  });

  it("it asks with the login of the write, past every cache, and not with what belongs to its body", async () => {
    const x = await shop({ headers: { authorization: "Bearer t", "content-type": "application/json", "x-tenant": "7" } });
    const { init } = x.a.raw.filter((q) => (q.init.method ?? "GET") === "GET").at(-1)!;
    const h = new Headers(init.headers);
    expect([h.get("authorization"), h.get("x-tenant"), h.get("content-type"), init.cache]).toEqual(["Bearer t", "7", null, "reload"]);
  });

  it("the visitor goes on, the app writes there, or GenClass is turned off while it looks: nothing is sent, and the app has its failure at once", async () => {
    const slow = (s: unknown) => ({ status: 200, body: s, latency: 500 });
    for (const act of [(a: ReturnType<typeof app>) => a.say("pointerdown"), (a: ReturnType<typeof app>) => a.rt.disable(), (a: ReturnType<typeof app>) => a.rt.destroy()]) {
      const x = await shop({ look: slow }, act);
      expect([x.looks, x.mails.length, x.writes, x.r.error, x.r.at! - 1050 < 1200]).toEqual([1, 0, 1, "TypeError", true]);
    }
    const x = await shop({ look: slow }, (a) => void a.go("PATCH", "/api/items/1", { name: "c" }));
    expect([x.mails, x.r.error, x.r.at! - 1050 < 1200]).toEqual([['{"name":"c"}'], "TypeError", true]);
  });

  it("a line that broke while the server was still at work on it: no second mail", async () => {
    const a = app();
    const state = { ...ITEM };
    a.on("GET", "/api/items/1", () => ({ status: 200, body: { ...state }, latency: 5 }));
    a.on("PATCH", "/api/items/1", (h) => (a.clock.setTimeout(() => void Object.assign(state, JSON.parse(h.body)), 900), { error: "network", latency: 200 }));
    void a.fetch("/api/items/1");
    await a.clock.advance(50);
    const r = a.go("PATCH", "/api/items/1", { name: "b" });
    await a.clock.advance(5000);
    expect([sent(a, "PATCH").length, sent(a, "GET").length, r.error]).toEqual([1, 2, "TypeError"]);
  });

  it("not before such a write is usually over: the server may still be at work on it", async () => {
    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PATCH", "/api/items/1", (h, n) => (n > 5 && n < 7 ? { error: "network", latency: 100 } : { status: 200, body: JSON.parse(h.body), latency: 1500 }));
    for (let i = 0; i < 5; i++) {
      a.go("PATCH", "/api/items/1", { name: `n${i}` });
      await a.clock.advance(4000);
    }
    const r = a.go("PATCH", "/api/items/1", { name: "last" });
    await a.clock.advance(12_000);
    expect([r.status, a.hits.length, a.hits[6].t - a.hits[5].t]).toEqual([200, 7, 3000]);
  });

  it("the look is GenClass's own: nobody is told that the app read something, and nothing is decided about it", async () => {
    const x = await shop();
    expect(x.looks).toBe(1);
    // (two reads and two writes, and nothing is asked about the second read)
    expect(x.a.decider.calls.map((c) => c.trigger)).toEqual((await shop({ headers: { "idempotency-key": "k" } })).a.decider.calls.map((c) => c.trigger));
    const own = [...(x.a.rt as unknown as { ops: { byId: Map<number, { method?: string; genclass?: boolean }> } }).ops.byId.values()].filter((o) => o.method === "GET");
    expect(own.map((o) => !!o.genclass)).toEqual([false, true]);
  });

  it("a second gateway's error: the write itself may be what breaks the server, each time after its mail", async () => {
    for (const status of [502, 503, 520]) {
      const x = await shop({ fail: { status, body: {} }, bad: 9, ms: 12_000 });
      expect([status, x.looks, x.writes, x.r.status]).toEqual([status, 1, 2, status]);
    }
  });

  it("the server took nothing on, and then its gateway broke: nobody asked about a look, so it ends there", async () => {
    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PUT", "/api/items/1", (_h, n) => (n === 1 ? BAD : { status: 502, body: {} }));
    const x = a.go("PUT", "/api/items/1", { name: "b" });
    await a.clock.advance(10_000);
    expect([a.hits.length, x.status, a.numbers()["w.look"]]).toEqual([2, 503, undefined]);
  });

  it("a line that breaks after a long time was cut by a time limit: the server may still be at it", async () => {
    const x = await shop({ fail: { error: "network", latency: 11_000 }, ms: 40_000 });
    expect([x.looks, x.writes, x.why]).toEqual([0, 1, "a PATCH may have been done already"]);
  });

  /** An app that read `seen` in this order, and whose server does what it is told and then breaks the line. */
  async function twice(seen: [string, unknown][], write: [string, string, unknown?], then: (path: string, n: number) => Reply = () => ({ status: 200, body: {} }), more: Record<string, unknown> = {}, init: RequestInit = {}) {
    const a = app("retry", {}, more);
    const gets: string[] = [];
    const at = (url: string) => new URL(url, "http://app.test").pathname;
    for (const [path, body] of seen) {
      a.on("GET", at(path), () => (gets.push(path), { status: 200, body, latency: 5 }));
      void a.fetch(path);
      await a.clock.advance(50);
    }
    gets.length = 0;
    a.on(write[0], at(write[1]), (_h, n) => (n === 1 ? { error: "network" } : then(write[1], n)));
    a.go(write[0], write[1], write[2], init);
    await a.clock.advance(6000);
    return { a, gets, writes: sent(a, write[0]).length, why: a.why() };
  }

  it("a list of the same name that belongs to something else says nothing: another team's members", async () => {
    const TEAM = [{ id: "u7", role: "viewer" }, { id: "u8", role: "viewer" }];
    for (const w of [["PATCH", "/teams/b/members/u7", { role: "admin" }], ["DELETE", "/teams/b/members/u7"]] as [string, string, unknown?][]) {
      const other = await twice([["/teams/a/members", TEAM]], w);
      expect([other.gets, other.writes]).toEqual([[], 1]);
      const both = await twice([["/teams/b/members", TEAM], ["/teams/a/members", TEAM]], w);
      expect([both.gets, both.writes]).toEqual([["/teams/b/members"], 2]);
    }
  });

  it("the write's login goes nowhere but where the write went, and no look goes to another origin", async () => {
    const auth = { headers: { authorization: "Bearer t" } };
    const cdn = await twice([["https://cdn.partner.example/products", [ITEM, { id: 2, name: "z" }]]], ["PATCH", "/api/products/1", { name: "b" }], undefined, {}, auth);
    expect([cdn.a.raw.length, cdn.writes]).toEqual([2, 1]);
    const own = await twice([["http://api.app.test/items/1", ITEM]], ["PATCH", "http://api.app.test/items/1", { name: "b" }], undefined, { requests: { crossOrigin: { own: ["api.app.test"] } } }, auth);
    expect([own.a.raw.length, own.why]).toEqual([2, "a PATCH may have been done already"]);
  });

  it("a protected address is not read again", async () => {
    const x = await twice([["/api/queue", [ITEM, { id: 2, name: "z" }]]], ["PATCH", "/api/queue/1", { name: "b" }], undefined, { requests: { protect: [/\/api\/queue$/] } });
    expect([x.gets, x.writes]).toEqual([[], 1]);
  });

  it("at its own address all of the answer counts, also around an object with an id in it", async () => {
    let me: Record<string, unknown> = { name: "Ann", company: { id: 3, name: "Acme" } };
    const a = app();
    a.on("GET", "/api/me", () => ({ status: 200, body: me, latency: 5 }));
    a.on("PATCH", "/api/me", (h) => ((me = { ...me, ...JSON.parse(h.body) }), { error: "network" }));
    void a.fetch("/api/me");
    await a.clock.advance(50);
    a.go("PATCH", "/api/me", { name: "Anna" });
    await a.clock.advance(6000);
    expect(sent(a, "PATCH").length).toBe(1);
  });

  it("an answer with two lists, or a list that shows only the beginning of the text that is changed, says nothing; the thing's own address does", async () => {
    const LONG = "The order of the second customer was late again";
    const board = await twice([["/api/cards", { columns: [{ id: 1, name: "To do" }], cards: [{ id: 1, name: "a" }] }]], ["PATCH", "/api/cards/1", { name: "b" }]);
    expect([board.gets, board.writes]).toEqual([[], 1]);
    for (const [shown, now] of [["The order of…", LONG], ["The order of the second customer", LONG]]) {
      const list: [string, unknown] = ["/api/notes", [{ id: 1, text: shown }, { id: 2, text: "z" }]];
      const only = await twice([list], ["PATCH", "/api/notes/1", { text: now }]);
      expect([shown, only.gets, only.writes]).toEqual([shown, [], 1]);
      const own = await twice([["/api/notes/1", { id: 1, text: "The order of the first customer" }], list], ["PATCH", "/api/notes/1", { text: now }]);
      expect([shown, own.gets, own.writes]).toEqual([shown, ["/api/notes/1"], 2]);
    }
  });

  it("what a store on the way kept says nothing, and with a service worker nothing can be trusted", async () => {
    const x = await shop({ look: (s) => ({ status: 200, body: s, headers: { age: "12" } }) });
    expect([x.looks, x.writes, x.r.error]).toEqual([1, 1, "TypeError"]);
    const fresh = await shop({ look: (s) => ({ status: 200, body: s, headers: { age: "0" } }) });
    expect([fresh.looks, fresh.writes]).toEqual([1, 2]);
    const a = app("retry", { navigator: { onLine: true, serviceWorker: { controller: {} } } });
    await a.reads("/api/items/1", ITEM);
    a.on("PATCH", "/api/items/1", () => ({ error: "network" }));
    a.go("PATCH", "/api/items/1", { name: "b" });
    await a.clock.advance(6000);
    expect([a.hits.length, a.why()]).toEqual([1, "a PATCH may have been done already"]);
  });

  it("what the app put around its fetch does not hear of the look", async () => {
    const a = app();
    const g = a.rt as unknown as { global: { fetch: typeof fetch } };
    const inner = g.global.fetch;
    const heard: string[] = [];
    g.global.fetch = async (u: RequestInfo | URL, i?: RequestInit) => {
      const r = await inner(u, i);
      heard.push(`${i?.method ?? "GET"} ${r.status}`);
      return r;
    };
    let reads = 0;
    a.on("GET", "/api/items/1", () => (reads++ ? { status: 401, body: {} } : { status: 200, body: ITEM }));
    a.on("PATCH", "/api/items/1", () => ({ status: 502, body: {} }));
    void g.global.fetch("/api/items/1");
    await a.clock.advance(50);
    void g.global.fetch("/api/items/1", { method: "PATCH", body: '{"name":"b"}' });
    await a.clock.advance(6000);
    expect([reads, heard]).toEqual([2, ["GET 200", "PATCH 502"]]);
  });

  it("a look that nobody waits for any more is broken off", async () => {
    const x = await shop({ look: (s) => ({ status: 200, body: s, latency: 60_000 }), ms: 20_000 });
    expect((x.a.raw.at(-1)!.init.signal as AbortSignal).aborted).toBe(true);
  });
});

describe("a write that could hurt when it is done twice", () => {
  it("saved, and the answer lost: a write of a thing the app never read is not sent again, whatever its method", async () => {
    for (const fail of [{ error: "network" as const }, BAD, { status: 503, body: {} }, { status: 504, body: {} }]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const a = app();
        a.on(method, "/api/items/1", () => fail);
        const r = a.go(method, "/api/items/1", method === "DELETE" ? undefined : { name: "b" });
        await a.clock.advance(20_000);
        expect([method, a.why(), a.hits.length, r.at! < 1100]).toEqual([method, `a ${method} may have been done already`, 1, true]);
      }
    }
  });

  it("nor by what the endpoint answered to earlier ones: it may answer what it was sent", async () => {
    for (const method of ["PATCH", "PUT"]) {
      const a = app();
      a.on(method, "/api/items/1", (h, n) => (n > 3 ? BAD : { status: 200, body: { id: 1, ...JSON.parse(h.body) } }));
      for (let i = 0; i < 4; i++) {
        a.go(method, "/api/items/1", { comment: `n${i}` });
        await a.clock.advance(9000);
      }
      expect([a.why(), a.hits.length]).toEqual([`a ${method} may have been done already`, 4]);
    }
  });

  it("by how much, not to what: never", async () => {
    for (const body of [{ delta: 1 }, { increment: 1 }, { qty: 4, by: 2 }]) {
      for (const method of ["PATCH", "PUT"]) {
        const a = app();
        await a.reads("/api/cart", { id: 1, qty: 3, delta: 2, increment: 2, by: 1 });
        a.on(method, "/api/cart", () => BAD);
        a.go(method, "/api/cart", body);
        await a.clock.advance(5000);
        expect([a.why(), a.hits.length]).toEqual(["it says by how much, not to what", 1]);
      }
    }
  });

  it("in a form or in the address too", async () => {
    const a = app();
    a.on("PUT", "/api/cart", () => BAD);
    a.go("PUT", "/api/cart", new URLSearchParams("delta=1"));
    await a.clock.advance(5000);
    expect(a.why()).toBe("it says by how much, not to what");
    a.go("PUT", "/api/cart?inc=1");
    await a.clock.advance(5000);
    expect(a.why()).toBe("it says by how much, not to what");
    expect(a.hits).toHaveLength(2);
  });

  it("nothing in it, or nothing new: a toggle, or the same once more", async () => {
    for (const method of ["PATCH", "PUT"]) {
      for (const body of [undefined, {}, { done: false }, { qty: 3 }, "[1]"]) {
        const a = app();
        await a.reads("/api/items/1", ITEM);
        a.on(method, "/api/items/1", () => BAD);
        a.go(method, "/api/items/1", body);
        await a.clock.advance(5000);
        expect([body, a.why(), a.hits.length]).toEqual([body, `a ${method} may have been done already`, 1]);
      }
    }
  });

  it("a PATCH or a PUT that sets fields the thing itself was read with", async () => {
    const row = { id: 7, status: "open", holder: null, qty: 3, version: 4, tags: ["a", "b"], none: [], size: { w: 2, unit: "cm" }, code: "17" };
    const method = "PATCH";
    for (const [get, answer] of [["/api/bikes?page=1", [{ id: 6 }, row]], ["/api/bikes/7", row], ["/api/shops/2/bikes", { data: [row], total: 1 }], ["/api/bikes/7", { bike: row }]] as const) {
      for (const [body, ok] of [
        [{ status: "taken" }, true],
        [{ status: "taken", holder: "me", version: 4 }, true],
        [{ qty: 4 }, true],
        [{ qty: 2, version: 5 }, true],
        [{ qty: "4" }, true],
        // how many more, or a new number?
        [{ qty: 1 }, false],
        [{ qty: 3 }, false],
        [{ qty: 40 }, false],
        [{ status: 1 }, false],
        [{ status: true }, false],
        [{ change: "up" }, false],
        [{ until: null }, false],
        [{ status: "taken", change: 1 }, false],
        [{ code: "9" }, true],
        [{ size: { w: 3 } }, true],
        [{ size: { w: 30 } }, false],
        [{ size: { h: 3 } }, false],
        [{ size: 3 }, false],
        [{ tags: ["b", "a", "c"] }, true],
        [{ tags: ["b"] }, true],
        // one more tag, or this one instead of those?
        [{ tags: ["c"] }, false],
        [{ none: ["c"] }, false],
        [{ bike: { status: "taken" } }, true],
        [{ bike: { comment: { body: "hi" } } }, false],
      ] as const) {
        const a = app();
        a.on("GET", get.split("?")[0], () => ({ status: 200, body: answer }));
        a.on("PATCH", "/api/bikes/7", (h, n) => (n === 1 ? BAD : { status: 200, body: { ...row, ...JSON.parse(h.body) } }));
        a.go("GET", get);
        await a.clock.advance(100);
        const r = a.go("PATCH", "/api/bikes/7", body);
        await a.clock.advance(9000);
        expect([get, body, r.status, sent(a, "PATCH").length]).toEqual([get, body, ...(ok ? [200, 2] : [503, 1])]);
        if (!ok) expect(a.why()).toBe("a PATCH may have been done already");
      }
    }
  });

  it("not by what another thing looks like, or by what was read after it was sent", async () => {
    for (const what of ["another", "other list", "later", "by place"]) {
      const a = app();
      const row = { status: "open", qty: 3 };
      a.on("GET", "/api/bikes", () => ({ status: 200, body: what === "by place" ? [{ id: 0, ...row }, { id: 1, ...row }] : [{ id: what === "another" ? 8 : 7, ...row }], latency: what === "later" ? 300 : 20 }));
      a.on("GET", "/api/users", () => ({ status: 200, body: [{ id: 7, ...row }] }));
      a.on("PATCH", what === "by place" ? "/api/bikes/1" : "/api/bikes/7", () => ({ ...BAD, latency: 500 }));
      a.go("GET", what === "other list" ? "/api/users" : "/api/bikes");
      if (what !== "later") await a.clock.advance(100);
      a.go("PATCH", what === "by place" ? "/api/bikes/1" : "/api/bikes/7", { qty: 4 });
      await a.clock.advance(9000);
      expect([what, a.why(), sent(a, "PATCH").length]).toEqual([what, "a PATCH may have been done already", 1]);
    }
  });

  it("a DELETE: only of one thing the app had read, by its name", async () => {
    const list = [{ id: 5, quantity: 3 }, { id: 7 }];
    for (const [read, path, body, ok] of [
      ["/api/lines", "/api/lines/5", undefined, true],
      ["/api/lines/5", "/api/lines/5", undefined, true],
      // so many of it, one of its parts
      ["/api/lines", "/api/lines/5?quantity=1", undefined, false],
      ["/api/lines", "/api/lines/5", { quantity: 1 }, false],
      // a place, or whatever is there
      ["/api/lines", "/api/lines/1", undefined, false],
      ["/api/lines", "/api/lines/first", undefined, false],
      ["/api/lines/last", "/api/lines/last", undefined, false],
      ["/api/lines", "/api/lines", undefined, false],
    ] as const) {
      const a = app();
      await a.reads(read, /s$/.test(read) ? list : list[0]);
      a.on("DELETE", path.split("?")[0], (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
      a.go("DELETE", path, body);
      await a.clock.advance(9000);
      expect([path, body, a.why(), a.hits.length]).toEqual([path, body, ok ? "offered" : "a DELETE may have been done already", ok ? 2 : 1]);
    }
    // rows named by their place: the next one moves up
    const a = app();
    await a.reads("/api/lines", [{ id: 0 }, { id: 1 }, { id: 2 }]);
    a.on("DELETE", "/api/lines/1", () => BAD);
    a.go("DELETE", "/api/lines/1");
    await a.clock.advance(9000);
    expect([a.why(), a.hits.length]).toEqual(["a DELETE may have been done already", 1]);
  });

  it("a word instead of a value: PUT /door/1/toggle, PUT /phones/1/send with the fields of the phone", async () => {
    const a = app();
    await a.reads("/api/doors", [{ id: 1, open: false }, { id: 2, open: true }]);
    for (const [path, body] of [["/api/doors/1/toggle", undefined], ["/api/doors/1/send", { open: true }], ["/api/doors/1?times=2", { open: true }]] as const) {
      a.on("PUT", path.split("?")[0], () => BAD);
      a.go("PUT", path, body);
      await a.clock.advance(5000);
      expect([path, a.why()]).toEqual([path, "a PUT may have been done already"]);
    }
    expect(a.hits).toHaveLength(3);
  });

  it("If-Match: never, the version it was made for may be gone through the first copy", async () => {
    for (const h of ["if-match", "if-unmodified-since", "if-none-match"]) {
      const a = app();
      await a.reads("/api/doc", { text: "a" });
      a.on("PUT", "/api/doc", (_h, n) => (n === 1 ? BAD : { status: 412, body: {} }));
      const r = a.go("PUT", "/api/doc", { text: "b" }, { headers: { [h]: '"3"' } });
      await a.clock.advance(5000);
      expect([a.why(), r.status, a.hits.length]).toEqual(["it holds only for the version it was made for", 503, 1]);
    }
  });

  it("a POST without a key: not even after a 429 with Retry-After", async () => {
    const a = app();
    a.on("POST", "/api/orders", (_h, n) => (n < 2 ? { status: 429, body: {}, headers: { "retry-after": "1" } } : { status: 201, body: { id: n } }));
    const r = a.go("POST", "/api/orders", { sku: "a" });
    await a.clock.advance(10_000);
    expect([r.status, a.hits.length, a.why()]).toEqual([429, 1, "a POST may have been done already"]);
    expect(a.numbers()).toMatchObject({ "w.certain": 1 });
  });

  it("a GraphQL query is a question: sent again whatever else the app asks or writes there", async () => {
    for (const query of ["query Items { items { id } }", "{ items { id } }", "# all\nquery { items { id } }", "fragment F on Item { id } query { items { ...F } }"]) {
      const a = app();
      a.on("POST", "/graphql", (h) => (h.body.includes("other") || h.body.includes("mutation") || a.hits.filter((x) => x.body === h.body).length > 1 ? { status: 200, body: { data: h.body.length } } : BAD));
      const r = a.go("POST", "/graphql", { query, variables: {} });
      await a.clock.advance(100);
      a.go("POST", "/graphql", { query: "query { other }" });
      a.go("POST", "/graphql", { query: "mutation { add }" });
      await a.clock.advance(5000);
      expect([query, r.status, a.hits.length]).toEqual([query, 200, 4]);
    }
    for (const query of ["mutation { add }", "query A { a } mutation B { add }", "subscription { a }", "items"]) {
      const a = app();
      a.on("POST", "/graphql", () => BAD);
      a.go("POST", "/graphql", { query });
      await a.clock.advance(5000);
      expect([query, a.why(), a.hits.length]).toEqual([query, "a POST may have been done already", 1]);
    }
    // asked twice, it is answered twice
    const b = app();
    b.on("POST", "/graphql", (_h, n) => (n === 1 ? BAD : { status: 200, body: { data: n } }));
    const x = b.go("POST", "/graphql", { query: "{ items }" });
    await b.clock.advance(200);
    const y = b.go("POST", "/graphql", { query: "{ items }" });
    await b.clock.advance(5000);
    expect([x.status, y.status]).toEqual([200, 200]);
    // nor does one stand in the way of a write
    const a = app();
    a.on("POST", "/graphql", (h, n) => (n === 1 ? BAD : { status: 200, body: { data: 1 } }));
    const w = a.go("POST", "/graphql", { query: "mutation { add }" }, key("k1"));
    await a.clock.advance(100);
    a.go("POST", "/graphql", { query: "query { items }" });
    await a.clock.advance(5000);
    expect([w.status, a.hits.length]).toEqual([200, 3]);
  });

  it("a GraphQL mutation without a key: never", async () => {
    const a = app();
    a.on("POST", "/graphql", () => BAD);
    a.go("POST", "/graphql", { query: "mutation Add($x: Int) { add(x: $x) { id } }", variables: { x: 1 } });
    await a.clock.advance(5000);
    expect([a.why(), a.hits.length]).toEqual(["a POST may have been done already", 1]);
    a.go("POST", "/graphql", { query: "mutation { add(x: 1) { id } }" });
    await a.clock.advance(5000);
    expect([a.why(), a.hits.length]).toEqual(["a POST may have been done already", 2]);
  });
});

describe("what happened since: asked before every send", () => {
  it("two equal presses, one fails: one booking (the other in flight, just done, or done during the pause)", async () => {
    for (const [first, second] of [[20, 200], [200, 20], [100, 300]]) {
      const a = app();
      const booked: string[] = [];
      a.on("POST", "/api/book", (h, n) => (n === 1 ? { ...BAD, latency: first } : (booked.push(h.body), { status: 201, body: { id: n }, latency: second })));
      const x = a.go("POST", "/api/book", { seat: 4 }, key("k1"));
      await a.clock.advance(5);
      const y = a.go("POST", "/api/book", { seat: 4 }, key("k2"));
      await a.clock.advance(10_000);
      expect([booked.length, a.hits.length, x.status, y.status]).toEqual([1, 2, 503, 201]);
    }
  });

  it("the same write without a key, in flight when the first fails", async () => {
    const a = app();
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", (_h, n) => (n === 1 ? BAD : { status: 200, body: {}, latency: 300 }));
    a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(5);
    a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(10_000);
    expect([a.why(), a.hits.length]).toEqual(["the same write is in flight", 2]);
  });

  it("no write gets the answer of another one: the same once more waits for the repeat that is on its way, then goes out itself", async () => {
    for (const k of ["k1", "k2"]) {
      const a = app();
      a.on("POST", "/api/messages", (_h, n) => (n === 1 ? BAD : { status: 201, body: { id: n }, latency: 300 }));
      const x = a.go("POST", "/api/messages", { text: "ok" }, key("k1"));
      await a.clock.advance(500);
      expect(a.hits).toHaveLength(2);
      const y = a.go("POST", "/api/messages", { text: "ok" }, key(k));
      await a.clock.advance(20_000);
      expect([k, x.body, y.body, a.hits[2].t]).toEqual([k, { id: 2 }, { id: 3 }, 1720]);
    }
  });

  it("nor do files of one size, or bytes that are no text", async () => {
    const bytes = (n: number) => Uint8Array.from({ length: 64 }, () => n);
    for (const make of [(n: number) => new Blob([bytes(n)]), bytes, (n: number) => bytes(n).buffer]) {
      const a = app();
      a.on("POST", "/api/mask", (_h, n) => (n === 1 ? BAD : { status: 200, body: { n }, latency: 400 }));
      const x = a.go("POST", "/api/mask", make(200), key("k1"));
      await a.clock.advance(600);
      const y = a.go("POST", "/api/mask", make(210), key("k2"));
      await a.clock.advance(20_000);
      expect([x.body, y.body, a.hits.length]).toEqual([{ n: 2 }, { n: 3 }, 3]);
    }
  });

  it("the same press again during the pause goes out itself; the first gets its failure at once", async () => {
    const a = app();
    a.on("POST", "/api/book", (_h, n) => (n === 1 ? BAD : { status: 201, body: { id: n } }));
    const x = a.go("POST", "/api/book", { seat: 4 }, key("k1"));
    await a.clock.advance(200);
    const y = a.go("POST", "/api/book", { seat: 4 }, key("k2"));
    await a.clock.advance(10_000);
    expect([a.hits.length, x.status, x.at! - 1000, y.status]).toEqual([2, 503, 200, 201]);
  });

  it("a newer write during the pause: the old value never lands after it", async () => {
    const a = app();
    await a.reads("/api/doc", { text: "a" });
    let value = "";
    a.on("PUT", "/api/doc", (h, n) => (n === 1 ? BAD : ((value = JSON.parse(h.body).text), { status: 200, body: { text: value } })));
    const x = a.go("PUT", "/api/doc", { text: "old" });
    await a.clock.advance(200);
    const y = a.go("PUT", "/api/doc", { text: "new" });
    await a.clock.advance(10_000);
    expect([value, x.status, y.status, a.hits.map((h) => h.body)]).toEqual(["new", 503, 200, ['{"text":"old"}', '{"text":"new"}']]);
  });

  it("a newer write that was done before the old one failed", async () => {
    const a = app();
    await a.reads("/api/doc", { text: "a" });
    a.on("PUT", "/api/doc", (h, n) => (n === 1 ? { ...BAD, latency: 300 } : { status: 200, body: JSON.parse(h.body) }));
    a.go("PUT", "/api/doc", { text: "old" });
    await a.clock.advance(100);
    a.go("PUT", "/api/doc", { text: "new" });
    await a.clock.advance(10_000);
    expect([a.why(), a.hits.length]).toEqual(["the app sent a newer write", 2]);
  });

  it("a newer write while the old one is on its way again waits for it, however slow that is, and no longer than the app waits for the old one", async () => {
    for (const latency of [400, 6000, 1e9]) {
      const a = app();
      await a.reads("/api/doc", { text: "a" });
      const landed: string[] = [];
      a.on("PUT", "/api/doc", (h, n) => (n === 1 ? BAD : (landed.push(h.body), { status: 200, body: JSON.parse(h.body), latency: n === 2 ? latency : 20 })));
      const x = a.go("PUT", "/api/doc", { text: "old" });
      await a.clock.advance(500);
      const y = a.go("PUT", "/api/doc", { text: "new" });
      await a.clock.advance(20_000);
      expect(landed).toEqual(['{"text":"old"}', '{"text":"new"}']);
      expect([x.status, y.status, sent(a, "PUT")[2].t]).toEqual(latency < 1e9 ? [200, 200, 1420 + latency] : [503, 200, 9020]);
    }
  });

  it("a newer write to what holds it, or to a part of it", async () => {
    for (const other of ["/api/docs", "/api/docs/1/title"]) {
      const a = app();
      await a.reads("/api/docs", [{ id: 1, text: "a" }]);
      a.on("PUT", "/api/docs/1", () => BAD);
      a.on("PUT", other, () => ({ status: 200, body: {} }));
      const x = a.go("PUT", "/api/docs/1", { text: "old" });
      await a.clock.advance(100);
      a.go("PUT", other, { text: "new" });
      await a.clock.advance(10_000);
      expect([other, sent(a, "PUT").length, x.status, x.at]).toEqual([other, 2, 503, 1100]);
    }
  });

  it("two pages of one API are not two sides of one thing", async () => {
    const a = app();
    await a.reads("/api/v1/profile", { text: "a" });
    a.on("PUT", "/api/v1/profile", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
    a.on("PUT", "/api/v1/settings", () => ({ status: 200, body: {} }));
    const x = a.go("PUT", "/api/v1/profile", { text: "old" });
    await a.clock.advance(100);
    a.go("PUT", "/api/v1/settings", { text: "new" });
    await a.clock.advance(10_000);
    expect(x.status).toBe(200);
  });

  it("a write elsewhere, or a new entry next to it, does not stop it", async () => {
    for (const [method, other] of [["PUT", "/api/docs/2"], ["POST", "/api/docs"], ["PUT", "/api/settings"]]) {
      const a = app();
      await a.reads("/api/docs", [{ id: 1, text: "a" }]);
      a.on("PUT", "/api/docs/1", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
      a.on(method, other, () => ({ status: 200, body: {} }));
      const x = a.go("PUT", "/api/docs/1", { text: "old" });
      await a.clock.advance(100);
      a.go(method, other, { text: "new" });
      await a.clock.advance(10_000);
      expect([other, x.status]).toEqual([other, 200]);
    }
  });

  it("locked meanwhile: an unlock is not sent again", async () => {
    const a = app();
    let locked = true;
    a.on("PUT", "/api/door/1/unlock", (_h, n) => (n === 1 ? BAD : ((locked = false), { status: 200, body: {} })));
    a.on("PUT", "/api/door/1/lock", () => ((locked = true), { status: 200, body: {} }));
    a.go("PUT", "/api/door/1/unlock", { who: "me" }, key("k1"));
    await a.clock.advance(200);
    a.go("PUT", "/api/door/1/lock", { who: "me" });
    await a.clock.advance(10_000);
    expect([locked, a.hits.length]).toEqual([true, 2]);
  });

  it("another login, a 401 since, a sign-out", async () => {
    for (const what of ["token", "401", "POST /api/logout", "GET /auth/sign-out", "DELETE /api/session", "GET /api/session"]) {
      const a = app();
      await a.reads("/api/me", ITEM);
      a.on("PUT", "/api/me", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
      a.on("GET", "/api/other", () => ({ status: what === "401" ? 401 : 200, body: {} }));
      const [method, path] = what.split(" ");
      if (path) a.on(method, path, () => ({ status: 200, body: {} }));
      const x = a.go("PUT", "/api/me", { name: "b" }, { headers: { authorization: "Bearer a" } });
      await a.clock.advance(100);
      if (path) a.go(method, path);
      else a.go("GET", "/api/other", undefined, what === "token" ? { headers: { authorization: "Bearer b" } } : {});
      await a.clock.advance(10_000);
      // (who is signed in may also only be asked)
      expect([what, sent(a, "PUT").length, x.status]).toEqual(what === "GET /api/session" ? [what, 2, 200] : [what, 1, 503]);
    }
    // also when it came before the write failed
    const a = app();
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", () => ({ ...BAD, latency: 200 }));
    a.on("POST", "/api/login", () => ({ status: 200, body: {} }));
    const x = a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(100);
    a.go("POST", "/api/login", { user: "c" });
    await a.clock.advance(10_000);
    expect([a.why(), sent(a, "PUT").length, x.status]).toEqual(["the login changed", 1, 503]);
  });

  it("the visitor goes on: the app has its failure before it hears of that, and nothing more is sent", async () => {
    const ways: [string, (a: ReturnType<typeof app>) => unknown][] = [
      ["a click", (a) => a.rt.user({ kind: "click", target: "#other" })],
      ["typing", (a) => a.rt.user({ kind: "type", target: "#name", value: "x" })],
      ["the browser's back button", (a) => (a.rt as unknown as { env: SitEnv }).env.events.push(a.clock.now(), "nav", "/")],
      ...["pointerdown", "keydown", "blur", "visibilitychange", "pagehide"].map((t): [string, (a: ReturnType<typeof app>) => unknown] => [t, (a) => a.say(t)]),
    ];
    for (const [name, act] of ways) {
      for (const at of [10, 100, 300]) {
        const a = app();
        await a.reads("/api/me", ITEM);
        a.on("PUT", "/api/me", (_h, n) => (n === 1 ? { ...BAD, latency: 200 } : { status: 200, body: {} }));
        a.rt.user({ kind: "click", target: "#save" });
        const x = a.go("PUT", "/api/me", { name: "b" });
        await a.clock.advance(at);
        act(a);
        await a.clock.advance(10_000);
        // (what comes within 50 ms is still the press that saved: click and submit, click and change)
        const went = at > 50 || name === "pagehide";
        expect([name, at, x.status, x.at! - 1000, a.hits.length]).toEqual([name, at, ...(went ? [503, Math.max(at, 200), 1] : [200, 620, 2])]);
      }
    }
  });

  it("a press that began before the write ends after it: a field that is saved when it loses the focus", async () => {
    const a = app();
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
    a.say("pointerdown");
    const x = a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(90);
    a.rt.user({ kind: "click", target: "#next" });
    await a.clock.advance(5000);
    expect([x.status, a.hits.length]).toEqual([200, 2]);
  });

  it("while a repeat is on its way the app waits for it, but no other one follows", async () => {
    const a = app();
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", () => ({ ...BAD, latency: 200 }));
    const x = a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(700);
    a.rt.user({ kind: "click", target: "#other" });
    await a.clock.advance(5000);
    expect([x.status, x.at! - 1000, a.hits.length]).toEqual([503, 800, 2]);
  });

  it("somebody else changed it meanwhile, or took it away, as a later answer shows", async () => {
    for (const [next, sends] of [
      [[{ ...ITEM, name: "theirs" }], 1],
      [[], 1],
      // another field, or what was sent: the first copy did its work
      [[{ ...ITEM, done: true }], 2],
      [[{ ...ITEM, name: "b" }], 2],
    ] as const) {
      const a = app();
      const reread = await a.reads("/api/items", [ITEM]);
      a.on("PUT", "/api/items/1", (_h, n) => (n === 1 ? { ...BAD, latency: 200 } : { status: 200, body: {} }));
      const x = a.go("PUT", "/api/items/1", { name: "b" });
      for (const t of [100, 300]) {
        await a.clock.advance(t);
        await reread(next); // (while it is on its way, and during the pause)
      }
      await a.clock.advance(10_000);
      expect([next, a.hits.length, x.status]).toEqual([next, sends, sends > 1 ? 200 : 503]);
    }
  });

  it("a server that is down: after repeats in vain none is offered there until something goes well, 30 s at most", async () => {
    for (const what of ["nothing", "good", "long"]) {
      const a = app();
      await a.reads("/api/items", [ITEM, { ...ITEM, id: 2 }]);
      a.on("PUT", "/api/items/1", () => BAD);
      a.on("PUT", "/api/items/2", () => BAD);
      a.go("PUT", "/api/items/1", { name: "b" });
      await a.clock.advance(10_000);
      expect(a.hits).toHaveLength(3);
      if (what === "good") await a.reads("/api/other", {});
      if (what === "long") await a.clock.advance(30_000);
      a.go("PUT", "/api/items/2", { name: "b" });
      await a.clock.advance(100);
      expect([what, a.why()]).toEqual([what, what === "nothing" ? "the server is down" : "offered"]);
    }
  });

  it("the page is leaving: nothing is sent again; back from the back/forward cache it is as before", async () => {
    const a = app();
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", (_h, n) => (n % 2 ? BAD : { status: 200, body: {} }));
    const x = a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(100);
    a.say("pagehide");
    await a.clock.advance(10_000);
    expect([a.hits.length, x.status, x.at]).toEqual([1, 503, 1100]);
    a.go("PUT", "/api/me", { name: "b2" });
    await a.clock.advance(10_000);
    a.go("PUT", "/api/me", { name: "c" });
    await a.clock.advance(10_000);
    expect([a.hits.length, a.why()]).toEqual([3, "the page is leaving"]);
    a.say("pageshow");
    a.go("PUT", "/api/me", { name: "d" });
    await a.clock.advance(100);
    const y = a.go("PUT", "/api/me", { name: "e" });
    await a.clock.advance(10_000);
    expect([a.hits.length, y.status]).toEqual([6, 200]);
  });

  it("the last save of a page that is hidden or left does not wait for a repeat: it may never go out", async () => {
    for (const how of ["hidden", "pagehide", "keepalive"]) {
      const document = { visibilityState: "visible" };
      const a = app("retry", { document });
      await a.reads("/api/me", ITEM);
      a.on("PUT", "/api/me", (h, n) => (n === 1 ? BAD : { status: 200, body: {}, latency: /"b"/.test(h.body) ? 3000 : 20 }));
      const x = a.go("PUT", "/api/me", { name: "b" });
      await a.clock.advance(600); // the repeat is on its way
      if (how === "hidden") document.visibilityState = "hidden";
      if (how !== "keepalive") a.say(how === "hidden" ? "visibilitychange" : how);
      const y = a.go("PUT", "/api/me", { name: "c" }, how === "keepalive" ? { keepalive: true } : {});
      await a.clock.advance(1);
      expect([how, a.hits.map((h) => h.body), x.status]).toEqual([how, ['{"name":"b"}', '{"name":"b"}', '{"name":"c"}'], 503]);
      await a.clock.advance(5000);
      expect([how, y.status, a.hits.length]).toEqual([how, 200, 3]);
      expect(a.raw.filter((r) => r.init.signal?.aborted).map((r) => r.init.body)).toEqual(['{"name":"b"}']);
    }
  });

  it("nor does one that waits already when the page is left", async () => {
    for (const how of ["hidden", "pagehide"]) {
      const document = { visibilityState: "visible" };
      const a = app("retry", { document });
      await a.reads("/api/me", ITEM);
      a.on("PUT", "/api/me", (h, n) => (n === 1 ? BAD : { status: 200, body: {}, latency: /"b"/.test(h.body) ? 3000 : 20 }));
      a.go("PUT", "/api/me", { name: "b" });
      await a.clock.advance(600); // the repeat is on its way
      a.go("PUT", "/api/me", { name: "c" });
      await a.clock.advance(100);
      expect(a.hits).toHaveLength(2);
      a.say("blur");
      await a.clock.advance(1);
      expect(a.hits).toHaveLength(2);
      if (how === "hidden") document.visibilityState = "hidden";
      a.say(how === "hidden" ? "visibilitychange" : how);
      await a.clock.advance(1);
      expect([how, a.hits.map((h) => h.body)]).toEqual([how, ['{"name":"b"}', '{"name":"b"}', '{"name":"c"}']]);
    }
  });

  it("a star taken away and given again: the POST goes out after the DELETE that is on its way again, and ends it before", async () => {
    for (const at of [100, 500]) {
      const a = app();
      await a.reads("/api/stars", [{ id: 7 }, { id: 9 }]);
      a.on("DELETE", "/api/stars/7", (_h, n) => (n === 1 ? BAD : { status: 200, body: {}, latency: 300 }));
      a.on("POST", "/api/stars", () => ({ status: 201, body: {} }));
      a.go("DELETE", "/api/stars/7");
      await a.clock.advance(at);
      a.go("POST", "/api/stars", { id: 7 });
      await a.clock.advance(5000);
      expect(a.hits.map((h) => [h.method, h.t - 1000])).toEqual(at === 100 ? [["DELETE", 0], ["POST", 100]] : [["DELETE", 0], ["DELETE", 420], ["POST", 720]]);
    }
  });

  it("the app aborts, or its time limit runs out: at once, during a pause, and on the way", async () => {
    for (const [at, name] of [[200, "AbortError"], [430, "AbortError"], [900, "AbortError"], [200, "TimeoutError"], [430, "TimeoutError"]] as const) {
      const a = app();
      await a.reads("/api/me", ITEM);
      a.on("PUT", "/api/me", (_h, n) => (n === 1 || at === 900 ? BAD : { status: 200, body: {}, latency: 300 }));
      const c = new AbortController();
      const x = a.go("PUT", "/api/me", { name: "b" }, { signal: c.signal });
      await a.clock.advance(at);
      const n = a.hits.length;
      c.abort(new DOMException("", name));
      await a.clock.advance(1);
      expect([at, x.error, x.at]).toEqual([at, name, 1000 + at]);
      if (at === 430) expect((a.raw.at(-1)!.init.signal as AbortSignal).aborted).toBe(true); // the repeat too
      await a.clock.advance(20_000);
      expect(a.hits).toHaveLength(n);
    }
  });

  it("nothing stays on a signal the app keeps", async () => {
    const a = app();
    a.on("POST", "/api/book", (_h, n) => (n % 2 ? BAD : { status: 200, body: {} }));
    const { signal } = new AbortController();
    let on = 0;
    const { addEventListener: add, removeEventListener: remove } = signal;
    signal.addEventListener = (...x: Parameters<typeof add>) => (on++, add.apply(signal, x));
    signal.removeEventListener = (...x: Parameters<typeof remove>) => (on--, remove.apply(signal, x));
    const x = a.go("POST", "/api/book", { seat: 1 }, { ...key("k"), signal });
    await a.clock.advance(430);
    const during = on;
    await a.clock.advance(5000);
    expect([x.status, during - on]).toEqual([200, 1]);
  });

  it("the app gave up on time (AbortSignal.timeout): not again", async () => {
    const a = app();
    a.on("PUT", "/api/me", () => ({ status: 200, body: {}, latency: 60_000 }));
    const c = new AbortController();
    a.go("PUT", "/api/me", { name: "b" }, { signal: c.signal });
    await a.clock.advance(1000);
    c.abort(new DOMException("too long", "TimeoutError"));
    await a.clock.advance(10_000);
    expect([a.why(), a.hits.length]).toEqual(["not after such an answer", 1]);
  });

  it("an app that repeats by itself: its own copy goes, ours stops, and none is offered there again", async () => {
    const a = app();
    await a.reads("/api/me", ITEM);
    let done = 0;
    a.on("PUT", "/api/me", (_h, n) => (n === 1 || n === 3 ? BAD : (done++, { status: 200, body: {} })));
    a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(300);
    a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(10_000);
    expect([done, a.hits.length]).toEqual([1, 2]);
    a.go("PUT", "/api/me", { name: "c" });
    await a.clock.advance(10_000);
    expect([a.why(), a.hits.length]).toEqual(["the app tries again by itself", 3]);
  });

  it("how often it does is a number for the model; an outage does not multiply the requests", async () => {
    const a = app();
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", () => BAD);
    const save = async (name: string) => {
      for (let i = 0; i < 4; i++) {
        const r = await a.fetch("/api/me", { method: "PUT", body: JSON.stringify({ name }) });
        if (r.ok) return;
      }
    };
    void save("b");
    await a.clock.advance(20_000);
    expect(a.hits).toHaveLength(1 + 2 + 3);
    void save("c");
    await a.clock.advance(20_000);
    expect(a.hits).toHaveLength(1 + 2 + 3 + 4);
    expect(a.numbers()).toMatchObject({ "w.mine": expect.closeTo(6 / 7), "w.certain": 0 });
  });
});

describe("a repeat is on its way, its server takes 5 s, and the visitor goes on to pay", () => {
  // [what the app asked for, over what, how long the payment waits, what the PUT ends with and after how long]
  it.each([
    ["nothing", "fetch", {}, 4820, 200, 5420],
    ["nothing", "XHR", {}, 4820, 200, 5420],
    ["requests.protect", "fetch", { requests: { protect: [/\/pay$/] } }, 0, 503, 600],
    ["requests.protect", "XHR", { requests: { protect: [/\/pay$/] } }, 0, 503, 600],
    ["a route in observe", "fetch", { routes: [{ match: "/checkout", mode: "observe" }] }, 0, 503, 600],
    ["a route in observe", "XHR", { routes: [{ match: "/checkout", mode: "observe" }] }, 0, 503, 600],
  ] as const)("the app asked for %s, over %s", async (_what, over, more, waits, status, at) => {
    const location = { href: "http://app.test/orders/7", pathname: "/orders/7", search: "" };
    const net = { sent: [], on: () => ({ status: 200, body: "{}" }) } as unknown as Net;
    const XHR = makeXHR(net);
    const a = app("retry", { location, XMLHttpRequest: XHR, ProgressEvent: Progress }, { ...(more as object), observe: { fetch: true, xhr: true, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false } });
    net.clock = a.clock;
    a.on("PUT", "/api/orders/7", (h, n) => (n === 1 ? BAD : { status: 200, body: JSON.parse(h.body), latency: 5000 }));
    a.on("POST", "/api/orders/7/pay", () => ({ status: 200, body: { paid: true } }));
    const put = a.go("PUT", "/api/orders/7", { address: "Main St 1" }, key("k1"));
    await a.clock.advance(600);
    expect(a.hits).toHaveLength(2); // the repeat is on its way
    Object.assign(location, { href: "http://app.test/checkout", pathname: "/checkout" });
    a.rt.computeScope(); // (as the runtime does at a navigation)
    const t = a.clock.now();
    if (over === "XHR") {
      const x = new XHR();
      x.open("POST", "/api/orders/7/pay");
      x.send('{"sum":10}');
    } else a.go("POST", "/api/orders/7/pay", { sum: 10 });
    await a.clock.advance(20_000);
    expect((over === "XHR" ? net.sent[0]!.t : sent(a, "POST")[0]!.t) - t).toBe(waits);
    expect(put).toMatchObject({ status, at: 1000 + at });
    // the owner is told of a wait, and only of one
    expect(a.rt.summary().heldMs).toEqual({ total: waits, max: waits });
  });

  it("a newer write that is given up while it waits is not asked about, and counts as no wait", async () => {
    const a = app();
    a.on("PUT", "/api/items/7", (h, n) => (n === 1 ? BAD : { status: 200, body: JSON.parse(h.body), latency: 5000 }));
    a.go("PUT", "/api/items/7", { name: "b" }, key("k1"));
    await a.clock.advance(600);
    const before = a.decider.calls.length;
    const c = new AbortController();
    const r = a.go("PUT", "/api/items/7", { name: "c" }, { signal: c.signal });
    await a.clock.advance(300);
    c.abort();
    await a.clock.advance(20_000);
    expect(r).toMatchObject({ error: "AbortError", at: 1900 });
    expect(a.hits.map((h) => h.body)).toEqual(['{"name":"b"}', '{"name":"b"}']);
    expect(a.decider.calls.slice(before).filter((x) => x.trigger === "request")).toEqual([]);
    expect(a.rt.summary().heldMs.total).toBe(0);
  });
});

describe("offline", () => {
  it("nothing is held until the browser is online again: the app has its failure at once", async () => {
    for (const [method, body, init] of [["POST", { text: "a" }, {}], ["POST", { text: "a" }, key("k1")], ["PUT", { name: "b" }, {}]] as const) {
      const a = app();
      await a.reads("/api/items/1", ITEM);
      a.on(method, "/api/items/1", () => ({ status: 200, body: {} }));
      a.online(false);
      const x = a.go(method, "/api/items/1", body, init);
      await a.clock.advance(100);
      expect([method, x.error, x.at! - 1000 < 50, a.why()]).toEqual([method, "TypeError", true, "the browser is offline"]);
      a.online(true);
      await a.clock.advance(60_000);
      expect(a.hits).toHaveLength(0);
    }
  });

  it("offline during the pause: that ends it", async () => {
    const a = app();
    await a.reads("/api/items/1", ITEM);
    a.on("PUT", "/api/items/1", () => BAD);
    const x = a.go("PUT", "/api/items/1", { name: "b" });
    await a.clock.advance(100);
    a.online(false);
    await a.clock.advance(1000);
    a.online(true);
    await a.clock.advance(60_000);
    expect([a.hits.length, x.status, x.at! - 1000]).toEqual([1, 503, 420]);
  });
});

describe("what the server says to the second copy can be the work of the first", () => {
  it("409 on a repeated create, 412, 422, 401: the app gets the first failure", async () => {
    for (const status of [409, 412, 422, 401, 403, 400]) {
      const a = app();
      a.on("POST", "/api/orders", (_h, n) => (n === 1 ? BAD : { status, body: { error: "exists already" } }));
      const r = a.go("POST", "/api/orders", { sku: "a" }, key("k1"));
      await a.clock.advance(10_000);
      expect([a.hits.length, r.status, r.body]).toEqual([2, 503, { error: "busy" }]);
    }
  });

  it("404 or 410 on a repeated delete: the app gets the first failure", async () => {
    for (const status of [404, 410]) {
      const a = app();
      await a.reads("/api/items", [ITEM, { id: 2 }]);
      a.on("DELETE", "/api/items/1", (_h, n) => (n === 1 ? BAD : { status, body: {} }));
      const r = a.go("DELETE", "/api/items/1");
      await a.clock.advance(10_000);
      expect([a.hits.length, r.status, r.mark]).toEqual([2, 503, null]);
    }
  });

  it("404 on the first delete is the app's to hear", async () => {
    const a = app();
    a.on("DELETE", "/api/items/1", () => ({ status: 404, body: {} }));
    const r = a.go("DELETE", "/api/items/1");
    await a.clock.advance(10_000);
    expect([a.hits.length, r.status]).toEqual([1, 404]);
  });
});

describe("the body is what the app passed", () => {
  it.each(["heal", "observe", "loading"] as const)("a buffer that is filled again for the next sample is not sent under the first one's key (sent in: %s)", async (start) => {
    const read: string[] = [];
    const a = app("retry", { fetch: (u: string, i: RequestInit) => (read.push(new TextDecoder().decode(i.body as Uint8Array)), a.server.fetch(u, i as Record<string, unknown>)) }, { mode: start === "observe" ? "observe" : "heal" });
    if (start === "loading") a.decider.status = { state: "loading" };
    a.on("POST", "/api/samples", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
    const buf = new TextEncoder().encode('{"sample":"AAAA"}');
    const r = a.go("POST", "/api/samples", buf, key("k1"));
    buf.set(new TextEncoder().encode('{"sample":"BBBB"}'));
    await a.clock.advance(5);
    a.rt.setMode("heal");
    a.decider.status = { state: "ready", model: "scripted" };
    await a.clock.advance(3000);
    expect(new Set(read)).toEqual(new Set(['{"sample":"AAAA"}']));
    // (copied only where it could have been held)
    expect([read.length, r.status]).toEqual(start === "heal" ? [2, 200] : [1, 503]);
  });

  /** An app over a fetch that writes down each body as it is sent. */
  async function twice(make: () => BodyInit, change: (b: never) => void, init: RequestInit = {}) {
    const got: string[] = [];
    const calls: { clock?: { setTimeout(f: () => void, ms: number): unknown } } = {};
    const fetch = (input: unknown, i?: RequestInit) => {
      const n = got.length;
      got.push("");
      void new Response(i?.body as BodyInit).text().then((t) => (got[n] = t.replace(/-*[\w]*boundary[\w-]*|--+\w+(--)?/gi, "").replace(/\r\n/g, " ")));
      void input;
      return new Promise<Response>((f) => calls.clock!.setTimeout(() => f(new Response("{}", { status: n ? 200 : 503 })), 20));
    };
    const a = app("retry", { fetch });
    calls.clock = a.clock;
    const body = make();
    const r = a.go("PUT", "/api/me", body, { ...init, ...key("k1") });
    change(body as never);
    await a.clock.advance(5000);
    return { a, got, r };
  }

  it("parameters and a form the app changes after its call; FormData with a file", async () => {
    const p = await twice(() => new URLSearchParams("a=1"), (b: URLSearchParams) => b.set("a", "2"));
    expect([p.r.status, p.got]).toEqual([200, ["a=1", "a=1"]]);
    const f = await twice(
      () => {
        const d = new FormData();
        d.append("name", "x");
        d.append("file", new File(["abc"], "a.txt", { type: "text/plain" }));
        return d;
      },
      (b: FormData) => b.set("name", "y"),
    );
    expect([f.r.status, f.got.length]).toEqual([200, 2]);
    expect(f.got[1]).toContain('name="name"  x');
    expect(f.got[1]).toContain('filename="a.txt"');
    expect(f.got[1]).toContain("abc");
  });

  it("a large body is not kept, decoded, sent again or taken for another one", async () => {
    const a = app();
    a.on("PUT", "/api/part", () => ({ status: 200, body: { ok: true } }));
    a.on("PUT", "/api/lost", () => BAD);
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    const sizes: number[] = [];
    try {
      for (const url of ["/api/part", "/api/part", "/api/lost", "/api/lost"]) {
        a.go("PUT", url, new Uint8Array(64 * 1024 + 1), key("k1"));
        await a.clock.advance(100);
      }
      sizes.push(...decode.mock.calls.map(([b]) => (b as Uint8Array | undefined)?.byteLength ?? 0));
    } finally {
      decode.mockRestore();
    }
    expect(Math.max(0, ...sizes)).toBeLessThan(1024);
    expect(a.why()).toBe("its body is large");
    a.go("PUT", "/api/lost", "x".repeat(64 * 1024 + 1), key("k1"));
    await a.clock.advance(100);
    expect([a.why(), a.hits.length]).toEqual(["its body is large", 5]);
    const { recs } = (a.rt as unknown as { writes: { recs: { body(): unknown; same?: string }[] } }).writes;
    expect(recs.map((r) => r.body())).toEqual(Array(5).fill("a file"));
    expect(new Set(recs.map((r) => r.same)).size).toBe(5);
  });

  it("bytes the app changes after its call", async () => {
    const b = await twice(() => new Uint8Array([65, 66]), (x: Uint8Array) => x.fill(67));
    expect([b.r.status, b.got]).toEqual([200, ["AB", "AB"]]);
  });

  it("a stream: never, it can only be read once", async () => {
    const s = await twice(() => new Blob(["abc"]).stream(), () => undefined, { duplex: "half" } as RequestInit);
    expect([s.r.status, s.got.length, s.a.why()]).toEqual([503, 1, "the request body cannot be replayed"]);
  });

  it("two forms that differ only in their file are not the same write", async () => {
    const a = app();
    const form = (text: string) => {
      const d = new FormData();
      d.append("file", new File([text], "a.txt", { lastModified: text.length }));
      return d;
    };
    a.on("PUT", "/api/file", (_h, n) => (n === 1 ? BAD : { status: 200, body: {} }));
    const x = a.go("PUT", "/api/file", form("abc"));
    await a.clock.advance(100);
    a.go("PUT", "/api/file", form("abcd"));
    await a.clock.advance(10_000);
    expect([a.hits.length, x.status]).toEqual([2, 503]);
  });

  it("two binary bodies (MessagePack: on, off) are not the same write, though neither is text", async () => {
    const on = new Uint8Array([0x81, 0xa2, 0x6f, 0x6e, 0xc3]);
    const off = new Uint8Array([0x81, 0xa2, 0x6f, 0x6e, 0xc2]);
    const got: number[] = [];
    const calls: { clock?: { setTimeout(f: () => void, ms: number): unknown } } = {};
    const fetch = async (_u: string, i?: RequestInit) => {
      const n = got.push((i!.body as Uint8Array)[4]!);
      return new Promise<Response>((f) => calls.clock!.setTimeout(() => f(new Response(JSON.stringify({ n }), { status: n > 1 ? 200 : 503 })), n === 2 ? 300 : 20));
    };
    const a = app("retry", { fetch });
    calls.clock = a.clock;
    a.go("POST", "/api/light", on, { headers: { "idempotency-key": "k1" } });
    await a.clock.advance(500);
    const y = a.go("POST", "/api/light", off, { headers: { "idempotency-key": "k2" } });
    await a.clock.advance(10_000);
    expect([got, y.body]).toEqual([[0xc3, 0xc3, 0xc2], { n: 3 }]);
  });

  it("two JSON bodies in Blobs of the same length are not the same write", async () => {
    const json = (o: unknown) => new Blob([JSON.stringify(o)], { type: "application/json" });
    const a = app();
    a.on("POST", "/api/order", (_h, n) => (n === 1 ? BAD : { status: 201, body: { n }, latency: 300 }));
    a.go("POST", "/api/order", json({ item: 1 }), key("k1"));
    await a.clock.advance(500);
    const y = a.go("POST", "/api/order", json({ item: 2 }), key("k2"));
    await a.clock.advance(10_000);
    expect([a.hits.length, y.body]).toEqual([3, { n: 3 }]);
  });

  it("a Request object, as ky makes them: the same bytes again, and its twin is known", async () => {
    const got: string[] = [];
    const calls: { clock?: { setTimeout(f: () => void, ms: number): unknown } } = {};
    const fetch = async (input: Request, i?: RequestInit) => {
      const n = got.push(await new Request(input, i).text());
      return new Promise<Response>((f) => calls.clock!.setTimeout(() => f(new Response("{}", { status: n > 1 ? 200 : 503 })), 20));
    };
    const a = app("retry", { fetch });
    calls.clock = a.clock;
    const put = (k: string) => a.fetch(new Request("http://app.test/api/book", { method: "POST", body: '{"seat":4}', headers: { "idempotency-key": k } }) as never).then((r) => r.status);
    const x = put("k1");
    await a.clock.advance(5000);
    expect([await x, got]).toEqual([200, ['{"seat":4}', '{"seat":4}']]);
    const c = app("retry", { fetch });
    calls.clock = c.clock;
    got.length = 0;
    const y = c.fetch(new Request("http://app.test/api/book", { method: "POST", body: '{"seat":4}', headers: { "idempotency-key": "k1" } }) as never).then((r) => r.status);
    await c.clock.advance(200);
    const z = c.fetch(new Request("http://app.test/api/book", { method: "POST", body: '{"seat":4}', headers: { "idempotency-key": "k2" } }) as never).then((r) => r.status);
    await c.clock.advance(5000);
    expect([await y, await z, got.length]).toEqual([503, 200, 2]);
  });
});

describe("turning it off", () => {
  const ways: [string, (rt: Setup["rt"]) => void][] = [
    ["rt.destroy()", (rt) => rt.destroy()],
    ["rt.pause()", (rt) => rt.pause()],
    ['rt.setMode("observe")', (rt) => rt.setMode("observe")],
    ["rt.disable()", (rt) => rt.disable()],
    ["the breaker", (rt) => (rt as unknown as { onBreakerTrip(why: string, ids: string[], n: object): void }).onBreakerTrip("undos", [], {})],
  ];
  for (const [name, off] of ways)
    it(`${name}, in a pause or while a repeat is on its way: the app has its failure at once, and nothing more is sent`, async () => {
      for (const t of [100, 500]) {
        const a = app();
        await a.reads("/api/me", ITEM);
        a.on("PUT", "/api/me", (_h, n) => (n === 1 ? BAD : { status: 200, body: {}, latency: 3000 }));
        const x = a.go("PUT", "/api/me", { name: "b" });
        await a.clock.advance(t);
        const n = a.hits.length;
        off(a.rt);
        await a.clock.advance(60_000);
        expect([t, x.status, x.at, a.hits.length]).toEqual([t, 503, 1000 + t, n]);
      }
    });

  for (const [name, off] of ways)
    it(`${name} in the pause of a read: the same`, async () => {
      const a = app();
      a.on("GET", "/api/list", () => BAD);
      const x = a.go("GET", "/api/list");
      await a.clock.advance(100);
      off(a.rt);
      await a.clock.advance(60_000);
      expect([x.status, x.at, a.hits.length]).toEqual([503, 1100, 1]);
    });

  it("an error of its own: the app has its answer, and no other rule sends the write again", async () => {
    const a = app();
    const { writes } = a.rt as unknown as { writes: Record<string, unknown> };
    a.on("PUT", "/api/me", () => BAD);
    for (let i = 0; i < 2; i++) {
      writes.barred = () => {
        throw new Error("bad");
      };
      const x = a.go("PUT", "/api/me", { name: "b" });
      await a.clock.advance(20_000);
      expect([i, x.status, a.hits.length]).toEqual([i, 503, i + 1]);
    }
    expect(writes.dead).toBe(true);
  });

  it("leaves no listener and no timer", async () => {
    const live = new Map<string, number>();
    const count = (d: number) => (t: string) => void live.set(t, (live.get(t) ?? 0) + d);
    const a = app("retry", { addEventListener: count(1), removeEventListener: count(-1) });
    expect(live.get("pointerdown")).toBeGreaterThan(0);
    await a.reads("/api/me", ITEM);
    a.on("PUT", "/api/me", () => BAD);
    a.go("PUT", "/api/me", { name: "b" });
    await a.clock.advance(100);
    a.rt.destroy();
    expect([...live].filter(([, n]) => n)).toEqual([]);
  });

  it("without the senses (the text model) a failed write is what it was before", async () => {
    const s = setup({ mode: "heal", triage: "always", script: defaultScript({ failure: { diagnosis: "transient", action: "retry" } }) });
    s.server.on("PATCH", "/api/items/1", { status: 503, body: {} });
    void s.fetch("/api/items/1", { method: "PATCH", body: '{"a":1}' });
    await s.clock.advance(5000);
    expect(s.server.log).toHaveLength(1);
    const f = s.decider.calls.find((c) => c.trigger === "failure")!;
    expect(f.notOffered!.retry).toMatch(/^PATCH is not idempotent and the request has no idempotency key header/);
    expect(JSON.stringify(f)).not.toMatch(/"check"|"write"/);
  });
});

describe("a second request beside one that hangs", () => {
  it("only where the server lets its answers be kept: a GET can hand out the next caller, or renew a sign-in", async () => {
    for (const [cc, ok] of [[undefined, false], ["no-store", false], ["max-age=0, must-revalidate", false], ["max-age=60, no-store", false], ["private, max-age=60", true], ["max-age=0, stale-while-revalidate=30", true]] as const) {
      const a = app();
      a.decider.script = defaultScript({ stall: { diagnosis: "slow", action: "hedge" } });
      a.on("GET", "/api/slow", (_h, n) => ({ status: 200, body: { n }, latency: n === 12 ? 60_000 : 50, ...(cc && { headers: { "cache-control": cc } }) }));
      for (let i = 0; i < 12; i++) {
        a.go("GET", "/api/slow");
        await a.clock.advance(5000);
      }
      const stall = a.decider.calls.filter((c) => c.trigger === "stall").at(-1);
      expect([cc, a.hits.length, stall?.notOffered?.hedge]).toEqual([cc, ok ? 13 : 12, ok ? undefined : "a second request may do something of its own"]);
    }
  });

  it("an error is no answer: the app waits for the first one", async () => {
    const a = app();
    a.decider.script = defaultScript({ stall: { diagnosis: "slow", action: "hedge" } });
    a.on("GET", "/api/slow", (_h, n) => ({ status: n === 13 ? 429 : 200, body: { n }, latency: n === 12 ? 20_000 : 50, headers: { "cache-control": "max-age=60" } }));
    for (let i = 0; i < 11; i++) {
      a.go("GET", "/api/slow");
      await a.clock.advance(5000);
    }
    const r = a.go("GET", "/api/slow");
    await a.clock.advance(50_000);
    expect([a.hits.length, r]).toMatchObject([13, { status: 200, body: { n: 12 } }]);
  });

  it("does not wait for the first one's place in the browser's cache, unless the app said how it wants it", async () => {
    for (const cache of [undefined, "no-store"] as const) {
      const a = app();
      a.decider.script = defaultScript({ stall: { diagnosis: "slow", action: "hedge" } });
      a.on("GET", "/api/slow", (_h, n) => ({ status: 200, body: { n }, latency: n === 12 ? 60_000 : 50, headers: { "cache-control": "max-age=60" } }));
      for (let i = 0; i < 11; i++) {
        a.go("GET", "/api/slow", undefined, cache ? { cache } : {});
        await a.clock.advance(5000);
      }
      const r = a.go("GET", "/api/slow", undefined, cache ? { cache } : {});
      await a.clock.advance(50_000);
      expect(r).toMatchObject({ status: 200, body: { n: 13 } });
      expect(a.raw.slice(-2).map((x) => x.init.cache)).toEqual([cache, cache ?? "reload"]);
    }
  });
});
