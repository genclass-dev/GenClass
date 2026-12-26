// What the whole-visit report counts, what stays out of training, and how the newer troubles are named.

import { describe, expect, it } from "vitest";
import type { AppManifest } from "../src/shared/manifest.js";
import type { DecisionRec, NetRec } from "../src/shared/types.js";
import type { CostBreakdown, State } from "../src/harness/cost.js";
import { finishDiagnosis } from "../src/harness/labels.js";
import { buildScenario, idealVariant, poolOf, scenarioHead, splitOf, usesNewWorld } from "../src/harness/scenario.js";
import { actions, compare, complete, report, type Outcome, type Visit } from "../src/harness/visitsum.js";
import { aboutOf, diagnose } from "../src/world/diagnose.js";
import type { Probe } from "../src/world/probe.js";

const cost = (total: number, page = 0, server = 0): CostBreakdown => ({ total, area: 0, finalClient: page, finalServer: server, relationS: 0, relationFinal: 0, shownErrors: 0, uncaught: 0, wasted: 0, latencyS: 0, blocked: 0 });
const o = (total: number, x: { page?: number; server?: number; ran?: Record<string, number>; sent?: number; again?: boolean } = {}): Outcome => ({
  cost: cost(total, x.page, x.server), text: x.page ?? 0, textS: total, errs: 0, uncaught: 0, sent: x.sent ?? 5, steps: [3, 0], asked: {}, ran: x.ran ?? {}, why: {}, ms: 1, ...(x.again === undefined ? {} : { again: x.again }),
});
const v = (app: string, seed: number, res: Visit["res"]): Visit => ({ app, seed, split: "train", chaos: "calm", framework: "react", troubles: [], s: 30, res: res! });

describe("the report", () => {
  it("counts what was repaired, broken, and made worse where nothing was wrong", () => {
    const vs = [
      v("a", 1, { none: o(10, { page: 1 }), heal: o(2, { ran: { "failure/retry": 1 } }) }), // fixed
      v("a", 2, { none: o(0.2), heal: o(4, { server: 6, ran: { "failure/retry": 2, "request/block": 1 } }) }), // broken, and was fine
      v("b", 1, { none: o(5, { server: 6 }), heal: o(5, { server: 6 }) }),
      v("b", 2, { none: o(0.5), heal: o(0.6) }), // fine, and nothing to speak of
    ];
    const l = compare(vs, "heal", "none", 200);
    expect(l).toMatchObject({ visits: 4, apps: 2, wrong: 2, fixed: 1, broken: 1, serverWrong: 1, serverFixed: 0, serverBroken: 1, better: 1, worse: 1, fine: 2, fineWorse: 1, acted: 2 });
    expect(l.pct).toBeCloseTo((100 * (2 + 4 + 5 + 0.6 - 15.7)) / 15.7, 6);
    expect(l.worst).toBeCloseTo(3.8, 6);
    const a = actions(vs, "heal", "none");
    expect(a.get("failure/retry")).toMatchObject({ visits: 2, times: 3, fixed: 1, broken: 1, alone: -8, aloneVisits: 1 });
  });

  it("thirty visits of one app are one opinion", () => {
    const vs: Visit[] = [];
    for (let i = 0; i < 30; i++) vs.push(v("lucky", i, { none: o(10), heal: o(2) }));
    for (let i = 0; i < 9; i++) vs.push(v(`other-${i}`, 1, { none: o(10), heal: o(10) }));
    const l = compare(vs, "heal", "none", 2000);
    expect(l.pct).toBeCloseTo(-61.5, 0);
    // a third of the samples do not have that app at all
    expect(l.hi).toBeCloseTo(0, 6);
    expect(l.lo).toBeLessThan(-70);
    expect(l.pctWithoutBest).toBeCloseTo(0, 6);
    expect(compare(vs, "heal", "none", 2000)).toEqual(l);
  });

  it("takes the last line of a visit, and leaves out what did not finish in every condition, aloud", () => {
    const vs = [v("a", 1, { none: o(9), heal: { error: "page crashed" } }), v("a", 1, { none: o(9), heal: o(1) }), v("b", 1, { none: o(9), heal: { error: "page crashed" } })];
    expect(complete(vs, ["none", "heal"]).map((x) => x.app)).toEqual(["a"]);
    expect(report(vs, ["none", "heal"], "none")).toMatch(/FAILED in heal: 1, e\.g\. b:1 page crashed/);
  });

  it("says when an app was dead, when a visit was not the same twice, and when the library alone changes a visit", () => {
    const dead = report([{ ...v("a", 1, { none: o(0, { sent: 0 }), heal: o(0, { sent: 0 }) }), dead: true }], ["none", "heal"], "none");
    expect(dead).toMatch(/DEAD: 1 visits.*: a/);
    expect(report([v("a", 1, { none: o(1, { again: false }), heal: o(1, { again: true }) })], ["none", "heal"], "none")).toMatch(/none run twice: 0 of 1 the same; NOT: a:1/);
    expect(report([v("a", 1, { none: o(1), off: o(1) }), v("a", 2, { none: o(1), off: o(1, { sent: 6 }) })], ["none", "off"], "none")).toMatch(/\(off\) 1 of 2 visits end as with none/);
  });
});

const app = (x: Partial<AppManifest> & { name: string }): AppManifest => ({
  title: "t", framework: "vanilla", libs: ["fetch"], domain: "d", entry: "main.ts", integration: "observe",
  server: { base: "/api", collections: [{ name: "orders", seed: [{ id: 1 }], live: true }] },
  affordances: [{ id: "add", kind: "click", sel: "button", weight: 1, mode: "accumulate" }],
  ...x,
});

describe("what a generation draws from", () => {
  const old = app({ name: "vanilla-orders", variants: { guard: ["none", "id"] } });
  const exam = app({ name: "x2-orders" });
  const later = app({ name: "h-orders", truth: ["onError"], variants: { onError: ["restore", "keep"], order: ["newest", "any"] }, server: { ...old.server, streams: { orders: { seq: "n" } } } });

  it("apps of the exam: never in a pool that did not ask, always test", () => {
    expect(poolOf([old, exam], {}).map((a) => a.name)).toEqual(["vanilla-orders"]);
    expect(poolOf([old, exam], { split: "dev" }).map((a) => a.name)).toEqual(["vanilla-orders"]);
    expect(poolOf([old, exam], { split: "test" }).map((a) => a.name)).toEqual(["vanilla-orders", "x2-orders"]);
    for (let s = 0; s < 50; s++) expect(scenarioHead(s, [exam]).split).toBe("test");
    expect(splitOf({ ...old, heldOut: true }, [])).toBe("test");
  });

  it("the ideal run tells the truth, and keeps the other flags", () => {
    let seen = 0;
    for (let s = 0; s < 40; s++) {
      const scn = buildScenario(s, [later]);
      const i = idealVariant(scn);
      expect([i.onError, i.order]).toEqual(["restore", scn.variant.order]);
      if (scn.variant.onError === "keep") seen++;
    }
    expect(seen).toBeGreaterThan(5);
  });

  it("newer troubles only for apps written for them, and nothing else of a scenario moves when they are asked for", () => {
    expect([usesNewWorld(old), usesNewWorld(later)]).toEqual([false, true]);
    let drawn = 0;
    for (let s = 0; s < 60; s++) {
      const a = buildScenario(s, [old]);
      expect(Object.keys(a.net).filter((k) => ["offline", "savedLost", "refusals", "revoke", "stream"].includes(k))).toEqual([]);
      const b = buildScenario(s, [old], { troubles: true });
      const { offline, savedLost, refusals, revoke, stream, ...rest } = b.net;
      if (offline || savedLost || refusals || revoke || stream) drawn++;
      if (!a.net.replicaLag) delete rest.replicaLag; // (reads from a copy that lags: one of them)
      expect({ ...b, net: rest }).toEqual(a);
    }
    expect(drawn).toBeGreaterThan(5);
  });
});

/** As much of the probe as a diagnosis asks for. */
function probe(x: { net?: Partial<NetRec>[]; op?: number; ws?: unknown }): Probe {
  const log = (x.net ?? []).map((r, i) => ({ id: i + 1, method: "POST", url: "/api/orders", sig: "POST /api/orders", bodyKey: "b", t0: 0, td: 10, outcome: "http-error", idempotent: false, transport: "fetch", ...r }) as NetRec);
  return {
    net: { log }, netOfOp: new Map(log.length ? [[7, log[0]!]] : []), ops: new Map([[7, { id: 7, kind: x.ws ? "ws" : "fetch", method: "POST" }]]), streak: new Map(), writes: new Map(),
    netsOfChain: () => (log.length ? [log[0]] : []), chain: () => [], rootUser: () => undefined, rootWs: () => x.ws, stepOf: () => undefined,
  } as unknown as Probe;
}
const told = (facts: object, type = "updated") => ({ topic: "orders", t: 0, msg: { type, id: 1 }, facts });

describe("names", () => {
  it("a pushed message: a copy, an older one, one that the list had already", () => {
    const of = (ws: unknown) => diagnose(probe({ ws }), "delivery", { op: 7 }, 5).label;
    expect([of(told({ copy: true })), of(told({ older: true })), of(told({ held: true }, "created")), of(told({ held: true })), of(told({}))]).toEqual(["duplicate", "stale", "duplicate", "expected", "expected"]);
    // (as the older world tells it: nothing is known about a message)
    expect(of({ topic: "orders", t: 0, msg: { type: "updated", id: 1 } })).toBe("expected");
    expect(diagnose(probe({ ws: told({ copy: true }) }), "mutation", { cause: 7 }, 5).label).toBe("duplicate");
  });

  it("a change shown before it was saved: wrong only when it was not saved after all", () => {
    const of = (...net: Partial<NetRec>[]) => diagnose(probe({ net }), "inconsistency", { op: 7 }, 50);
    expect(of({ cause: "transient" }).label).toBe("inconsistent");
    expect(of({ cause: "saved-lost", committed: true }).label).toBe("expected");
    // the app sent it again, and that one was saved; another write was
    expect(of({}, { committed: true, outcome: "ok" }).label).toBe("expected");
    expect(of({}, { committed: true, outcome: "ok", bodyKey: "c" }).label).toBe("inconsistent");
    // a learned relation of the page is what it was
    expect(diagnose(probe({}), "inconsistency", { invariant: "a = b" }, 50)).toEqual({ label: "expected", why: "rel-check" });
  });

  it("... and only while the page shows it; a page that fell back is one that differs from the truth", () => {
    const at = (...dom: string[]): State[] => [{ t: 0, stores: {}, dom, err: 0 }];
    const page = (...x: [number, ...string[]][]): State[] => x.map(([t, ...dom]) => ({ t, stores: {}, dom, err: 0 }));
    const d = { t: 900, trigger: "inconsistency", diagnosis: "inconsistent", diagWhy: "press-check", diagTrace: "100", subject: { op: 7 } } as unknown as DecisionRec;
    const says = (...x: [number, ...string[]][]) => finishDiagnosis(d, app({ name: "a" }), page(...x), null, at("rain coat x3"));
    expect(says([0, "rain coat x2", "tent x1"], [100, "rain coat x3", "tent x1"])).toBe("inconsistent"); // (as in the ideal run, where it was saved)
    expect(says([0, "rain coat x2", "tent x1"], [100, "rain coat x3", "tent x1"], [600, "rain coat x2", "tent x1"])).toBe("expected"); // rolled back
    expect(says([0, "rain coat x2", "tent x1"], [100, "tent x1"], [600, "tent x1", "Saved"])).toBe("inconsistent"); // taken away
    expect(says([0, "rain coat x2"], [100, "rain coat x3"], [500, "rain coat x4"])).toBe("inconsistent"); // pressed again
    expect(says([0, "rain coat x2"])).toBe("inconsistent"); // nothing to see: the sense is believed
    const back = { ...d, trigger: "delivery", diagnosis: "stale", diagWhy: "fell-back" } as DecisionRec;
    expect(finishDiagnosis(back, app({ name: "a" }), at("old"), null, at("new"))).toBe("stale");
    expect(finishDiagnosis(back, app({ name: "a" }), at("new"), null, at("new"))).toBe("expected");
  });

  it("an older answer that took what a newer one had shown, a refusal, no network", () => {
    const late = (a: string[]) => diagnose(probe({ net: [{ method: "GET", outcome: "ok" }] }), "delivery", { op: 7 }, 5, a);
    expect([late(["deliver", "again"]).label, late(["deliver", "discard"]).label]).toEqual(["stale", "expected"]);
    const failed = (r: Partial<NetRec>) => diagnose(probe({ net: [r] }), "failure", { op: 7 }, 5).label;
    expect([failed({ cause: "refused", status: 409 }), failed({ cause: "offline", outcome: "neterr" }), failed({ cause: "saved-lost", status: 503 })]).toEqual(["expected", "transient", "transient"]);
  });

  it("what a decision is about", () => {
    expect([aboutOf(probe({ ws: 1 }), "delivery", { op: 7 }), aboutOf(probe({}), "failure", { op: 7 }), aboutOf(probe({}), "inconsistency", { op: 7 }), aboutOf(probe({}), "inconsistency", { paths: [] }), aboutOf(probe({}), "request", { op: 7 })])
      .toEqual(["delivery.message", "failure.write", "inconsistency.press", "inconsistency", "request"]);
  });
});
