// Presses that come again: which ones a session gets, what becomes of the rest of it, and how they are named and counted.

import { describe, expect, it } from "vitest";
import type { AppManifest } from "../src/shared/manifest.js";
import { accidental, type PressAgain, type Step } from "../src/shared/types.js";
import type { CostBreakdown } from "../src/harness/cost.js";
import { buildScenario } from "../src/harness/scenario.js";
import { diagnosisFromOutcome } from "../src/harness/labels.js";
import { presses, report, type Outcome, type Visit } from "../src/harness/visitsum.js";
import { diagnose } from "../src/world/diagnose.js";
import { Probe } from "../src/world/probe.js";
import { another } from "../src/world/user.js";

const app = (affordances: AppManifest["affordances"]): AppManifest => ({
  name: "vanilla-orders", title: "t", framework: "vanilla", libs: ["fetch"], domain: "d", entry: "main.ts", integration: "observe",
  server: { base: "/api", collections: [{ name: "orders", seed: [{ id: 1 }], live: true }] }, affordances,
});
const button = (id: string, x: Partial<AppManifest["affordances"][0]> = {}): AppManifest["affordances"][0] => ({ id, kind: "click", sel: `button.${id}`, weight: 1, mode: "accumulate", ...x });
const sessions = (a: AppManifest, n = 150): Step[][] => Array.from({ length: n }, (_, s) => buildScenario(s, [a]).steps);
const again = (steps: Step[]) => steps.filter((s) => s.again);

describe("a session", () => {
  it("has presses done again on purpose, by what the control is for; what a session had stays, in its order", () => {
    const kinds = (id: string, x = {}) => new Set(sessions(app([button(id, x), button("open-settings", { once: true })])).flatMap(again).filter((s) => s.when !== "failed").map((s) => s.again!.how));
    expect([kinds("next"), kinds("like", { mode: "replace" }), kinds("remove", { nth: 3 })]).toEqual([new Set(["count"]), new Set(["back"]), new Set(["clear"])]);
    // nobody orders twice in a second on purpose, and what replaces the press before it says nothing new
    expect([kinds("place-order"), kinds("next", { mode: "replace" }), kinds("next", { once: true })]).toEqual([new Set(), new Set(), new Set()]);
  });

  it("points at the right steps after some were put in and others left out", () => {
    let seen = 0;
    for (const steps of sessions(app([button("add", { burst: [2, 4], dblclickP: 0.3 }), button("like", { dblclickP: 0.3 }), button("type", { kind: "type", sel: "input", then: ["send"] }), button("send", { followOnly: true, impatientP: 0.5 })]), 300))
      steps.forEach((s, i) => {
        expect(s.i).toBe(i);
        if (i) expect(s.t).toBeGreaterThanOrEqual(steps[i - 1]!.t);
        for (const of of [s.repeatOf, s.again?.of]) {
          if (of === undefined) continue;
          seen++;
          expect(of).toBeLessThan(i);
          expect([steps[of]!.sel, steps[of]!.accidental, steps[of]!.again]).toEqual([s.sel, undefined, undefined]);
        }
        if (s.head !== undefined) expect(steps[s.head]!.intent.affordance).toBe("type");
      });
    expect(seen).toBeGreaterThan(300);
  });

  it("tries again only where nothing came of it, and not before one can see that", () => {
    const retries = sessions(app([button("place-order")])).flatMap((steps) => steps.filter((s) => s.when === "failed").map((s) => [s, steps[s.again!.of]!] as const));
    expect(retries.length).toBeGreaterThan(50);
    for (const [s, first] of retries) expect([s.again!.how, s.accidental, s.t - first.t >= 900]).toEqual(["retry", undefined, true]);
  });

  it("about 1 visitor in 20 uses the keyboard, and none of them a finger", () => {
    const vs = Array.from({ length: 2000 }, (_, s) => buildScenario(s, [app([button("add")])]));
    expect(vs.some((v) => v.keys && v.touch)).toBe(false);
    expect(Math.abs(vs.filter((v) => v.keys).length / 2000 - 0.055)).toBeLessThan(0.02);
  });

  it("a control made for it is not pressed in a row every time", () => {
    const runs = sessions(app([button("add", { burst: [2, 4] })])).map((steps) => ({ rows: new Set(again(steps).filter((s) => s.again!.how === "count").map((s) => s.again!.of)).size, firsts: steps.filter((s) => !s.again && !s.accidental).length }));
    const share = runs.reduce((n, r) => n + r.rows, 0) / runs.reduce((n, r) => n + r.firsts, 0);
    expect(share).toBeGreaterThan(0.35);
    expect(share).toBeLessThan(0.55);
  });
});

describe("why someone presses again", () => {
  it("it failed, for good; not a refusal, and not that there is no answer yet, however long that takes", () => {
    const req = (x: object) => ({ step: 1, t0: 1000, td: 1100, method: "POST", outcome: "ok", ...x });
    const failed = (log: object[], now = 9000) => Probe.prototype.cameToNothing.call({ net: { log }, loop: { now } } as never, [{ i: 1, t: 1000 }, { i: 2, t: 1140 }]);
    expect([failed([req({ outcome: "error" })]), failed([req({ method: "GET" }), req({ outcome: "error" })]), failed([req({ method: "GET", outcome: "error" })])]).toEqual([true, true, true]);
    expect([failed([]), failed([req({})]), failed([req({ outcome: "error", cause: "refused" })]), failed([req({ td: undefined })]), failed([req({ outcome: "error" }), req({ method: "GET", td: undefined })])]).toEqual([false, false, false, false, false]);
  });
  it("a second press on the spot counts too: one that got through is an answer, one that a skip took away is missed", () => {
    const req = (step: number, outcome: string, x: object = {}) => ({ step, t0: 1000 + 140 * (step - 1), td: 1300, method: "POST", outcome, ...x });
    const nothing = (log: object[]) => Probe.prototype.cameToNothing.call({ net: { log } } as never, [{ i: 1, t: 1000 }, { i: 2, t: 1140 }]);
    expect([nothing([req(1, "error")]), nothing([req(1, "error"), req(2, "error")]), nothing([req(1, "error"), req(2, "ok")]), nothing([req(1, "ok"), req(2, "error")]), nothing([req(1, "error"), req(2, "ok", { td: undefined })])]).toEqual([true, true, false, false, false]);
  });
  it("another item is an answer, the same one that says what it does is none", () => {
    expect([another(["oat", "milk", "add"], ["rye", "bread", "add"]), another(["oat", "milk", "add"], ["oat", "milk", "adding"]), another([], ["x"])]).toEqual([true, false, false]);
  });
});

describe("names", () => {
  it("a press is a duplicate when nobody meant it", () => {
    const steps: Partial<Step>[] = [{ i: 0 }, { i: 1, accidental: true, repeatOf: 0 }, { i: 2, again: { of: 0, how: "count" } }];
    const p = { rootUser: (op?: number) => (op === undefined ? undefined : { step: op }), stepOf: (i: number) => steps[i] } as unknown as Probe;
    expect([1, 2, undefined].map((op) => diagnose(p, "press", { op }, 5).label)).toEqual(["duplicate", "expected", undefined]);
    // one that was meant and that the app cannot take twice: that is what a skip prevents
    expect(diagnosisFromOutcome({ trigger: "press", t: 5 } as never, [], [], [], app([]), "skip").diag).toBe("duplicate");
  });
});

describe("the report on second presses", () => {
  const cost: CostBreakdown = { total: 1, area: 0, finalClient: 0, finalServer: 0, relationS: 0, relationFinal: 0, shownErrors: 0, uncaught: 0, wasted: 0, latencyS: 0, blocked: 0 };
  const o = (second: PressAgain[]): Outcome => ({ cost, text: 0, textS: 1, errs: 0, uncaught: 0, sent: 5, steps: [3, 0], asked: {}, ran: {}, why: {}, ms: 1, second });
  const p = (how: PressAgain["how"], gap: number, x: Partial<PressAgain> = {}): PressAgain => ({ step: 1, t: 1, how, gap, on: "button", sent: 1, ...x });
  const v = (name: string, res: Visit["res"]): Visit => ({ app: name, seed: 1, split: "train", chaos: "calm", framework: "react", troubles: [], s: 30, res: res! });
  const vs = [
    v("a", { none: o([p("double", 150), p("count", 300)]), once: o([p("double", 150, { ran: "skip" }), p("count", 300, { ran: "skip" })]) }),
    v("b", { none: o([p("impatient", 1500, { off: true, sent: 0 }), p("own", 2000)]), once: o([p("own", 2000, { ran: "skip" }), p("back", 800, { ran: "hear", moved: true })]) }),
  ];

  it("who meant them, how fast they came, and which meant ones a repair ate, by app", () => {
    expect((["double", "impatient", "own", "count", "retry"] as const).map((how) => accidental({ how }))).toEqual([true, true, false, false, false]);
    expect(presses(vs, "none").join("\n")).toMatch(/\(none\): 3 times in 2 visits; 2 by accident, 1 meant \(within a second: 1 and 1\)[\s\S]*1 met a disabled control, 1 came when the press before had sent nothing/);
    const once = presses(vs, "once").join("\n");
    expect(once).toMatch(/something else stood there in 1/);
    expect(once).toMatch(/asked about 4: kept from the app 100% of the 1 by accident, 67% of the 3 meant \(1 of them steps of their own\)/);
    expect(once).toMatch(/meant presses eaten, by app: a 1, b 1/);
    expect(presses([v("a", { none: o([]) })], "none")).toEqual([]);
    // the plain visits say how many there are; a condition only where it was asked
    expect(report(vs, ["none", "once"], "none").match(/pressed again on the same spot/g)).toHaveLength(2);
  });
});
