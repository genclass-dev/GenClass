// A control pressed again: on purpose (app/again.ts) and by accident, and who decides whether the app hears of it.
import { describe, expect, it } from "vitest";
import { againHow, doubleClick, eagerness, gapsAgain, labelOf, landing, pressedAgain, type AgainHow } from "../src/app/again.js";
import { generateTrajectory, pointCosts } from "../src/gen/trajectory.js";
import { named } from "../src/gen/named.js";
import type { UserStep } from "../src/app/feature.js";
import { REPEAT_PRIOR_BY, idealRepeatSkips, pressedKind, repeatPrior } from "../src/run/latent.js";
import { handledVisit, Presses, question, type Second, type Sent } from "../src/run/presses.js";
import { SWALLOWED, swallowed } from "../src/oracle/cost.js";
import { setSenses } from "../src/run/rt.js";
import { runScenario } from "../src/run/runner.js";
import { Rng } from "../src/rng.js";
import { buildScenario, PAGE_SEEDS } from "../src/world/scenario.js";
import { mini, runBoth, step as bare, testFactory, type MiniOpts } from "./helpers.js";

const step = (t: number, action: string, more: Partial<UserStep> = {}): UserStep => ({ t, feature: "f0", action, ui: { kind: "click", target: `button "${action}"` }, intent: { kind: action, key: `f0.${action}`, mode: "accumulate", accidental: false }, ...more });

describe("presses done again on purpose", () => {
  it("by what the control says it does", () => {
    const how = (n: string, o = {}) => againHow(n, o);
    expect(["inc", "addToCart", "next page", "undo", "bump"].map((n) => how(n))).toEqual(Array(5).fill("count"));
    expect(["toggleLike", "flip", "pin", "mute"].map((n) => how(n))).toEqual(Array(4).fill("back"));
    // nobody means these twice in a second, whatever else the name says
    expect(["placeOrder", "send", "saveNext", "refresh", "checkout"].map((n) => how(n))).toEqual(Array(5).fill(null));
    expect([how("remove", { row: true }), how("remove"), how("anything", { box: true }), how("zzz")]).toEqual(["clear", null, "back", "more"]);
    expect(labelOf('button "Add tea"')).toBe('"Add tea"');
  });

  it("no faster than a finger, and at the pace of what it is for", () => {
    const of = (how: AgainHow) => Array.from({ length: 4000 }, (_, i) => gapsAgain(new Rng(i), how));
    for (const [how, lo, hi] of [["count", 130, 900], ["back", 250, 2000], ["more", 130, 900], ["clear", 280, 1500], ["retry", 900, 6000]] as const) {
      const all = of(how).flat();
      expect(all.length, how).toBeGreaterThan(100);
      expect([Math.min(...all) >= lo, Math.max(...all) <= hi], how).toEqual([true, true]);
      // (no time that many of them share: a network would learn it)
      expect(new Set(all).size, how).toBe(all.length);
    }
    expect(Math.max(...of("count").map((x) => x.length))).toBe(4);
    expect(Math.max(...of("back").map((x) => x.length))).toBe(1);
    // (most of the time nobody does)
    expect(of("back").filter((x) => x.length).length / 4000).toBeLessThan(0.12);
    expect(new Set(Array.from({ length: 50 }, (_, i) => eagerness(new Rng(i)))).size).toBe(3);
  });

  it("a session keeps its own steps; nobody presses again just before he goes on, or anew within an instant", () => {
    const steps = [step(0, "inc"), step(700, "flip"), step(1000, "flip"), step(9000, "pay"), step(9100, "pay", { intent: { kind: "pay", key: "f0.pay", mode: "accumulate", accidental: true } })];
    let again = 0;
    for (let i = 0; i < 300; i++) {
      const out = pressedAgain(steps, new Rng(i));
      // 300 ms after the first, a second flip is no new errand
      expect(out.filter((s) => !s.again)).toEqual(steps.filter((_, j) => j !== 2));
      for (const s of out.filter((x) => x.again)) {
        again++;
        expect(s.intent.accidental).toBe(false);
        if (s.action === "inc") expect(s.t).toBeLessThanOrEqual(600);
        if (s.action === "pay") expect([s.when, s.again]).toEqual(["failed", "retry"]);
      }
    }
    expect(again).toBeGreaterThan(30);
  });

  it("one control has one hand: nothing is meant sooner than a finger can, whichever part of the app asks, by key too", () => {
    const by = (s: UserStep, feature: string, target: string, kind: UserStep["ui"]["kind"] = "click"): UserStep => ({ ...s, feature, ui: { kind, target } });
    const steps = [by(step(0, "refresh"), "f0", `button "Reload"`), by(step(2, "refresh"), "f1", `button "Reload"`), by(step(5000, "inc"), "f0", `button "+"`, "key"), by(step(5014, "inc"), "f1", `button "+"`, "key"), by(step(5200, "inc"), "f1", `button "+"`, "key")];
    for (let i = 0; i < 50; i++) expect(pressedAgain(steps, new Rng(i)).filter((s) => !s.again).map((s) => s.t)).toEqual([0, 5000, 5200]);
    for (let seed = PAGE_SEEDS; seed < PAGE_SEEDS + 100; seed++) {
      const last = new Map<string, number>();
      for (const s of buildScenario(seed).steps.filter((x) => x.ui.kind !== "type" && x.ui.value !== "scroll")) {
        if (!s.intent.accidental) expect(s.t - (last.get(s.ui.target) ?? -Infinity), `${seed} ${s.ui.target}`).toBeGreaterThanOrEqual(130);
        last.set(s.ui.target, s.t);
      }
    }
  });

  it("programs below PAGE_SEEDS have none; from there on there are about as many as presses by accident", () => {
    for (let seed = 1; seed <= 200; seed++) expect(buildScenario(seed).steps.some((s) => s.again)).toBe(false);
    let meant = 0;
    let slips = 0;
    for (let seed = PAGE_SEEDS; seed < PAGE_SEEDS + 300; seed++) {
      const scn = buildScenario(seed);
      expect(scn.steps.map((s) => s.t)).toEqual(scn.steps.map((s) => s.t).sort((a, b) => a - b));
      const last = new Map<string, number>();
      for (const s of scn.steps) {
        const quick = s.t - (last.get(s.ui.target) ?? -Infinity) <= 1000 && s.when !== "failed";
        if (s.ui.kind === "click" && quick) s.intent.accidental ? slips++ : meant++;
        last.set(s.ui.target, s.t);
      }
    }
    expect(slips).toBeGreaterThan(200);
    expect(meant / slips).toBeGreaterThan(0.5);
    expect(meant / slips).toBeLessThan(3);
  });

  it("the hidden intent of a repeat goes by what was pressed too", () => {
    expect([pressedKind(step(0, "inc")), pressedKind(step(0, "flip")), pressedKind(step(0, "pay")), pressedKind(step(0, "remove", { args: { item: 3 } }))]).toEqual(["count", "back", "once", "once"]);
    expect(repeatPrior(300, "count")!).toBeLessThan(repeatPrior(300, "once")!);
    for (const t of Object.values(REPEAT_PRIOR_BY)) expect(t.map(([g]) => g)).toEqual([100, 130, 200, 300, 400, 500, 700, 1000, 2000, 3000]);
    const skips = (action: string) => {
      let n = 0;
      for (let salt = 1; salt <= 300; salt++) if (idealRepeatSkips([step(1000, action), step(1300, action)], { k: -1, salt, t: 5000 }, true).get(1)) n++;
      return n / 300;
    };
    expect(skips("inc")).toBeLessThan(0.25);
    expect(skips("pay")).toBeGreaterThan(0.6);
    // the first one failed: the ideal visitor never needs this one
    expect(idealRepeatSkips([step(1000, "pay"), step(2500, "pay", { when: "failed" })], { k: -1, salt: 1, t: 5000, fired: [1] }, true).has(1)).toBe(false);
  });
});

describe("times", () => {
  it("a double click takes 45 to 500 ms, and no time is there more often than others", () => {
    for (const slow of [false, true]) {
      const all = Array.from({ length: 5000 }, (_, i) => doubleClick(new Rng(i), slow));
      expect([Math.min(...all) >= 45, Math.max(...all) <= 500, new Set(all).size]).toEqual([true, true, all.length]);
      const mean = all.reduce((a, b) => a + b, 0) / all.length;
      expect(Math.abs(mean - (slow ? 225 : 157))).toBeLessThan(12);
    }
  });
  it("a key that is held down: half a second, then 30 a second, before the next step; a stepper's are meant", () => {
    const key = (t: number, action: string, target: string) => step(t, action, { ui: { kind: "key", target, value: "Enter" } });
    const of = (action: string, target: string) => Array.from({ length: 2000 }, (_, i) => pressedAgain([key(1000, action, target), step(1700, "open")], new Rng(i)).filter((s) => s.held)).filter((l) => l.length);
    const [save, plus] = [of("save", 'button "Save"'), of("inc", 'button "+"')];
    for (const l of [save, plus]) {
      expect(Math.abs(l.length / 2000 - 0.04)).toBeLessThan(0.015);
      for (const h of l) h.forEach((s, i) => expect(s.t).toBeCloseTo(1500 + 33 * i));
      expect(Math.max(...l.flat().map((s) => s.t))).toBeLessThan(1600);
    }
    expect([save.flat().every((s) => s.intent.accidental && !s.again), plus.flat().every((s) => !s.intent.accidental && s.again === "count")]).toEqual([true, true]);
    expect(Array.from({ length: 500 }, (_, i) => pressedAgain([step(1000, "save")], new Rng(i)).filter((s) => s.held)).flat()).toEqual([]);
  });
});

describe("where a press lands", () => {
  const box = { x: 100, y: 50, w: 60, h: 20 };
  const far = (touch: boolean, last?: { x: number; y: number } | null, gap?: number) =>
    Array.from({ length: 2000 }, (_, i) => landing(new Rng(i), touch, box, last, gap)).map((p) => Math.hypot(p.x - (last ?? box).x, p.y - (last ?? box).y)).sort((a, b) => a - b);
  it("a mouse that presses again lies still, a finger comes down anew, and who comes back later may aim anew", () => {
    const last = { x: 90, y: 55 };
    const [mouse, finger, own, first] = [far(false, last, 200), far(true, last, 200), far(false, last, 3000), far(false)];
    // (the more time, the more often: that is all the hand tells)
    const anew = [300, 1000, 2000].map((gap) => far(false, last, gap).filter((d) => d > 4).length / 2000);
    expect([anew[0], anew[1]! > 0.08 && anew[1]! < 0.2, anew[2]! > 0.25 && anew[2]! < 0.42]).toEqual([0, true, true]);
    expect([mouse[600], own[300], mouse[1999]! < 4]).toEqual([0, 0, true]);
    expect(finger[1000]).toBeGreaterThan(3);
    expect(finger[1900]).toBeLessThan(12);
    expect(own[1800]).toBeGreaterThan(8);
    expect([first[1000]! > 4, first[1999]! <= Math.hypot(24, 8)]).toEqual([true, true]);
  });
});

describe("the world's own look at second presses", () => {
  const El = (name: string) => ({ closest: () => null, getAttribute: () => name, textContent: name });
  const setup = (say: "hear" | "skip" = "hear") => {
    const w = { t: 0, sent: [] as Sent[], asked: [] as Second[], heard: null as ((e: Event) => void) | null, id: 0 };
    const p = new Presses({ addEventListener: (_t, fn) => void (w.heard = fn) }, { now: () => w.t, sent: (op) => (op % 2 ? w.sent : []), decide: (s) => (w.asked.push(s), say) });
    const press = (t: number, el: object, x = 100, detail = 1) => {
      w.t = t;
      p.user((w.id += 2) - 1);
      let stopped = false;
      w.heard!({ target: el, clientX: x, clientY: 50, detail, stopImmediatePropagation: () => (stopped = true), preventDefault: () => undefined } as unknown as Event);
      return !stopped;
    };
    return { w, press };
  };
  const out = (o: Partial<Sent> = {}): Sent => ({ t0: 1, write: true, failed: false, ...o });

  it("asks about the same control, or what stands in its place, soon after a press that sent something", () => {
    const [a, b] = [El("Save"), El("Remove")];
    const { w, press } = setup();
    press(0, a);
    press(100, a); // nothing was sent
    w.sent = [out()];
    press(200, a);
    press(300, b, 105);
    press(400, a, 300); // somewhere else
    press(4000, a, 300); // much later
    w.sent = [out({ failed: true, td: 4100 })];
    press(4200, a, 300); // it failed: they try again
    expect(w.asked.map((s) => [s.gap, s.same, s.name])).toEqual([[100, "element", "Save"], [100, "place", "Remove"]]);
    expect(question(w.asked[0]!)).toMatchObject({ trigger: "press", subject: { kind: "press", op: 5, first: 1 }, questions: { action: { criteria: { hear: expect.any(String), skip: expect.any(String) } } } });
  });

  it("who presses again after a skip is heard, and that control is left alone; much later it is a new errand", () => {
    const a = El("Save");
    const { w, press } = setup("skip");
    w.sent = [out()];
    expect([press(0, a), press(100, a), press(200, a), press(900, a), press(1000, a)]).toEqual([true, false, false, true, true]);
    const b = El("Send");
    expect([press(20_000, b), press(20_100, b), press(30_000, b), press(30_100, b)]).toEqual([true, false, true, false]);
  });
});

// (whoever asks: the library, or the stand-in for one that does not know the trigger yet)
describe("in a visit", () => {
  const seed = PAGE_SEEDS + 7;
  /** The runtime with the senses of its Reflex chunk, as the generator loads it. */
  const chunk = async () => {
    // (by its path: the sim compiles without the runtime's types)
    setSenses(await import(new URL("../../packages/runtime/src/reflex/senses.ts", import.meta.url).pathname));
    return testFactory();
  };

  it("asks at once and in the same task, never in the ideal run; a skipped press never reaches the app", async () => {
    const { factory, name } = await chunk();
    if (name !== "real") return;
    const scn = buildScenario(seed);
    const { ideal, base } = await runBoth(scn, factory);
    expect(ideal.decisions).toEqual([]);
    const d = base.decisions.find((x) => x.trigger === "press" && x.actions.includes("skip"))!;
    expect([d.actions, d.chosen, d.subject.how]).toEqual([["hear", "skip"], "hear", "intent"]);
    expect(["duplicate", "expected"]).toContain(d.diagnosis);
    expect(named({ trigger: d.trigger, actions: d.actions, features: d.features }, ["press/skip"])).toBe(true);
    const cut = await runScenario(scn, { ideal: false, factory, forced: new Map([[d.k, "skip"]]), fpUpTo: d.k });
    setSenses({});
    expect(cut.decisions.find((x) => x.k === d.k)?.fp).toBe(base.decisions.find((x) => x.k === d.k)?.fp);
    // (its requests are there without a skip, and not with one)
    const sent = (r: typeof base) => r.know.ops.filter((op) => op.intent === d.subject.ref).length;
    expect([sent(base) > 0, sent(cut)]).toEqual([true, 0]);
  });

  it("a visit as with a good network: what nobody meant is kept from the app, but for some in a recorded one; in a counterfactual one only after its own decision", async () => {
    const { factory, name } = await chunk();
    if (name !== "real") return;
    // what presses that nobody meant made the app send
    const sent = (r: Awaited<ReturnType<typeof runScenario>>) => r.know.ops.filter((op) => r.know.getIntent(op.intent)?.accidental).length;
    const n = { plain: 0, base: 0, cut: 0, late: 0, skip: 0, slips: 0, meant: 0 };
    for (let s = seed; s < seed + 12; s++) {
      const scn = buildScenario(s);
      const run = (o: object) => runScenario(scn, { ideal: false, factory, ...o });
      const base = await run({ handled: true, record: true });
      for (const d of base.decisions.filter((x) => x.trigger === "press" && x.actions.includes("skip"))) {
        if (d.diagnosis === "duplicate") n.slips++, (n.skip += +(d.chosen === "skip"));
        else n.meant++, expect(d.chosen).toBe("hear");
      }
      n.base += sent(base);
      n.plain += sent(await run({}));
      n.cut += sent(await run({ handled: true, fpUpTo: -1 }));
      n.late += sent(await run({ handled: true, fpUpTo: 1e9 }));
    }
    setSenses({});
    expect(n.meant).toBeGreaterThan(5);
    expect(n.skip / n.slips).toBeGreaterThan(0.7);
    expect(n.late).toBe(n.plain);
    expect(n.cut).toBeLessThanOrEqual(n.base);
    expect(n.cut).toBeLessThan(n.plain / 2);
  });

  it("half of the visits are made so, and most when only presses are labelled", () => {
    const share = (triggers?: string[]) => Array.from({ length: 1000 }, (_, i) => handledVisit(new Rng(i), triggers)).filter(Boolean).length / 1000;
    for (const t of [["press/skip"], ["press"]]) expect(Math.abs(share(t) - 0.7)).toBeLessThan(0.06);
    for (const t of [undefined, [], ["press/skip", "failure"]]) expect(Math.abs(share(t) - 0.5)).toBeLessThan(0.06);
  });

  it("the library is asked about whatever is pressed and sends something: buttons, forms, switches and keys", async () => {
    const { factory, name } = await chunk();
    if (name !== "real") return;
    const asked: Record<string, number> = {};
    // (no checkbox: the only one in these visits that is pressed twice so fast asks the server for something, and then nobody is
    // asked; one that saves is in the runtime's test/browser/press)
    const all = ["click button", "submit button", "key button", "change switch"];
    for (let s = seed; s < seed + 5000 && all.some((k) => !asked[k]); s++) {
      const scn = buildScenario(s);
      // (only visits with a quick second press of a kind that is still missing)
      const kindOf = (x: UserStep) => `${x.ui.kind} ${/^\w+/.exec(x.ui.target)}`;
      if (!scn.steps.some((x, i) => all.includes(kindOf(x)) && !asked[kindOf(x)] && scn.steps.some((y, j) => j < i && y.ui.target === x.ui.target && x.t - y.t < 300))) continue;
      const r = await runScenario(scn, { ideal: false, factory, record: true });
      for (const d of r.decisions.filter((x) => x.trigger === "press")) {
        const it = r.know.getIntent(d.subject.ref);
        const st = scn.steps[it!.step!]!;
        expect(st.intent.accidental).toBe(it!.accidental);
        asked[kindOf(st)] = (asked[kindOf(st)] ?? 0) + 1;
      }
    }
    setSenses({});
    expect(all.filter((k) => !asked[k])).toEqual([]);
  }, 60_000);

  it("a request that is still on its way is no failure, however long it takes: nobody tries again because of it", async () => {
    const { factory } = await testFactory();
    const buy = (t: number, more = {}): UserStep => ({ ...bare(t, "save", { kind: "submit", target: 'button "Save"' }, { key: "f0.save", mode: "replace" }), ...more });
    const ran = async (o: MiniOpts) => (await runScenario(mini("form", {}, o), { ideal: false, factory, record: true })).firedSteps;
    const steps = [buy(1000), buy(5000, { when: "failed", again: "retry" })];
    expect(await ran({ steps, latency: () => 20_000 })).not.toContain(1);
  });

  it("a skip costs what the second press would have brought: nothing, or the write that the first one failed to make", async () => {
    const { factory, name } = await chunk();
    if (name !== "real") return;
    const title = step(500, "field", { ui: { kind: "type", target: 'input "Title"', value: "Oat" }, intent: { kind: "edit", key: "f0.title", mode: "replace", accidental: false }, args: { field: "title", value: "Oat" } });
    const press = (t: number, x: Partial<UserStep> = {}, accidental = false) => step(t, "submit", { ui: { kind: "submit", target: 'button "Save"' }, intent: { kind: "create", key: "f0.create", mode: "accumulate", accidental }, ...x });
    const spec = { disable: false, idemKey: false, retry: "none", timeoutMs: 0, optimistic: false, onSuccess: "append", countField: false, onError: "show", fields: [{ name: "title", kind: "text", lo: 0, hi: 0, dec: 0 }], seed: [] };
    /** The writes of a double click whose server is down until `up`, heard and skipped, and what each way costs. */
    const cost = async (up: number, retry: boolean) => {
      const steps = [title, press(1000), press(1160, { repeatOf: 1 }, true), ...(retry ? [press(3500, { when: "failed", again: "retry" })] : [])];
      const scn = { ...mini("form", spec, { steps, latency: (m) => (m === "POST" ? 800 : 80), outages: [{ start: 900, end: up, endpoints: "*", mode: "503" }], duration: 9000 }), seed };
      const { ideal, base } = await runBoth(scn, factory);
      const { costs, results } = await pointCosts(scn, ideal, base, base.decisions.find((d) => d.trigger === "press")!, factory, 1);
      const sent = (a: string) => results[a]!.know.ops.filter((o) => o.method === "POST").map((o) => `${o.t0} ${o.outcome}`);
      return { more: costs.skip![0]! - costs.hear![0]!, hear: sent("hear"), skip: sent("skip") };
    };
    const [fine, once, never, both] = [await cost(900, true), await cost(1400, true), await cost(1400, false), await cost(2000, true)];
    setSenses({});
    expect([fine.hear, fine.skip]).toEqual([["1000 ok", "1160 ok"], ["1000 ok"]]);
    expect(fine.more).toBeLessThan(-10);
    // heard, it got through, and nobody tries again. Skipped, the visitor has to notice; who does not has lost it
    expect([once.hear, once.skip]).toEqual([["1000 http-error", "1160 ok"], ["1000 http-error", "3500 ok"]]);
    expect(once.more).toBeGreaterThan(1);
    expect([never.hear, never.skip]).toEqual([["1000 http-error", "1160 ok"], ["1000 http-error"]]);
    expect(never.more).toBeGreaterThan(20);
    expect([both.hear, both.skip]).toEqual([["1000 http-error", "1160 http-error", "3500 ok"], ["1000 http-error", "3500 ok"]]);
    expect(both.more).toBeLessThan(0);
  });

  it("a press that was meant costs what it would have asked for, when it is swallowed, and one more", async () => {
    const parts = { total: 0, area: 0, finalClient: 0, finalServer: 0, relationS: 0, relationFinal: 0, shownErrors: 0, uncaught: 0, wasted: 0, latencyS: 0 };
    const hear = { ...parts, total: 2.4, area: 0.4, shownErrors: 1, latencyS: 2 };
    const skip = { ...parts, total: 0.4, area: 0.4 };
    // heard: an error and two seconds. Not to have them is no gain
    expect(swallowed(skip, hear).total).toBeCloseTo(2.4 + SWALLOWED);
    // what the page and the server are left with counts as before, and what skipping costs more is not given back
    expect(swallowed({ ...skip, total: 1.9, shownErrors: 1 }, { ...parts, total: 5, finalServer: 5 }).total).toBeCloseTo(1.9 + SWALLOWED);
    const { factory, name } = await chunk();
    if (name !== "real") return;
    const n = { meant: 0, slips: 0 };
    for (let s = seed; s < seed + 25; s++) {
      const r = await generateTrajectory(s, { factory, runtimeName: name, maxPoints: 3, askRows: false, testKeep: 1, exploreScale: 1, mode: "gold", triggers: ["press/skip"] } as never);
      for (const { meta } of r.rows as unknown as { meta: { diag_why: string; cost_parts: Record<string, { swallowed?: number }> } }[]) {
        const meant = meta.diag_why.startsWith("meant");
        n[meant ? "meant" : "slips"]++;
        expect([meta.diag_why, (meta.cost_parts.skip!.swallowed ?? 0) >= SWALLOWED, meta.cost_parts.hear!.swallowed]).toEqual([meta.diag_why, meant, undefined]);
      }
    }
    setSenses({});
    expect(Math.min(n.meant, n.slips)).toBeGreaterThan(3);
  }, 60_000);

  it("makes rows with both actions, by replay as for every other decision", async () => {
    const { factory, name } = await chunk();
    if (name !== "real") return;
    const r = await generateTrajectory(seed, { factory, runtimeName: name, maxPoints: 3, askRows: false, testKeep: 1, exploreScale: 1, mode: "gold", triggers: ["press/skip"] } as never);
    setSenses({});
    expect(r.drops["prefix-mismatch"]).toBeUndefined();
    expect(r.rows.length).toBeGreaterThan(0);
    for (const x of r.rows) {
      expect(Object.keys((x.questions.action as { criteria: object }).criteria).sort()).toEqual(["hear", "skip"]);
      expect(x.meta).toMatchObject({ trigger: "press", passive: "hear", tiers: { hear: "passive", skip: "guard" } });
      expect((x.meta as { diag_why?: string }).diag_why).toMatch(/^(accidental-step|meant(-(count|clear|back|more|retry))?)$/);
    }
  });

  it("is offered in whole visits too: a model with senses is asked about what only it can choose", async () => {
    const { factory, name } = await chunk();
    if (name !== "real") return;
    const offered = async (senses: boolean, late = true) => {
      const all = new Set<string>();
      const now = (r: { trigger: string; questions: Record<string, { criteria?: object }> }) => (r.trigger === "press" && Object.keys(r.questions.action?.criteria ?? {}).forEach((a) => all.add(a)), null);
      const model = { status: { state: "ready", model: "m" }, ready: () => Promise.resolve(), senses, now, evaluate: async () => ({}) };
      for (let s = seed; s < seed + 6; s++) await runScenario(buildScenario(s), { ideal: false, factory, visit: { model, mode: "heal", late } } as never);
      return [...all].sort();
    };
    const got = [await offered(true), await offered(false), await offered(true, false)];
    setSenses({});
    expect(got).toEqual([["hear", "skip"], [], []]);
  }, 60_000);
});
