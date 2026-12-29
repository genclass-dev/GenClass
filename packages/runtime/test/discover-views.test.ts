// @vitest-environment happy-dom
// A component that reads a store GenClass follows already shows no state of its own while that store's record says what
// it shows (src/discover/views.ts), and every other hook does. With the real react / react-dom, development and
// production builds, the real redux and zustand; what is not installed here follows its source: Redux Toolkit 2 (the
// devtools compose, its batching enhancer), react-redux 9.3 and 8 (useSelector, connect), use-sync-external-store's
// with-selector (react-redux 8 to 9.2, Zustand 4), TanStack Query's useBaseQuery.
import { createRequire } from "node:module";
import { applyMiddleware, compose, createStore, type Reducer, type StoreEnhancer } from "redux";
import { createStore as createZustand, type StoreApi } from "zustand/vanilla";
import { createJSONStorage, devtools, persist } from "zustand/middleware";
import { afterEach, describe, expect, it } from "vitest";
import "./discover-register.js"; // registers autoState (the zero-code entries do this)
import { genclassEnhancer } from "../src/adapters/redux.js";
import { genclass } from "../src/adapters/zustand.js";
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { drain, FakeClock } from "./helpers.js";
import { loadReact, type ReactMods } from "./discover-react-load.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const req = createRequire(import.meta.url);
const W = globalThis as unknown as Record<string, unknown>;
const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };
const KEYS = ["__REDUX_DEVTOOLS_EXTENSION_COMPOSE__", "__REDUX_DEVTOOLS_EXTENSION__", "__REACT_DEVTOOLS_GLOBAL_HOOK__"];

interface Shop {
  q: string;
  items: { id: string; done: boolean }[];
}
type Act = { type: "q"; q: string; later?: boolean } | { type: "items"; items: Shop["items"]; later?: boolean };
const shop: Reducer<Shop, Act> = (s = { q: "", items: [] }, a) => (a.type === "q" ? { ...s, q: a.q } : a.type === "items" ? { ...s, items: a.items } : s);
const TWO = [
  { id: "a", done: true },
  { id: "b", done: false },
];

/** Redux Toolkit's autoBatchEnhancer: a subscribe of its own, and actions whose subscribers hear of them later. */
const batching =
  (later: (f: () => void) => void): StoreEnhancer =>
  (next: Any) =>
  (...args: Any[]) => {
    const store = next(...args);
    let notifying = true;
    const listeners = new Set<() => void>();
    return Object.assign({}, store, {
      subscribe(listener: () => void) {
        const un = store.subscribe(() => notifying && listener());
        listeners.add(listener);
        return () => (un(), listeners.delete(listener));
      },
      dispatch(action: Any) {
        try {
          notifying = !action.later;
          if (action.later) later(() => listeners.forEach((l) => l()));
          return store.dispatch(action);
        } finally {
          notifying = true;
        }
      },
    });
  };

/** The hooks of the libraries above, made with the React under test. */
function libs(React: Any) {
  const { createContext, createElement: h, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } = React;
  const Ctx = createContext(null);
  const subscriptionOf = (store: Any, parent?: Any) => {
    const listeners = new Set<() => void>();
    let un: Any = null;
    const s = {
      onStateChange: () => s.notifyNestedSubs(),
      trySubscribe() {
        un ??= parent ? parent.addNestedSub(() => s.onStateChange()) : store.subscribe(() => s.onStateChange());
      },
      addNestedSub(l: () => void) {
        s.trySubscribe();
        listeners.add(l);
        return () => listeners.delete(l);
      },
      notifyNestedSubs: () => listeners.forEach((l) => l()),
    };
    return s;
  };
  const Provider = ({ store, children }: Any) => {
    const value = useMemo(() => ({ store, subscription: subscriptionOf(store), getServerState: undefined }), [store]);
    return h(Ctx.Provider, { value }, children);
  };
  /** use-sync-external-store/shim/with-selector */
  const withSelector = (subscribe: Any, getSnapshot: Any, server: Any, selector: Any, isEqual?: Any) => {
    const ref = useRef(null);
    if (ref.current === null) ref.current = { hasValue: false, value: null };
    const inst = ref.current;
    const [get, getServer] = useMemo(() => {
      let had = false;
      let of: Any;
      let sel: Any;
      const pick = (s: Any) => {
        if (had && Object.is(of, s)) return sel;
        const next = selector(s);
        of = s;
        if (isEqual && inst.hasValue && isEqual(inst.value, next)) next === sel || (sel = inst.value);
        else sel = next;
        had = true;
        return sel;
      };
      return [() => pick(getSnapshot()), server ? () => pick(server()) : undefined];
    }, [getSnapshot, server, selector, isEqual]);
    const value = useSyncExternalStore(subscribe, get, getServer);
    useEffect(() => {
      inst.hasValue = true;
      inst.value = value;
    }, [value]);
    return value;
  };
  return {
    Provider,
    /** react-redux 9.3: what it reads with is kept in a ref */
    useSelector(selector: Any) {
      const { store, subscription } = useContext(Ctx);
      const ref = useRef(null);
      if (ref.current === null) ref.current = { hasValue: false, value: undefined, snapshot: null };
      let s = ref.current.snapshot;
      if (!s || s.selector !== selector || s.getState !== store.getState) {
        const getState = store.getState;
        let had = false;
        let of: Any;
        let sel: Any;
        const getSnapshot = () => {
          const st = getState();
          if (!had || of !== st) (sel = selector(st)), (of = st), (had = true);
          return sel;
        };
        s = ref.current.snapshot = { selector, equalityFn: Object.is, getState, getServerState: undefined, getSnapshot, getServerSnapshot: getSnapshot };
      }
      return useSyncExternalStore(subscription.addNestedSub, s.getSnapshot, s.getServerSnapshot);
    },
    /** react-redux 8 to 9.2 */
    useSelector8(selector: Any) {
      const { store, subscription } = useContext(Ctx);
      return withSelector(subscription.addNestedSub, store.getState, store.getState, selector, Object.is);
    },
    /** react-redux 8 and 9 */
    connect: (map: Any) => (Inner: Any) =>
      function ConnectFunction(props: Any) {
        const ctx = useContext(Ctx);
        const store = ctx.store;
        const childProps = useMemo(() => {
          let last: Any;
          return (st: Any, own: Any) => {
            const next = { ...own, ...map(st, own) };
            if (last && Object.keys(next).every((k) => Object.is(next[k], last[k]))) return last;
            return (last = next);
          };
        }, [store]);
        const [subscription, notify] = useMemo(() => {
          const s = subscriptionOf(store, ctx.subscription);
          return [s, s.notifyNestedSubs.bind(s)];
        }, [store, false, ctx]);
        const value = useMemo(() => ({ ...ctx, subscription }), [false, ctx, subscription]);
        const get = useMemo(() => () => childProps(store.getState(), props), [store, props]);
        const subscribe = useMemo(
          () => (l: Any) => {
            subscription.onStateChange = () => (l(), notify());
            subscription.trySubscribe();
            return () => {};
          },
          [subscription],
        );
        useLayoutEffect(() => {});
        const actual = useSyncExternalStore(subscribe, get, get);
        return h(Ctx.Provider, { value }, h(Inner, actual));
      },
    /** Zustand 5's useStore is the package's own; Zustand 4's: */
    useStore4: (api: Any, selector: Any) => withSelector(api.subscribe, api.getState, api.getInitialState, selector),
    /** TanStack Query's useBaseQuery */
    useQuery(client: Any) {
      const v = client.read();
      useSyncExternalStore(
        useCallback((l: Any) => client.subscribe(l), [client]),
        () => client.read(),
        () => client.read(),
      );
      return v;
    },
  };
}

for (const prod of [false, true])
  describe(`a component that reads a store GenClass follows (React's ${prod ? "production" : "development"} build)`, () => {
    let rt: RuntimeImpl;
    let clock: FakeClock;
    let R: ReactMods;
    let root: { render(n: unknown): void; unmount(): void };
    let box: HTMLElement;
    let L: ReturnType<typeof libs>;
    let useStore: (api: Any, selector?: Any) => Any;
    let frames: (() => void)[] = [];

    function start(autoState: unknown = true): void {
      for (const k of KEYS) delete W[k];
      clock = new FakeClock();
      rt = createRuntime({ clock, global: globalThis, decider: null, mode: "observe", report: "silent", autoState: autoState as never, observe: OFF }) as RuntimeImpl;
      for (const k of Object.keys(req.cache)) if (/[\\/]node_modules[\\/]zustand[\\/]/.test(k)) delete req.cache[k];
      R = loadReact(prod);
      useStore = req("zustand/react").useStore;
      L = libs(R.React);
      box = document.createElement("div");
      document.body.appendChild(box);
      root = R.client.createRoot(box);
      frames = [];
    }
    /** Redux Toolkit's configureStore: the devtools compose, middleware, the batching enhancer. */
    const configureStore = () => createStore(shop, (W.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ as Any)({ trace: false })(applyMiddleware(), batching((f) => frames.push(f)))) as Any;
    const settle = () => drain(8);
    const stores = () => rt.stores().map((s) => s.name).sort();
    const leaves = (name: string) => [...(rt.internals.hub.get(name)?.leaves.keys() ?? [])];
    /** Every value in the record, and the operations that wrote them. */
    const recorded = () => [...rt.internals.hub.stores.values()].flatMap((s) => [...s.leaves.keys()]).map((k) => rt.internals.hub.valueAt(k));
    const writers = () => [...rt.internals.hub.stores.values()].flatMap((s) => [...s.fields.values()]).map((f) => f.writer);
    async function show(Comp: Any, wrap: (n: Any) => Any = (n) => n): Promise<void> {
      if (!Comp.name) Comp.displayName = "Shown"; // a component without a name is never recorded
      root.render(wrap(R.React.createElement(Comp)));
      await settle();
    }
    /** What a request's answer does, in a task of its own; React draws at its end, and the page comes to rest. */
    async function answer(f: () => void): Promise<number> {
      const op = rt.startOp("fetch", "GET /api/items", { cause: null });
      rt.internals.ctx.stick(op);
      f();
      await clock.flush();
      rt.endOp(op, "ok");
      await clock.advance(500);
      return op.id;
    }

    afterEach(async () => {
      root.unmount();
      rt.destroy();
      for (const k of KEYS) delete W[k];
      document.body.innerHTML = "";
      await drain();
    });

    describe("is no second store", () => {
      it("plain Redux through useSyncExternalStore: the state, a part of it", async () => {
        start();
        const store = createStore(shop, (W.__REDUX_DEVTOOLS_EXTENSION__ as Any)()) as Any;
        await show(() => {
          const use = R.React.useSyncExternalStore;
          const all = use(store.subscribe, store.getState);
          return `${use(store.subscribe, () => store.getState().q)} ${all.items.length}`;
        });
        const op = await answer(() => (store.dispatch({ type: "q", q: "pa" }), store.dispatch({ type: "items", items: TWO })));
        expect(box.textContent).toBe("pa 2");
        expect(stores()).toEqual(["redux"]);
        expect(rt.internals.hub.field("redux.items")?.writer).toBe(op);
      });

      it("Redux Toolkit's store, whose batching brings a subscribe of its own and tells hooks later", async () => {
        start();
        const store = configureStore();
        await show(
          function Todos() {
            return `${R.React.useSyncExternalStore(store.subscribe, () => store.getState().items).length} ${L.useSelector((s: Shop) => s.items.length)}`;
          },
          (n) => R.React.createElement(L.Provider, { store }, n),
        );
        const op = await answer(() => store.dispatch({ type: "items", items: TWO, later: true }));
        await answer(() => frames.splice(0).forEach((f) => f())); // the frame, whatever runs in it
        expect(box.textContent).toBe("2 2");
        expect(stores()).toEqual(["redux"]);
        expect(rt.internals.hub.field("redux.items")?.writer).toBe(op); // the one that wrote it, not the frame's
      });

      it("react-redux: useSelector (9 and 8) and connect()", async () => {
        start();
        const store = configureStore();
        const h = R.React.createElement;
        const nine = (s: Shop) => s.items;
        function Nine() {
          return h("i", null, L.useSelector(nine).length, L.useSelector((s: Shop) => s.q));
        }
        function Eight() {
          return h("b", null, L.useSelector8((s: Shop) => s.items.filter((i) => !i.done).length));
        }
        const Connected = L.connect((s: Shop) => ({ items: s.items, n: s.items.length }))(({ n }: Any) => h("u", null, n));
        await show(
          () => h("p", null, h(Nine), h(Eight), h(Connected, { label: "x" })),
          (n) => h(L.Provider, { store }, n),
        );
        expect(box.textContent).toBe("000");
        await answer(() => store.dispatch({ type: "items", items: TWO }));
        await answer(() => store.dispatch({ type: "q", q: "pa" }));
        expect(box.textContent).toBe("2pa12");
        expect(stores()).toEqual(["redux"]);
      });

      it("Zustand with devtools: useStore of 5 and of 4, whole, in part and computed, under any middleware order", async () => {
        start();
        const api = createZustand<Any>()(devtools(() => ({ q: "", items: [] as Shop["items"], go: () => {} }), { name: "shop" }));
        await show(() => {
          const left = useStore(api, (s: Any) => s.items.filter((i: Any) => !i.done).length);
          const four = L.useStore4(api, (s: Any) => s.items);
          return `${useStore(api).q} ${left} ${four.length} ${useStore(api, (s: Any) => s.q)}`;
        });
        await answer(() => api.setState({ items: TWO }));
        await answer(() => api.setState({ q: "pa" }));
        expect(box.textContent).toBe("pa 1 2 pa");
        expect(stores()).toEqual(["shop"]);
      });

      it("a Redux state that is one value; a persisted Zustand store whose first state devtools were not told", async () => {
        start();
        const n = createStore((s: number = 0, a: Any) => (a.type === "inc" ? s + 1 : s), (W.__REDUX_DEVTOOLS_EXTENSION__ as Any)()) as Any;
        const kept: Any = { cart: JSON.stringify({ state: { n: 3 }, version: 0 }) };
        const storage = createJSONStorage(() => ({ getItem: (k) => kept[k] ?? null, setItem: (k, v) => void (kept[k] = v), removeItem: (k) => void delete kept[k] }));
        const cart = createZustand<Any>()(persist(devtools((set: Any) => ({ n: 0, add: () => set((s: Any) => ({ n: s.n + 1 })) }), { name: "cart" }), { name: "cart", storage }) as Any);
        let set!: (v: unknown) => void;
        await show(
          function Cart() {
            const [t, setT] = R.React.useState("");
            set = setT;
            return `${t} ${L.useSelector((s: number) => s)} ${useStore(cart, (s: Any) => s.n)}`;
          },
          (el) => R.React.createElement(L.Provider, { store: n }, el),
        );
        await answer(() => set("x")); // drawn while devtools still believe in n: 0
        await answer(() => (n.dispatch({ type: "inc" }), cart.getState().add()));
        await answer(() => cart.getState().add());
        expect(box.textContent).toBe("x 1 5");
        expect(leaves("Cart")).toEqual(["Cart.state0"]);
      });

      it("a store the app registered itself: the Redux enhancer, the Zustand middleware, an atom", async () => {
        start({ redux: false, zustand: false });
        const store = createStore(shop, genclassEnhancer(rt, { name: "byHand" })) as Any;
        const api = createZustand<Any>()(genclass(rt, "zu")(() => ({ n: 0 })) as Any);
        const atom = rt.atom("count", 0);
        const h = R.React.createElement;
        await show(
          () => {
            const use = R.React.useSyncExternalStore;
            return `${use(store.subscribe, () => store.getState().q)}${L.useSelector8((s: Shop) => s.q)} ${useStore(api, (s: Any) => s.n)} ${use(atom.subscribe, atom.get, atom.get)}`;
          },
          (n) => h(L.Provider, { store }, n),
        );
        await answer(() => (store.dispatch({ type: "q", q: "pa" }), api.setState({ n: 1 }), atom.set(2)));
        expect(box.textContent).toBe("papa 1 2");
        expect(stores()).toEqual(["byHand", "count", "zu"]);
      });

      it("leaves a component's own state, and every other hook the number it had", async () => {
        start();
        const store = configureStore();
        const other = createZustand<Any>()(() => ({ open: false }));
        let set!: (v: unknown) => void;
        await show(function Page() {
          const [draft, setDraft] = R.React.useState("");
          set = setDraft;
          const q = R.React.useSyncExternalStore(store.subscribe, () => store.getState().q);
          return `${draft} ${q} ${useStore(other, (s: Any) => s.open)}`;
        });
        await answer(() => set("x"));
        const op = await answer(() => (store.dispatch({ type: "q", q: "pa" }), other.setState({ open: true })));
        expect(box.textContent).toBe("x pa true");
        expect(stores()).toEqual(["Page", "redux"]);
        expect(leaves("Page")).toEqual(["Page.state0", "Page.external1"]);
        expect(rt.internals.hub.field("Page.external1")?.writer).toBe(op);
      });
    });

    it("so a write of the store can be taken back, and a component that is gone contradicts nobody", async () => {
      start();
      const store = createStore((s: Any = { tab: "a", total: 0 }, a: Any) => ({ ...s, ...a.p }), (W.__REDUX_DEVTOOLS_EXTENSION__ as Any)()) as Any;
      const h = R.React.createElement;
      const use = (k: string) => R.React.useSyncExternalStore(store.subscribe, () => store.getState()[k]);
      const Badge = () => h("i", null, use("total"));
      const Cart = () => h("b", null, use("total"));
      const hub = rt.internals.hub;
      const hooks = (hub as Any).hooks;
      const applied = hooks.applied;
      const writes: Any[] = [];
      hooks.applied = (m: Any, ...a: Any[]) => (m && writes.push(m), applied(m, ...a));
      await show(function App() {
        return h("p", null, h(Badge), use("tab") === "a" ? h(Cart) : null);
      });
      for (const total of [10, 20, 30, 40, 50]) await answer(() => store.dispatch({ type: "set", p: { total } }));
      expect(box.textContent).toBe("5050");
      // was: "the same operation chain wrote Cart.external0 after this write applied"
      expect(hub.revertable(writes.filter((m) => m.store === "redux").at(-1))).toBeNull();
      await answer(() => store.dispatch({ type: "set", p: { tab: "b" } }));
      await answer(() => store.dispatch({ type: "set", p: { total: 80 } }));
      expect(box.textContent).toBe("80");
      // was: "Cart.external0 == Badge.external0", learned from the two copies and broken by the one that was closed
      expect(rt.internals.miner.current()).toEqual([]);
    });

    describe("is state of its own when GenClass does not follow the store", () => {
      it("a store of the app's own, Zustand without devtools (5 and 4), a query cache", async () => {
        start();
        createZustand<Any>()(devtools(() => ({ on: 1 }), { name: "followed" }));
        const mine = { v: "", ls: new Set<() => void>() };
        const api = createZustand<Any>()(() => ({ n: 0 }));
        let data: Any = { status: "pending", data: undefined };
        const client = { read: () => data, ls: new Set<() => void>(), subscribe: (l: () => void) => (client.ls.add(l), () => client.ls.delete(l)) };
        const use = (f: Any) => R.React.useSyncExternalStore(f[0], f[1]);
        const sub = (l: () => void) => (mine.ls.add(l), () => mine.ls.delete(l));
        const h = R.React.createElement;
        const comps: Any = {
          Mine: () => use([sub, () => mine.v]),
          Five: () => useStore(api, (s: Any) => s.n),
          Four: () => L.useStore4(api, (s: Any) => s.n),
          Query: () => L.useQuery(client).status,
        };
        for (const k in comps) comps[k].displayName = k;
        await show(() => h("p", null, ...Object.values(comps).map((c, key) => h(c, { key }))));
        await answer(() => {
          mine.v = "x";
          mine.ls.forEach((l) => l());
          api.setState({ n: 1 });
          data = { status: "success", data: TWO };
          client.ls.forEach((l) => l());
        });
        expect(box.textContent).toBe("x11success");
        expect(stores()).toEqual(["Five", "Four", "Mine", "Query", "followed"]);
        expect(rt.internals.hub.valueAt("Mine.external0")).toBe("x");
        expect(rt.internals.hub.valueAt("Query.external0.data")).toEqual(TWO);
      });

      it("a Redux store it could not reach, with react-redux too; and any store of a kind that is switched off", async () => {
        start({ redux: false, zustand: false });
        const store = createStore(shop) as Any;
        const api = createZustand<Any>()(devtools(() => ({ n: 0 }), { name: "off" }));
        const h = R.React.createElement;
        const Connected = L.connect((s: Shop) => ({ q: s.q }))(({ q }: Any) => q);
        const comps: Any = {
          Plain: () => R.React.useSyncExternalStore(store.subscribe, () => store.getState().q),
          Nine: () => L.useSelector((s: Shop) => s.q),
          Eight: () => L.useSelector8((s: Shop) => s.q),
          Zu: () => useStore(api, (s: Any) => s.n),
        };
        for (const k in comps) comps[k].displayName = k;
        await show(
          () => h("p", null, ...Object.values(comps).map((c, key) => h(c, { key })), h(Connected, { key: 9 })),
          (n) => h(L.Provider, { store }, n),
        );
        await answer(() => (store.dispatch({ type: "q", q: "pa" }), api.setState({ n: 1 })));
        expect(box.textContent).toBe("papapa1pa");
        expect(stores()).toEqual(["ConnectFunction", "Eight", "Nine", "Plain", "Zu"]);
      });

      it("two Zustand stores made from one initial object, one with devtools: only that one is known", async () => {
        start();
        const zero = { n: 0 };
        const known = createZustand<Any>()(devtools(() => zero, { name: "known" }));
        const plain = createZustand<Any>()(() => zero) as StoreApi<Any>;
        let set!: (v: unknown) => void;
        await show(function Both() {
          const [t, setT] = R.React.useState("");
          set = setT;
          return `${t} ${useStore(known, (s: Any) => s.n)} ${useStore(plain, (s: Any) => s.n)}`;
        });
        await answer(() => set("x")); // both still show the object they share
        await answer(() => (known.setState({ n: 1 }), plain.setState({ n: 2 })));
        expect(box.textContent).toBe("x 1 2");
        expect(stores()).toEqual(["Both", "known"]);
        expect(rt.internals.hub.valueAt("Both.external1")).toBe(2);
        expect(rt.internals.hub.field("Both.external0")).toBeUndefined();
      });

      it("a hook that reads a followed store and another one: it cannot be told, so it is kept", async () => {
        start();
        const store = configureStore();
        const other = { v: 1, ls: new Set<() => void>() };
        await show(function Mixed() {
          const sub = R.React.useCallback((l: () => void) => {
            const un = store.subscribe(l);
            other.ls.add(l);
            return () => (un(), other.ls.delete(l));
          }, [store]);
          return R.React.useSyncExternalStore(sub, () => `${store.getState().q}${other.v}`);
        });
        await answer(() => store.dispatch({ type: "q", q: "pa" }));
        await answer(() => ((other.v = 2), other.ls.forEach((l) => l())));
        expect(rt.internals.hub.valueAt("Mixed.external0")).toBe("pa2");
        expect(stores()).toEqual(["Mixed", "redux"]);
      });
    });

    describe("is state of its own when the followed store's record does not say it", () => {
      it("a value the component's own function makes: it may come from anywhere", async () => {
        start();
        const files = new Map<string, string>(); // kept beside the store, which only tells that something changed
        const store = createStore((s: Any = { rev: 0 }, a: Any) => (a.type === "file" ? { rev: s.rev + 1 } : s), (W.__REDUX_DEVTOOLS_EXTENSION__ as Any)()) as Any;
        await show(function Doc() {
          return R.React.useSyncExternalStore(store.subscribe, () => files.get("a") ?? "none");
        });
        for (const text of ["first", "second"]) await answer(() => (files.set("a", text), store.dispatch({ type: "file" })));
        expect(box.textContent).toBe("second");
        expect(recorded()).toContain("second");
      });

      it("instances, whose content the record cannot tell apart (Redux, Zustand's devtools)", async () => {
        start();
        class Cart {
          #n: number;
          constructor(n: number) {
            this.#n = n;
          }
          get n() {
            return this.#n;
          }
        }
        const store = createStore((s: Any = { cart: new Cart(0) }, a: Any) => (a.type === "inc" ? { cart: new Cart(s.cart.n + 1) } : s), (W.__REDUX_DEVTOOLS_EXTENSION__ as Any)()) as Any;
        const list = createZustand<Any>()(devtools(() => ({ filter: new URLSearchParams("q=a") }), { name: "list" }));
        await show(
          function Page() {
            return `${L.useSelector((s: Any) => s.cart.n)} ${L.useSelector8((s: Any) => s.cart.n)} ${useStore(list, (s: Any) => s.filter.get("q"))}`;
          },
          (n) => R.React.createElement(L.Provider, { store }, n),
        );
        const op = await answer(() => (store.dispatch({ type: "inc" }), list.setState({ filter: new URLSearchParams("q=ab") })));
        expect(box.textContent).toBe("1 1 ab");
        expect(leaves("Page")).toEqual(["Page.external0", "Page.external1", "Page.external2"]);
        expect(writers()).toContain(op);
      });

      it("a row of a map of 40 and a row of a list: its fields are told apart only there", async () => {
        start();
        const rows = Array.from({ length: 40 }, (_, i) => ({ id: `k${i}`, title: `t${i}` }));
        const put = (r: Any, a: Any) => (r.id === a.id ? { ...r, title: a.title } : r);
        const store = createStore(
          (s: Any = { byId: Object.fromEntries(rows.map((r) => [r.id, r])), list: rows }, a: Any) =>
            a.type === "map" ? { ...s, byId: { ...s.byId, [a.id]: put(s.byId[a.id], a) } } : a.type === "list" ? { ...s, list: s.list.map((r: Any) => put(r, a)) } : s,
          (W.__REDUX_DEVTOOLS_EXTENSION__ as Any)(),
        ) as Any;
        await show(
          function Detail() {
            return `${L.useSelector((s: Any) => s.byId.k3).title} ${L.useSelector((s: Any) => s.list[3]).title} ${L.useSelector((s: Any) => s.list[3].title)}`;
          },
          (n) => R.React.createElement(L.Provider, { store }, n),
        );
        await answer(() => store.dispatch({ type: "map", id: "k3", title: "x" }));
        await answer(() => store.dispatch({ type: "list", id: "k3", title: "y" }));
        expect(box.textContent).toBe("x y y");
        expect(rt.internals.hub.valueAt("Detail.external0.title")).toBe("x");
        expect(rt.internals.hub.valueAt("Detail.external1.title")).toBe("y");
        expect(rt.internals.hub.valueAt("Detail.external2")).toBe("y");
      });

      it("a store without devtools that holds an object of a store with devtools, from its first write on", async () => {
        start();
        const config = createZustand<Any>()(devtools(() => ({ light: { bg: "white" }, dark: { bg: "black" } }), { name: "config" }));
        const theme = createZustand<Any>()(() => ({ bg: "" }));
        await show(function App() {
          return `${useStore(theme, (s: Any) => s.bg)} ${useStore(config, (s: Any) => s.light.bg)}`;
        });
        const one = await answer(() => theme.setState(config.getState().light, true));
        expect(rt.internals.hub.field("App.external0")?.writer).toBe(one);
        const two = await answer(() => theme.setState(config.getState().dark, true));
        expect(box.textContent).toBe("black white");
        expect(leaves("App")).toEqual(["App.external0"]);
        expect(rt.internals.hub.field("App.external0")?.writer).toBe(two);
      });

      it("the second of two stores under one name, a store whose registration ended, several in one devtools connection", async () => {
        start({ redux: false });
        const make = () => createStore((s: Any = { n: 0 }, a: Any) => (a.type === "inc" ? { n: s.n + 1 } : s), genclassEnhancer(rt, { name: "app" })) as Any;
        const [first, second] = [make(), make()]; // what StrictMode does to useState(make): the page may keep either
        const name = `app${prod}`; // Zustand keeps connections by name for the page's life
        const a = createZustand<Any>()(devtools(() => ({ n: 0 }), { name, store: "a" }));
        createZustand<Any>()(devtools(() => ({ m: 0 }), { name, store: "b" }));
        const use = R.React.useSyncExternalStore;
        await show(function App() {
          return `${use(first.subscribe, () => first.getState().n)} ${use(second.subscribe, () => second.getState().n)} ${useStore(a, (s: Any) => s.n)}`;
        });
        await answer(() => (first.dispatch({ type: "inc" }), a.setState({ n: 7 })));
        await answer(() => first.dispatch({ type: "inc" }));
        expect(recorded()).toContain(2);
        expect(recorded()).toContain(7);
        rt.internals.hub.unregister("app");
        for (let i = 0; i < 3; i++) await answer(() => second.dispatch({ type: "inc" }));
        expect(box.textContent).toBe("2 3 7");
        expect(recorded()).toContain(3);
      });
    });

    it("follows a hook that turns to another store, one that is followed and back", async () => {
      start();
      const plain = createZustand<Any>()(() => ({ n: 0 }));
      const known = createZustand<Any>()(devtools(() => ({ n: 0 }), { name: "known" }));
      let set!: (v: unknown) => void;
      await show(function C() {
        const [s, setS] = R.React.useState(() => plain);
        set = setS;
        return String(useStore(s, (x: Any) => x.n));
      });
      const at = () => rt.internals.hub.valueAt("C.external0");
      await answer(() => plain.setState({ n: 1 }));
      expect(at()).toBe(1);
      await answer(() => set(() => known));
      await answer(() => known.setState({ n: 5 }));
      expect(box.textContent).toBe("5");
      expect(at()).toBeUndefined();
      const v = rt.internals.hub.get("C")?.version;
      await answer(() => known.setState({ n: 6 }));
      expect(rt.internals.hub.get("C")?.version).toBe(v);
      await answer(() => set(() => plain));
      const op = await answer(() => plain.setState({ n: 2 }));
      expect(box.textContent).toBe("2");
      expect(at()).toBe(2);
      expect(rt.internals.hub.field("C.external0")?.writer).toBe(op);
    });

    it("calls no function of the app, runs no getter and reads no context", async () => {
      start();
      const h = R.React.createElement;
      const calls: string[] = [];
      const online = { v: true, ls: new Set<() => void>() };
      const sub = (l: () => void) => (online.ls.add(l), () => online.ls.delete(l));
      const services = R.React.createContext(null);
      const strict = new Proxy({ user: "ann" } as Any, {
        get: (t, k) => {
          if (typeof k === "string" && !(k in t)) throw new Error(`no ${k}`);
          return t[k as string];
        },
      });
      const other = R.React.createContext(null);
      const store = configureStore();
      const own = {
        get getState() {
          return calls.push("getter"), () => 0;
        },
        get subscription() {
          return calls.push("getter"), null;
        },
        subscribe: sub,
        devtools: undefined,
      };
      let set!: (v: unknown) => void;
      const Editor = ({ logout, save }: Any) => {
        const [draft, setDraft] = R.React.useState("");
        set = setDraft;
        const user = R.React.useContext(services).user;
        R.React.useContext(other);
        R.React.useMemo(() => [() => save(draft), () => logout()], [logout, save, draft, user]); // a pair, as with-selector's
        const on = R.React.useSyncExternalStore(sub, () => online.v);
        R.React.useCallback(() => own, [own, logout]); // as Zustand 5's
        const still = R.React.useSyncExternalStore(sub, () => online.v);
        return `${draft} ${user} ${on} ${still} ${L.useSelector((s: Shop) => s.q)}`;
      };
      await show(
        () => h(Editor, { logout: () => calls.push("logout"), save: () => calls.push("save") }),
        (n) => h(other.Provider, { value: own }, h(L.Provider, { store }, h(services.Provider, { value: strict }, n))),
      );
      await answer(() => set("x"));
      await answer(() => ((online.v = false), online.ls.forEach((l) => l()), store.dispatch({ type: "q", q: "pa" })));
      expect(box.textContent).toBe("x ann false false pa");
      expect(calls).toEqual([]);
      expect(leaves("Editor")).toEqual(["Editor.state0", "Editor.external0", "Editor.external1"]);
    });

    it("asks no registered store for its state on a commit about something else", async () => {
      start();
      let reads = 0;
      rt.guard("form", { get: () => (reads++, { a: 1 }), set: () => {} });
      const z = createZustand<Any>()(() => ({ n: 0 }));
      const h = R.React.createElement;
      const rows = Array.from({ length: 50 }, (_, i) => Object.assign(() => useStore(z, (s: Any) => s.n), { displayName: `Row${i}` }));
      await show(() => h("p", null, rows.map((c, key) => h(c, { key }))));
      reads = 0;
      await answer(() => z.setState({ n: 1 }));
      expect(reads).toBeLessThanOrEqual(1); // the checkpoint after the answer
    });
  });

it("stores made before GenClass.init: one store each, and a second runtime still sees those only a hook shows", async () => {
  for (const k of KEYS) delete W[k];
  const { registerDiscovery } = await import("../src/discover/index.js");
  registerDiscovery({ early: true });
  for (const k of Object.keys(req.cache)) if (/[\\/]node_modules[\\/]zustand[\\/]/.test(k)) delete req.cache[k];
  const R = loadReact(false);
  const useStore = req("zustand/react").useStore;
  const counter = () => createStore((s: Any = { r: 0 }, a: Any) => (a.type === "inc" ? { r: s.r + 1 } : s), (W.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ as Any)()) as Any;
  const cart = createZustand<Any>()(devtools(() => ({ n: 0 }), { name: "cart" }));
  const redux = counter();
  const clock = new FakeClock();
  const init = () => createRuntime({ clock, global: globalThis, decider: null, mode: "observe", report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
  const use = R.React.useSyncExternalStore;
  let rt = init();
  const recorded = () => [...rt.internals.hub.stores.values()].flatMap((s) => [...s.leaves.keys()]);
  const box = document.createElement("div");
  let set!: (v: unknown) => void;
  let root = R.client.createRoot(box);
  root.render(
    R.React.createElement(function Cart() {
      const [open, setOpen] = R.React.useState("a");
      set = setOpen;
      return `${open} ${useStore(cart, (s: Any) => s.n)} ${use(redux.subscribe, () => redux.getState().r)}`;
    }),
  );
  await drain(8);
  set("b"); // a store for the component, while devtools have not told of any write
  await drain(8);
  for (const n of [1, 2]) {
    cart.setState({ n });
    redux.dispatch({ type: "inc" });
    await drain(8);
  }
  expect(box.textContent).toBe("b 2 2");
  expect(recorded().filter((k) => k.startsWith("Cart."))).toEqual(["Cart.state0"]);
  root.unmount();
  rt.destroy();
  await drain(8);

  const late = counter(); // between two runtimes (React StrictMode's effects, a hot reload)
  rt = init();
  root = R.client.createRoot(box);
  root.render(
    R.React.createElement(function Two() {
      return `${use(redux.subscribe, () => redux.getState().r)} ${use(late.subscribe, () => late.getState().r)}`;
    }),
  );
  await drain(8);
  for (const s of [redux, late, redux]) {
    s.dispatch({ type: "inc" });
    await drain(8);
  }
  expect(box.textContent).toBe("4 1");
  expect(recorded().map((k) => rt.internals.hub.valueAt(k))).toContain(4); // the first store is this runtime's no more
  root.unmount();
  rt.destroy();
  for (const k of KEYS) delete W[k];
});
