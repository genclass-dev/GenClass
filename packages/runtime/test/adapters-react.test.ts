// @vitest-environment happy-dom
// React bindings with react-dom: shared named state, held writes applied later (or never), StrictMode, live
// decision feeds; first against a scripted runtime, then against the real runtime with a hand-released decider.
import { act, createElement, memo, StrictMode, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GenClassProvider,
  getGenClassAtom,
  useAtom,
  useGenClass,
  useGenClassDecisions,
  useGenClassInterventions,
  useGenClassState,
  useGenClassStatus,
} from "../src/adapters/react.js";
import { GenClass } from "../src/index.js";
import { page } from "../src/page.js";
import type { Runtime } from "../src/types.js";
import { MockRuntime, makeAction, makeDecision } from "./browser/ui/mock-runtime.js";
import { defaultScript, ManualDecider, setup } from "./helpers.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLElement;

function render(node: ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const text = (sel: string): string | null | undefined => container.querySelector(sel)?.textContent;
const withRt = (rt: Runtime | null, ...children: ReactNode[]) => createElement(GenClassProvider, { runtime: rt }, ...children);

describe("useAtom", () => {
  it("takes any Atom, also one written as a class", () => {
    const inner = new MockRuntime().atom("count", 1);
    class Logged {
      constructor(private readonly a: typeof inner) {}
      get name() {
        return this.a.name;
      }
      get() {
        return this.a.get();
      }
      set(v: number) {
        this.a.set(v);
      }
      update(f: (v: number) => number) {
        this.a.update(f);
      }
      subscribe(f: () => void) {
        return this.a.subscribe(f);
      }
    }
    const atom = new Logged(inner) as unknown as typeof inner;
    render(createElement(() => createElement("i", { id: "n" }, String(useAtom(atom)[0]))));
    act(() => atom.set(2));
    expect(text("#n")).toBe("2");
  });
});

describe("useGenClassState", () => {
  it("shares one runtime atom per name and re-renders every user of it", () => {
    const rt = new MockRuntime();
    const atomSpy = vi.spyOn(rt, "atom");
    function Counter({ id }: { id: string }) {
      const [n, setN] = useGenClassState("count", 0);
      return createElement("button", { id, onClick: () => setN((v) => v + 1) }, String(n));
    }
    render(withRt(rt, createElement(Counter, { id: "a" }), createElement(Counter, { id: "b" })));
    expect(text("#a")).toBe("0");
    act(() => rt.user({ kind: "click", target: 'button "+"' }, () => (container.querySelector("#a") as HTMLButtonElement).click()));
    expect(text("#a")).toBe("1");
    expect(text("#b")).toBe("1");
    expect(atomSpy).toHaveBeenCalledTimes(1);
    expect(getGenClassAtom<number>(rt, "count")?.get()).toBe(1);
    expect(rt.events.filter((e) => e.kind === "state" && e.name === "count")).toHaveLength(1);
  });

  it("shows a held write only when the runtime applies it, and never when it drops it", () => {
    const rt = new MockRuntime();
    rt.holdWrites = true;
    let set!: (v: string | ((p: string) => string)) => void;
    function Results() {
      const [v, s] = useGenClassState("search", "react results");
      set = s;
      return createElement("span", { id: "v" }, v);
    }
    render(withRt(rt, createElement(Results)));
    act(() => set("stale results")); // an async write (no user handler): held
    expect(text("#v")).toBe("react results");
    expect(rt.heldCount).toBe(1);
    act(() => rt.dropHeld()); // discard
    expect(text("#v")).toBe("react results");

    act(() => set((p) => `${p} + page 2`)); // held functional update…
    act(() => rt.user({ kind: "type" }, () => set("typed"))); // …a user write lands first…
    expect(text("#v")).toBe("typed");
    act(() => rt.flushHeld()); // …and the held update re-runs on top of it
    expect(text("#v")).toBe("typed + page 2");
  });

  it("is StrictMode-safe: one atom, balanced subscriptions, working updates", () => {
    const rt = new MockRuntime();
    const atomSpy = vi.spyOn(rt, "atom");
    const init = vi.fn(() => ({ items: [] as string[] }));
    let set!: (v: { items: string[] } | ((p: { items: string[] }) => { items: string[] })) => void;
    function Cart() {
      const [cart, s] = useGenClassState("cart", init);
      set = s;
      return createElement("i", { id: "n" }, String(cart.items.length));
    }
    render(createElement(StrictMode, null, withRt(rt, createElement(Cart), createElement(Cart))));
    expect(atomSpy).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledTimes(1);
    expect(rt.subscribers("cart")).toBe(2);
    act(() => rt.user({ kind: "click" }, () => set((c) => ({ items: [...c.items, "lamp"] }))));
    expect(text("#n")).toBe("1");
    act(() => root!.unmount());
    root = null;
    expect(rt.subscribers("cart")).toBe(0);
  });

  it("falls back to plain React state without a runtime", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let set!: (v: number) => void;
    function C() {
      const [v, s] = useGenClassState("x", () => 41);
      set = s;
      return createElement("b", { id: "x" }, String(v));
    }
    render(withRt(null, createElement(C)));
    expect(text("#x")).toBe("41");
    act(() => set(42));
    expect(text("#x")).toBe("42");
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toContain("no runtime");
    info.mockRestore();
  });
});

describe("useAtom, useGenClass and the live feeds", () => {
  it("subscribes to an existing atom", () => {
    const rt = new MockRuntime();
    const cart = rt.atom("cart", { total: 0 });
    let set!: (v: { total: number }) => void;
    function Total() {
      const [c, s] = useAtom(cart);
      set = s;
      return createElement("b", { id: "t" }, String(c.total));
    }
    render(createElement(Total));
    act(() => rt.user({ kind: "click" }, () => cart.set({ total: 84.97 })));
    expect(text("#t")).toBe("84.97");
    act(() => rt.user({ kind: "click" }, () => set({ total: 0 })));
    expect(cart.get().total).toBe(0);
  });

  it("useGenClass returns the provided runtime and throws without one", () => {
    const rt = new MockRuntime();
    const out: string[] = [];
    function Probe() {
      try {
        out.push(useGenClass() === rt ? "rt" : "other");
      } catch (e) {
        out.push((e as Error).message);
      }
      return null;
    }
    render(withRt(rt, createElement(Probe)));
    act(() => root!.unmount());
    root = null;
    render(createElement(Probe));
    expect(out[0]).toBe("rt");
    expect(out[out.length - 1]).toContain("No runtime");
  });

  it("useGenClassDecisions / Interventions / Status update live with stable snapshots", () => {
    const rt = new MockRuntime();
    let renders = 0;
    function Feed() {
      const ds = useGenClassDecisions(10);
      const as = useGenClassInterventions();
      const s = useGenClassStatus();
      renders++;
      return createElement("i", { id: "f" }, `${ds.length}/${as.length}/${s.state}${s.progress ? ` ${s.progress.loaded}` : ""}`);
    }
    render(withRt(rt, createElement(Feed)));
    expect(text("#f")).toBe("0/0/off");
    const d = makeDecision({ id: "d1", trigger: "request", at: 5, diagnosisProbabilities: { duplicate: 0.95, expected: 0.05 }, probabilities: { coalesce: 0.96, send: 0.04 }, tier: "guard", executed: true });
    act(() => void rt.decision(d));
    expect(text("#f")).toBe("1/0/off");
    act(() => void rt.act(makeAction(d, { id: "a1", changed: "Reused the response." })));
    expect(text("#f")).toBe("1/1/off");
    // a provider that mutates its status object in place still re-renders
    const status = { state: "loading" as const, progress: { loaded: 1, total: 10 } };
    act(() => rt.setStatus(status));
    expect(text("#f")).toBe("1/1/loading 1");
    status.progress.loaded = 5;
    act(() => rt.emitTo("status", status));
    expect(text("#f")).toBe("1/1/loading 5");
    expect(renders).toBeLessThan(12);
  });

  it("a memoized row draws the tier a decision gets after it was read (CONTRACT §8)", () => {
    const rt = new MockRuntime();
    let rows = 0;
    const Row = memo(({ d }: { d: { id: string; detection?: string } }) => {
      rows++;
      return createElement("li", null, `${d.id}:${d.detection ?? "none"}`);
    });
    const List = () => createElement("ul", { id: "l" }, ...useGenClassDecisions(10).map((d) => createElement(Row, { key: d.id, d })));
    render(withRt(rt, createElement(List)));
    const mk = (id: string) => makeDecision({ id, trigger: "delivery", at: 5, diagnosisProbabilities: { stale: 0.95, expected: 0.05 }, probabilities: { deliver: 1 }, tier: "passive", executed: true });
    const d = mk("d1");
    act(() => {
      rt.decision(d);
      delete d.detection; // (the mock runtime sets one)
    });
    expect(text("#l")).toBe("d1:none");
    d.detection = "possible"; // the runtime sets it on the same object when the wait ends, then fires "decide"
    act(() => rt.emitTo("decide", d));
    expect(text("#l")).toBe("d1:possible");
    const before = rows;
    const e = mk("d2");
    act(() => void rt.decision(e));
    expect(rows).toBe(before + 1); // the row that did not change is not drawn again
  });
});

describe("react + the real runtime", () => {
  it("holds a salient async write until the model answers; discard keeps the screen as it was", async () => {
    const decider = new ManualDecider();
    const S = setup({ decider, triage: "always", policy: { holdWrites: true }, observe: { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false } });
    S.server.on("GET", "/api/search", ({ url }) => ({ body: { items: [`${url.searchParams.get("q")} results`] }, latency: 80 }));
    let set!: (v: string[]) => void;
    function Results() {
      const [items, s] = useGenClassState<string[]>("results", []);
      set = s;
      return createElement("ul", { id: "r" }, items.join(","));
    }
    render(withRt(S.rt, createElement(Results)));

    const load = (q: string) =>
      S.fetch(`/api/search?q=${q}`)
        .then((r) => r.json())
        .then((d: { items: string[] }) => set(d.items));
    // 1) apply
    await act(async () => {
      void load("react");
      await S.clock.flush();
    });
    expect(decider.pending.map((p) => p.req.trigger)).toEqual(["request"]);
    decider.answer(); // send
    await act(async () => S.clock.advance(100));
    expect(decider.pending.map((p) => p.req.trigger)).toEqual(["delivery"]); // the response (triage "always")
    await act(async () => {
      decider.answer(); // deliver
      await S.clock.flush();
    });
    expect(decider.pending.map((p) => p.req.trigger)).toEqual(["mutation"]);
    expect(text("#r")).toBe(""); // held
    await act(async () => {
      decider.answer(); // expected → apply
      await S.clock.flush();
    });
    expect(text("#r")).toBe("react results");

    // 2) discard
    await act(async () => {
      void load("rea");
      await S.clock.flush();
    });
    decider.answer();
    await act(async () => S.clock.advance(100));
    await act(async () => {
      decider.answer(); // deliver
      await S.clock.flush();
    });
    await act(async () => {
      decider.answer(defaultScript({ mutation: { diagnosis: "stale", action: "discard", p: 0.97 } }));
      await S.clock.flush();
    });
    expect(text("#r")).toBe("react results");
    expect(S.rt.interventions().map((a) => a.action)).toEqual(["discard"]);

    // undo applies the dropped write after all
    await act(async () => {
      S.rt.interventions()[0].undo?.();
      await S.clock.flush();
    });
    expect(text("#r")).toBe("rea results");
    S.rt.destroy();
  });

  it("never holds writes made synchronously in a user handler", async () => {
    const decider = new ManualDecider();
    const S = setup({ decider, triage: "always", policy: { holdWrites: true } });
    let set!: (v: string) => void;
    function Q() {
      const [q, s] = useGenClassState("query", "");
      set = s;
      return createElement("b", { id: "q" }, q);
    }
    render(withRt(S.rt, createElement(Q)));
    act(() => S.rt.user({ kind: "type", target: 'input "Search"', value: "re" }, () => set("re")));
    expect(text("#q")).toBe("re");
    expect(decider.pending.length).toBe(0);
    S.rt.destroy();
  });
});

describe("useGenClassState when the runtime goes away or arrives after mount (CONTRACT §2 adapters)", () => {
  function make(name: string, initial: string[]) {
    const api: { set?: (v: string[]) => void } = {};
    function List() {
      const [items, set] = useGenClassState(name, initial);
      api.set = set;
      return createElement("span", { id: "v" }, items.join(","));
    }
    return { List, api };
  }

  it("keeps the value (and shared state) after GenClass.destroy()", () => {
    const rt = new MockRuntime();
    const { List, api } = make("results", ["a", "b"]);
    const two = () => createElement("div", null, createElement(List), createElement(Other));
    function Other() {
      const [items] = useGenClassState("results", ["a", "b"]);
      return createElement("i", { id: "o" }, items.join(","));
    }
    render(withRt(rt, two()));
    act(() => api.set!(["c"]));
    expect(text("#v")).toBe("c");
    act(() => {
      rt.destroy();
      root!.render(withRt(null, two()));
    });
    expect(text("#v")).toBe("c");
    act(() => api.set!(["d"]));
    expect(text("#v")).toBe("d");
    expect(text("#o")).toBe("d"); // components that shared the name still share it
  });

  /** The page's own GenClass, as on a page that just loaded: no destroy() before. */
  const onNewPage = (body: (init: () => Runtime) => void) => {
    page.ended = false;
    try {
      body(() => GenClass.init({ model: false, telemetry: false, visual: false, devtools: false }) as Runtime);
    } finally {
      GenClass.destroy();
    }
  };

  it("the page's first init() after mount: the atom starts from what the component shows", () =>
    onNewPage((init) => {
      const { List, api } = make("q", []);
      render(createElement(List));
      act(() => api.set!(["typed by the user"]));
      const rt = init();
      act(() => root!.render(createElement(List)));
      expect(text("#v")).toBe("typed by the user");
      expect(getGenClassAtom<string[]>(rt, "q")?.get()).toEqual(["typed by the user"]);
      act(() => api.set!(["more"]));
      expect(getGenClassAtom<string[]>(rt, "q")?.get()).toEqual(["more"]);
    }));

  it("what was typed before a runtime never reaches the next account's: after a destroy(), under another name, or in a provided runtime", () => {
    let set: ((v: string) => void) | undefined;
    const Draft = ({ name = "draft" }: { name?: string }) => {
      const [v, s] = useGenClassState<string>(name, "");
      set = s;
      return createElement("p", { id: "v" }, v);
    };
    const empty = (rt: Runtime, name = "draft") => {
      expect(text("#v")).toBe("");
      expect(getGenClassAtom<string>(rt, name)?.get()).toBe("");
      act(() => root!.unmount());
      root = null;
    };
    for (const strict of [false, true]) {
      const draw = (n: ReactNode) => (root ? act(() => root!.render(strict ? createElement(StrictMode, null, n) : n)) : render(strict ? createElement(StrictMode, null, n) : n));
      onNewPage((init) => {
        // on the page before GenClass; then a sign-out and a sign-in with no render between
        draw(createElement(Draft));
        act(() => set!("alice"));
        init();
        GenClass.destroy();
        const rt = init();
        draw(createElement(Draft));
        empty(rt);
      });
      onNewPage((init) => {
        // the account in the name, changed in the render that first sees the runtime, or in one before it
        for (const between of [false, true]) {
          page.ended = false;
          draw(createElement(Draft, { name: "draft:alice" }));
          act(() => set!("alice"));
          if (between) draw(createElement(Draft, { name: "draft:bob" }));
          const rt = init();
          draw(createElement(Draft, { name: "draft:bob" }));
          empty(rt, "draft:bob");
          GenClass.destroy();
        }
      });
      onNewPage((init) => {
        // mounted between destroy() and init()
        init();
        GenClass.destroy();
        draw(createElement(Draft));
        act(() => set!("alice, signed out"));
        const rt = init();
        draw(createElement(Draft));
        empty(rt);
      });
      onNewPage((init) => {
        // to another account's name and back before the first init()
        for (const name of ["draft:alice", "draft:bob", "draft:alice"]) {
          draw(createElement(Draft, { name }));
          if (name === "draft:bob") act(() => set!("bob"));
        }
        const rt = init();
        draw(createElement(Draft, { name: "draft:alice" }));
        empty(rt, "draft:alice");
      });
      page.ended = false;
      const bob = new MockRuntime() as Runtime;
      draw(withRt(null, createElement(Draft)));
      act(() => set!("alice"));
      draw(withRt(bob, createElement(Draft)));
      empty(bob);
    }
  });

  it("under a null provider, with the runtime alive: plain React state from `initial`, which never reaches the runtime", () => {
    const rt = new MockRuntime();
    const { List, api } = make("notes", []);
    const seen: unknown[] = [];
    const Watch = () => {
      const [v] = useGenClassState<string[]>("notes", []);
      useEffect(() => void seen.push(v), [v]);
      return null;
    };
    const page = (r: Runtime | null) => withRt(r, createElement("div", null, createElement(List), createElement(Watch)));
    render(page(rt));
    act(() => api.set!(["alice's"]));
    act(() => root!.render(page(null)));
    expect(text("#v")).toBe("");
    seen.length = 0;
    act(() => root!.render(page(null)));
    expect(seen).toEqual([]); // one value from render to render, as useState's
    act(() => api.set!((v: string[]) => [...v, "someone else's"]));
    expect(text("#v")).toBe("someone else's");
    act(() => root!.render(page(rt)));
    expect(text("#v")).toBe("alice's");
    expect(getGenClassAtom<string[]>(rt, "notes")?.get()).toEqual(["alice's"]);
  });

  it("while one runtime runs, a value belongs to its name: another account's name starts fresh, a new key alone does not", () => {
    const rt = new MockRuntime();
    let set: ((v: string) => void) | undefined;
    const Draft = ({ name }: { name: string }) => {
      const [v, s] = useGenClassState<string>(name, "");
      set = s;
      return createElement("p", { id: "v" }, v);
    };
    render(withRt(rt, createElement(Draft, { key: "alice", name: "draft" })));
    act(() => set!("alice's draft"));
    act(() => root!.render(withRt(rt, createElement(Draft, { key: "bob", name: "draft" }))));
    expect(text("#v")).toBe("alice's draft");
    act(() => root!.render(withRt(rt, createElement(Draft, { key: "bob", name: "draft:bob" }))));
    expect(text("#v")).toBe("");
  });

  it("GenClass.destroy() keeps what the component shows; init() again starts fresh, so the next account never sees the last one's value", () => {
    const init = () => GenClass.init({ model: false, telemetry: false, visual: false, devtools: false }) as Runtime;
    try {
      const rt = init();
      const { List, api } = make("q", []);
      render(createElement(List));
      act(() => api.set!(["alice's draft"]));
      GenClass.destroy();
      act(() => root!.render(createElement(List)));
      expect(text("#v")).toBe("alice's draft");
      const rt2 = init();
      expect(rt2).not.toBe(rt);
      act(() => root!.render(createElement(List)));
      expect(text("#v")).toBe("");
      expect(getGenClassAtom<string[]>(rt2, "q")?.get()).toEqual([]);
    } finally {
      GenClass.destroy();
    }
  });

  it("one provided runtime per account: a switch never shows one account's value in the other, also when the first is destroyed", () => {
    for (const make2 of [() => new MockRuntime() as Runtime, () => setup({ mode: undefined }).rt as Runtime]) {
      const [a, b, c] = [make2(), make2(), make2()];
      const { List, api } = make("notes", []);
      const page = (r: Runtime | null) => withRt(r, createElement(List));
      render(page(a));
      act(() => api.set!(["A's note"]));
      act(() => root!.render(page(b)));
      expect(text("#v")).toBe("");
      act(() => api.set!(["B's note"]));
      act(() => root!.render(page(a)));
      expect(text("#v")).toBe("A's note");
      act(() => root!.render(page(null))); // signed out: the page keeps what it shows
      act(() => root!.render(page(b)));
      expect(text("#v")).toBe("B's note");
      b.destroy(); // signed out for good, then the next account's
      act(() => root!.render(page(c)));
      expect(text("#v")).toBe("");
      expect(getGenClassAtom<string[]>(c, "notes")?.get()).toEqual([]);
      act(() => root?.unmount());
      root = null;
    }
  });

  it("after GenClass.destroy(), a name change reaches that name's value, never writing into the old name's", () => {
    for (const rt of [new MockRuntime(), setup({ mode: undefined }).rt as Runtime]) {
      const api: { set?: (v: string) => void } = {};
      function Chat({ id }: { id: string }) {
        const [draft, set] = useGenClassState(`draft.${id}`, "");
        api.set = set;
        return createElement("span", { id: "v" }, draft);
      }
      function Side() {
        const [a] = useGenClassState("draft.A", "");
        const [b] = useGenClassState("draft.B", "");
        return createElement("i", { id: "o" }, `${a}|${b}`);
      }
      const page = (r: Runtime | null, id: string) => withRt(r, createElement("div", null, createElement(Chat, { id }), createElement(Side)));
      render(page(rt, "A"));
      act(() => api.set!("hello A"));
      act(() => {
        rt.destroy(); // consent withdrawn: GenClass.destroy()
        root!.render(page(null, "A"));
      });
      act(() => root!.render(page(null, "B"))); // then the user switches conversation
      expect(text("#v")).toBe(""); // B's draft, as with the runtime alive
      act(() => api.set!("typed on B"));
      expect(text("#v")).toBe("typed on B");
      expect(text("#o")).toBe("hello A|typed on B"); // A's draft is untouched; B's is shared by name
      act(() => root!.render(page(null, "A")));
      expect(text("#v")).toBe("hello A");
      act(() => root?.unmount());
      root = null;
    }
  });

  it("a new name still starts from its initial value", () => {
    const rt = new MockRuntime();
    let set!: (v: number) => void;
    function Row({ id }: { id: string }) {
      const [n, s] = useGenClassState(`row.${id}`, 0);
      set = s;
      return createElement("span", { id: "v" }, String(n));
    }
    render(withRt(rt, createElement(Row, { id: "1" })));
    act(() => set(5));
    act(() => root!.render(withRt(rt, createElement(Row, { id: "2" }))));
    expect(text("#v")).toBe("0");
  });
});
