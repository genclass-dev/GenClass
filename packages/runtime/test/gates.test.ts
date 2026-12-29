// Batch 6: data-derived gate thresholds. The model ships `gate` in meta.json (the model host passes it through in its
// ready status); effective threshold = the app's policy.thresholds override, else the model's gate for the trigger
// kind, else its tier default, else the defaults (guard 0.9, heal 0.8, report 0.6). The threshold used is in the
// decision record and the explanation.
import { describe, expect, it } from "vitest";
import { effectiveGates, parseGate, policyConfig, detectionTier, reportAt } from "../src/decide/policy.js";
import { createModelHost, type WorkerLike } from "../src/model/host.js";
import type { FromWorker, ToWorker } from "../src/model/protocol.js";
import type { Answer, EvaluateRequest, ModelGate, ModelStatus } from "../src/types.js";
import { FakeClock, choice, setup } from "./helpers.js";

const GATE: ModelGate = { report: 0.4, guard: { default: 0.6, byTrigger: { delivery: 0.5, request: 0.7 } }, heal: { default: 0.55 } };

/** Answers every trigger with the first non-passive action at probability p (diagnosis stale). */
function soft(p: number) {
  return (req: EvaluateRequest): Record<string, Answer> => {
    const out: Record<string, Answer> = {};
    const dq = req.questions.diagnosis;
    if (dq && dq.type === "choice") out.diagnosis = choice("stale", Object.keys(dq.criteria), 0.6);
    const aq = req.questions.action;
    if (aq && aq.type === "choice") {
      const labels = Object.keys(aq.criteria);
      out.action = choice(labels[1] ?? labels[0], labels, p);
    }
    return out;
  };
}

describe("gate thresholds", () => {
  it("parseGate validates meta.json `gate` (numbers in [0, 1], known trigger kinds, a bare number = the default)", () => {
    expect(parseGate(GATE)).toEqual(GATE);
    expect(parseGate({ guard: 0.7, heal: { default: 2, byTrigger: { delivery: 0.4, bogus: 0.1, stall: -1 } }, report: "x" })).toEqual({ guard: { default: 0.7 }, heal: { byTrigger: { delivery: 0.4 } } });
    expect(parseGate(null)).toBeUndefined();
    expect(parseGate({ guard: {} })).toBeUndefined();
  });

  it("precedence: policy override, then the model's per-trigger value, then its default, then the defaults", () => {
    const none = policyConfig(undefined);
    expect(effectiveGates(none, undefined, "delivery")).toEqual({ kind: "mass", aggressiveness: 0.5, level: "balanced", levelSource: "scaled", trigger: "delivery", report: 0.6, guard: 0.9, heal: 0.8, source: { report: "default", guard: "default", heal: "default" } });
    expect(effectiveGates(none, GATE, "delivery")).toMatchObject({ guard: 0.5, heal: 0.55, report: 0.4, source: { guard: "model", heal: "model", report: "model" } });
    expect(effectiveGates(none, GATE, "mutation")).toMatchObject({ guard: 0.6, heal: 0.55 });
    expect(effectiveGates(none, GATE)).toMatchObject({ guard: 0.6, heal: 0.55 });
    const app = policyConfig({ thresholds: { guard: 0.95 } });
    expect(effectiveGates(app, GATE, "delivery")).toMatchObject({ guard: 0.95, heal: 0.55, report: 0.4, source: { guard: "policy", heal: "model", report: "model" } });
    expect(effectiveGates(policyConfig({ thresholds: { heal: 0.3 } }), { guard: { byTrigger: { stall: 0.2 } } }, "request")).toMatchObject({ guard: 0.9, heal: 0.3, source: { guard: "default", heal: "policy" } });
  });

  it("the runtime gates with the model's thresholds and records the threshold used; app overrides win", async () => {
    const run = async (thresholds?: { guard?: number }) => {
      const s = setup({ mode: "guard", triage: "always", script: soft(0.62), ...(thresholds ? { policy: { thresholds } } : {}) });
      s.decider.status = { state: "ready", model: "m", gate: GATE } as ModelStatus;
      s.server.on("GET", "/api/x", { body: 1, latency: 10 });
      void s.fetch("/api/x").catch(() => undefined);
      await s.clock.advance(400);
      const a = s.rt.atom("a", 0);
      void s.rt.op("w", () => a.set(1));
      await s.clock.flush();
      return s;
    };
    const s = await run();
    expect(s.rt.gates("request")).toMatchObject({ guard: 0.7, source: { guard: "model" } });
    const req = s.rt.decisions().find((d) => d.trigger === "request")!;
    expect(req).toMatchObject({ threshold: 0.7, thresholdSource: "model", executed: false });
    expect(req.reason).toMatch(/is below the guard threshold 0\.7$/);
    const mut = s.rt.decisions().find((d) => d.trigger === "mutation")!;
    expect(mut).toMatchObject({ threshold: 0.6, thresholdSource: "model", executed: true, action: "discard" }); // 0.62 ≥ the model's 0.6
    expect(s.rt.explain(mut.id)!.gates).toMatchObject({ trigger: "mutation", guard: 0.6, report: 0.4 });
    // the app's override wins over the model's gate
    const o = await run({ guard: 0.9 });
    const m2 = o.rt.decisions().find((d) => d.trigger === "mutation")!;
    expect(m2).toMatchObject({ threshold: 0.9, thresholdSource: "policy", executed: false });
    // no model gate: the defaults
    const plain = setup({ mode: "guard", triage: "always", script: soft(0.62) });
    expect(plain.rt.gates("mutation")).toMatchObject({ guard: 0.9, heal: 0.8, report: 0.6, source: { guard: "default" } });
  });

  it("the model host passes meta.json's gate (in its ready status) through to the runtime", async () => {
    class W implements WorkerLike {
      private fns: Array<(ev: { data: FromWorker }) => void> = [];
      postMessage(_m: ToWorker): void {}
      terminate(): void {}
      addEventListener(type: string, fn: (ev: any) => void): void {
        if (type === "message") this.fns.push(fn);
      }
      emit(m: FromWorker): void {
        for (const f of this.fns) f({ data: m });
      }
    }
    const w = new W();
    const clock = new FakeClock();
    const host = createModelHost({ baseUrl: "https://models.example/genclass/", clock, preload: "eager", workerFactory: () => w });
    await clock.flush();
    w.emit({ type: "hello" });
    w.emit({ type: "status", status: { state: "ready", device: "wasm", variant: "q8", model: "m", gate: GATE } });
    expect(host.status.gate).toEqual(GATE);
    const s = setup({ decider: host });
    expect(s.rt.gates("delivery")).toMatchObject({ guard: 0.5, heal: 0.55, report: 0.4, source: { guard: "model" } });
    host.dispose?.();
  });
});

describe("stall without a latency baseline", () => {
  it("a hung request with no baseline raises a stall after 10 s in flight (detection; GET may hedge)", async () => {
    const s = setup({ triage: "salient" });
    s.server.on("POST", "/api/upload", { status: 200, body: {}, latency: 60_000 });
    void s.fetch("/api/upload", { method: "POST", body: "{}" }).catch(() => undefined);
    await s.clock.advance(9_900);
    expect(s.decider.calls.filter((c) => c.trigger === "stall")).toHaveLength(0);
    await s.clock.advance(200);
    const st = s.decider.calls.filter((c) => c.trigger === "stall");
    expect(st).toHaveLength(1);
    const facts = (st[0].state.facts as string[]).join("\n");
    expect(facts).toMatch(/^The request #\d+ has been in flight for 10\.0s\./);
    expect(facts).toMatch(/POST \/api\/upload has no latency baseline yet \(0 completed requests\); requests without one are checked after 10\.0s in flight\./);
    await s.clock.advance(60_000);
  });
});

describe("gain gate (meta.json gate.kind = \"gain\")", () => {
  const GAIN: ModelGate = { kind: "gain", tauGain: 2, guard: { default: 1, byTrigger: { request: 3 } }, heal: { default: 2 } };

  /** Answer every trigger with fixed action probabilities (diagnosis stale unless given). */
  const probs = (p: Record<string, number>, diagnosis = "stale") => (req: EvaluateRequest): Record<string, Answer> => {
    const out: Record<string, Answer> = {};
    const dq = req.questions.diagnosis;
    if (dq && dq.type === "choice") out.diagnosis = choice(diagnosis, Object.keys(dq.criteria), 0.7);
    const aq = req.questions.action;
    if (aq && aq.type === "choice") {
      const labels = Object.keys(aq.criteria);
      const probabilities: Record<string, number> = {};
      for (const l of labels) if (p[l] !== undefined) probabilities[l] = p[l];
      const top = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
      out.action = { type: "choice", choice: top, confidence: 0.5, probabilities };
    }
    return out;
  };

  async function write(script: (req: EvaluateRequest) => Record<string, Answer>, gate: ModelGate | undefined, extra: Record<string, unknown> = {}) {
    const s = setup({ mode: "heal", triage: "always", script, policy: { holdWrites: true, ...(extra.policy as object) } });
    s.decider.status = { state: "ready", model: "m", ...(gate ? { gate } : {}) } as ModelStatus;
    const a = s.rt.atom("a", 0);
    void s.rt.op("w", () => a.set(1));
    await s.clock.flush();
    return { s, a, d: s.rt.decisions().find((x) => x.trigger === "mutation")! };
  }

  it("parses kind, τ and margins (any finite number); mass stays the default when meta has no kind", () => {
    expect(parseGate(GAIN)).toEqual(GAIN);
    expect(parseGate({ kind: "gain", tauGain: -1, guard: 4.5 })).toEqual({ kind: "gain", guard: { default: 4.5 } });
    expect(parseGate({ guard: 4.5 })).toBeUndefined(); // a mass gate ignores margins outside [0, 1]
    const c = policyConfig(undefined);
    expect(effectiveGates(c, { guard: { default: 0.6 } }, "mutation")).toMatchObject({ kind: "mass", guard: 0.6 });
    expect(effectiveGates(c, undefined)).toMatchObject({ kind: "mass", guard: 0.9, heal: 0.8 });
    expect(effectiveGates(c, GAIN, "request")).toMatchObject({ kind: "gain", tauGain: 2, guard: 3, heal: 2, source: { guard: "model" } });
    expect(effectiveGates(c, { kind: "gain" }, "mutation")).toMatchObject({ kind: "gain", tauGain: 1, guard: 2, heal: 2, source: { guard: "default" } });
    // the app's overrides are read in the active kind
    expect(effectiveGates(policyConfig({ thresholds: { guard: 0.5 } }), GAIN, "request")).toMatchObject({ kind: "gain", guard: 0.5, source: { guard: "policy" } });
  });

  it("guardInHeal: heal mode's own margin for the guard tier, only where it is lower and only in heal mode", () => {
    const c = policyConfig(undefined);
    const P = { kind: "gain", guard: { default: 9, byTrigger: { request: 1.3 } }, heal: { default: 9 } } as const;
    const g = parseGate({ profiles: { balanced: { ...P, guardInHeal: { default: 9, byTrigger: { request: 0.6 } } }, eager: { ...P, guardInHeal: { default: 9, byTrigger: { request: 0.2 } } } } })!;
    expect(effectiveGates(c, g, "request", 0.5, "heal").guard).toBe(0.6);
    expect(effectiveGates(c, g, "request", 0.75, "heal").guard).toBeCloseTo(0.4, 9);
    for (const mode of ["guard", "observe", undefined] as const) expect(effectiveGates(c, g, "request", 0.5, mode).guard).toBe(1.3);
    expect(effectiveGates(c, g, "stall", 0.5, "heal").guard).toBe(9);
    // the app's own margin wins; a higher value in the model's gate is not used
    expect(effectiveGates(policyConfig({ thresholds: { guard: 5 } }), g, "request", 0.5, "heal").guard).toBe(5);
    expect(effectiveGates(c, parseGate({ ...P, guardInHeal: { default: 20, byTrigger: { request: 4 } } }), "request", 0.5, "heal").guard).toBe(1.3);
  });

  it("price, own margins and the flip threshold: parsed, per mode, and never on top of the app's own margins", () => {
    const c = policyConfig(undefined);
    const raw = { ...GAIN, report: 0.9, reportFlip: 0.7, price: { guard: 5, heal: 3 }, own: { heal: { "request/check": 6, "stall/check": 7 } } };
    const g = parseGate(raw)!;
    expect(g).toEqual(raw);
    // a mass gate has neither; a flip threshold is a probability
    expect(parseGate({ guard: 0.5, price: { heal: 3 }, own: { heal: { a: 1 } }, reportFlip: 2 })).toEqual({ guard: { default: 0.5 } });
    expect(effectiveGates(c, g, "request", 0.5, "heal")).toMatchObject({ price: 3, own: { "request/check": 6 }, reportFlip: 0.7 });
    expect(effectiveGates(c, g, "request", 0.5, "guard").price).toBe(5);
    expect(effectiveGates(c, g, "request", 0.5, "guard").own).toBeUndefined();
    expect(effectiveGates(c, g, "request", 0.5, "observe").price).toBeUndefined();
    // a kind of moment may have a price of its own
    const own = parseGate({ ...raw, price: { ...raw.price, press: 50 } })!;
    expect([effectiveGates(c, own, "press", 0.5, "guard").price, effectiveGates(c, own, "press", 0.5, "heal").price, effectiveGates(c, own, "request", 0.5, "heal").price]).toEqual([50, 50, 3]);
    expect(effectiveGates(policyConfig({ thresholds: { report: 0.95 } }), g, "delivery").reportFlip).toBeUndefined();
    expect(effectiveGates(c, parseGate({ ...raw, reportFlip: 0.95 }), "delivery").reportFlip).toBeUndefined(); // only ever lower
    // between two levels the price is interpolated like the margins; a level without one has none
    const P = parseGate({ profiles: { balanced: raw, eager: GAIN } });
    expect(effectiveGates(c, P, "request", 0.75, "guard").price).toBeCloseTo(2.5, 9);
    expect(effectiveGates(c, P, "request", 1, "guard").price).toBeUndefined();
  });

  it("the price: the same gain acts on a problem and not on a moment that is probably healthy", async () => {
    const sick = (expected: number) => (req: EvaluateRequest) => {
      const out = probs({ apply: 0.1, discard: 0.8, defer: 0.1 })(req); // gain 2 ln 8 = 4.16 over the margin 1
      if (out.diagnosis) out.diagnosis = { type: "choice", choice: "stale", confidence: 0.5, probabilities: { stale: 1 - expected, expected } };
      return out;
    };
    const G = { ...GAIN, price: { heal: 10 } };
    expect((await write(sick(0.05), G)).d).toMatchObject({ executed: true, action: "discard", margin: 1.5 }); // 1 + 10 x 0.05
    const no = await write(sick(0.4), G);
    expect(no.d).toMatchObject({ executed: false, ran: "apply", margin: 5 });
    expect(no.d.reason).toMatch(/gain 4\.16 of discard over apply is not above the guard margin 5$/);
    expect((await write(sick(0.4), GAIN)).d.executed).toBe(true); // no price: as before
    expect((await write(sick(0.4), G, { policy: { thresholds: { guard: 1 } } })).d).toMatchObject({ executed: true, margin: 1 }); // the app's margin as it is written
    for (const heal of [-10, NaN, "x"]) expect((await write(sick(0.4), { ...GAIN, price: { heal } } as never)).d, String(heal)).toMatchObject({ executed: true, margin: 1 }); // no price, and never one that makes acting cheaper
  });

  it("an action's own margin applies to it alone, and never lowers its tier's", async () => {
    const p = probs({ apply: 0.1, discard: 0.8, defer: 0.1 });
    expect((await write(p, { ...GAIN, own: { heal: { "mutation/discard": 5 } } })).d).toMatchObject({ executed: false, margin: 5 });
    expect((await write(p, { ...GAIN, own: { heal: { "mutation/defer": 5, "request/discard": 5 }, guard: { "mutation/discard": 5 } } })).d).toMatchObject({ executed: true, margin: 1 });
    expect((await write(p, { ...GAIN, own: { heal: { "mutation/discard": 0.2 } } })).d).toMatchObject({ executed: true, margin: 1 });
    expect((await write(p, { ...GAIN, own: { heal: { "mutation/discard": 5 } } }, { policy: { thresholds: { guard: 1.5 } } })).d).toMatchObject({ executed: true, margin: 1.5 });
  });

  it("acts when the best permitted action's gain clears its tier margin; records gateKind, gain and margin", async () => {
    // discard 0.5 vs apply 0.25: ĝ = 2 · ln 2 ≈ 1.39 > guard margin 1 → discard runs (the mass gate would need 0.9)
    const r = await write(probs({ apply: 0.25, discard: 0.5, defer: 0.25 }), GAIN);
    expect(r.d).toMatchObject({ gateKind: "gain", action: "discard", executed: true, margin: 1, thresholdSource: "model" });
    expect(r.d.gain).toBeCloseTo(2 * Math.log(2), 6);
    expect(r.d.threshold).toBeUndefined();
    expect(r.a.get()).toBe(0);
    expect(r.s.rt.explain(r.d.id)!.gates).toMatchObject({ kind: "gain", tauGain: 2, guard: 1 });
    // a smaller lead: ĝ = 2 · ln(0.4 / 0.35) ≈ 0.27 ≤ 1 → passive, with the reason
    const low = await write(probs({ apply: 0.35, discard: 0.4, defer: 0.25 }), GAIN);
    expect(low.d).toMatchObject({ gateKind: "gain", executed: false, ran: "apply", margin: 1 });
    expect(low.d.reason).toMatch(/^gain 0\.27 of discard over apply is not above the guard margin 1$/);
    expect(low.a.get()).toBe(1);
  });

  it("the default mass gate is unchanged when meta has no kind", async () => {
    const r = await write(probs({ apply: 0.25, discard: 0.5, defer: 0.25 }), { guard: { default: 0.9 } });
    expect(r.d).toMatchObject({ gateKind: "mass", executed: false, threshold: 0.9 }); // mass 0.75 < 0.9
    expect(r.d.gain).toBeUndefined();
    const none = await write(probs({ apply: 0.25, discard: 0.5, defer: 0.25 }), undefined);
    expect(none.d).toMatchObject({ gateKind: "mass", threshold: 0.9, thresholdSource: "default" });
  });

  it("an app override wins and is read as a margin under the gain gate", async () => {
    const r = await write(probs({ apply: 0.25, discard: 0.5, defer: 0.25 }), GAIN, { policy: { thresholds: { guard: 1.5 } } });
    expect(r.d).toMatchObject({ gateKind: "gain", executed: false, margin: 1.5, thresholdSource: "policy" }); // 1.39 ≤ 1.5
  });

  it("missing passive probability: the mass the model left over (clamped to ≥ 1e-6); still needs a non-expected diagnosis", async () => {
    // no probability for apply: p(apply) = 1 − 0.6 − 0.3 = 0.1 → ĝ = 2 · ln 6 ≈ 3.58
    const r = await write(probs({ discard: 0.6, defer: 0.3 }), GAIN);
    expect(r.d).toMatchObject({ gateKind: "gain", executed: true, action: "discard" });
    expect(r.d.gain).toBeCloseTo(2 * Math.log(6), 6);
    // everything on non-passive actions: p(apply) clamps to 1e-6 (finite gain)
    const all = await write(probs({ discard: 0.7, defer: 0.3 }), GAIN);
    expect(Number.isFinite(all.d.gain)).toBe(true);
    // a large gain with the diagnosis "expected" does not act (requireDiagnosis)
    const exp = await write(probs({ discard: 0.6, defer: 0.3 }, "expected"), GAIN);
    expect(exp.d).toMatchObject({ executed: false, reason: "the model's diagnosis is expected" });
  });
});

describe("aggressiveness (batch 11)", () => {
  const P: ModelGate = {
    profiles: {
      cautious: { report: 0.7, guard: { default: 0.95 }, heal: { default: 0.9 } },
      balanced: { report: 0.6, guard: { default: 0.8, byTrigger: { delivery: 0.7 } }, heal: { default: 0.7 } },
      eager: { report: 0.5, guard: { default: 0.6 }, heal: { default: 0.5 } },
    },
  };
  it("parses profiles and names levels", async () => {
    const { aggressivenessLevel } = await import("../src/decide/policy.js");
    expect(parseGate(P)?.profiles?.eager).toEqual({ report: 0.5, guard: { default: 0.6 }, heal: { default: 0.5 } });
    expect([aggressivenessLevel("cautious"), aggressivenessLevel("eager"), aggressivenessLevel(0.3), aggressivenessLevel("0.8"), aggressivenessLevel("x"), aggressivenessLevel(7)]).toEqual([0, 1, 0.3, 0.8, 0.5, 1]);
  });
  // Review of the mode-raise fix (0.2.3, 0.3.0-beta.5): the level names were looked up with `in` on a plain object, so an
  // Object.prototype member name gave a function instead of a number (and NaN gates downstream). Only the three names
  // count; anything else is balanced.
  it("only the three level names are levels: Object.prototype member names are balanced, from the option, a route rule or the URL", async () => {
    const { aggressivenessLevel } = await import("../src/decide/policy.js");
    for (const n of ["constructor", "__proto__", "valueOf", "toString", "hasOwnProperty", "isPrototypeOf"]) {
      expect(aggressivenessLevel(n), n).toBe(0.5);
      expect(setup({ aggressiveness: n as never }).rt.aggressiveness, n).toBe(0.5);
      expect(setup({ routes: [{ match: "/search", aggressiveness: n as never }] }).rt.status.scope?.aggressiveness, n).toBe(0.5);
      // from the URL the name is an unknown value like any other: balanced, so it lowers eager and leaves cautious alone
      const loc = { href: `http://app.test/search?genclass-aggr=${n}`, pathname: "/search", search: `?genclass-aggr=${n}` };
      const fromEager = setup({ aggressiveness: "eager", extraGlobal: { location: loc } }).rt;
      expect(fromEager.aggressiveness, n).toBe(0.5);
      expect(Number.isFinite(fromEager.gates("delivery").guard), n).toBe(true);
      expect(setup({ aggressiveness: "cautious", extraGlobal: { location: loc } }).rt.aggressiveness, n).toBe(0);
    }
  });
  it("named levels pick their profile; numbers interpolate between neighbours (report too)", () => {
    const c = policyConfig(undefined);
    expect(effectiveGates(c, P, "delivery", 0.5)).toMatchObject({ guard: 0.7, level: "balanced", levelSource: "profiles" });
    expect(effectiveGates(c, P, "mutation", 1)).toMatchObject({ guard: 0.6, heal: 0.5, report: 0.5, level: "eager" });
    const g = effectiveGates(c, P, "mutation", 0.25);
    expect(g.guard).toBeCloseTo(0.875, 9);
    expect(g.heal).toBeCloseTo(0.8, 9);
    expect(g.report).toBeCloseTo(0.65, 9);
    expect(g.level).toBeUndefined();
  });
  it("without profiles the single gate (or defaults) is shifted: ±0.05 thresholds, ±1 margins, clamped", () => {
    const c = policyConfig(undefined);
    expect(effectiveGates(c, undefined, "mutation", 0)).toMatchObject({ guard: 0.95, levelSource: "scaled" });
    expect(effectiveGates(c, { guard: { default: 0.98 } }, "mutation", 0).guard).toBe(1);
    expect(effectiveGates(c, undefined, "mutation", 1).guard).toBeCloseTo(0.85, 9);
    expect(effectiveGates(c, { kind: "gain", guard: { default: 0.5 } }, "mutation", 1)).toMatchObject({ kind: "gain", guard: 0 });
    expect(effectiveGates(c, { kind: "gain" }, "mutation", 0).guard).toBe(3);
  });
  it("explicit policy.thresholds still win", () => {
    expect(effectiveGates(policyConfig({ thresholds: { guard: 0.99 } }), P, "mutation", 1)).toMatchObject({ guard: 0.99, source: { guard: "policy" } });
  });
  it("option, URL override and setAggressiveness; exposed in status, gates and explain", async () => {
    const s = setup({ aggressiveness: "cautious" });
    expect(s.rt.aggressiveness).toBe(0);
    expect(s.rt.gates()).toMatchObject({ level: "cautious", guard: 0.95 });
    s.rt.setAggressiveness("eager");
    expect(s.rt.status.aggressiveness).toBe(1);
    expect(s.rt.gates().guard).toBeCloseTo(0.85, 9);
    const u = setup({ aggressiveness: "cautious", extraGlobal: { location: { href: "http://app.test/?genclass-aggr=eager", pathname: "/", search: "?genclass-aggr=eager" } } });
    // URL overrides only demote (OPTIONS-SPEC §3), debug or not
    expect(u.rt.aggressiveness).toBe(0);
    const d = setup({ aggressiveness: "cautious", debug: true, extraGlobal: { location: { href: "http://app.test/?genclass-aggr=eager", pathname: "/", search: "?genclass-aggr=eager" } } });
    expect(d.rt.aggressiveness).toBe(0);
    const l = setup({ aggressiveness: "eager", extraGlobal: { location: { href: "http://app.test/?genclass-aggr=cautious", pathname: "/", search: "?genclass-aggr=cautious" } } });
    expect(l.rt.aggressiveness).toBe(0);
  });
});

describe("a report threshold per kind of moment (gate.reportBy)", () => {
  const by = parseGate({ kind: "gain", report: 0.9, reportBy: { failure: 0.6, delivery: 1, nonsense: 0.1, stall: 7 }, profiles: { balanced: { kind: "gain", report: 0.9, reportBy: { failure: 0.6 } }, eager: { kind: "gain", report: 0.8, reportBy: { failure: 0.3 } } } });
  const none = policyConfig(undefined);

  it("reads the trigger's own value, then the gate's, and drops what is not a probability or not a trigger", () => {
    expect(by?.reportBy).toEqual({ failure: 0.6, delivery: 1 });
    expect(effectiveGates(none, by, "failure").report).toBe(0.6);
    expect(effectiveGates(none, by, "mutation").report).toBe(0.9);
    expect(effectiveGates(none, by).report).toBe(0.9);
  });

  it("interpolates between levels per trigger, and the app's own threshold still wins", () => {
    expect(effectiveGates(none, by, "failure", 0.75).report).toBeCloseTo(0.45, 9);
    expect(effectiveGates(none, by, "mutation", 0.75).report).toBeCloseTo(0.85, 9);
    expect(effectiveGates(policyConfig({ thresholds: { report: 0.7 } }), by, "failure").report).toBe(0.7);
  });
});

describe("a report threshold per name (gate.reportOwn)", () => {
  const profiles = {
    balanced: { kind: "gain", report: 0.9, reportBy: { request: 1 }, reportOwn: { "request/duplicate": 0.95, "request/failing": 7 } },
    eager: { kind: "gain", report: 0.8, reportBy: { request: 1 }, reportOwn: { "request/duplicate": 0.85, "request/overload": 0.9 } },
  };
  const by = parseGate(profiles.balanced);
  const at = (g: ReturnType<typeof effectiveGates>, d: string, p: number) => detectionTier(d, p, g);

  it("a name is said from its own value, the others from the trigger's; no probability is none", () => {
    const g = effectiveGates(policyConfig(undefined), by, "request");
    expect([at(g, "duplicate", 0.95), at(g, "duplicate", 0.94), at(g, "overload", 0.999), at(g, "failing", 0.999)]).toEqual(["likely", undefined, undefined, undefined]);
    expect(at(effectiveGates(policyConfig(undefined), by, "failure"), "duplicate", 0.91)).toBe("likely");
    expect([reportAt(g, "duplicate"), reportAt(g, "overload")]).toEqual([0.95, 1]);
  });

  it("the app's own threshold wins over it", () => {
    const g = effectiveGates(policyConfig({ thresholds: { report: 0.7 } }), by, "request");
    expect([at(g, "duplicate", 0.71), at(g, "overload", 0.71)]).toEqual(["likely", "likely"]);
  });

  it("possible: from the eager profile's value of the name", () => {
    const g = { ...effectiveGates(policyConfig(undefined), by, "request"), possibleOwn: profiles.eager.reportOwn };
    expect([at(g, "duplicate", 0.86), at(g, "duplicate", 0.84), at(g, "overload", 0.92)]).toEqual(["possible", undefined, "possible"]);
  });
});
