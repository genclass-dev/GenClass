// @vitest-environment happy-dom
// Automatic React state discovery against React's production build (minified internals, no dev-only hooks):
// the DevTools hook injection, the dispatcher tap and the commit walk work the same way.
import { afterEach, describe, expect, it } from "vitest";
import "./discover-register.js"; // registers autoState (the zero-code entries do this)
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { drain, FakeClock } from "./helpers.js";
import { loadReact, loadReactServer } from "./discover-react-load.js";

const G = globalThis as unknown as Record<string, unknown>;
let rt: RuntimeImpl | null = null;

afterEach(async () => {
  rt?.destroy();
  rt = null;
  delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  document.body.innerHTML = "";
  await drain();
});

const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };

describe("autoState React, production build (CONTRACT §4)", () => {
  it("records state changes with the writer captured at setState, across a scheduler task", async () => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    const R = loadReact(true);
    expect(R.React.version).toMatch(/^19\./);
    const c = document.createElement("div");
    document.body.appendChild(c);
    const root = R.client.createRoot(c);
    let set!: (v: unknown) => void;
    function OrderChip() {
      const [order, s] = R.React.useState(null);
      set = s;
      return R.React.createElement("span", null, order ? String((order as { lines: number }).lines) : "-");
    }
    root.render(R.React.createElement(OrderChip));
    await drain(8);
    expect(rt.discoveryStats()?.react?.tapped).toBe(1);
    const op = rt.startOp("fetch", "GET /api/order", { cause: null });
    rt.internals.ctx.run(op, () => set({ lines: 2, total: 31.5 }));
    rt.internals.ctx.clear();
    await drain(8);
    expect(c.textContent).toBe("2");
    expect(rt.internals.hub.valueAt("OrderChip.state0.lines")).toBe(2);
    expect(rt.internals.hub.field("OrderChip.state0.total")?.writer).toBe(op.id);
    root.unmount();
  });

  it("records components whose names the build dropped, named after what they render", async () => {
    // a function used once is inlined where it is used and has no name then: today's bundlers do this to the root
    // component and to route pages written `element: <Page/>`, and every minifier does it to memo(function Name() {})
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    const R = loadReact(true);
    const { createElement: h, useState, memo, forwardRef, Component } = R.React;
    const set: Record<string, (v: unknown) => void> = {};
    const part = (key: string, props: object | null) => () => {
      const [v, s] = useState(0);
      set[key] = s;
      return h("p", props, String(v));
    };
    const types: Record<string, unknown> = {
      page: part("page", { id: "search-results" }),
      memo: memo(part("memo", { "aria-label": "Live cart" })),
      plain: part("plain", null),
      other: part("other", null),
      route: part("route", { id: "account-page" }),
      ref: forwardRef(part("ref", { id: "ui-kit-button" })),
      tanstack: part("tanstack", { "data-discover": "true", "aria-label": "Orders page" }),
      block: part("block", { id: "hero-image" }),
      framework: Object.assign(part("framework", { id: "next-link" }), { displayName: "Link" }),
      wizard: class extends Component {
        state = { step: 1 };
        render() {
          set.wizard = (v) => this.setState({ step: v });
          return h("p", { "data-testid": "wizard" }, String((this.state as { step: number }).step));
        }
      },
      boundary: class extends Component {
        static getDerivedStateFromError(error: unknown) {
          return { error };
        }
        state = { path: "/" };
        render() {
          set.boundary = (v) => this.setState({ path: v });
          return h("p", { id: "error-boundary" }, "ok");
        }
      },
    };
    // `types.x = class {...}` gives the class the property's name: dropped here as the build does
    for (const k of ["wizard", "boundary"]) Object.defineProperty(types[k], "name", { value: "" });
    // a component in an object is named after its key: a page written `Component: Page`, a map of content blocks
    for (const [k, value] of [["route", "Component"], ["tanstack", "component"], ["block", "Image"]]) Object.defineProperty(types[k], "name", { value });
    expect([(types.page as { name: string }).name, (types.plain as { name: string }).name]).toEqual(["", ""]);
    const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    root.render(h("main", null, ...Object.keys(types).map((k) => h(types[k], { key: k }))));
    await drain(8);
    const op = rt.startOp("fetch", "GET /api/search", { cause: null });
    rt.internals.ctx.run(op, () => Object.values(set).forEach((s, i) => s(i + 1)));
    rt.internals.ctx.clear();
    await drain(8);
    expect(rt.stores().map((s) => s.name).sort()).toEqual(["Component", "Component_2", "accountPage", "heroImage", "liveCart", "ordersPage", "searchResults", "wizard"]);
    expect(rt.internals.hub.valueAt("searchResults.state0")).toBe(1);
    expect(rt.internals.hub.field("searchResults.state0")?.writer).toBe(op.id);
    root.unmount();
  });

  it("a component without a name gets one store, for the instance whose state changes", async () => {
    // nodes of a graph library, cells of a table that ask for a render with `forceUpdate({})`
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    const R = loadReact(true);
    const { createElement: h, useState, memo } = R.React;
    const set: Record<string, ((v: unknown) => void)[]> = { node: [], cell: [], Row: [] };
    const list = (kind: string, first: object) => (props: object) => {
      const { i } = props as { i: number };
      const [v, s] = useState(first);
      set[kind][i] = s;
      return h("i", null, JSON.stringify(v));
    };
    const types = { node: memo(list("node", { at: 0 })), cell: memo(list("cell", {})), Row: Object.defineProperty(list("Row", { at: 0 }), "name", { value: "Row" }) };
    const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    root.render(h("main", null, ...Object.entries(types).flatMap(([k, T]) => [0, 1, 2, 3].map((i) => h(T, { key: k + i, i })))));
    await drain(8);
    for (const at of [1, 2]) {
      for (const s of [...set.node, ...set.Row]) s({ at });
      for (const s of set.cell) s({});
      await drain(8);
    }
    const seen = () => rt!.stores().map((s) => `${s.name} ${s.version}`).sort();
    expect(seen()).toEqual(["Component 2", "Row 2", "Row_2 2", "Row_3 2"]);
    set.cell.forEach((s, i) => s(i === 2 ? { open: true } : {}));
    await drain(8);
    expect(seen()).toEqual(["Component 2", "Component_2 1", "Row 2", "Row_2 2", "Row_3 2"]);
    expect(rt.internals.hub.valueAt("Component_2.state0.open")).toBe(true);
    root.unmount();
  });

  it("components without a name take no place from those with one", async () => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    const R = loadReact(true);
    const { createElement: h, useState } = R.React;
    const set: ((v: unknown) => void)[] = [];
    const part = (i: number, name: string) =>
      Object.defineProperty(() => {
        const [v, s] = useState(0);
        set[i] = s;
        return h("i", null, v);
      }, "name", { value: name });
    // 60 small widgets the bundler inlined, 60 parts that kept a name, then one of the app
    const types = Array.from({ length: 121 }, (_, i) => part(i, i < 60 ? "" : `Part${i}`));
    const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    root.render(h("main", null, ...types.map((T, key) => h(T, { key }))));
    await drain(8);
    for (const s of set) {
      s(1);
      await drain(4);
    }
    const names = rt.stores().map((s) => s.name);
    expect(names.filter((n) => n.startsWith("Part"))).toEqual(Array.from({ length: 48 }, (_, i) => `Part${60 + i}`));
    expect(names.filter((n) => n.startsWith("Component"))).toHaveLength(16);
    expect(rt.discoveryStats()?.react?.components).toBe(64);
    rt.internals.ctx.clear();
    root.unmount();
  });

  it("no name holds a number that is shown just now, or what is in a field for a secret", async () => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    const R = loadReact(true);
    const { createElement: h, useState } = R.React;
    const set: Record<string, (v: unknown) => void> = {};
    const part = (key: string, first: unknown, draw: (v: never) => unknown) => () => {
      const [v, s] = useState(first);
      set[key] = s;
      return draw(v as never);
    };
    const types = {
      cart: part("cart", { items: [] }, (c: { items: { name: string }[] }) => h("ul", { "aria-label": `${c.items.length} items`, name: "basket" }, ...c.items.map((x, key) => h("li", { key, "aria-label": x.name })))),
      card: part("card", 0, (n) => h("div", { "data-testid": "4242 4242 4242 4242" }, n)),
    };
    const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    root.render(h("main", null, h("input", { autoComplete: "cc-number", defaultValue: "4242424242424242" }), ...Object.entries(types).map(([key, T]) => h(T, { key }))));
    await drain(8);
    set.cart({ items: [{ name: "Blue shirt" }] });
    set.card(1);
    await drain(8);
    expect(rt.stores().map((s) => s.name).sort()).toEqual(["Component", "basket"]);
    root.unmount();
  });

  it("a renderer that injected before GenClass (late install) is observed with commit-time attribution", async () => {
    const renderers = new Map<number, unknown>();
    const commits: unknown[] = [];
    const hook = {
      renderers,
      supportsFiber: true,
      inject(r: unknown) {
        renderers.set(renderers.size + 1, r);
        return renderers.size;
      },
      onCommitFiberRoot(_id: number, root: unknown) {
        commits.push(root);
      },
      onCommitFiberUnmount() {},
    };
    G.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
    const R = loadReact(true);
    const c = document.createElement("div");
    const root = R.client.createRoot(c);
    let set!: (v: unknown) => void;
    function Late() {
      const [v, s] = R.React.useState(0);
      set = s;
      return R.React.createElement("i", null, String(v));
    }
    root.render(R.React.createElement(Late));
    await drain(8);
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    expect(rt.discoveryStats()?.react?.tapped).toBe(0);
    expect(rt.discoveryStats()?.react?.renderers).toBe(1);
    set(3);
    await drain(8);
    expect(rt.internals.hub.valueAt("Late.state0")).toBe(3);
    expect(commits.length).toBeGreaterThanOrEqual(2);
    root.unmount();
  });

  it("the DevTools hook it installs keeps mounted roots only: an unmounted root and its last props are let go, after destroy too", async () => {
    rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    const R = loadReact(true);
    const hook = G.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { _genclass?: boolean; renderers: Map<number, unknown>; getFiberRoots(id: number): Set<unknown> };
    expect(hook._genclass).toBe(true);
    const [id] = [...hook.renderers.keys()];
    const h = R.React.createElement;
    function Popup(p: { data: number[] }) {
      return h("p", null, String(p.data.length));
    }
    const kept = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    kept.render(h(Popup, { data: [1] }));
    await drain(8);
    // a dialog / popup library: a root per dialog, unmounted when it closes
    const popups = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const c = document.body.appendChild(document.createElement("div"));
        const r = R.client.createRoot(c);
        r.render(h(Popup, { data: new Array(1000).fill(i) }));
        await drain(8);
        r.unmount();
        c.remove();
      }
    };
    await popups(5);
    expect(hook.getFiberRoots(id).size).toBe(1);
    rt.destroy();
    rt = null;
    await popups(3);
    expect(hook.getFiberRoots(id).size).toBe(1);
    kept.unmount();
    expect(hook.getFiberRoots(id).size).toBe(0);
  });
});

// A test runner puts its own copy of GenClass on a page whose app starts one from npm (@genclass/playwright does).
describe("autoState React, two copies of GenClass on one page (CONTRACT §4)", () => {
  const copies: RuntimeImpl[] = [];
  const copy = () => {
    const r = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
    copies.push(r);
    return r;
  };
  afterEach(() => {
    for (const r of copies.splice(0)) r.destroy();
  });

  it.each([
    ["production", true, 2],
    ["development", false, 2],
    ["production", true, 3],
  ])("%s build: each of them knows the op behind a write (prod %s, %i copies)", async (_n, prod, n) => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const rts = Array.from({ length: n }, copy);
    const R = loadReact(prod);
    const setters = new Set<unknown>();
    let set!: (v: unknown) => void;
    let add!: (v: unknown) => void;
    function Results() {
      const [rows, s] = R.React.useState([] as string[]);
      const [total, d] = R.React.useReducer((a: number, b: number) => a + b, 0);
      setters.add(s).add(d);
      set = s;
      add = d;
      return R.React.createElement("p", null, rows.join(), total);
    }
    const c = document.createElement("div");
    const root = R.client.createRoot(c);
    root.render(R.React.createElement(Results));
    await drain(8);
    for (const [i, rows] of [["r1"], ["r1", "r2"]].entries()) {
      const ops = rts.map((r) => r.startOp("fetch", `GET /api/results?page=${i}`, { cause: null }));
      ops.reduceRight<() => void>((f, op, k) => () => rts[k].internals.ctx.run(op, f), () => (set(rows), add(1)))();
      for (const r of rts) r.internals.ctx.clear();
      await drain(8);
      rts.forEach((r, k) => {
        expect(r.discoveryStats()?.react?.tapped).toBe(1);
        expect(r.internals.hub.field("Results.state0")?.writer).toBe(ops[k].id);
        expect(r.internals.hub.field("Results.state1")?.writer).toBe(ops[k].id);
      });
    }
    expect(c.textContent).toBe("r1,r22");
    expect(setters.size).toBe(2); // the app is handed the same two setters at every render
    root.unmount();
  });

  // `@preact/signals-react/auto` (1.x and 2.x, React 18 and older) is there before React's renderer and does this
  it.each([1, 2, 3])("another library's accessor whose setter calls a hook works as without us (%i copies)", (n) => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const rts = Array.from({ length: n }, copy);
    const idle = { useState: () => ["no component renders"], useReducer: () => ["no component renders"] };
    const renders = { useState: () => ["of the component"], useReducer: () => ["of the component"] };
    const used: unknown[] = [];
    let cur: unknown = null;
    const theirs = {
      configurable: true,
      enumerable: true,
      get: () => cur,
      set(d: unknown) {
        cur = d;
        if (d === renders) used.push(...ref.current!.useReducer());
      },
    };
    const ref = Object.defineProperty({}, "current", theirs) as { current: typeof idle | null };
    (G.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(x: unknown): number }).inject({ currentDispatcherRef: ref });
    for (const d of [idle, renders, idle, renders]) {
      ref.current = d;
      expect(ref.current).toBe(d);
    }
    expect(used).toEqual(["of the component", "of the component"]);
    expect(Object.getOwnPropertyDescriptor(ref, "current")).toEqual(theirs);
    for (const r of rts) expect(r.discoveryStats()?.react?.tapped).toBe(0);
  });

  it.each([0, 1])("a copy that starts after React rendered leaves its setters alone, also when a second renderer comes (%i copies before)", async (before) => {
    const renderers: { currentDispatcherRef: unknown }[] = [];
    G.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map(), supportsFiber: true, inject: (r: { currentDispatcherRef: unknown }) => renderers.push(r), onCommitFiberRoot() {}, onCommitFiberUnmount() {} };
    const first = Array.from({ length: before }, copy);
    const R = loadReact(true);
    const setters = new Set<unknown>();
    let set!: (v: unknown) => void;
    let effects = 0;
    function Page() {
      const [v, s] = R.React.useState(0);
      setters.add((set = s));
      R.React.useEffect(() => void effects++, [s]);
      return R.React.createElement("p", null, v);
    }
    const c = document.createElement("div");
    const root = R.client.createRoot(c);
    root.render(R.React.createElement(Page));
    await drain(8);
    const late = copy();
    // react-three-fiber, a PDF renderer: it shares the hooks of the React that is there
    (G.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(x: unknown): number }).inject({ currentDispatcherRef: renderers[0].currentDispatcherRef });
    for (const v of [1, 2]) {
      set(v);
      await drain(8);
    }
    expect(c.textContent).toBe("2");
    expect([setters.size, effects]).toEqual([1, 1]);
    expect(late.internals.hub.valueAt("Page.state0")).toBe(2);
    expect([...first, late].map((r) => r.discoveryStats()?.react?.tapped)).toEqual([...first.map(() => 1), 0]);
    root.unmount();
  });

  it("another library's accessor on React's dispatcher is put back as it was, with every value it was given", () => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const r = copy();
    const seen: unknown[] = [];
    let cur: unknown = null;
    const theirs = { configurable: true, enumerable: true, get: () => cur, set: (d: unknown) => void seen.push((cur = d)) };
    const ref = Object.defineProperty({}, "H", theirs) as { H: unknown };
    (G.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(x: unknown): number }).inject({ currentDispatcherRef: ref });
    const dispatcher = { useState: () => [0, () => {}], useReducer: () => [0, () => {}] };
    expect(ref.H).toBeNull();
    ref.H = dispatcher;
    expect(ref.H).toBe(dispatcher);
    ref.H = null;
    expect(seen).toEqual([dispatcher, null]);
    expect(Object.getOwnPropertyDescriptor(ref, "H")).toEqual(theirs);
    expect(r.discoveryStats()?.react?.tapped).toBe(0);
  });

  it("an accessor without a setter is left alone", () => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const r = copy();
    const ref = Object.defineProperty({}, "H", { configurable: true, enumerable: true, get: () => null });
    const before = Object.getOwnPropertyDescriptor(ref, "H");
    (G.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(x: unknown): number }).inject({ currentDispatcherRef: ref });
    expect(Object.getOwnPropertyDescriptor(ref, "H")).toEqual(before);
    expect([r.discoveryStats()?.react?.tapped, r.discoveryStats()?.react?.errors]).toEqual([0, 0]);
  });

  it("each copy goes around a class component's updater once, however often its state is looked at", async () => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const rts = [copy(), copy()];
    const R = loadReact(true);
    const { createElement: h, Component } = R.React;
    let page!: { updater: { enqueueSetState: unknown }; setState(s: object): void };
    // no name, and a state that is never recorded: its slot is free again after every commit
    const Page = (() => class extends Component { state = { shown: h("i") }; render() { page = this as never; return (this as unknown as { state: { shown: unknown } }).state.shown; } })();
    const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    root.render(h(Page));
    await drain(8);
    const updaters = new Set<unknown>();
    for (let i = 0; i < 40; i++) {
      page.setState({ shown: h("i", { title: String(i) }) });
      await drain(6);
      updaters.add(page.updater);
    }
    expect(document.querySelector("i")?.title).toBe("39");
    expect(updaters.size).toBe(1);
    expect(rts.map((r) => r.stores().length)).toEqual([0, 0]);
    root.unmount();
  });

  it.each([1, 2])("server rendering in the browser, one inside the other, gives the same markup (%i copies)", async (n) => {
    delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const rts = Array.from({ length: n }, copy);
    const R = loadReact(false);
    const server = loadReactServer();
    const { createElement: h, useState } = R.React;
    const Icon = () => h("b", null, useState("pin")[0]);
    const Marker = () => {
      const [at] = useState("here");
      return h("i", { "data-icon": server.renderToStaticMarkup(h(Icon)) }, at);
    };
    let html = "";
    let set!: (v: number) => void;
    function Plan() {
      const [v, s] = useState(0);
      set = s;
      html = server.renderToString(h("div", null, h(Marker), h(Marker)));
      return h("p", null, v);
    }
    const c = document.createElement("div");
    const root = R.client.createRoot(c);
    root.render(h(Plan));
    await drain(8);
    set(1);
    await drain(8);
    const one = '<i data-icon="&lt;b&gt;pin&lt;/b&gt;">here</i>';
    expect(html).toBe(`<div>${one}${one}</div>`);
    expect(c.textContent).toBe("1");
    for (const r of rts) expect(r.internals.hub.valueAt("Plan.state0")).toBe(1);
    root.unmount();
  });
});
