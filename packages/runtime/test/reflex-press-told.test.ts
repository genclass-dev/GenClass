// @vitest-environment happy-dom
// What the developer is told of presses that were one too many (src/runtime.ts): each once, and the counts agree. What the
// model is told of them: test/reflex-second.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import * as chunk from "../src/reflex/index.js";
import { ReflexProvider, reflexRegistry, type ReflexChunk } from "../src/reflex/start.js";
import type { Answer, Question, TriggerKind } from "../src/types.js";
import { choice, ScriptedDecider } from "./helpers.js";
import { $, at, done, on, page } from "./reflex-press-page.js";

afterEach(() => {
  done();
  delete reflexRegistry.loader;
});
const n = (x: Record<string, number>) => Object.values(x).reduce((a, b) => a + b, 0);

describe("Enter is held down on a button (observe)", () => {
  const ENDS: [string, (s: ReturnType<typeof page>) => void][] = [
    ["the page goes", () => window.dispatchEvent(new Event("pagehide"))],
    ["destroy()", (s) => s.rt.destroy()],
  ];
  it.each(ENDS)("each decision is told, and the counts agree: %s", async (name, end) => {
    const sent: { events: Record<string, unknown>[] }[] = [];
    const s = page(`<main><button id="b">Save</button></main>`, { mode: "observe", telemetry: { transport: { send: (_u: string, body: string) => (sent.push(JSON.parse(body) as never), Promise.resolve()) } } } as never);
    on("#b", "click", () => void s.fetch("/api/x", { method: "POST", body: "{}" }));
    const heard: string[] = [];
    s.rt.on("decide", (d) => d.trigger === "press" && heard.push(d.id));
    await s.clock.advance(100);
    for (let i = 0; i < 20; i++) {
      // (as the browser tells it: 500 ms until it repeats, then thirty times a second)
      await s.clock.advance(i === 1 ? 500 : 33);
      const o = { bubbles: true, cancelable: true, composed: true };
      $("#b").dispatchEvent(new KeyboardEvent("keydown", { ...o, key: "Enter", repeat: i > 0 }));
      $("#b").dispatchEvent(new MouseEvent("click", { ...o, detail: 0 }));
    }
    await s.clock.advance(50);
    end(s); // (and with it every timer)
    await s.clock.flush();
    const made = s.rt.decisions().filter((d) => d.trigger === "press" && d.detection).length;
    expect(made).toBe(19);
    const last = sent.flatMap((b) => b.events).filter((e) => e.t === "summary").at(-1) as { counts: Record<string, number> };
    expect({ name, told: heard.length, summary: n(s.rt.summary().detections), telemetry: last.counts.detections }).toEqual({ name, told: made, summary: made, telemetry: made });
  });
});

describe("Enter is held down on a button that fetches a token and then pays (observe)", () => {
  it.each([100, 500])("one report for each press that was one too many: the token takes %d ms", async (latency) => {
    const s = page(`<main><button id="b">Pay</button></main>`, { mode: "observe" });
    const { now } = s.d;
    s.d.now = (r, l) => {
      const a = now(r, l);
      const labels = Object.keys((r.questions.diagnosis as Question & { criteria: object }).criteria);
      if ((l.spec as { req?: { url: string } }).req?.url.includes("/pay")) a.diagnosis = choice("duplicate", labels);
      return a;
    };
    s.server.on("GET", "/api/token", { body: { t: 1 }, latency });
    s.server.on("POST", "/api/pay", { body: {}, latency: 300 });
    on("#b", "click", () => void s.fetch("/api/token").then(() => s.fetch("/api/pay", { method: "POST", body: "{}" })));
    await s.clock.advance(100);
    for (let i = 0; i < 20; i++) {
      // (as the browser tells it: 500 ms until it repeats, then thirty times a second)
      await s.clock.advance(i === 1 ? 500 : 33);
      const o = { bubbles: true, cancelable: true, composed: true };
      $("#b").dispatchEvent(new KeyboardEvent("keydown", { ...o, key: "Enter", repeat: i > 0 }));
      $("#b").dispatchEvent(new MouseEvent("click", { ...o, detail: 0 }));
    }
    await s.clock.advance(5000);
    expect([s.reports.filter((r) => r.kind === "detect").length, s.rt.summary().detections]).toEqual([19, { duplicate: 19 }]);
  });
});

const all = (q: Question | undefined) => Object.keys((q as { criteria?: object } | undefined)?.criteria ?? {});
describe("a second press while the weights are still on their way", () => {
  it.each(["observe", "guard"] as const)("is one decision in rt.summary(): %s", async (mode) => {
    let come!: () => void;
    const weights = new Promise<void>((r) => (come = r));
    reflexRegistry.loader = () =>
      Promise.resolve({
        ...chunk,
        load: () => weights.then(() => ({ version: "x", bytes: 1, gate: { report: 0.6, guard: 0.9, heal: 0.8 } })),
        decide: (_f: unknown, t: TriggerKind, q: Record<string, Question>): Record<string, Answer> => ({ action: choice(all(q.action)[0], all(q.action)), diagnosis: choice(t === "press" ? "duplicate" : "expected", all(q.diagnosis)) }),
      } as unknown as ReflexChunk);
    const provider = new ReflexProvider(() => new ScriptedDecider());
    const s = page(`<main><button id="b">Save</button></main>`, { mode, decider: provider });
    provider.rt = s.rt;
    on("#b", "click", () => void s.fetch("/api/x", { method: "POST", body: "{}" }));
    await s.clock.advance(100);
    at("#b");
    await s.clock.advance(140);
    at("#b");
    await s.clock.advance(100);
    expect(s.rt.decisions()).toEqual([]);
    come();
    await s.clock.advance(3000);
    const made = s.rt.decisions();
    expect(made.map((d) => d.trigger)).toContain("press");
    expect(s.rt.summary().model.decisions).toBe(made.length);
  });
});

describe("a double press that pays twice", () => {
  it("is told, whatever was done about the harmless request before", async () => {
    for (const token of [false, true]) {
      const s = page(`<main><button id="b">Pay</button></main>`, { requests: { protect: ["/api/pay"] } });
      s.d.press = false; // (heard, and "a duplicate" all the same)
      s.d.merge = true;
      const { now } = s.d;
      s.d.now = (r, l) => {
        const a = now(r, l);
        // (the second payment is a duplicate, as sure as can be; it is protected, and so not merged)
        if ((l.spec as { req?: { url: string } }).req?.url.includes("/pay")) a.diagnosis = choice("duplicate", all(r.questions.diagnosis));
        return a;
      };
      s.server.on("GET", "/api/token", { body: { t: 1 }, latency: 300 });
      s.server.on("POST", "/api/pay", { body: {}, latency: 300 });
      const pay = () => s.fetch("/api/pay", { method: "POST", body: "{}" });
      on("#b", "click", () => void (token ? s.fetch("/api/token").then(pay) : pay()));
      await s.clock.advance(100);
      at("#b");
      await s.clock.advance(140);
      at("#b");
      await s.clock.advance(5000);
      expect([s.server.hits.get("GET /api/token") ?? 0, s.server.hits.get("POST /api/pay")]).toEqual([+token, 2]); // (one token for both)
      expect([token, s.reports.filter((r) => r.kind === "detect").length, n(s.rt.summary().detections)]).toEqual([token, 1, 1]);
      done();
    }
  });
});
