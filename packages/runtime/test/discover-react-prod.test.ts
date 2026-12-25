// @vitest-environment happy-dom
// Automatic React state discovery against React's production build (minified internals, no dev-only hooks):
// the DevTools hook injection, the dispatcher tap and the commit walk work the same way.
import { afterEach, describe, expect, it } from "vitest";
import "./discover-register.js"; // registers autoState (the zero-code entries do this)
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { drain, FakeClock } from "./helpers.js";
import { loadReact } from "./discover-react-load.js";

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
    // a function used once is inlined where it is used and has no name then: Vite 8.4.4 and later do this to the root
    // component and to pages in a route table, and every minifier does it to memo(function Name() {})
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
    // a function inlined into a route table is named after its property
    Object.defineProperty(types.route, "name", { value: "Component" });
    expect([(types.page as { name: string }).name, (types.plain as { name: string }).name]).toEqual(["", ""]);
    const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
    root.render(h("main", null, ...Object.keys(types).map((k) => h(types[k], { key: k }))));
    await drain(8);
    const op = rt.startOp("fetch", "GET /api/search", { cause: null });
    rt.internals.ctx.run(op, () => Object.values(set).forEach((s, i) => s(i + 1)));
    rt.internals.ctx.clear();
    await drain(8);
    expect(rt.stores().map((s) => s.name).sort()).toEqual(["Component", "Component_2", "accountPage", "liveCart", "searchResults", "wizard"]);
    expect(rt.internals.hub.valueAt("searchResults.state0")).toBe(1);
    expect(rt.internals.hub.field("searchResults.state0")?.writer).toBe(op.id);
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
});
