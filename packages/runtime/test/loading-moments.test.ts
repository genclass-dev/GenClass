// What goes wrong while GenClass still loads (the page's own first requests, a visitor who is quicker than the chunk):
// the app has it at once, as without GenClass, and it is reported once the engine is there, in every mode, as of its
// moment (OPTIONS-SPEC §5.3). That a moment reads later as it did then: test/situation-past.test.ts. The queue itself,
// hidden tabs and the text model: test/deferred.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as chunk from "../src/reflex/index.js";
import { ReflexProvider, reflexRegistry, type ReflexChunk } from "../src/reflex/start.js";
import { createRuntime } from "../src/index.js";
import { DEFERRED_MAX, RuntimeImpl, situationRegistry } from "../src/runtime.js";
import * as situation from "../src/situation/index.js";
import type { Detection, Report } from "../src/types.js";
import { defaultScript, drain, FakeClock, FakeServer, makeGlobal, ScriptedDecider } from "./helpers.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: true, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };
const MODES = ["observe", "guard", "heal"] as const;

const live: RuntimeImpl[] = [];
afterEach(() => {
  live.splice(0).forEach((r) => r.destroy());
  delete situationRegistry.loader;
  delete reflexRegistry.loader;
  vi.restoreAllMocks();
});

/** A page whose Reflex chunk comes when the test says so (`arrive`), or not (`fail`). */
function page({ document, headless, ...o }: Record<string, unknown> = {}, text = new ScriptedDecider(defaultScript())) {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const win = new EventTarget();
  const g = makeGlobal(server, { crypto: globalThis.crypto, addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win), ...(document ? { document } : {}) });
  let come!: () => void;
  let not!: (e: Error) => void;
  const wait = new Promise<ReflexChunk>((res, rej) => ((come = () => res(chunk as ReflexChunk)), (not = rej)));
  reflexRegistry.loader = () => wait;
  situationRegistry.loader = () => Promise.resolve(situation);
  const provider = new ReflexProvider(() => text);
  const reports: Report[] = [];
  // (as GenClass.init() makes it: no situation code handed over; `headless`: as createRuntime() does, which brings it)
  const make = o.telemetry || headless ? (x: never) => createRuntime(x) as RuntimeImpl : (x: never) => new RuntimeImpl(x);
  const rt = make({ clock, global: g, decider: provider, mode: "observe", telemetry: false, observe: OBSERVE, report: (r: Report) => void (r.kind !== "status" && reports.push(r)), ...o } as never);
  if (o.telemetry) (rt as unknown as { sit: null }).sit = null;
  provider.rt = rt;
  live.push(rt);
  const seen: Detection[] = [];
  rt.on("detect", (d) => seen.push(d));
  const fails: string[] = [];
  const tap = rt.tap;
  rt.tap = { ...tap, failOpen: (r, t) => (fails.push(`${r}:${t}`), tap?.failOpen?.(r, t)) };
  const fetch = g.fetch as typeof globalThis.fetch;
  return {
    clock, server, g, rt, win, reports, seen, fails, fetch, text,
    get: (u: string) => fetch(u).then((r) => r.status, (e: Error) => e.message),
    arrive: async () => {
      come();
      await rt.ready;
      await clock.flush();
    },
    fail: () => not(new Error("blocked")),
    lines: () => reports.map((r) => r.message),
  };
}

// Whether a second press is a wish of its own (+1, +1) shows only on the page, and only then: without what the page
// showed at each press, every such pair was called a duplicate once the engine came.
describe.each(MODES)("a button pressed twice while the page loads (%s)", (mode) => {
  async function twice(counts: boolean, between?: (s: ReturnType<typeof page>) => Promise<void>) {
    const body = { textContent: "Cart: 1 lamps" };
    const s = page({ mode, document: { body } });
    s.server.on("POST", "/api/cart", { body: { ok: true }, latency: 300 });
    let k = 1;
    const press = () =>
      // (a "+1", or a write that says by how much, would be a wish of its own whatever the page shows)
      s.rt.user({ kind: "click", target: 'button "Put in the cart"' }, () => {
        if (counts) body.textContent = `Cart: ${++k} lamps`;
        void s.fetch("/api/cart", { method: "POST", body: '{"lamp":4}' });
      });
    press();
    await s.clock.advance(180);
    await between?.(s);
    press();
    await s.clock.advance(20);
    await s.arrive();
    await s.clock.advance(2000);
    return s;
  }

  it("is no duplicate when the page counted the first press", async () => {
    const s = await twice(true);
    expect(s.server.log).toHaveLength(2);
    expect(s.reports).toEqual([]);
    expect(s.rt.decisions().map((d) => [d.trigger, d.detection, d.loading])).toEqual([["request", undefined, true]]);
  });

  it("is still taken for one when the page shows nothing of it", async () => {
    const s = await twice(false);
    expect(s.server.log).toHaveLength(2);
    expect(s.rt.decisions().map((d) => [d.trigger, d.diagnosis, d.loading])).toEqual([["request", "duplicate", true]]);
  });

  it("is none either when the engine came between the two presses", async () => {
    const s = await twice(true, (x) => x.arrive());
    expect(s.server.log).toHaveLength(2);
    expect(s.rt.decisions().map((d) => d.detection)).toEqual([undefined]);
    expect(s.reports).toEqual([]);
  });

  it("the page is read only for writes a press sends, sixteen at most, and no longer once the engine is there", async () => {
    let read = 0;
    const s = page({ mode, document: { body: { get textContent() { return read++, "1 lamp"; } } } });
    for (const m of ["GET", "POST"]) s.server.on(m, "/api/cart", { body: { ok: true }, latency: 5 });
    void s.fetch("/api/cart");
    void s.fetch("/api/cart", { method: "POST", body: "{}" });
    s.rt.user({ kind: "click", target: "Look" }, () => void s.fetch("/api/cart"));
    expect(read).toBe(0);
    for (let i = 0; i < 40; i++) s.rt.user({ kind: "click", target: "Add" }, () => void s.fetch("/api/cart", { method: "POST", body: `{"n":${i}}` }));
    expect(read).toBeGreaterThan(0);
    expect((s.rt as unknown as { asked: unknown[] }).asked).toHaveLength(16);
    await s.clock.advance(50);
    await s.arrive();
    expect((s.rt as unknown as { asked: unknown[] }).asked).toEqual([]);
  });
});

// Reading a page takes the time of the press that waits for it.
describe.each(MODES)("a page too big to read inside a press (%s)", (mode) => {
  it.each(["elements", "time"])("%s: it is tried once at most, and nothing is said about the second press", async (why) => {
    let read = 0;
    const s = page({
      mode,
      document: {
        getElementsByTagName: () => ({ length: why === "elements" ? 30_000 : 500 }),
        body: {
          get textContent() {
            read++;
            s.clock.t += 6;
            return "row 1";
          },
          querySelectorAll: () => [],
        },
      },
    });
    s.server.on("POST", "/api/cart", { body: { ok: true }, latency: 3000 });
    const t = s.clock.t;
    for (let i = 0; i < 6; i++) {
      s.rt.user({ kind: "click", target: 'button "+1"' }, () => void s.fetch("/api/cart", { method: "POST", body: '{"add":1}' }));
      await s.clock.advance(180);
    }
    expect(read).toBe(why === "elements" ? 0 : 1);
    expect(s.clock.t - t - 6 * 180).toBeLessThan(8);
    await s.arrive();
    await s.clock.advance(5000);
    expect(s.rt.decisions().filter((d) => d.trigger === "request")).toEqual([]);
    expect(s.server.log).toHaveLength(6);
  });
});

describe.each(MODES)("a request that fails while the page loads (%s)", (mode) => {
  it("reaches the app at once and is reported once the engine is there, with the time it happened", async () => {
    const s = page({ mode });
    s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
    let got: [number, number] | undefined;
    void s.get("/api/me").then((status) => (got = [status, s.clock.t]));
    await s.clock.advance(300);
    expect(got).toEqual([500, 1040]); // nothing was held, nothing sent again
    expect(s.reports).toEqual([]);
    await s.arrive();
    expect(s.server.log).toHaveLength(1);
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0]).toMatchObject({ trigger: "failure", at: 1040, detection: "likely", loading: true, ran: "deliver" });
    expect(s.reports.map((r) => r.kind)).toEqual(["detect"]);
    expect(s.seen[0].subject).toMatch(/GET \/api\/me/);
    expect(s.rt.interventions()).toEqual([]);
    if (mode !== "observe") expect(s.seen[0].reason).toBe("the model was still loading");
    expect(s.lines()[0].match(/still loading/g)).toHaveLength(1);
    // and nothing more comes of it
    await s.clock.advance(120_000);
    expect(s.server.log).toHaveLength(1);
    expect(s.reports).toHaveLength(1);
  });

  it("one that keeps failing: once for what happened while it loaded, then each time, as ever", async () => {
    const sunk: (string | undefined)[] = [];
    const run = async (early: boolean) => {
      sunk.length = 0;
      const s = page({ mode, sinks: [{ send: (r: { kind: string; diagnosis?: string }) => void (r.kind === "detection" && sunk.push(r.diagnosis)) }] });
      s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
      if (!early) await s.arrive();
      for (let i = 0; i < 8; i++) {
        void s.get("/api/me");
        await s.clock.advance(1500);
        if (!i && early) await s.arrive();
      }
      await s.clock.advance(2000);
      return s;
    };
    const told = (s: ReturnType<typeof page>) => s.reports.filter((r) => r.kind === "detect").map((r) => [r.decision!.diagnosis, !!r.decision!.loading]);
    // (with the engine there from the start; heal mode acts on the first one)
    const timely = told(await run(false)).filter(([d]) => d === "failing");
    expect(timely.length).toBeGreaterThan(3);
    const early = told(await run(true));
    // (heal mode had tried again after the first one, had it been there: the second one is told as failing a little sooner)
    expect(early[0]).toEqual(["transient", true]);
    expect(new Set(early.slice(1).map(String))).toEqual(new Set(["failing,false"]));
    expect(timely.length - early.length).toBeLessThanOrEqual(0);
    expect(sunk).toEqual(early.map(([d]) => d));
  });

  it("the same failure several times while it loads is one line, and another one when it is found to keep failing", async () => {
    const s = page({ mode });
    s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
    for (let i = 0; i < 6; i++) {
      void s.get("/api/me");
      await s.clock.advance(200);
    }
    await s.arrive();
    await s.clock.advance(100);
    const told = s.reports.map((r) => r.decision!.diagnosis);
    expect(new Set(told).size).toBe(told.length);
    expect(told).toContain("failing");
    expect(Object.values(s.rt.summary().detections).reduce((a, b) => a + b, 0)).toBeGreaterThan(told.length); // all are counted
  });

  it("two presses of Pay while it loads: two orders, as without GenClass, and one word about it at most", async () => {
    const s = page({ mode });
    let orders = 0;
    s.server.on("POST", "/api/order", () => ({ body: { id: ++orders }, latency: 400 }));
    const at: number[] = [];
    for (let i = 0; i < 2; i++) {
      s.rt.user({ kind: "click", target: 'button "Pay"', clicks: i + 1 }, () => void s.fetch("/api/order", { method: "POST", body: '{"cart":1}' }).then(() => at.push(s.clock.t)));
      await s.clock.advance(110);
    }
    await s.clock.advance(1000);
    await s.arrive();
    expect(orders).toBe(2);
    expect(at).toEqual([1400, 1510]);
    const d = s.rt.decisions();
    expect(d.map((x) => [x.trigger, x.diagnosis, x.at, x.ran])).toEqual([["request", "duplicate", 1110, "send"]]);
    expect(s.reports.length).toBeLessThanOrEqual(1);
    expect(s.rt.interventions()).toEqual([]);
  });

  it("a healthy start: no line", async () => {
    const s = page({ mode });
    const list = s.rt.atom("list", { items: [] as number[], loading: true });
    const query = s.rt.atom("query", "");
    for (const p of ["/api/me", "/api/list", "/api/flags"]) s.server.on("GET", p, { body: { items: [1, 2] }, latency: 60 });
    void Promise.all(["/api/me", "/api/flags"].map(s.get));
    void s.fetch("/api/list").then(async (r) => list.set({ items: ((await r.json()) as { items: number[] }).items, loading: false }));
    for (const c of ["a", "ab", "abc"]) {
      s.rt.user({ kind: "input", target: "input Search" }, () => query.set(c));
      await s.clock.advance(80);
    }
    void s.get("/api/flags");
    await s.clock.advance(400);
    await s.arrive();
    await s.clock.advance(10_000);
    expect(s.lines()).toEqual([]);
    expect(list.get()).toEqual({ items: [1, 2], loading: false });
  });
});

describe("what is kept while it loads", () => {
  it("several, told in the order they happened, before what comes after them", async () => {
    const s = page({ mode: "heal", detect: "possible" });
    for (const [i, p] of ["/api/a", "/api/b", "/api/c"].entries()) {
      s.server.on("GET", p, { status: 500, body: {}, latency: 100 - 20 * i });
      void s.get(p);
      await s.clock.advance(150);
    }
    await s.arrive();
    const told = s.seen.map((d) => [/\/api\/\w/.exec(d.subject)![0], d.at]);
    expect(told).toEqual([["/api/a", 1100], ["/api/b", 1230], ["/api/c", 1360]]);
  });

  it(`at most ${DEFERRED_MAX}, the oldest go; writes nobody looked at yet go first`, async () => {
    const s = page({ mode: "guard" });
    const a = s.rt.atom("n", 0);
    s.server.on("GET", "/api/first", { status: 500, body: {}, latency: 1 });
    void s.get("/api/first");
    await s.clock.advance(5);
    const queue = () => (s.rt as unknown as { deferred: { spec: { trigger: string } }[] }).deferred;
    for (let i = 0; i < 100; i++) void s.rt.op(`w${i % 2}`, () => a.set(i + 1));
    await s.clock.flush();
    expect(a.get()).toBe(100);
    expect(queue()).toHaveLength(DEFERRED_MAX);
    expect(queue()[0].spec.trigger).toBe("failure");
    for (let i = 0; i < DEFERRED_MAX + 5; i++) {
      s.server.on("GET", `/api/p${i}`, { status: 500, body: {}, latency: 1 });
      void s.get(`/api/p${i}`);
      await s.clock.advance(2);
    }
    expect(queue()).toHaveLength(DEFERRED_MAX);
    expect(queue().every((x) => x.spec.trigger === "failure")).toBe(true);
    expect(s.fails).toEqual([]); // nobody heard of these before either
  });

  it("the engine does not come: nothing is told by it, nothing stays; an uncaught error is told all the same", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const gone = Object.assign(new ScriptedDecider(), { status: { state: "error", error: "no" }, ready: () => Promise.reject(new Error("no")) });
    const s = page({ mode: "guard" }, gone as never);
    s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
    void s.get("/api/me");
    s.win.dispatchEvent(Object.assign(new Event("error"), { message: "Uncaught TypeError: early", error: new TypeError("early"), filename: "https://shop.example/a.js", lineno: 1, colno: 2 }));
    await s.clock.advance(300);
    s.fail();
    await drain();
    await s.clock.advance(5000);
    expect(s.reports.map((r) => r.kind)).toEqual(["error"]);
    expect((s.rt as unknown as { deferred: unknown[] }).deferred).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });

  it.each([[false], [true]])("what the app hands GenClass throws (CreateOptions.app; headless: %s): the app has its answers all the same", async (headless) => {
    for (const mode of MODES) {
      const s = page({ headless, mode, triage: "always", app: () => { throw new Error("no h1 yet"); } });
      s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
      s.server.on("POST", "/api/cart", { body: {}, latency: 40 });
      const got: unknown[] = [];
      void s.get("/api/me").then((x) => got.push(x));
      const n = s.rt.atom("n", 0);
      for (let i = 0; i < 2; i++) {
        s.rt.user({ kind: "click", target: "Pay" }, () => {
          n.set(i + 1);
          void s.fetch("/api/cart", { method: "POST", body: "{}" }).then((r) => got.push(r.status), (e: Error) => got.push(e.message));
        });
        await s.clock.advance(10);
      }
      await s.clock.advance(300);
      expect([mode, got, n.get()]).toEqual([mode, [500, 200, 200], 2]);
    }
  });
  it("the page is left before the engine comes: nothing is decided any more", async () => {
    const s = page({ mode: "heal" });
    s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
    void s.get("/api/me");
    await s.clock.advance(300);
    s.win.dispatchEvent(new Event("pagehide"));
    await s.arrive();
    await s.clock.advance(1000);
    expect(s.rt.decisions()).toEqual([]);
    expect(s.reports).toEqual([]);
  });

  it("where the chunk is blocked, the text model says it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const s = page({ mode: "guard" }, new ScriptedDecider(defaultScript({ failure: { diagnosis: "transient", action: "retry" } })));
    s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
    void s.get("/api/me");
    await s.clock.advance(300);
    s.fail();
    await s.rt.ready;
    await s.clock.advance(2000);
    expect(s.server.log).toHaveLength(1);
    expect(s.seen.map((d) => [d.trigger, d.diagnosis, d.at, d.ran])).toEqual([["failure", "transient", 1040, "deliver"]]);
  });

  it("a store that holds its writes does not hold them for the loading", async () => {
    const s = page({ mode: "guard", policy: { holdWrites: true } });
    const a = s.rt.atom("cart", 0);
    void s.rt.op("one", () => a.set(1));
    void s.rt.op("two", () => a.set(2));
    expect(a.get()).toBe(2);
  });

  it("a model that takes time gets them one second apart, so that what is held waits for one of them at most", async () => {
    const calls: number[] = [];
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const text = new ScriptedDecider(defaultScript());
    const s = page({ mode: "guard" }, text);
    const ask = text.evaluate.bind(text);
    text.evaluate = (r) => (calls.push(s.clock.t), ask(r));
    for (let i = 0; i < 3; i++) {
      s.server.on("GET", `/api/p${i}`, { status: 500, body: {}, latency: 1 });
      void s.get(`/api/p${i}`);
    }
    await s.clock.advance(10);
    s.fail();
    await s.rt.ready;
    await s.clock.advance(5000);
    expect(calls).toHaveLength(3);
    expect(calls[1] - calls[0]).toBeGreaterThanOrEqual(1000);
    expect(calls[2] - calls[1]).toBeGreaterThanOrEqual(1000);
  });
});

describe("telemetry and the dashboard get what they always got", () => {
  it.each(MODES)("%s: no decision, no detection and no count of what happened before the engine was there", async (mode) => {
    const sent: { events: Record<string, unknown>[] }[] = [];
    const s = page({ mode, telemetry: { transport: { send: (_u: string, body: string) => (sent.push(JSON.parse(body) as never), Promise.resolve()) }, decisionSample: 1 } });
    s.server.on("GET", "/api/me", { status: 500, body: {}, latency: 40 });
    void s.get("/api/me");
    await s.clock.advance(300);
    await s.arrive();
    expect(s.seen).toHaveLength(1); // the app is told
    expect(s.rt.told(s.seen[0], "decide")).toBeNull();
    expect(s.rt.told(s.seen[0], "detect")).toBeNull();
    // (his own count holds what he is told, and what was decided about it)
    expect(s.rt.summary()).toMatchObject({ detections: { transient: 1 }, model: { decisions: s.rt.decisions().length } });
    await s.clock.advance(1000);
    await s.rt.telemetry!.flush();
    s.win.dispatchEvent(new Event("pagehide"));
    const events = sent.flatMap((b) => b.events);
    expect(events.map((e) => e.t)).toContain("summary");
    expect(events.filter((e) => e.t === "decision" || e.t === "detect")).toEqual([]);
    const all = JSON.stringify(events);
    expect(all).not.toContain("/api/me");
    expect(all).not.toContain("still loading");
    for (const e of events.filter((x) => x.t === "summary")) expect(JSON.stringify(e)).not.toMatch(/"transient"|"decisions":[1-9]|"detections":[1-9]|"failure":[1-9]/);
  });
});
