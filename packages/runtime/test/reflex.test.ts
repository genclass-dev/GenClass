// The default model (src/reflex): it answers in the caller's task, on every device, and only the app's own questions
// reach the text model.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "../src/index.js";
import { ReflexProvider, reflexRegistry } from "../src/reflex/start.js";
import { createNet } from "../src/reflex/index.js";
import type { Weights } from "../src/reflex/net.js";
import { WEIGHTS } from "../src/reflex/weights.js";
import { actionsOf, DEFAULT_DIAGNOSES, TRIGGER_ACTIONS } from "../src/situation/questions.js";
import type { DecisionProvider, EvaluateRequest, ModelStatus } from "../src/types.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";

afterEach(() => void delete reflexRegistry.loader);

const text = (state: ModelStatus["state"] = "ready") => {
  const asked: string[][] = [];
  const p: DecisionProvider = {
    status: { state },
    ready: () => Promise.resolve(),
    evaluate: async (r) => (asked.push(Object.keys(r.questions)), Object.fromEntries(Object.keys(r.questions).map((k) => [k, { type: "noul", noul: 0.5 }]))) as never,
  };
  return { p, asked };
};
const builtIn: EvaluateRequest["questions"] = {
  diagnosis: { type: "choice", instructions: "", criteria: DEFAULT_DIAGNOSES },
  action: { type: "choice", instructions: "", criteria: Object.fromEntries(TRIGGER_ACTIONS.failure.map((a) => [a, a])) },
};

describe("reflex: the network", () => {
  it("runs every head, ignores unknown facts and is deterministic", () => {
    const net = createNet(WEIGHTS);
    for (const t of WEIGHTS.triggers) {
      const a = net.run({}, t);
      expect(Object.values(a.gain).every(Number.isFinite)).toBe(true);
      expect(Object.values(a.diagnosis).reduce((x, y) => x + y, 0)).toBeCloseTo(1, 5);
      expect(net.run({ "no.such.fact": 3, [WEIGHTS.cols[0]]: NaN }, t)).toEqual(a);
    }
    expect(() => net.run({}, "ask")).toThrow("no head");
  });
  it("never offers to block a request: a made-up error is worse than a repeated request", () => {
    expect(WEIGHTS.pairs).not.toContain("request/block");
  });
  it("reads a weight from one character, -31 to 31, and the characters need no escape in a script", () => {
    const f32 = (x: number[]) => btoa(String.fromCharCode(...new Uint8Array(Float32Array.from(x).buffer)));
    // one number in, one unit a layer: x1 = z W + (unknown U) + T, then through A2, A3 (with the skip) to one gain
    const w = (q: string): Weights => ({ version: "t", cols: ["a"], mid: [0], scale: [1], steps: {}, triggers: ["stall"], pairs: ["stall/hedge"], diagnoses: ["expected"], h: [1, 1, 1], q, f: f32([1, 1, 1, 1, 1, 1, 1, /* biases */ 0, 0, 0, 0, 0, /* out */ 1]), gate: {} });
    const gain = (q: string, x: object) => createNet(w(q)).run(x as never, "stall").gain.hedge;
    const c = (v: number) => (v === 26 ? "~" : String.fromCharCode(v + 66)); // 26 would be the backslash
    const q = (W: number, U: number, G = 1) => [W, U, 0, 1, 0, G, 0].map(c).join("");
    for (const v of [1, 25, 26, 27, 31]) expect(gain(q(v, 0), { a: 1 }), String(v)).toBe(v);
    expect(gain(q(0, 7), {})).toBe(7);
    expect(gain(q(0, 7), { a: 1 })).toBe(0);
    expect(gain(q(2, 0, -31), { a: 1 })).toBe(-62);
    expect(WEIGHTS.q).toMatch(/^[#-[\]-a~]+$/);
    expect(WEIGHTS.q).toContain("~");
  });
  it("offers no delay to Reflex, which waits for nothing that was said; the text model's own list is as it was", () => {
    expect(actionsOf("request")).toEqual(TRIGGER_ACTIONS.request);
    expect(TRIGGER_ACTIONS.request).toContain("delay");
    expect(actionsOf("request", true)).toEqual(["send", "coalesce", "block", "serve_cached"]);
    expect(actionsOf("failure", true)).toEqual(["deliver", "retry", "serve_cached"]);
    expect(WEIGHTS.pairs).not.toContain("request/delay");
  });
  it("the first layer that export.py has added up is the one it would add up itself, to the last bit", () => {
    const { cols, triggers, pairs, diagnoses, h, q } = WEIGHTS;
    const [h1, h2, h3] = h;
    const n = cols.length;
    const bytes = Uint8Array.from(atob(WEIGHTS.f), (c) => c.charCodeAt(0));
    const f = new Float32Array(bytes.buffer);
    const end = f.length - h1;
    const sum = f.slice(end - 2 * pairs.length - diagnoses.length - h3 - h2 - h1).subarray(0, h1); // b1
    for (let j = 0, k = n * h1; j < n; j++) for (let i = 0; i < h1; i++, k++) sum[i] += Math.fround(((q[k] === "~" ? 92 : q.charCodeAt(k)) - 66) * f[n + j]);
    expect([...f.subarray(end)]).toEqual([...sum]);
    // and it is read from where it stands
    const without = createNet({ ...WEIGHTS, f: btoa(String.fromCharCode(...bytes.subarray(0, end * 4))) });
    const x = Object.fromEntries(cols.flatMap((c, j) => (j % 3 ? [] : [[c, (j % 23) / 5 - 1]])));
    for (const t of triggers) expect(createNet(WEIGHTS).run(x, t)).toEqual(without.run(x, t));
  });
  it("stays small", () => {
    expect(createNet(WEIGHTS).bytes).toBeLessThan(460 * 1024);
  });
});

describe("reflex: the provider", () => {
  it("loads its chunk, then answers built-in questions at once; the text model is not created", async () => {
    const mk = vi.fn(() => text().p);
    const p = new ReflexProvider(mk);
    expect(p.status.state).toBe("loading");
    expect(p.now).toBeUndefined();
    await p.ready();
    expect(p.status).toMatchObject({ state: "ready", model: "GenClass 1", gate: { kind: "gain" } });
    expect(typeof p.now).toBe("function");
    expect(mk).not.toHaveBeenCalled();
  });
  it("sends the app's own questions to the text model and keeps the built-in ones", async () => {
    const t = text();
    const p = new ReflexProvider(() => t.p);
    await p.ready();
    const a = await p.evaluate({ trigger: "ask", state: {} as never, questions: { mine: { type: "noul", instructions: "?" } as never } });
    expect(a.mine).toBeDefined();
    expect(t.asked).toEqual([["mine"]]);
  });
  it("an app's question waits for a slow text model instead of failing at the answer timeout", async () => {
    const clock = new FakeClock();
    let up!: () => void;
    const t = text("loading");
    t.p.ready = () => t.p.status.state === "ready" ? Promise.resolve() : new Promise<void>((r) => (up = () => (((t.p as { status: ModelStatus }).status = { state: "ready" }), r())));
    const rt = createRuntime({ clock, global: makeGlobal(new FakeServer(clock)), decider: new ReflexProvider(() => t.p), report: "silent", telemetry: false } as never);
    await rt.ready;
    const a = rt.ask({ type: "noul", instructions: "Is it broken?" });
    await clock.advance(30_000);
    expect(t.asked).toEqual([]);
    up();
    await clock.advance(10);
    expect(await a).toMatchObject({ type: "noul", noul: 0.5 });
    const late = rt.ask({ type: "noul", instructions: "?" }, { timeoutMs: 100 });
    await clock.advance(200);
    await expect(late).resolves.toBeDefined();
    rt.destroy();
  });
  it("falls back to the text model when the chunk cannot load", async () => {
    reflexRegistry.loader = () => Promise.reject(new Error("blocked"));
    const t = text();
    const p = new ReflexProvider(() => t.p);
    await p.ready();
    expect(p.now).toBeUndefined();
    expect(p.status.state).toBe("ready");
    await p.evaluate({ trigger: "failure", state: {} as never, questions: builtIn });
    expect(t.asked).toEqual([["diagnosis", "action"]]);
  });
});

describe("reflex: in the runtime", () => {
  const mk = (navigator: Record<string, unknown> = {}, model: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => {
    const clock = new FakeClock();
    return createRuntime({ clock, global: makeGlobal(new FakeServer(clock), { navigator }), model, report: "silent", telemetry: false, ...more } as never);
  };
  it("is the default, and also runs where the text model is not loaded (a 2 GB phone)", async () => {
    const rt = mk({ deviceMemory: 2 });
    await rt.ready;
    expect(rt.status).toMatchObject({ state: "ready", model: "GenClass 1" });
    rt.destroy();
  });
  it("steps aside for engine: \"text\" and for a reworded vocabulary", () => {
    for (const rt of [mk({}, { engine: "text" }), mk({}, {}, { vocabulary: { diagnoses: { fine: "ok", bad: "not ok" } } })]) {
      expect(rt.status.model).toBeUndefined();
      rt.destroy();
    }
  });
  it("has no per-minute budget", async () => {
    const rt = mk({}, { maxDecisionsPerMinute: 1 });
    await rt.ready;
    expect(rt.status.modelBudget).toEqual({ decisionsLastMinute: 0, dropped: 0 });
    rt.destroy();
  });
});
