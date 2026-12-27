// Reflex next to a text model, an app's own questions, actions and models: each case once went wrong in an adversarial
// review (2026-12-23). Real network, injected clock.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Breaker, breakerConfig } from "../src/decide/breaker.js";
import { createRuntime } from "../src/index.js";
import { TextProvider } from "../src/model/start.js";
import * as chunk from "../src/reflex/index.js";
import { ReflexProvider, reflexRegistry, type ReflexChunk } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { Answer, DecisionProvider, EvaluateRequest, ModelStatus } from "../src/types.js";
import { choice, FakeClock, FakeServer, makeGlobal, setup } from "./helpers.js";

afterEach(() => void delete reflexRegistry.loader);

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };

/** A text model that needs `ms` per answer and gives up at the deadline it is handed, as src/model/host.ts does. */
function textModel(clock: FakeClock, ms: number, answer: (r: EvaluateRequest) => Record<string, Answer> = (r) => Object.fromEntries(Object.keys(r.questions).map((k) => [k, { type: "noul", noul: 0.5 } as Answer]))) {
  const asked: string[][] = [];
  const p: DecisionProvider = {
    status: { state: "ready" } as ModelStatus,
    ready: () => Promise.resolve(),
    evaluate: (r) =>
      new Promise((res, rej) => {
        asked.push(Object.keys(r.questions));
        if (r.timeoutMs !== undefined) clock.setTimeout(() => rej(Object.assign(new Error("too slow"), { code: "timeout" })), r.timeoutMs);
        clock.setTimeout(() => res(answer(r)), ms);
      }),
  };
  return { p, asked };
}

async function app(ms: number, more: Record<string, unknown> = {}, answer?: Parameters<typeof textModel>[2]) {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const g = makeGlobal(server);
  const t = textModel(clock, ms, answer);
  const provider = new ReflexProvider(() => t.p);
  const rt = createRuntime({ clock, global: g, decider: provider, mode: "heal", report: "silent", telemetry: false, observe: OBSERVE, ...more } as never) as RuntimeImpl;
  provider.rt = rt;
  await rt.ready;
  const fetch = g.fetch as typeof globalThis.fetch;
  /** Two parts of the page find the login gone, 15 ms apart, and each renews it: how many renewals reach the server. */
  const renewals = async (): Promise<number> => {
    let n = 0;
    const renew = () => fetch("/api/session", { method: "POST", body: '{"renew":"r_81c4e0b7d2f6a90"}' });
    server.on("POST", "/api/session", () => ({ body: { renew: `r_81c4e0b7d2f6a9${++n}` }, latency: 300 }));
    for (const [path, latency] of [["/api/me", 80], ["/api/cart", 95]] as const) server.on("GET", path, () => ({ status: n ? 200 : 401, body: {}, latency }));
    for (const path of ["/api/shop", "/api/news"]) server.on("GET", path, { body: {}, latency: 20 });
    const get = (path: string) => fetch(path, { headers: { Authorization: "Bearer p1" } });
    // (first a login that does for two requests, and a renewal that uses up its token: only then does a second one wait)
    for (const path of ["/api/shop", "/api/news"]) void get(path);
    void renew();
    await clock.advance(3000);
    n = 0;
    rt.user({ kind: "click", target: 'button "Open"', clicks: 1 }, () => {
      for (const path of ["/api/me", "/api/cart"]) void get(path).then((r) => (r.status === 401 ? renew() : r));
    });
    await clock.advance(5000);
    return n;
  };
  return { clock, server, rt, asked: t.asked, fetch, renewals };
}

describe("reflex and an app's own questions", () => {
  it("renews a login once", async () => {
    const s = await app(500);
    expect(await s.renewals()).toBe(1);
    s.rt.destroy();
  });
  it("one rt.ask that timed out does not switch protection off", async () => {
    const s = await app(5000);
    const a = s.rt.ask({ type: "noul", instructions: "busy?" }, { timeoutMs: 300 }).then(() => "answered", () => "timed out");
    await s.clock.advance(400);
    expect(await a).toBe("timed out");
    expect(await s.renewals()).toBe(1);
    s.rt.destroy();
  });
  it("a standing question neither delays nor loses a repair, and still gets its answer", async () => {
    const s = await app(1500);
    const got: Answer[] = [];
    s.rt.question({ id: "mine", on: ["request"], always: true, question: { type: "noul", instructions: "is it bad?" }, onAnswer: (a: Answer) => got.push(a) } as never);
    const t0 = s.clock.t;
    let at = 0;
    s.server.on("GET", "/api/a", { body: {}, latency: 20 });
    void s.fetch("/api/a").then(() => (at = s.clock.t - t0));
    await s.clock.advance(100);
    expect(at).toBe(20);
    expect(await s.renewals()).toBe(1);
    expect(got.length).toBeGreaterThan(0);
    expect(s.asked.every((q) => q.length === 1)).toBe(true); // the text model is never asked what Reflex decided
    s.rt.destroy();
  });
  it("rt.ask and rt.destroy in the same tick settle", async () => {
    const s = await app(100);
    const a = s.rt.ask({ type: "noul", instructions: "?" }).then(() => "answered", () => "refused");
    s.rt.destroy();
    await s.clock.advance(20_000);
    expect(await a).toBe("refused");
  });
});

describe("names", () => {
  it("other names for the same events change no decision", async () => {
    const run = async (n: { path: string; button: string; key: string; store: string; field: string }) => {
      const s = await app(500);
      const store = s.rt.atom(`${n.store}.${n.field}`, 0);
      let k = 0;
      s.server.on("POST", n.path, () => ({ status: ++k % 3 ? 200 : 503, body: { [n.key]: k }, latency: 400 }));
      s.server.on("GET", `${n.path}/list`, ({ n: i }) => ({ body: { [n.key]: i }, latency: i % 2 ? 900 : 100 }));
      for (let i = 0; i < 6; i++) {
        s.rt.user({ kind: "click", target: `button "${n.button}"`, clicks: 1 }, () => {
          void s.fetch(n.path, { method: "POST", body: JSON.stringify({ [n.key]: 1 }) }).catch(() => 0);
          void s.fetch(`${n.path}/list`).then((r) => r.json()).then((v: Record<string, number>) => store.set(v[n.key]!), () => 0);
        });
        await s.clock.advance(i % 2 ? 2500 : 200);
      }
      const out = s.rt.decisions().map((d) => [d.trigger, d.action, d.executed, d.diagnosis, ...Object.values(d.probabilities ?? {})]);
      s.rt.destroy();
      return out;
    };
    const a = await run({ path: "/api/orders", button: "Pay", key: "total", store: "cart", field: "total" });
    const b = await run({ path: "/v9/blarg", button: "Qux", key: "zorps", store: "wibble", field: "flump" });
    expect(a.length).toBeGreaterThan(6);
    expect(b).toEqual(a);
  });
});

describe("a merged request is one step of several", () => {
  /** Reserve, then pay for the reservation, then book it: `clicks` are the times of the clicks on Book. */
  async function book(clicks: number[], as: "string" | "Request" = "string") {
    const s = await app(500);
    const log: string[] = [];
    const answers: unknown[] = [];
    const step = (name: string, path: string, latency: number) =>
      s.server.on("POST", path, () => (log.push(name), { body: { id: `${name}_${log.length}x7`, ok: true }, latency }));
    step("hold", "/api/rooms/12/hold", 600);
    step("pay", "/api/payments", 300);
    const post = async (path: string, body: unknown): Promise<{ id: string }> => {
      const init = { method: "POST", body: JSON.stringify(body) };
      return (await (as === "string" ? s.fetch(path, init) : s.fetch(new Request(new URL(path, "http://app.test"), init)))).json() as Promise<{ id: string }>;
    };
    const go = async () => {
      const h = await post("/api/rooms/12/hold", { qty: 1 });
      answers.push(h.id, (await post("/api/payments", { hold: h.id, amount: 20 })).id);
    };
    for (let i = 0; i < clicks.length; i++) {
      await s.clock.advance(clicks[i]! - (clicks[i - 1] ?? 0));
      s.rt.user({ kind: "click", target: 'button "Book"', clicks: i + 1 }, () => void go());
    }
    await s.clock.advance(8000);
    const offered = s.rt.decisions().filter((d) => d.trigger === "request" && d.subject.includes("hold")).map((d) => Object.keys(d.probabilities ?? {}).includes("coalesce"));
    s.rt.destroy();
    return { log, answers, offered };
  }

  it.each(["string", "Request"] as const)("two clicks never share a reservation that is paid for: each has its own, as the app wrote it (%s)", async (as) => {
    const r = await book([0, 150], as);
    expect(r.log).toEqual(["hold", "hold", "pay", "pay"]);
    expect(new Set(r.answers).size).toBe(4);
  });

  it("a reservation that is being paid is not handed out again", async () => {
    const r = await book([0, 1000]);
    expect(r.log.filter((x) => x === "hold")).toHaveLength(2);
    expect(r.offered.at(-1)).toBe(false);
  });
});

describe("reflex and an app's own actions", () => {
  it("leaves a situation that offers one to the text model", async () => {
    const ran: string[] = [];
    const s = await app(5, { mode: "heal" }, (r) => {
      const q = (k: string) => Object.keys((r.questions[k] as { criteria: Record<string, string> }).criteria);
      return { action: choice("ask_to_reload", q("action")), diagnosis: choice("transient", q("diagnosis")) };
    });
    s.rt.action({ name: "ask_to_reload", on: ["failure"], tier: "heal", description: "ask the user to reload", run: () => void ran.push("asked") } as never);
    s.server.on("GET", "/api/list", { status: 503, body: {}, latency: 20 });
    for (let i = 0; i < 2; i++) {
      void s.fetch("/api/list").catch(() => undefined);
      await s.clock.advance(3000);
    }
    expect(s.asked.some((q) => q.includes("action"))).toBe(true);
    expect(ran.length).toBeGreaterThan(0);
    s.rt.destroy();
  });
});

describe("a model of the app's own", () => {
  it("gets a request it can send to a worker or a server, without the live trace", async () => {
    const seen: string[] = [];
    const s = setup({
      script: (r) => {
        seen.push(JSON.stringify(structuredClone(r)));
        const o = Object.keys((r.questions.action as { criteria: Record<string, string> } | undefined)?.criteria ?? { none: "" });
        return { action: choice(o[0], o) };
      },
      triage: "always",
    } as never);
    const login = s.rt.atom("login", { password: "" });
    s.server.on("GET", "/api/me", { body: {}, latency: 20 });
    login.set({ password: "hunter2-secret" });
    void s.fetch("/api/me?token=tok-live-123");
    await s.clock.advance(500);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.join()).not.toMatch(/hunter2|tok-live|"raw"/);
    s.rt.destroy();
  });
});

describe("reflex while it loads", () => {
  /** The chunk is there at once, its weights after `ms`. */
  async function submitted(ms: number): Promise<string[]> {
    const clock = new FakeClock();
    const server = new FakeServer(clock);
    const g = makeGlobal(server);
    reflexRegistry.loader = () => Promise.resolve({ ...chunk, load: () => new Promise((r) => (ms ? clock.setTimeout(() => r(chunk.load()), ms) : r(chunk.load()))) } as ReflexChunk);
    const rt = createRuntime({ clock, global: g, model: {}, report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl;
    if (!ms) await rt.ready;
    else await clock.advance(1);
    server.on("POST", "/api/order", ({ n }) => ({ body: { id: n }, latency: 400 }));
    for (let i = 0; i < 2; i++) {
      rt.user({ kind: "click", target: 'button "Pay"', clicks: i + 1 }, () => void (g.fetch as typeof fetch)("/api/order", { method: "POST", body: '{"cart":1}' }));
      await clock.advance(150);
    }
    await clock.advance(5000);
    await rt.ready;
    await clock.advance(100);
    const out = rt.decisions().map((d) => `${d.trigger}:${d.diagnosis}:${d.diagnosisConfidence.toFixed(3)}`);
    rt.destroy();
    return out;
  }
  it("judges what happened before its weights arrived as it was then", async () => {
    const now = await submitted(0);
    expect(now.some((x) => x.startsWith("request:duplicate"))).toBe(true);
    expect(await submitted(2500)).toEqual(now);
  });
  it("says so and hands over once when it cannot load, and starts nothing after destroy()", async () => {
    const t = textModel(new FakeClock(), 1);
    (t.p as { status: ModelStatus }).status = { state: "skipped", reason: "device-memory" };
    reflexRegistry.loader = () => Promise.reject(new Error("blocked by CSP"));
    const p = new ReflexProvider(() => t.p);
    const told: string[] = [];
    p.onStatus((s) => told.push(s.state));
    const fallback = vi.fn();
    p.rt = { modelFallback: fallback, useSenses: () => undefined } as never;
    await p.ready();
    expect(told).toEqual(["skipped"]);
    expect(fallback).toHaveBeenCalledTimes(1);
    const make = vi.fn(() => t.p);
    const q = new ReflexProvider(make);
    q.dispose();
    await q.ready();
    expect(make).not.toHaveBeenCalled();
  });
});

describe("a text model that cannot come while Reflex decides", () => {
  it("is reported once, with what still works, and does not change the status", async () => {
    const gone: ModelStatus[] = [{ state: "skipped", reason: "device-memory" }, { state: "error", error: "download failed", blocked: { url: "https://cdn.test/m.json", origin: "https://cdn.test", csp: true } } as never];
    for (const status of gone) {
      const said = vi.fn();
      const s = await app(5, { report: undefined, onReport: undefined, console: undefined });
      const spies = (["info", "warn", "log", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(said));
      const text: DecisionProvider = { status, ready: () => Promise.reject(new Error("no")), evaluate: () => Promise.reject(new Error("no")) };
      const p = new ReflexProvider(() => text);
      p.rt = s.rt;
      await p.ready();
      for (let i = 0; i < 2; i++) await expect(p.evaluate({ questions: {}, trigger: "request" } as never)).rejects.toThrow("no");
      if (status.state === "error") s.rt.textGone(status); // the host tells it on its own time
      await vi.waitFor(() => expect(said).toHaveBeenCalled());
      expect(said.mock.calls.filter((c) => /GenClass 1 keeps deciding/.test(String(c[0])))).toHaveLength(1);
      expect(p.status.state).toBe("ready");
      spies.forEach((x) => x.mockRestore());
      s.rt.destroy();
    }
  });
  it("its status goes from loading to ready without falling back to off", async () => {
    const subs: ((s: ModelStatus) => void)[] = [];
    const host = { status: { state: "off" } as ModelStatus, onStatus: (f: (s: ModelStatus) => void) => (subs.push(f), () => undefined), evaluate: () => Promise.reject(new Error("no")), ready: async () => ["loading", "ready"].forEach((state) => subs.forEach((f) => f((host.status = { state } as ModelStatus)))) };
    const t = new TextProvider(() => Promise.resolve(host), true);
    const seen: string[] = [];
    t.onStatus((s: ModelStatus) => void seen.push(s.state));
    await t.ready();
    expect(seen.filter((x, i) => x !== seen[i - 1])).toEqual(["loading", "ready"]);
  });
});

describe("the circuit breaker", () => {
  it("trips on a harmful action whatever its pace", () => {
    for (const every of [2000, 10_000, 25_000]) {
      const clock = new FakeClock();
      let trips = 0;
      const b = new Breaker(breakerConfig({ persist: false })!, clock, () => undefined, () => void trips++);
      for (let i = 0; i < 3; i++) {
        b.action(`d${i}`, ["GET /api/code"]);
        clock.t += 100;
        b.error(["GET /api/code"]);
        clock.t += every - 100;
      }
      expect(trips).toBe(1);
    }
  });
});

describe("requests.crossOrigin own", () => {
  it("names hosts exactly: a neighbour on a shared suffix stays a stranger", () => {
    const s = setup({ requests: { crossOrigin: { own: ["api.shop.co.uk"] } }, extraGlobal: { location: { href: "https://www.shop.co.uk/" } } } as never);
    const cross = (url: string) => (s.rt.scopeOf({ method: "GET", url } as never) as { crossOrigin: boolean }).crossOrigin;
    expect(cross("https://api.shop.co.uk/x")).toBe(false);
    expect(cross("https://payments.co.uk/x")).toBe(true);
    expect(cross("http://api.shop.co.uk/x")).toBe(true);
    expect(cross("https://evil-api.shop.co.uk/x")).toBe(true);
    s.rt.destroy();
  });
});
