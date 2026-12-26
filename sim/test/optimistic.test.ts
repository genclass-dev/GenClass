// Changes shown before they are saved (src/app/features/optimistic.ts), what a page shows though it was not saved
// (src/oracle/shown.ts), and what listens to the page being shown again (src/app/features/onshow.ts).

import { describe, expect, it } from "vitest";
import { FAILS, LEAVES, type Fail } from "../src/app/features/optimistic.js";
import type { Item } from "../src/net/server.js";
import { runCost } from "../src/oracle/cost.js";
import { pressVerdict, unsaved } from "../src/oracle/shown.js";
import { runScenario, type RunResult } from "../src/run/runner.js";
import { buildScenario, PAGE_SEEDS } from "../src/world/scenario.js";
import type { RuntimeFactory } from "../src/run/rt.js";
import { mini, step, testFactory } from "./helpers.js";

const press = (t: number, action = "flip", item = 0, ui: Partial<Parameters<typeof step>[2]> = {}, args = {}) => step(t, action, { kind: "click", target: `button "${action}"`, ...ui }, { key: `f0.${action}.${item}` }, { item, ...args });

interface Visit {
  base: RunResult;
  ideal: RunResult;
  s: { id: string; store: string; f: { list: string; note: string }; field: string; rows: Item[]; name: string };
  row(r: RunResult, i?: number): Item;
  /** What the page shows and the server does not have, at the end. */
  off(r: RunResult): string[];
}

/** A page with rows; saves fail from 1000 to `until` ms; `nudge`: the page is told at that time that it is shown (it always was). */
async function visit(kind: string, patch: Record<string, unknown>, o: { steps?: ReturnType<typeof press>[]; until?: number; slow?: number; nudge?: number; also?: [string, Record<string, unknown>] } = {}): Promise<Visit> {
  const { factory } = await testFactory();
  const scn = mini(kind, { look: "words", way: "patch", echo: false, after: false, guard: false, busy: "none", ripple: false, say: "alert", sayMs: 1e6, total: false, refuse: { status: 403, every: 0, limit: 1e9 }, show: { how: "none", staleMs: 0 }, resync: false, latest: false, fail: "item", ...patch }, { steps: o.steps ?? [press(1200)], duration: 9000 });
  const s = scn.features[0]!.spec as Visit["s"] & { itemPath: string; listPath: string };
  scn.net.outages = [{ start: 1000, end: o.until ?? 5000, endpoints: ["PATCH", "POST", "DELETE", "PUT"].flatMap((m) => [`${m} ${s.itemPath}`, ...(m === "POST" ? [`${m} ${s.listPath}`] : [])]), mode: "500" } as never];
  if (o.slow) scn.net.slow = [{ start: 1000, end: 9000, endpoints: [`GET ${s.listPath}`], mul: o.slow }];
  let G: { document: EventTarget } | undefined;
  const mine: RuntimeFactory = (x) => {
    G = x.global as unknown as typeof G;
    return factory(x);
  };
  if (o.nudge) scn.external = [{ t: o.nudge, feature: "f0", desc: "", apply: () => void G?.document.dispatchEvent(new Event("visibilitychange", { bubbles: true })) }];
  const ideal = await runScenario(scn, { ideal: true, serverTimeline: true });
  const base = await runScenario(scn, { ideal: false, factory: mine, record: true });
  expect([ideal.internalErrors, base.internalErrors]).toEqual([[], []]);
  return {
    base, ideal, s,
    row: (r, i = 0) => (r.final[s.store] as Record<string, Item[]>)[s.f.list]![i]!,
    off: (r) => (r.snapshots.at(-1)!.state[`~${s.id}`] as { unsaved: string[]; told: string[] } | undefined) ? Object.values(r.snapshots.at(-1)!.state[`~${s.id}`] as Record<string, string[]>).flat() : [],
  };
}
const saved = (v: Visit, r: RunResult, i = 0) => Object.values(r.server.collections[`${v.s.id}:rows`]!)[i] as Item;

describe("a save that fails", () => {
  it.each(FAILS.map((x) => [x] as const))("%s", async (fail: Fail) => {
    const v = await visit("optflag", { fail });
    const was = v.s.rows.length > 0; // row 0 begins as yes (features/optimistic.ts `first`)
    expect(was).toBe(true);
    expect(v.row(v.ideal)[v.s.field]).toBe(false);
    expect(v.off(v.ideal)).toEqual([]);
    const shown = v.row(v.base)[v.s.field];
    const has = saved(v, v.base)[v.s.field];
    if (LEAVES.has(fail)) {
      expect([shown, has]).toEqual([false, true]);
      expect(v.off(v.base).length).toBe(1);
    } else {
      expect(shown).toBe(has);
      expect(v.off(v.base)).toEqual([]);
      expect(has).toBe(!(fail === "outbox" || fail === "retry")); // these two get it saved after all
    }
  });

  it("a change left on the page costs more than one that was read again, though the ideal page shows the change too", async () => {
    const app = { fail: "nothing", show: { how: "visible", staleMs: 0 } };
    const left = await visit("optflag", app);
    const read = await visit("optflag", app, { nudge: 3000 });
    expect(left.off(left.base).length).toBe(1);
    expect(read.off(read.base)).toEqual([]);
    const cost = (v: Visit) => runCost(v.base, v.ideal, 0, 9000, true);
    expect(cost(read).area).toBeLessThan(cost(left).area - 1);
    expect(cost(read).finalClient).toBeLessThan(cost(left).finalClient);
  });

  it("an answer read before the next press takes that press off the page and is named stale; one read after it is not", async () => {
    const found: Record<string, number> = {};
    for (const wait of [40, 80, 120, 160, 200, 260, 320, 400, 2500]) {
      const v = await visit("optflag", { fail: "item", after: true }, { steps: [press(1200, "flip", 0), press(1200 + wait, "flip", 1)], until: 1000 });
      const list = (x: { state: Record<string, unknown> } | undefined) => ((x?.state[v.s.store] as Record<string, Item[]> | undefined)?.[v.s.f.list] ?? [])[1]?.[v.s.field];
      for (const w of v.base.know.writes.filter((w) => w.role === "refetch")) {
        const taken = list(v.base.snapshots.filter((x) => x.t < w.t).at(-1)) === true && list(v.base.snapshots.filter((x) => x.t <= w.t + 5).at(-1)) === false;
        expect([wait, w.diag]).toEqual([wait, taken ? "stale" : "expected"]);
        found[w.diag!] = (found[w.diag!] ?? 0) + 1;
      }
    }
    expect(found.stale).toBeGreaterThan(0);
    expect(found.expected).toBeGreaterThan(9);
  });

  it.each([["changed", "optflag", press(1200), press(1480, "flip", 1)], ["added", "optlist", press(1200, "rename", 0, { kind: "change", value: "other" }, { text: "other" }), press(1480, "add", 0, { kind: "submit" }, { text: "new one" })]] as const)("so is one that comes when the row %s since is saved already", async (_n, kind, first, second) => {
    // (the list is read from 1320 to 1700 ms; the second save goes from 1480 to 1600)
    const names = async (more: ReturnType<typeof press>[]) => (await visit(kind, { fail: "item", after: true }, { steps: [first, ...more], until: 1000, slow: 5 })).base.know.writes.filter((w) => w.role === "refetch").map((w) => w.diag);
    expect(await names([])).toEqual(["expected"]);
    expect(await names([second])).toEqual(["stale", "expected"]);
  });

  it("an app that leaves out what was read before the last change never takes a press off the page, and ends with the server's list", async () => {
    // (`after` false: only the save that failed has the list read; the second press falls into that or its save does)
    for (const [until, after] of [[1000, true], [1700, true], [1400, false]] as const)
      for (const wait of [40, 120, 200, 280, 400, 440]) {
        const v = await visit("optflag", { fail: "reread", after, latest: true }, { steps: [press(1200, "flip", 0), press(1200 + wait, "flip", 1)], until, slow: 5 });
        expect(v.base.know.writes.filter((w) => w.diag === "stale")).toEqual([]);
        expect(v.off(v.base)).toEqual([]);
        for (const i of [0, 1]) expect([until, wait, i, v.row(v.base, i)[v.s.field]]).toEqual([until, wait, i, saved(v, v.base, i)[v.s.field]]);
        expect(v.base.know.writes.filter((w) => w.role === "refetch").length).toBeGreaterThan(0);
      }
  });

  it("rows added, removed and renamed go back one by one, whatever was done to others meanwhile", async () => {
    const steps = [press(1200, "add", 0, { kind: "submit" }, { text: "new one" }), press(1300, "remove", 1), press(1400, "rename", 0, { kind: "change", value: "other" }, { text: "other" })];
    const v = await visit("optlist", { fail: "late" }, { steps });
    const names = (r: RunResult) => ((r.final[v.s.store] as Record<string, Item[]>)[v.s.f.list]!).map((x) => x[v.s.name]);
    expect(names(v.base).sort()).toEqual(v.s.rows.map((x) => x[v.s.name]).sort());
    expect(names(v.ideal)).toContain("new one");
    expect(v.off(v.base)).toEqual([]);
    const kept = await visit("optlist", { fail: "unchecked" }, { steps });
    expect(kept.off(kept.base).length).toBe(3);
  });
});

describe("a server that says no", () => {
  it("says it in the ideal run too, and there the page tells the truth", async () => {
    // (every 4th row, from the second on, may not be changed)
    const refuse = { status: 403, every: 4, limit: 1e9 };
    const steps = [press(6000, "flip", 1)];
    const good = await visit("optflag", { refuse, fail: "item" }, { steps });
    const bad = await visit("optflag", { refuse, fail: "nothing" }, { steps });
    for (const v of [good, bad]) expect(v.row(v.ideal, 1)[v.s.field]).toBe(saved(v, v.ideal, 1)[v.s.field]);
    expect(good.row(good.base, 1)).toEqual(good.row(good.ideal, 1));
    expect(bad.row(bad.base, 1)[bad.s.field]).not.toBe(bad.row(bad.ideal, 1)[bad.s.field]);
    expect(runCost(good.base, good.ideal, 0, 9000, true).area).toBeLessThan(0.3);
    expect(runCost(bad.base, bad.ideal, 0, 9000, true).area).toBeGreaterThan(1);
    expect(good.ideal.shownErrors).toBe(1);
  });
});

describe("being told that the page is shown again", () => {
  it.each([["none", 0, false], ["query", 0, true], ["query", 60000, false], ["swr", 0, true], ["visible", 0, true], ["focus", 0, false]] as const)("%s (data may be %i ms old): reads again %s", async (how, staleMs, reads) => {
    const v = await visit("optflag", { fail: "message", show: { how, staleMs } }, { nudge: 6500 });
    const n = v.base.know.ops.filter((o) => o.role === "refetch").length;
    expect(n).toBe(reads ? 1 : 0);
    expect(v.off(v.base).length).toBe(reads ? 0 : 1);
  });

  it.each([["remembers", false], ["plays", true], ["flips", true]] as const)("a video that %s starts by it: %s", async (video, starts) => {
    const playing = async (nudge?: number) => {
      const v = await visit("watcher", { video, element: true, track: true, banner: "away" }, { steps: [], ...(nudge ? { nudge } : {}) });
      return { ...(v.base.final[v.s.store] as { playing: boolean; banner: boolean }), sent: v.base.netLog.length };
    };
    expect(await playing()).toEqual({ playing: false, banner: false, sent: 0 });
    // (a greeting after an absence is not said to somebody who was here; a visit counter counts one more)
    expect(await playing(3000)).toEqual({ playing: starts, banner: false, sent: 1 });
  });
});

describe("what only looks like it", () => {
  it("a panel that a press opens stays open when the request that counts it fails", async () => {
    const v = await visit("panel", {}, { steps: [press(1200, "open")] });
    expect((v.base.final[v.s.store] as { open: string }).open).toBe(String(v.row(v.base).id));
    expect(v.base.final).toEqual(v.ideal.final);
  });
  it("a form keeps what was typed when it was not saved, and says so", async () => {
    const steps = [press(1100, "type", 0, { kind: "type", value: "hello" }), press(1200, "save")];
    const form = (v: Visit, r: RunResult) => (r.final[v.s.store] as { form: unknown }).form;
    const v = await visit("saveform", { fail: "message" }, { steps });
    expect(form(v, v.base)).toEqual({ text: "hello", state: "failed" });
    expect(form(v, v.ideal)).toEqual({ text: "hello", state: "saved" });
    expect(v.off(v.base)).toEqual([]);
    const lies = await visit("saveform", { fail: "unchecked" }, { steps });
    expect(form(lies, lies.base)).toEqual({ text: "hello", state: "saved" });
    expect(lies.off(lies.base)).toEqual(["form"]);
  });
});

describe("the name of a change that stands though its save failed", () => {
  const name = async (fail: Fail, passive = true, after = 120) => {
    const v = await visit("optflag", { fail });
    const op = v.base.know.ops.find((o) => o.role === "save")!;
    return pressVerdict(v.base.know, v.base.snapshots, op, op.tEnd! + after, passive);
  };
  it("is trouble where the app leaves it, and expected where the app takes it back, waits or tries again", async () => {
    const got = Object.fromEntries(await Promise.all(FAILS.map(async (f) => [f, await name(f)] as const)));
    for (const f of FAILS) expect([f, got[f]]).toEqual([f, LEAVES.has(f) ? "inconsistent" : "expected"]);
  });
  it("does not count what something else put right at once as the app's own doing", async () => {
    expect(await name("message", false)).toBe("inconsistent");
    expect(await name("late", false)).toBe("expected"); // (it takes it back itself, later)
    // it is reading again just then: the app's own doing only when nothing else was done
    expect([await name("reread", true, 20), await name("reread", false, 20)]).toEqual(["expected", "inconsistent"]);
  });
  it("compares the items by their values, not the ones on their way", () => {
    const a = [{ id: 1, on: true }, { id: 2, on: true }, { id: 3, on: false }, { id: 4, on: false }];
    const b = [{ id: 1, on: true }, { id: 2, on: false }, { id: 3, on: true }, { id: 9, on: true }];
    expect(unsaved(a, b, ["on"], (id) => id === "3").sort()).toEqual(["2", "4", "9"]);
  });
});

describe("visits of the new kinds", () => {
  it("run without errors and the same each time; nothing is left unsaved in an ideal run", async () => {
    const { factory } = await testFactory();
    let [visits, presses, left] = [0, 0, 0];
    for (let seed = PAGE_SEEDS + 500; visits < 40; seed++) {
      const scn = buildScenario(seed);
      const fs = scn.features.filter((f) => (f.spec as { fail?: Fail }).fail);
      if (!fs.length) continue;
      visits++;
      const ideal = await runScenario(scn, { ideal: true });
      const r = await runScenario(scn, { ideal: false, factory, record: true });
      expect([ideal.internalErrors, r.internalErrors]).toEqual([[], []]);
      for (const f of fs) {
        for (const x of ideal.snapshots) expect((x.state[`~${f.id}`] as { unsaved: string[] } | undefined)?.unsaved ?? []).toEqual([]);
        const saves = r.know.ops.filter((o) => o.feature === f.id && o.role === "save");
        presses += saves.length;
        if (LEAVES.has((f.spec as { fail: Fail }).fail)) left += saves.filter((o) => o.outcome !== "ok").length;
      }
      if (visits <= 5) {
        const again = await runScenario(scn, { ideal: false, factory, record: true });
        expect(JSON.stringify(again.final)).toBe(JSON.stringify(r.final));
        expect(again.decisions.map((d) => d.fp)).toEqual(r.decisions.map((d) => d.fp));
      }
    }
    expect(presses).toBeGreaterThan(200);
    expect(left / presses).toBeLessThan(0.1);
  });
});
