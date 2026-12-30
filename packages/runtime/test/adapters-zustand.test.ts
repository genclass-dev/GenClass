// Zustand middleware: set/setState through the pipeline with Zustand's semantics (merge, replace, functional),
// held writes applied later on top of newer state (or dropped), extra set() args, GenClass writes.
import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { genclass } from "../src/adapters/zustand.js";
import type { Runtime } from "../src/types.js";
import { MockRuntime } from "./browser/ui/mock-runtime.js";
import { defaultScript, ManualDecider, setup } from "./helpers.js";

interface Search {
  query: string;
  results: string[];
  setQuery(q: string): void;
  setResults(r: string[]): void;
}

function makeStore(rt: Runtime | null) {
  return createStore<Search>()(
    genclass(rt, "search")((set) => ({
      query: "",
      results: [],
      setQuery: (q) => set({ query: q }),
      setResults: (r) => set((s) => ({ ...s, results: r })),
    })),
  );
}

describe("genclass zustand middleware (scripted runtime)", () => {
  it("applies writes through the pipeline with zustand's merge semantics", () => {
    const rt = new MockRuntime();
    const store = makeStore(rt);
    const listener = vi.fn();
    store.subscribe(listener);
    store.getState().setQuery("re");
    expect(store.getState().query).toBe("re");
    expect(typeof store.getState().setResults).toBe("function"); // merged, actions kept
    expect(listener).toHaveBeenCalledTimes(1);
    expect(rt.calls.sets).toEqual(["search"]);
    store.setState({ results: ["a"] }); // external setState goes through too
    expect(store.getState()).toMatchObject({ query: "re", results: ["a"] });
    expect(rt.calls.sets).toEqual(["search", "search"]);
  });

  it("holds async writes and applies them later on top of newer state; drops discarded ones", () => {
    const rt = new MockRuntime();
    rt.holdWrites = true;
    const store = makeStore(rt);
    const listener = vi.fn();
    store.subscribe(listener);
    store.getState().setResults(["rea results"]); // held
    expect(store.getState().results).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
    rt.user({ kind: "type" }, () => store.getState().setQuery("react")); // user write: now
    expect(store.getState().query).toBe("react");
    rt.flushHeld();
    expect(store.getState()).toMatchObject({ query: "react", results: ["rea results"] }); // newer query kept
    expect(listener).toHaveBeenCalledTimes(2);

    store.getState().setResults(["stale"]);
    rt.dropHeld();
    expect(store.getState().results).toEqual(["rea results"]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("supports replace, functional updates, no-ops and extra set() arguments", () => {
    const rt = new MockRuntime();
    const outerCalls: unknown[][] = [];
    const spyMw = (creator: Parameters<ReturnType<typeof genclass>>[0]) =>
      ((set: (...a: unknown[]) => void, get: unknown, api: unknown) =>
        (creator as unknown as (s: unknown, g: unknown, a: unknown) => unknown)(
          (...a: unknown[]) => {
            outerCalls.push(a);
            return set(...a);
          },
          get,
          api,
        )) as unknown as typeof creator;
    const store = createStore<{ n: number }>()(
      spyMw(
        genclass(rt, "counter")(() => ({ n: 0 })) as never,
      ) as never,
    );
    store.setState((s) => ({ n: s.n + 1 }));
    expect(store.getState().n).toBe(1);
    store.setState({ n: 5 }, true);
    expect(store.getState()).toEqual({ n: 5 });
    const before = store.getState();
    store.setState((s) => s); // no-op keeps the same object
    expect(store.getState()).toBe(before);
    (store.setState as (p: unknown, r?: boolean, name?: string) => void)({ n: 6 }, false, "counter/set");
    expect(outerCalls[outerCalls.length - 1]).toEqual([{ n: 6 }, true, "counter/set"]);
  });

  it("lets GenClass write the whole state back (rollback, resync)", () => {
    const rt = new MockRuntime();
    const store = makeStore(rt);
    store.getState().setQuery("x");
    const snapshot = { ...store.getState(), query: "" };
    rt.genclassWrite("search", snapshot);
    expect(store.getState()).toBe(snapshot);
  });

  it("runs the creator unchanged without a runtime", () => {
    const store = makeStore(null);
    store.getState().setQuery("q");
    expect(store.getState().query).toBe("q");
  });
});

describe("genclass zustand middleware + the real runtime", () => {
  it("holds a salient async set for the model; apply and discard behave like Zustand would", async () => {
    const decider = new ManualDecider();
    const S = setup({ decider, triage: "always", policy: { holdWrites: true } });
    const store = makeStore(S.rt);
    const listener = vi.fn();
    store.subscribe(listener);

    S.rt.user({ kind: "type", target: 'input "Search"', value: "react" }, () => store.getState().setQuery("react"));
    expect(store.getState().query).toBe("react");
    expect(decider.pending).toHaveLength(0);
    await S.clock.flush(); // end of the user's task: later async work is not part of the user action

    await S.rt.op("load", async () => store.getState().setResults(["react", "react-dom"]));
    await S.clock.flush();
    expect(decider.pending.map((p) => p.req.trigger)).toEqual(["mutation"]);
    expect(store.getState().results).toEqual([]);
    decider.answer();
    await S.clock.flush();
    expect(store.getState().results).toEqual(["react", "react-dom"]);

    await S.rt.op("load", async () => store.getState().setResults(["rea"]));
    await S.clock.flush();
    decider.answer(defaultScript({ mutation: { diagnosis: "stale", action: "discard", p: 0.97 } }));
    await S.clock.flush();
    expect(store.getState().results).toEqual(["react", "react-dom"]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(S.rt.interventions().map((a) => a.action)).toEqual(["discard"]);
    const states = S.rt.history().filter((e) => e.kind === "state");
    expect(states.map((e) => e.data?.paths)).toEqual([["search.query"], ["search.results"]]);
    S.rt.destroy();
  });
});

// zustand's immer middleware, verbatim (zustand/middleware/immer), with a stand-in for immer's produce (immer is not
// a dependency): the recipe gets a copy, an undefined result means the mutated copy, and the result is frozen.
const copy = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(copy) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) : v;
const produce = (recipe: (d: unknown) => unknown) => (base: unknown) => {
  const draft = copy(base);
  const r = recipe(draft);
  return Object.freeze(r === undefined ? draft : r);
};
const immer =
  (initializer: (set: unknown, get: unknown, store: unknown) => unknown) =>
  (set: (...a: unknown[]) => void, get: unknown, store: { setState: unknown }) => {
    store.setState = (updater: unknown, replace?: boolean, ...args: unknown[]) => {
      const nextState = typeof updater === "function" ? produce(updater as (d: unknown) => unknown) : updater;
      return set(nextState, replace, ...args);
    };
    return initializer(store.setState, get, store);
  };

interface Counter {
  count: number;
  todos: { text: string; done: boolean }[];
  inc(): void;
  add(text: string): void;
}
const counter = (set: (fn: (d: Counter) => void) => void): Counter => ({
  count: 0,
  todos: [],
  inc: () => set((d) => void d.count++),
  add: (text) => set((d) => void d.todos.push({ text, done: false })),
});

describe("genclass zustand middleware with immer (CONTRACT §2 adapters, §4 state)", () => {
  it("genclass inside immer: draft recipes keep immer's meaning (observe mode, the real runtime)", async () => {
    const S = setup({ mode: undefined });
    const store = createStore<Counter>()(immer(genclass(S.rt, "c")(counter as never) as never) as never);
    const listener = vi.fn();
    store.subscribe(listener);
    const first = store.getState();
    store.getState().inc();
    store.getState().inc();
    expect(store.getState().count).toBe(2);
    expect(first.count).toBe(0); // the previous state is never changed in place
    await S.rt.op("load", async () => store.getState().add("milk"));
    expect(store.getState().todos).toEqual([{ text: "milk", done: false }]);
    expect(typeof store.getState().inc).toBe("function");
    (store.setState as (fn: (d: Counter) => void) => void)((d) => void (d.count = 5)); // external setState too
    expect(store.getState().count).toBe(5);
    store.setState({ count: 6 }); // a plain object still merges
    expect(store.getState()).toMatchObject({ count: 6, todos: [{ text: "milk" }] });
    expect(listener).toHaveBeenCalledTimes(5);
    const paths = S.rt.history().filter((e) => e.kind === "state").map((e) => e.data?.paths);
    expect(paths).toEqual([["c.count"], ["c.count"], ["c.todos"], ["c.count"], ["c.count"]]); // every write is traced
    S.rt.destroy();
  });

  it("genclass inside immer with policy.holdWrites: a held object write applies before a later recipe, never over it", async () => {
    const manual = new ManualDecider();
    const S = setup({ decider: manual, triage: "always", policy: { holdWrites: true } });
    type Job = { status: string; n: number };
    const store = createStore<Job>()(immer(genclass(S.rt, "job")((() => ({ status: "idle", n: 0 })) as never) as never) as never);
    const recipe = store.setState as unknown as (fn: (d: Job) => void) => void;
    recipe((d) => void (d.n = 1)); // a recipe first: the set() outside is immer's (passed through)
    await S.rt.op("load", async () => {
      store.setState({ status: "loading" }); // held for the model
      recipe((d) => void (d.status = "done")); // the app's newer write, passed through to immer
    });
    expect(store.getState()).toMatchObject({ status: "done", n: 1 });
    while (manual.pending.length) {
      manual.answer(defaultScript());
      await S.clock.flush();
    }
    // as without GenClass: the later write wins
    expect(store.getState()).toMatchObject({ status: "done", n: 1 });
    S.rt.destroy();
  });

  it("genclass outside immer works as before", () => {
    const S = setup({ mode: undefined });
    const store = createStore<Counter>()(genclass(S.rt, "c")(immer(counter as never) as never) as never);
    store.getState().inc();
    store.getState().inc();
    store.getState().add("eggs");
    expect(store.getState()).toMatchObject({ count: 2, todos: [{ text: "eggs", done: false }] });
    S.rt.destroy();
  });

  it("a plain store still runs each functional update once, on the live state, through the pipeline", () => {
    const rt = new MockRuntime();
    const seen: unknown[] = [];
    const store = createStore<{ n: number }>()(genclass(rt, "n")(() => ({ n: 0 })) as never);
    const up = (s: { n: number }) => {
      seen.push(s);
      return { n: s.n + 1 };
    };
    const live = store.getState();
    store.setState(up);
    store.setState(up);
    expect(store.getState().n).toBe(2);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(live);
    expect(rt.calls.sets).toEqual(["n", "n"]);
  });

  it("a set() outside runs once per update and sees no error of ours, from the first functional update on", () => {
    const rt = new MockRuntime();
    const calls: unknown[][] = [];
    const errors: unknown[] = [];
    const safe =
      (creator: (set: unknown, get: unknown, api: unknown) => unknown) =>
      (set: (...a: unknown[]) => void, get: unknown, api: unknown) =>
        creator(
          (...a: unknown[]) => {
            calls.push(a);
            try {
              set(...a);
            } catch (e) {
              errors.push(e); // a middleware that reports and swallows
            }
          },
          get,
          api,
        );
    const store = createStore<{ n: number }>()(safe(genclass(rt, "n")(() => ({ n: 0 })) as never) as never);
    store.setState((s) => ({ n: s.n + 1 }));
    store.setState((s) => ({ n: s.n + 1 }));
    expect(store.getState().n).toBe(2);
    expect(rt.calls.sets).toEqual(["n", "n"]);
    expect(calls).toHaveLength(2); // as without GenClass
    expect(errors).toEqual([]);
    const own = new Error("the app's own");
    const other = createStore<{ n: number }>()(safe(genclass(rt, "m")(() => ({ n: 0 })) as never) as never);
    other.setState(() => {
      throw own;
    });
    expect(errors).toEqual([own]);
    other.setState((s) => ({ n: s.n + 1 }));
    expect(other.getState().n).toBe(1);
  });

  it("the first functional update keeps zustand's semantics: merge, replace, no-op, a write from inside a subscriber", () => {
    const run = (rt: Runtime | null) => {
      const out: unknown[] = [];
      let made = 0;
      const make = () => createStore<Record<string, unknown>>()(genclass(rt, `s${++made}`)(() => ({ a: 1, b: [1] })) as never);
      const merge = make();
      merge.subscribe((s, prev) => out.push(["merge", s, prev, s.b === prev.b]));
      merge.setState(() => ({ a: 2 }));
      const replace = make();
      replace.setState((() => ({ c: 3 })) as never, true);
      const same = make();
      same.subscribe(() => out.push("told"));
      same.setState((s) => s);
      same.setState((s) => ({ a: s.a })); // a new state with the same values: subscribers are told
      const twice = make();
      twice.subscribe((s) => void (s.a === 2 && s.b !== "from a subscriber" && twice.setState({ b: "from a subscriber" })));
      twice.setState(() => ({ a: 2 }));
      out.push(merge.getState(), replace.getState(), same.getState(), twice.getState());
      return out;
    };
    const plain = run(null);
    for (const mode of [undefined, "guard"] as const) {
      const S = setup({ mode });
      expect(run(S.rt)).toEqual(plain);
      S.rt.destroy();
    }
  });

  it("a stale response whose write is the store's first functional update: discard drops only the fields over newer data", async () => {
    const S = setup({ script: defaultScript({ delivery: { diagnosis: "stale", action: "discard" }, mutation: { diagnosis: "stale", action: "discard" } }) });
    S.server.on("GET", "/api/search", ({ url }) => {
      const q = url.searchParams.get("q") ?? "";
      return { body: { q, items: [`${q}-1`] }, latency: q === "a" ? 600 : 100 };
    });
    type State = { items: string[]; done: Record<string, boolean> };
    const store = createStore<State>()(genclass(S.rt, "search")(() => ({ items: [], done: {} })) as never);
    const load = (q: string) =>
      S.rt.user({ kind: "type", target: 'input "Search"', value: q }, () => {
        void (async () => {
          const d = (await (await S.fetch(`/api/search?q=${q}`)).json()) as { q: string; items: string[] };
          const next = (s: State) => ({ items: d.items, done: { ...s.done, [d.q]: true } });
          if (q === "a") store.setState(next);
          else store.setState(next(store.getState()));
        })();
      });
    load("z");
    await S.clock.advance(300);
    load("a"); // slow
    await S.clock.advance(20);
    load("ab"); // answers first
    await S.clock.advance(1000);
    expect(store.getState()).toEqual({ items: ["ab-1"], done: { z: true, ab: true, a: true } });
    expect(S.rt.interventions().map((r) => [r.action, r.dropped])).toEqual([["discard", ["search.items"]]]);
    S.rt.destroy();
  });

  it("policy.holdWrites: the store's first functional update waits like any other, and applies through the set() outside", async () => {
    const decider = new ManualDecider();
    const S = setup({ decider, triage: "always", policy: { holdWrites: true } });
    const store = createStore<{ n: number; m: number }>()(genclass(S.rt, "n")(() => ({ n: 0, m: 0 })) as never);
    await S.rt.op("load", async () => store.setState((s) => ({ n: s.n + 1 })));
    await S.clock.flush();
    expect(store.getState()).toEqual({ n: 0, m: 0 });
    S.rt.user({ kind: "click", target: 'button "M"' }, () => store.setState({ m: 5 }));
    while (decider.pending.length) {
      decider.answer();
      await S.clock.flush();
    }
    expect(store.getState()).toEqual({ n: 1, m: 5 });
    S.rt.destroy();
  });
});
