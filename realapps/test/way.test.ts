// The two ways of running every app: the plain stores of a page that hands GenClass nothing behave as GenClass's own, the
// harness hears of them what it would hear from the runtime, and files of both ways are compared like with like.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppManifest } from "../src/shared/manifest.js";
import type { DecisionRec, RunConfig, RunResult } from "../src/shared/types.js";
import payroll from "../apps/rtk-payroll/manifest.js";
import type { Runner } from "../src/harness/browser.js";
import { misnamed, type State } from "../src/harness/cost.js";
import { finishDiagnosis } from "../src/harness/labels.js";
import { generateTrajectory } from "../src/harness/trajectory.js";
import { report, sameEnds, type Outcome, type Visit } from "../src/harness/visitsum.js";
import { devtoolsOf, INSTALLED, sightArg, stateOf, wayOf } from "../src/harness/way.js";
import { diagnose } from "../src/world/diagnose.js";
import { OwnStores, type Changes } from "../src/world/own.js";
import { Probe } from "../src/world/probe.js";

type Heard = [store: string, changes: Changes, proposed: boolean];
/** The apps' shared code as a page of this way loads it. */
async function page(sight: "wired" | "installed" | "bare") {
  vi.resetModules();
  const heard: Heard[] = [];
  const own = new OwnStores((...x) => heard.push(x));
  Object.assign(globalThis, { __RW_WAY__: { sight, devtools: true, own }, __GENCLASS_INIT__: { mode: "observe", model: false, report: "silent", telemetry: false } });
  const { rt } = await import("../apps/_shared/genclass");
  return { rt, own, heard };
}

describe("plain stores", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("do what rt.atom and rt.guard do: the same values, told as often, to as many", async () => {
    const seen: Record<string, unknown[]> = {};
    for (const sight of ["wired", "bare"] as const) {
      const { rt } = await page(sight);
      const log: unknown[] = (seen[sight] = []);
      const a = rt.atom("cart", { n: 0, items: [] as string[] });
      const off = a.subscribe((v) => log.push(["a", structuredClone(v)]));
      a.subscribe(() => {
        throw new Error("one subscriber's own trouble");
      });
      a.subscribe((v) => log.push(["b", v.n]));
      a.set({ n: 1, items: ["x"] });
      a.update((s) => ({ ...s, n: s.n + 1 }));
      a.set((s) => s); // nothing new: still told
      off();
      a.set((s) => ({ ...s, n: 9 }));
      log.push(rt.atom("cart", { n: 5, items: [] }).get()); // one store for each name

      let v = { q: "a" };
      const subs = new Set<() => void>();
      const io = { get: () => v, set: (x: { q: string }) => { v = { q: x.q.trim() }; subs.forEach((f) => f()); }, subscribe: (f: () => void) => { subs.add(f); return () => void subs.delete(f); } };
      const g = rt.guard("box", io);
      g.subscribe((x) => log.push(["g", x.q]));
      g.set({ q: " b " }); // the store keeps what it makes of it
      log.push(g.get());
      io.set({ q: "c" }); // the library writes by itself
      log.push(g.get());
    }
    expect(seen.bare).toEqual(seen.wired);
    expect(seen.bare!.length).toBeGreaterThan(8);
  });

  it("tell the harness of each write what the runtime's hook would say, and what changed by itself apart", async () => {
    const { rt, own, heard } = await page("bare");
    const a = rt.atom("cart", { n: 0, error: null as string | null });
    own.settle();
    a.set((s) => ({ ...s, n: 1, error: "no" }));
    a.set((s) => ({ ...s }));
    expect(heard.map(([s, c, p]) => [s, c.map((x) => [x.path, x.before, x.after]), p])).toEqual([
      ["cart", [["cart.n", 0, 1], ["cart.error", null, "no"]], true],
      ["cart", [], true],
    ]);
    let v = { q: "a" };
    let tell = () => {};
    rt.guard("box", { get: () => v, set: (x) => void (v = x), subscribe: (f) => ((tell = f), () => {}) });
    own.settle();
    v = { q: "b" };
    tell();
    expect(heard.at(-1)).toMatchObject(["box", [{ path: "box.q", before: "a", after: "b" }], false]);
    expect(own.names()).toEqual(["cart", "box"]);
  });
});

describe("React state that no store reaches GenClass by", () => {
  it("is known as the app wrote it at once, and as React shows it when GenClass put something back", async () => {
    const { own, heard } = await page("bare");
    const { heard: hear } = await import("../apps/_shared/react");
    const calls: unknown[] = [];
    const setter = (x: unknown) => void calls.push(x);
    const after = (s: { q: string }, x: { q: string }) => ({ ...s, ...x });
    const first = { q: "a" };
    const set = hear("search", first, setter, after);
    set({ q: "b" });
    set({ q: "c" });
    expect(own.get("search")).toEqual({ q: "c" });
    expect(calls).toEqual([{ q: "b" }, { q: "c" }]); // React gets what the app gave it
    const n = heard.length;
    // a render that has not come so far says nothing new, nor does the one that has
    expect(hear("search", { q: "b" }, setter, after)).toBe(set);
    hear("search", { q: "c" }, setter, after);
    expect(heard.length).toBe(n);
    expect(own.get("search")).toEqual({ q: "c" });
    // the page went back to "b", and the app did not write that
    hear("search", { q: "b" }, setter, after);
    expect(own.get("search")).toEqual({ q: "b" });
    expect(heard.at(-1)).toMatchObject(["search", [{ path: "search.q", before: "c", after: "b" }], false]);
  });
});

const app = (x: Partial<AppManifest>): AppManifest => ({ name: "a", title: "t", framework: "react", libs: ["react"], domain: "d", entry: "main.tsx", integration: "stores", server: { base: "/api", collections: [] }, affordances: [], ...x });

describe("which way a visit runs", () => {
  it("its seed says, for about 60% as installed; one way when asked", () => {
    const n = Array.from({ length: 5000 }, (_, i) => wayOf(98_000_000 + i)).filter((w) => w === "installed").length / 5000;
    expect(Math.abs(n - INSTALLED)).toBeLessThan(0.03);
    expect(wayOf(7)).toBe(wayOf(7, "mixed"));
    expect([wayOf(1, "wired"), wayOf(1, "installed")]).toEqual(["wired", "installed"]);
    expect(sightArg(undefined, "mixed")).toBe("mixed");
    expect(() => sightArg("auto", "mixed")).toThrow(/wired\|installed\|mixed/);
  });

  it("devtools: most Redux apps have them on in production, few Zustand apps, the others have none", () => {
    const share = (libs: string[]) => Array.from({ length: 3000 }, (_, i) => devtoolsOf(i, app({ libs }))).filter(Boolean).length / 3000;
    expect(share(["react", "@reduxjs/toolkit"])).toBeCloseTo(0.7, 1);
    expect(share(["react", "zustand"])).toBeCloseTo(0.3, 1);
    expect(devtoolsOf(1, app({ libs: ["react", "swr"] }))).toBeUndefined();
    expect([app({ libs: ["react", "react-redux"] }), app({}), app({ framework: "vue", libs: ["vue", "pinia"] })].map(stateOf)).toEqual(["redux", "react", "other"]);
  });
});

describe("labels where GenClass named the stores itself", () => {
  const cart = (total: number): State => ({ t: 0, stores: { cart: { items: [{ id: 1, price: 2 }], total } }, dom: [], err: 0 });
  const m = app({ relations: [{ name: "total", fields: ["cart.total", "cart.items"], check: (s: Record<string, any>) => s.cart.total === s.cart.items.length * 2 }] as unknown as AppManifest["relations"] });
  const d = (paths: string[], invariant: string) => ({ k: 0, t: 0, trigger: "inconsistency", diagWhy: "rel-check", subject: { paths, invariant } }) as unknown as DecisionRec;

  it("a broken relation counts when it is about that field, whatever the store is called", () => {
    const [broken, fine] = [[cart(9)], [cart(2)]];
    expect(finishDiagnosis(d(["cart.total"], "cart.total = sum(cart.items)"), m, broken, null)).toBe("inconsistent");
    expect(finishDiagnosis(d(["Cart.state0.total"], "Cart.state0.total = sum(Cart.state0.items)"), m, broken, null)).toBe("inconsistent");
    expect(finishDiagnosis(d(["Cart.state0.shown"], "Cart.state0.shown = Cart.state0.open"), m, broken, null)).toBe("expected");
    expect(finishDiagnosis(d(["Cart.state0.total"], "Cart.state0.total = sum(Cart.state0.items)"), m, fine, null)).toBe("expected");
  });

  it("a spinner is a spinner in a store that was found, too", () => {
    const op = { id: 5, kind: "fetch", start: 100, name: "GET", attempt: 1 };
    const probe = (path: string, wired: boolean) =>
      ({
        wired, own: { names: () => [] }, cfg: { weights: { "search.loading": 0.1 } }, ops: new Map([[5, op]]), userWrites: new Map([[path, [{ t: 200, keys: "*" }]]]), stepsRan: [], subTimes: new Map(),
        writes: new Map([[1, { id: 1, store: "s", paths: [path], t: 300, cause: 5, keys: { [path]: "*" } }]]),
        netsOfChain: () => [{ method: "GET", outcome: "ok" }], rootUser: () => undefined, rootWs: () => undefined, chain: () => [op], stepOf: () => undefined,
      }) as unknown as Probe;
    const why = (path: string, wired: boolean) => diagnose(probe(path, wired), "mutation", { mutation: 1, cause: 5 }, 300).label;
    expect(why("search.loading", true)).not.toBe("stale");
    expect(why("Search.state0.loading", false)).not.toBe("stale");
    expect(why("Search.state0.results", false)).toBe("stale");
    // what a data library's hook says of the query itself
    expect(why("Search.external0.dataUpdatedAt", false)).not.toBe("stale");
    expect(why("Search.external0.data.updatedAt", false)).toBe("stale");
  });
});

/** A page at rest with two requests for the same list, 5 (older) and 6; no press is behind them. */
function seen(sight: "wired" | "installed", weights: Record<string, number>) {
  const cfg = { seed: 1, sight, record: true, weights, forced: [], explore: 0, fpUpTo: -1, modelMs: 0, steps: [] } as unknown as RunConfig;
  const none = {} as never;
  const p = new Probe(none, cfg, { now: 100, schedule: () => {} } as never, { log: [], P: { outages: [] } } as never, { currentInit: () => undefined } as never, none);
  const h = p.hooks();
  for (const id of [5, 6]) {
    h.opCreated({ id, kind: "fetch", name: "GET /api/matches", start: id * 10, attempt: 1 });
    p.netOfOp.set(id, { id, method: "GET", url: "/api/matches", t0: id * 10, td: 100, status: 200, outcome: "ok" } as never);
  }
  let id = 0;
  /** GenClass proposes a write that `cause` makes; its name, asked at once. */
  const write = (cause: number, store: string, ...changes: Changes) => {
    h.mutationProposed({ id: ++id, store, paths: changes.map((c) => c.path), cause, changes });
    return diagnose(p, "mutation", { mutation: id, cause }, 100);
  };
  const delivery = (op: number) => {
    void p.decider().evaluate({ trigger: "delivery", state: {}, questions: {}, subject: { op } });
    return p.decisions.at(-1)!;
  };
  return { p, write, delivery };
}

describe("the name of a write that GenClass found", () => {
  const m = (id: number, score: number) => ({ id, score });
  const hook = (before: unknown, after: unknown) => ({ path: "App.external0", before, after });
  const desk = { pending: [] as number[], notice: "", error: "" };
  const page = { matches: [m(1, 0), m(2, 0)], standings: [] };

  it("one hook with several stores in it (useUnit): only a write to the same record of the same one is a write over it", () => {
    const { write } = seen("installed", { "desk.notice": 0, "desk.error": 0, "desk.pending": 0.1 });
    const newer = { ...page, matches: [m(1, 0), m(2, 3)] };
    write(6, "App", hook([page, desk], [newer, desk]));
    // the older answer: a text of its own, another match, then the match the newer one brought
    expect(write(5, "App", hook([newer, desk], [newer, { ...desk, error: "no", pending: [7] }])).label).toBe("expected");
    expect(write(5, "App", hook([newer, desk], [{ ...newer, matches: [m(1, 1), m(2, 3)] }, desk])).label).toBe("expected");
    expect(write(5, "App", hook([newer, desk], [page, desk]))).toMatchObject({ label: "stale", why: "newer-op-wrote App.external0.0.matches" });
  });

  it("Jotai's [value, store, atom] is the value; a list and a plain value stay what they are", () => {
    const store = {};
    const { write } = seen("installed", { "lunch.notice": 0 });
    const v = (notice: string, items: unknown[]) => [{ notice, items }, store, { init: 0 }];
    write(6, "App", hook(v("", []), v("saved", [m(1, 0)])));
    expect(write(5, "App", hook(v("saved", [m(1, 0)]), v("late", [m(1, 0)]))).label).toBe("expected");
    expect(write(5, "App", hook(v("late", [m(1, 0)]), v("late", []))).label).toBe("stale");

    const { write: list } = seen("installed", {});
    list(6, "App", hook([m(1, 0), m(2, 0)], [m(1, 0), m(2, 5)]));
    expect(list(5, "App", hook([m(1, 0), m(2, 5)], [m(1, 4), m(2, 5)])).label).toBe("expected");
    expect(list(5, "App", hook([m(1, 4), m(2, 5)], [m(1, 4), m(2, 0)])).label).toBe("stale");
    const { write: words } = seen("installed", {});
    words(6, "App", hook(["a", "b"], ["a", "c", "d"]));
    expect(words(5, "App", hook(["a", "c", "d"], ["a", "b", "d"])).label).toBe("stale");
  });

  it("the requests under way that TanStack Query tells of: each is its own", () => {
    const { write } = seen("installed", {});
    const [one, two] = [1000, 1200].map((submittedAt) => ({ submittedAt, status: "pending" }));
    write(6, "Cart", { path: "Cart.external3", before: [one, two], after: [one] });
    expect(write(5, "Cart", { path: "Cart.external3", before: [one], after: [] }).label).toBe("expected");
  });
});

describe("an answer has one name in both ways", () => {
  const list = (n: number) => ({ path: "league.matches", before: [{ id: 1, n: n - 1 }], after: [{ id: 1, n }] });

  it("its first write gives it, and one that changes nothing is none", () => {
    const wired = seen("wired", {});
    wired.write(6, "league", list(1));
    const w = wired.delivery(5);
    wired.write(5, "desk"); // GenClass's own atom tells of a write that puts the same there again
    wired.write(5, "league", list(2));

    const installed = seen("installed", {});
    installed.p.rt = { internals: { ctx: { peek: () => ({ id: now }) } } } as never;
    let now = 6;
    const { own } = installed.p;
    own.add("desk", () => ({ pending: 0 }));
    own.add("league", () => undefined);
    own.write("league", { matches: [{ id: 1, n: 0 }] }, { matches: [{ id: 1, n: 1 }] });
    now = 5;
    const i = installed.delivery(5);
    own.write("desk", { pending: 0 }, { pending: 0 });
    own.write("league", { matches: [{ id: 1, n: 1 }] }, { matches: [{ id: 1, n: 2 }] });

    expect([w.diagnosis, w.diagWhy]).toEqual(["stale", "write:newer-op-wrote league.matches"]);
    expect([i.diagnosis, i.diagWhy]).toEqual([w.diagnosis, w.diagWhy]);
  });

  it("the app's own store weighs the same in both, also where the manifest has the wrong name for a field", () => {
    const at = { path: "payroll.payroll.pending", before: 0, after: 1 };
    const names = (["wired", "installed"] as const).map((sight) => {
      const { p, write } = seen(sight, { "payroll.pending": 0.1 });
      p.own.add("payroll", () => undefined);
      write(6, "payroll", at);
      return write(5, "payroll", at).label;
    });
    expect(names[1]).toBe(names[0]);
  });
});

describe("a manifest and the stores of its app", () => {
  const sheets = { period: "2026-09-B", sheets: [], approvedTotal: 0, pending: [], loading: false, error: "", notice: "" };
  const at = (stores: Record<string, unknown>): State => ({ t: 0, stores, dom: [], err: 0 });

  it("a store without any of the fields that the manifest names of it is told", () => {
    expect(misnamed(payroll, at({ payroll: { payroll: sheets } }))).toEqual(["payroll"]);
    expect(misnamed(payroll, at({ payroll: sheets }))).toEqual([]);
    expect(misnamed(payroll, at({}))).toEqual([]); // not there (yet)
  });

  it("the generator notes it, and a row of the same moment in the other way has another id", async () => {
    const run = async (c: RunConfig) =>
      ({
        ok: true, sight: c.sight, tStop: c.tStop, realMs: 0, tasks: 0, snapshots: [], initial: { t: 0, s: { payroll: JSON.stringify({ payroll: sheets }) } }, net: [], userOps: [], uncaught: [], errorEpisodes: [], internalErrors: [], wsMessages: 0,
        server: { collections: {}, docs: {}, counters: {} }, stepsRun: 1, stepsSkipped: 0, runId: c.runId,
        decisions: [{ k: 0, t: 100, trigger: "request", actions: ["send", "block"], chosen: "send", explored: false, fp: "f", subject: { op: 1 }, state: {}, diagnosis: "expected", diagWhy: "none", questions: { action: { type: "choice", criteria: { send: "", block: "" } }, diagnosis: { type: "choice", criteria: { expected: "" } } } }],
      }) as unknown as RunResult;
    const o = { maxPoints: 0, futures: 1, adaptive: true, testKeep: 1 };
    const [w, i] = await Promise.all((["wired", "installed"] as const).map((sight) => generateTrajectory(5, [payroll], { run } as unknown as Runner, { ...o, sight })));
    expect([w!.rows.length, w!.sight, i!.sight]).toEqual([1, "atoms", "auto"]);
    expect(w!.rows[0]!.id).toBe("real-rtk-payroll-5-u0");
    expect(i!.rows[0]!.id).toBe("real-rtk-payroll-5-u0-i");
    expect(w!.notes).toEqual({ "manifest-names-no-field-of:rtk-payroll/payroll": 1 });
  });
});

describe("the report of a file with both ways", () => {
  const o = (sight: string, total: number, ran: Record<string, number> = {}, page = "p"): Outcome => ({
    sight, cost: { total, area: 0, finalClient: 0, finalServer: 0, relationS: 0, relationFinal: 0, shownErrors: 0, uncaught: 0, wasted: 0, latencyS: 0, blocked: 0 },
    text: 0, textS: total, errs: 0, uncaught: 0, sent: 5, steps: [3, 0], asked: { failure: 2 }, ran, why: {}, ms: 1, end: { page, server: "s", stores: "t", sent: "n" },
  });
  const v = (name: string, res: Visit["res"]): Visit => ({ app: name, seed: 1, split: "train", chaos: "calm", framework: "react", state: "react", troubles: [], s: 30, res: res! });
  const conds = ["none:wired", "none:installed", "heal:wired", "heal:installed"];
  const vs = [
    v("a", { "none:wired": o("wired", 10), "none:installed": o("installed", 10), "heal:wired": o("wired", 5, { "failure/retry": 2 }), "heal:installed": o("installed", 9, { "failure/retry": 1 }) }),
    v("b", { "none:wired": o("wired", 10), "none:installed": o("installed", 10, {}, "other"), "heal:wired": o("wired", 5), "heal:installed": o("installed", 9) }),
  ];

  it("compares each way with its own visits without help, and the two with each other", () => {
    const r = report(vs, conds, "none");
    const [, wired, installed] = r.split("================");
    expect(wired).toMatch(/compared with none:wired[\s\S]*heal:wired +damage -50\.0%/);
    expect(installed).toMatch(/compared with none:installed[\s\S]*heal:installed +damage -10\.0%/);
    expect(r).toMatch(/heal: as installed the damage is \+80\.0%/);
    expect(r).toMatch(/failure +4 +retry 2 +4 +retry 1/);
    expect(installed).toMatch(/by sight[^\n]*\n +installed +2/);
  });

  it("says where a page without help did not end the same", () => {
    expect(sameEnds(vs, conds).join("\n")).toMatch(/none:installed: page and server at the end as in none:wired in 1 of 2.*NOT: b:1/);
    expect(report(vs.slice(0, 1), conds, "none")).toMatch(/none:installed: page and server at the end as in none:wired in 1 of 1/);
  });
});
