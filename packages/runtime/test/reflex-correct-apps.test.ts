// Apps that are right without GenClass and must stay right with it: every case once ended wrong in an adversarial review
// of 0.4 (2026-12-24). Real network, injected clock.
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true };
const MODES = [["guard", "balanced"], ["heal", "balanced"], ["heal", "eager"]] as const;
const POST = (b?: unknown): RequestInit => ({ method: "POST", ...(b === undefined ? {} : { body: JSON.stringify(b) }) });

let live: RuntimeImpl | undefined;
afterEach(() => live?.destroy());

async function app(mode: string, aggressiveness: string, sent?: (init: RequestInit) => void) {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const native = (i: unknown, init?: Record<string, unknown>) => (sent?.((init ?? {}) as RequestInit), server.fetch(i, init));
  const g = makeGlobal(server, { fetch: native });
  const provider = new ReflexProvider(() => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }));
  const rt = (live = createRuntime({ clock, global: g, decider: provider, mode, aggressiveness, report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl);
  provider.rt = rt;
  await rt.ready;
  const fetch = g.fetch as typeof globalThis.fetch;
  const click = (target: string, go: () => unknown, clicks = 1) => rt.user({ kind: "click", target: `button "${target}"`, clicks }, () => void go());
  const ran = () => rt.decisions().filter((d) => d.executed && d.tier !== "passive").map((d) => d.ran);
  return { clock, server, rt, fetch, click, ran, json: async (path: string, init?: RequestInit) => (await fetch(path, init)).json() as Promise<Record<string, unknown>> };
}

describe.each(MODES)("a correct app stays right (%s, %s)", (mode, level) => {
  it.each([10, 40, 150, 600])("one click that adds three rows, one after the other (%i ms)", async (latency) => {
    const s = await app(mode, level);
    let rows = 0;
    s.server.on("POST", "/api/rows", () => ({ body: { id: ++rows }, latency }));
    const got: unknown[] = [];
    s.click("Add 3 rows", async () => {
      for (let i = 0; i < 3; i++) got.push((await s.json("/api/rows", POST())).id);
    });
    await s.clock.advance(10_000);
    expect(got).toEqual([1, 2, 3]);
    // nor is it called a mistake
    expect(s.rt.decisions().filter((d) => d.diagnosis === "duplicate" && d.detection === "likely")).toEqual([]);
  });

  it("one click that adds three rows at once", async () => {
    const s = await app(mode, level);
    let rows = 0;
    s.server.on("POST", "/api/rows", () => ({ body: { id: ++rows }, latency: 80 }));
    s.click("Add 3 rows", () => Promise.all([0, 1, 2].map(() => s.json("/api/rows", POST()))));
    await s.clock.advance(5000);
    expect(rows).toBe(3);
  });

  it.each([20, 300])("on, off, on (clicks %i ms after each answer)", async (gap) => {
    const s = await app(mode, level);
    let on = false;
    s.server.on("POST", "/api/like", () => ((on = true), { body: { on }, latency: 60 }));
    s.server.on("DELETE", "/api/like", () => ((on = false), { body: { on }, latency: 60 }));
    s.server.on("PUT", "/api/lamp", ({ body }) => ((on = (JSON.parse(String(body)) as { on: boolean }).on), { body: { on }, latency: 60 }));
    for (const send of [(v: boolean) => s.json("/api/like", { method: v ? "POST" : "DELETE" }), (v: boolean) => s.json("/api/lamp", { method: "PUT", body: JSON.stringify({ on: v }) })]) {
      for (const v of [true, false, true]) {
        s.click("Like", () => send(v));
        await s.clock.advance(60 + gap);
      }
      await s.clock.advance(5000);
      expect(on).toBe(true);
    }
  });

  it.each([300, 600, 900, 1500])("a double click on Add, then + twice, %i ms apart", async (apart) => {
    const s = await app(mode, level);
    let qty = 0;
    s.server.on("POST", "/api/cart", () => ({ body: { id: "line_71" }, latency: 150 }));
    s.server.on("POST", "/api/cart/line_71/plus", () => ({ body: { qty: ++qty }, latency: 150 }));
    let line: unknown;
    const add = async () => void (line = (await s.json("/api/cart", POST({ sku: "mug" }))).id);
    s.click("Add", add);
    await s.clock.advance(100);
    s.click("Add", add, 2);
    await s.clock.advance(700);
    for (let i = 0; i < 2; i++) {
      s.click("+", () => s.json(`/api/cart/${String(line)}/plus`, POST({ by: 1 })), i + 1);
      await s.clock.advance(apart);
    }
    await s.clock.advance(5000);
    expect(qty).toBe(2);
  });

  it("Refresh pressed twice on a slow endpoint shows what the server has now", async () => {
    const s = await app(mode, level);
    let version = 1;
    let shown: unknown;
    let seq = 0;
    s.server.on("GET", "/api/orders", () => ({ body: { version }, latency: 1600 }));
    const load = async () => {
      const mine = ++seq;
      const r = await s.json("/api/orders");
      if (mine === seq) shown = r.version;
    };
    for (let i = 0; i < 6; i++) {
      s.click("Orders", load);
      await s.clock.advance(4000);
    }
    version = 2;
    for (let i = 0; i < 2; i++) {
      s.click("Refresh", load);
      await s.clock.advance(1500);
    }
    await s.clock.advance(8000);
    expect(shown).toBe(2);
  });

  it.each([330, 400, 450])("a save that failed is not sent again over a newer one (the next save after %i ms)", async (next) => {
    const s = await app(mode, level);
    let saved = "";
    s.server.on("PUT", "/api/doc/5", ({ n, body }) => (n === 1 ? { status: 503, body: {}, latency: 300 } : ((saved = String(body)), { body: {}, latency: 100 })));
    const doc = s.rt.atom("doc", { text: "", status: "" });
    const save = async (text: string) => {
      doc.set({ text, status: "saving" });
      const ok = await s.fetch("/api/doc/5", { method: "PUT", body: text }).then((r) => r.ok, () => false);
      if (doc.get().text === text) doc.set({ text, status: ok ? "saved" : "failed" });
    };
    s.click("Save", () => save("first"));
    await s.clock.advance(next);
    s.click("Save", () => save("second"));
    await s.clock.advance(8000);
    expect([saved, doc.get().text]).toEqual(["second", "second"]);
  });
});

describe("a double click on Book: no reservation is paid twice, however the payment is written", () => {
  const form = (id: string) => Object.entries({ hold: id }).reduce((f, [k, v]) => (f.append(k, v), f), new FormData());
  it.each([
    ["JSON", (id: string) => JSON.stringify({ hold: id })],
    ["a form", form],
    ["bytes", (id: string) => new TextEncoder().encode(id)],
  ] as const)("%s", async (_, body) => {
    const s = await app("heal", "balanced");
    const log: string[] = [];
    s.server.on("POST", "/api/hold", () => (log.push("hold"), { body: { token: `h_${log.length}x7` }, latency: 600 }));
    s.server.on("POST", "/api/pay", () => (log.push("pay"), { body: { ok: true }, latency: 300 }));
    const book = async () => void (await s.fetch("/api/pay", { method: "POST", body: body(String((await s.json("/api/hold", POST({ qty: 1 }))).token)) as BodyInit }));
    s.click("Book", book);
    await s.clock.advance(150);
    s.click("Book", book, 2);
    await s.clock.advance(8000);
    expect(log).toEqual(["hold", "hold", "pay", "pay"]);
  });
});

describe("what the app passed to fetch", () => {
  it("headers given as an iterator reach the server", async () => {
    const seen: unknown[] = [];
    const s = await app("observe", "balanced", (init) => seen.push(Object.fromEntries(new Headers(init.headers))));
    const h = () => new Map([["authorization", "Bearer t"], ["x-tenant", "a"]]);
    for (const headers of [h().entries(), (function* () { yield* h(); })(), [...h()]]) void s.fetch("/api/me", { headers: headers as never });
    expect(seen).toEqual(Array(3).fill({ authorization: "Bearer t", "x-tenant": "a" }));
  });
});
