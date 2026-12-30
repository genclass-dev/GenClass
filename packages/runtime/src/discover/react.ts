// Automatic React state discovery (InitOptions.autoState.react): every React ≥ 16.8 renderer (development and
// production builds) reports to `window.__REACT_DEVTOOLS_GLOBAL_HOOK__` if it exists when react-dom is evaluated.
//
// - The hook: installed when absent (a minimal DevTools hook, as react-scan/bippy do); when a real one exists (the
//   React DevTools extension, React Refresh) its inject/onCommitFiberRoot/onCommitFiberUnmount are chained, never
//   replaced, and called first. GenClass must be on the page before react-dom (the one line, first).
// - Writers: a renderer that injects before it renders gets a dispatcher tap. Its hooks dispatcher property
//   (`ReactSharedInternals.H` in React 19, `ReactCurrentDispatcher.current` before) becomes an accessor that hands
//   React an object inheriting from each dispatcher whose own useState/useReducer return a wrapped setter: stable per
//   hook (the wrapper is created once per setter and React hands the same setter to every render), it calls the real
//   setter unchanged and first notes the ambient op. Class components: the instance's `updater` is wrapped the same way.
//   A commit that happens in a later task (React's scheduler) is thereby still attributed to the op that called setState
//   (a fetch callback, a timer, a user handler). Writes without a captured writer use the op ambient at commit time.
//   A page may hold two copies of GenClass (a test runner's next to the app's own): the copy whose tap comes second
//   goes around the first one's, so both know the writer. Any other accessor found there is left as it was.
// - Commits: onCommitFiberRoot walks only fibers that re-rendered (a child whose `child` pointer is unchanged was not
//   re-rendered, as in React DevTools), skips newly mounted subtrees (a component's store is created on its first
//   state change, with the previous values as its initial state) and stops at a per-commit time budget (1 ms).
// - Stores: one observed-only store per component instance, named after the component (displayName or function
//   name; in production builds, where names are minified or gone, after the first element it renders, else what is
//   left of its name, else `Component`), made when a recorded value first changes: at most 3 instances per component
//   type (`Name`, `Name_2`, `Name_3`) and 48 component stores in all. A component the build left without a name of its
//   own gets 1, and 16 places are kept for these, so that no component with a name loses its place to them.
//   Fields: `Name.state0`, `Name.state1`, ... (useState/useReducer in hook order), `Name.external0`, ...
//   (useSyncExternalStore snapshots); a class component's state object is the store value.
// - Views: a change of a useSyncExternalStore hook that a store GenClass follows already told of (Redux, Zustand's
//   devtools, a store the app registered) is not recorded a second time, and the hook has no field while that is so
//   (src/discover/views.ts has the rule). Every other hook has the number it always had.
// - Skipped: anonymous components in development builds (in production ones a component that has a name in the source
//   can be anonymous too: bundlers inline one whose only use is at the top level of a module) and unnamed `forwardRef`
//   ones in both (UI kits), known framework internals (development names and displayNames), values that are functions,
//   promises, React elements, DOM nodes, class instances or objects holding them (router caches, query clients).
// - Secrets: what a password, card or one-time-code input holds, or held since the page loaded, is redacted wherever
//   the app copied it to in its state (the first 512 parts of a value and 512 more in its lists), and so is from then
//   on all that comes to the same place. Not seen, among others: a text that only contains it, a Map or a Set, a code
//   with a leading zero kept as a number, a value set by a script, a field nothing marks. Field names are redacted by the default
//   redactor as usual.

import { discoveryRegistry } from "./registry.js";
import { isSensitiveField, labelText } from "../observe/dom-user.js";
import { REDACTED, fnv1a, isPlainObject, isSensitiveName } from "../util.js";
import type { Setter } from "../reflex/redo.js";
import type { Captured, DiscoveryHost, ObservedStore, WalkStats } from "./types.js";
import { storeBase } from "./types.js";
import { createViews, isData, type Hook } from "./views.js";

const HOOK_KEY = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
/** Per-commit time budget (ms): the walk stops there and the rest of this commit is not looked at. */
export const COMMIT_BUDGET_MS = 1;
/** Fibers visited per commit at most (a second bound next to the time budget). */
const MAX_VISIT = 20_000;
const MAX_INSTANCES = 3;
const MAX_COMPONENT_STORES = 48;
/** Stores of components the build left without a name of their own (`TypeRec.extra`), next to the 48 of the others. */
const MAX_EXTRA_STORES = 16;
const MAX_HOOK_FIELDS = 16;
const SAMPLES = 1024;
const MAX_ERRORS = 5;

// Fiber tags (stable since React 16.8).
const FUNCTION = 0;
const CLASS = 1;
const INDETERMINATE = 2;
const FORWARD_REF = 11;
const SIMPLE_MEMO = 15;

/** Framework components whose state is not app state (their development names; production names are minified). */
const INTERNAL = new Set([
  "AppRouter",
  "Router",
  "ServerRoot",
  "Root",
  "HotReload",
  "ReactDevOverlay",
  "DevOverlay",
  "AppDevOverlay",
  "AppDevOverlayErrorBoundary",
  "ErrorBoundary",
  "ErrorBoundaryHandler",
  "GlobalError",
  "LayoutRouter",
  "InnerLayoutRouter",
  "OuterLayoutRouter",
  "RenderFromTemplateContext",
  "ScrollAndFocusHandler",
  "InnerScrollAndFocusHandler",
  "RedirectBoundary",
  "RedirectErrorBoundary",
  "NotFoundBoundary",
  "NotFoundErrorBoundary",
  "HTTPAccessFallbackBoundary",
  "HTTPAccessFallbackErrorBoundary",
  "DevRootHTTPAccessFallbackBoundary",
  "LoadingBoundary",
  "MetadataBoundary",
  "ViewportBoundary",
  "OutletBoundary",
  "HandleISRError",
  "AppRouterAnnouncer",
  "LinkComponent",
  "Link",
  "Image",
  "ImageElement",
  "Script",
  "Head",
  "RouterProvider",
  "DataRoutes",
  "RenderedRoute",
  "RenderErrorBoundary",
  "BrowserRouter",
  "HashRouter",
  "MemoryRouter",
  "StaticRouter",
  "Routes",
  "Suspense",
  "StrictMode",
  "Profiler",
  "Fragment",
]);

type AnyObj = Record<string, unknown>;

/**
 * react-dom/server's dispatcher, whose effect hooks are all one empty function (in the browser: `renderToString`). It
 * compares the property with its own object, and its setters do nothing.
 */
const isServer = (d: AnyObj): boolean => !!d.useEffect && d.useEffect === d.useImperativeHandle && d.useEffect !== d.useState;

/** `{}` or `[]`. */
const isEmpty = (v: unknown): boolean => {
  try {
    return Array.isArray(v) ? !v.length : isPlainObject(v) && !Object.keys(v).length;
  } catch {
    return false; // a revoked proxy
  }
};

/**
 * A text or number as a key to compare by: a hash of its first 99 characters without the spaces and signs people put
 * into a card number or a code; "" when fewer than three are left.
 */
const keyOf = (v: unknown): string => {
  const t = String(v).slice(0, 99).replace(/[\s()+,./_-]/g, "");
  return t[2] ? fnv1a(t) + t.length : "";
};

/** A bundler-minified identifier: 1–2 characters, or 3 with a digit, `$` or `_`. */
export function isMinified(name: string): boolean {
  return name.length <= 2 || (name.length === 3 && /[0-9$_]/.test(name));
}

/** Generic data attributes of UI kits (state, layout) and routers (`data-discover`: every React Router link), not names. */
const GENERIC_DATA = /^data-(discover|state|slot|side|align|orientation|disabled|highlighted|selected|active|open|placeholder|theme|size|variant|testid-skip|radix-.*|headlessui-.*|rk|reactroot|nextjs-.*|sentry-.*)$/;

/** camelCase of a label: "order-chip" -> "orderChip", "Add to order" -> "addToOrder". */
function camel(s: string): string {
  const ws = s.split(/[^A-Za-z0-9]+/).filter(Boolean).slice(0, 4);
  return ws.map((w, i) => (i ? w[0].toUpperCase() : w[0].toLowerCase()) + w.slice(1)).join("");
}

/**
 * What a component instance renders, as a name: its first element's id, data-testid, first data-* attribute, aria-label
 * (not one with a number, which counts what the instance shows just now: "3 items") or name.
 */
export function labelOf(el: Element): string {
  const id = el.getAttribute("id");
  if (id && !/\d{3,}|^:r|^«|^_r_/i.test(id)) return camel(id); // not React's useId ids
  const t = el.getAttribute("data-testid") ?? el.getAttribute("data-test");
  if (t) return camel(t);
  for (const { name } of Array.from(el.attributes ?? []).slice(0, 24)) if (name.startsWith("data-") && !GENERIC_DATA.test(name)) return camel(name.slice(5));
  let a = el.getAttribute("aria-label");
  if (!a || /\d/.test(a)) a = el.getAttribute("name");
  if (a && a.length <= 40) return camel(a);
  return "";
}

const HOST_COMPONENT = 5;

/** The first label among the first elements a fiber renders (depth-first: up to 8 elements, 64 fibers). */
function hostLabel(f: Fiber): string {
  try {
    const stack: Fiber[] = [];
    let c: Fiber | null = f.child;
    let hosts = 0;
    for (let n = 0; c && n < 64 && hosts < 8; n++) {
      if (c.tag === HOST_COMPONENT) {
        hosts++;
        const el = c.stateNode as Element | null;
        const l = el && typeof el.getAttribute === "function" ? labelOf(el) : "";
        if (l) return l;
      }
      if (c.sibling) stack.push(c.sibling);
      c = c.child ?? stack.pop() ?? null;
    }
  } catch {
    /* no label */
  }
  return "";
}

interface Fiber {
  tag: number;
  type: unknown;
  elementType?: unknown;
  stateNode: unknown;
  memoizedState: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
}

interface TypeRec {
  base: string;
  /** A production build left it no name of its own: an app's component it inlined, or a library's. One store, not three. */
  extra: boolean;
  /** Stores there may still be of its kind: with a name of their own, or without. */
  places: { free: number };
  /** The name is not the component's own (production build): stores are named after the instance's first element instead. */
  minified: boolean;
  /** Store of each instance slot (kept when its instance unmounts, so a remount writes to the same store). */
  stores: ObservedStore[];
  /** The instances recorded: 3 at most, 1 of a component without a name. */
  owners: (InstRec | null)[];
}

interface InstRec {
  type: TypeRec;
  slot: number;
  /** Field name -> value as last recorded. */
  values: AnyObj;
  /** Field names never recorded (a value that is not app data: element, promise, class instance, ...). */
  rejected: Set<string>;
  /** Redacted from now on, because it held what a sensitive input held: `state0`, `state1.card.number`, `state2[]` (every element). */
  secret: Set<string>;
  /** A change was recorded (values hold what the store holds). */
  started: boolean;
}

export interface ReactDiscovery {
  uninstall(): void;
  stats(): WalkStats & { renderers: number; tapped: number; components: number };
}

/** Install the DevTools hook (or chain onto the page's). Null when there is nothing to do (no window). */
export function installReactDiscovery(host: DiscoveryHost): ReactDiscovery | null {
  const g = host.global as AnyObj;
  if (typeof g.document !== "object" || !g.document) return null;
  let active = true;
  const stats: WalkStats = { commits: 0, overBudget: 0, visited: 0, samples: [], errors: 0 };
  let renderers = 0;
  let tapped = 0;
  const named = { free: MAX_COMPONENT_STORES };
  const extra = { free: MAX_EXTRA_STORES };
  const typeRecs = new WeakMap<object, TypeRec>();
  const insts = new WeakMap<object, InstRec>();
  /** setState / class updater -> the writer captured when the app called it (consumed by the next commit). */
  const pending = new WeakMap<object, Captured>();
  const doc = g.document as Document;

  const fail = (where: string, e: unknown) => {
    const off = ++stats.errors === MAX_ERRORS;
    if (off) active = false;
    if (off || stats.errors === 1) host.log(`React state discovery: ${where} failed${off ? "; turned off" : ""}`, e);
  };

  // ------------------------------------------------------------------------------------------ dispatcher tap

  const dispatchWraps = new WeakMap<object, unknown>();
  const wrappedDispatchers = new WeakMap<object, object>();
  /** wrapped dispatcher -> React's own */
  const unwrapped = new WeakMap<object, unknown>();
  const tappedRefs = new WeakSet<object>();
  const tappedInstances = new WeakSet<object>();

  /** The setter React made, kept by `keepRaw` while another copy of GenClass wraps it on its way to us. */
  let raw: object | null = null;

  const note = (key: object, set?: Setter, args?: unknown[]): void => {
    try {
      if (active) pending.set(key, host.capture(set, args));
    } catch {
      /* never break a setState */
    }
  };

  const wrapSetter = (d: (...a: unknown[]) => unknown, key: object): unknown => {
    let w = dispatchWraps.get(d);
    if (w === undefined) {
      w = function (this: unknown, ...a: unknown[]) {
        note(key, w as Setter, a);
        return d.apply(this, a);
      };
      dispatchWraps.set(d, w);
    }
    return w;
  };

  /** The setter knows what React last showed of its state, and the reducer behind it (src/reflex/redo.ts). */
  const tapResult = (r: unknown, reducer?: unknown): unknown => {
    try {
      if (Array.isArray(r) && typeof r[1] === "function") Object.assign((r[1] = wrapSetter(r[1] as (...a: unknown[]) => unknown, raw ?? (r[1] as object))) as object, { s: r, r: reducer });
    } catch {
      /* the result goes back to React unchanged */
    }
    raw = null;
    return r;
  };

  const keepRaw = (r: unknown): unknown => {
    raw = Array.isArray(r) && typeof r[1] === "function" ? (r[1] as object) : null;
    return r;
  };

  /**
   * A dispatcher whose useState/useReducer results pass through `seen`. It inherits every other hook from React's
   * (also when that is React DevTools' inspection Proxy, whose traps then still see each lookup).
   */
  const hooked = (o: AnyObj, seen: (r: unknown, reducer?: unknown) => unknown): AnyObj => {
    const w = Object.create(o) as AnyObj;
    for (const k of ["useState", "useReducer"]) {
      const f = o[k] as (...a: unknown[]) => unknown;
      w[k] = function (this: unknown, ...a: unknown[]) {
        return seen(f.apply(this, a), k === "useReducer" ? a[0] : undefined);
      };
    }
    return w;
  };

  const wrapDispatcher = (d: unknown): unknown => {
    if (!d || unwrapped.has(d)) return d;
    const cached = wrappedDispatchers.get(d);
    if (cached) return cached;
    const o = d as AnyObj;
    if (typeof o.useState !== "function" || typeof o.useReducer !== "function" || isServer(o)) {
      wrappedDispatchers.set(d, d);
      return d;
    }
    const w = hooked(o, tapResult);
    wrappedDispatchers.set(d, w);
    unwrapped.set(w, d);
    return w;
  };

  /** React 19: `H`; 16.8–18: `current`. Only before the renderer's first render (else setter identities would change). */
  const tapDispatcherRef = (ref: unknown): void => {
    if (!ref || typeof ref !== "object" || tappedRefs.has(ref)) return;
    tappedRefs.add(ref);
    const key = "H" in ref ? "H" : "current";
    const desc = Object.getOwnPropertyDescriptor(ref, key);
    if (!desc?.configurable) return;
    const { get, set } = desc;
    if (get ? !set : set) return;
    let cur: unknown = get ? get.call(ref) : desc.value;
    // set by this React's first render (another renderer of it was there before us): the setters are handed out
    if (cur) return;
    let curW: unknown = cur;
    let copy = false;
    /**
     * React's dispatcher `o` through the accessor that was here first. Another copy of GenClass hands out an object
     * that inherits from the one it was given: it is given one that keeps React's own setter (what a commit is
     * looked up by), and ours goes around what it hands out. Any other accessor has its place back from its first
     * dispatcher on, before it is asked: its setter may call a hook, which reads the property (signals-react 1.x, 2.x).
     */
    const around = (o: unknown): unknown => {
      const known = o && wrappedDispatchers.get(o);
      if (known) return known;
      if (o && isServer(o as AnyObj)) return o;
      if (!copy) Object.defineProperty(ref, key, desc);
      set!.call(ref, o);
      const t = get!.call(ref);
      if (o && !Object.prototype.isPrototypeOf.call(o, t)) return t;
      if (!copy) Object.defineProperty(ref, key, ours);
      if (!o) return t;
      set!.call(ref, hooked(o as AnyObj, keepRaw));
      const w = wrapDispatcher(get!.call(ref)) as object;
      wrappedDispatchers.set(o, w);
      unwrapped.set(w, o);
      if (!copy) tapped++;
      copy = true;
      return w;
    };
    const ours: PropertyDescriptor = {
      configurable: true,
      enumerable: desc.enumerable,
      // the wrapped copy even after uninstall: its setters stay the same functions (they pass through when inactive)
      get() {
        return curW;
      },
      set(d: unknown) {
        const o = unwrapped.get(d as object) ?? d;
        if (o === cur) return;
        cur = o;
        try {
          curW = get ? around(o) : wrapDispatcher(o);
        } catch {
          curW = o;
        }
      },
    };
    Object.defineProperty(ref, key, ours);
    if (!get) tapped++;
  };

  const tapClassInstance = (i: AnyObj): void => {
    const u = i.updater as AnyObj | undefined;
    // once per instance: on a page with two copies of GenClass the updater there may be the other one's, around ours
    if (typeof u?.enqueueSetState !== "function" || tappedInstances.has(i)) return;
    tappedInstances.add(i);
    const w = Object.create(u) as AnyObj;
    for (const k of ["enqueueSetState", "enqueueReplaceState"]) {
      const f = u[k];
      if (typeof f === "function")
        w[k] = (...a: unknown[]) => {
          note(i);
          return (f as (...x: unknown[]) => unknown).apply(u, a);
        };
    }
    try {
      i.updater = w;
    } catch {
      /* a frozen instance: commit-time attribution */
    }
  };

  // ----------------------------------------------------------------------------------------------- naming

  const typeRecOf = (f: Fiber): TypeRec | null => {
    const key = (f.tag === SIMPLE_MEMO ? (f.elementType as object) : null) ?? (f.type as object);
    if (!key) return null;
    let tr = typeRecs.get(key);
    if (tr !== undefined) return tr.base ? tr : null;
    const t = f.type as AnyObj | null;
    const fn = f.tag === FORWARD_REF ? (t?.render as AnyObj | undefined) : t;
    const display = (key as AnyObj).displayName || fn?.displayName;
    const given = display || fn?.name;
    const name = typeof given === "string" ? given : "";
    // error boundaries hold errors, not app data (Next.js and React Router boundaries are classes like this)
    const boundary = f.tag === CLASS && !!t && (typeof t.getDerivedStateFromError === "function" || typeof (t.prototype as AnyObj | undefined)?.componentDidCatch === "function");
    // Only development fibers have _debugOwner. A production build keeps a displayName as it was written, but shortens
    // a function's name, drops it when it inlines the component (one whose only use is at the top level of a module), or
    // leaves it the name of the property it is in: `Component` or `component` in a route table, `Image` in a map of
    // content blocks. None of these is the component's own name, nor a framework's.
    // Unnamed forwardRef components stay out: a UI kit's lose their names in every minified build and would fill the
    // places.
    const prod = !("_debugOwner" in f);
    const left = prod && !display;
    const own = name === "default" || name === "Anonymous" ? "" : storeBase(name);
    const base = boundary || (INTERNAL.has(name) && !left) ? "" : own || (prod && f.tag !== FORWARD_REF ? "Component" : "");
    const noName = !own || INTERNAL.has(name);
    tr = {
      base,
      extra: noName,
      places: noName ? extra : named,
      minified: isMinified(base) || (left && (base === "Component" || INTERNAL.has(base) || /^[a-z]/.test(base))),
      stores: [],
      owners: Array(noName ? 1 : MAX_INSTANCES).fill(null) as null[],
    };
    typeRecs.set(key, tr);
    return base ? tr : null;
  };

  // ---------------------------------------------------------------------------------------- value filters

  /** Inputs for a secret, for good: "show password" makes one a text input, and its label may go. */
  const sensitive = new WeakSet<object>();
  /**
   * What password, card and one-time-code inputs have held since the page loaded (`keyOf`): the app's copy of it often
   * outlives the input, or is made in the commit that takes the input away.
   */
  const held = new Set<string>();
  const wasHeld = (discoveryRegistry.held = (v) => (typeof v === "string" || (typeof v === "number" && v > 999)) && held.has(keyOf(v)));
  const hold = (v: string): string => {
    const k = keyOf(v);
    if (held.size > 999) held.clear();
    if (k) held.add(k);
    return v;
  };
  /**
   * What the input holds when it is one for a secret, else "". One that was not is asked again: its label or hint may
   * come after it (translations), and a form's next step may use the same input. `typed`: asked by its labels too, for
   * which the browser searches the whole page; those of the other inputs are read from their side (`secrets`).
   */
  const secretIn = (el: HTMLInputElement, typed = false): string => {
    const v = el.value || "";
    if (!sensitive.has(el) && !((v || el.type === "password") && isSensitiveField(el, typed))) return "";
    sensitive.add(el);
    return hold(v);
  };
  /** The page's labels and fields: live lists, which the browser searches the page for only after elements came or went. */
  let fields: HTMLCollectionOf<Element>[];
  /** What those for a secret hold right now (lazily, once per commit). */
  let secretsMemo: Set<string> | null = null;
  const secrets = (): Set<string> => {
    if (secretsMemo) return secretsMemo;
    const out = new Set<string>();
    let runs: string[] = [];
    try {
      fields ??= ["label", "input", "textarea"].map((t) => doc.getElementsByTagName(t));
      for (const list of fields)
        for (let i = 0, el; i < 300 && (el = list[i]); i++) {
          const of = (el as HTMLLabelElement).control;
          if (of && isSensitiveName(labelText(el))) sensitive.add(of);
          const v = secretIn(el as HTMLInputElement);
          if (!v) continue;
          out.add(v);
          // a code or a card number typed over several boxes (6 characters in each at most): what up to 8 neighbours of
          // one length hold together
          runs = !v[6] && v.length === runs[runs.length - 1]?.length ? [...runs.slice(-7).map((r) => hold(r + v)), v] : [v];
        }
    } catch {
      /* no secrets known */
    }
    return (secretsMemo = out);
  };
  /** Typed, pasted or filled in: noted before the app hears of it. */
  const onInput = (e: Event): void => {
    try {
      if (active && secretIn((e.composedPath?.()[0] ?? e.target) as HTMLInputElement, true)) secrets();
      secretsMemo = null;
    } catch {
      /* never break an input */
    }
  };
  doc.addEventListener?.("input", onInput, true);

  /**
   * The value as recorded: what a sensitive input holds or held is redacted, and from then on so is all that comes to
   * the same place of this instance. Looked at are 512 parts of the value, an object's texts and numbers before the
   * objects in it, and 512 more in its lists (`left`): a long one (countries) takes nothing from what stands beside it.
   */
  const recordable = (rec: InstRec, at: string, v: unknown, depth = 0, left = [512, 512]): unknown => {
    // an emptied field says nothing of what was in it, and is how a late answer that wipes it shows
    if (rec.secret.has(at)) return (v ?? "") === "" ? v : REDACTED;
    if (--left[+at.includes("[")] < 0) return v;
    const text = typeof v === "string";
    if (text || typeof v === "number") {
      // One or two characters are in much other state too: compared only where a form keeps what is typed. A number: from
      // four digits on.
      if (!(text && (depth < 2 || v[2]) && secrets().has(v)) && !wasHeld(v)) return v;
      rec.secret.add(at);
      return REDACTED;
    }
    const list = Array.isArray(v);
    if (!(list || isPlainObject(v)) || !(secrets().size || held.size)) return v;
    let out: AnyObj | undefined;
    const keys = Object.keys(list ? v.slice(0, 512) : v).slice(0, 512);
    for (const deep of [false, true])
      for (const k of keys) {
        const x = (v as AnyObj)[k];
        if ((typeof x === "object") !== deep) continue;
        const y = recordable(rec, list ? `${at}[]` : `${at}.${k}`, x, list && typeof x === "string" ? 0 : depth + 1, left);
        if (!Object.is(x, y)) (out ??= (list ? v.slice() : { ...v }) as AnyObj)[k] = y;
      }
    return out ?? v;
  };

  // ----------------------------------------------------------------------------------------------- hooks

  /** useTransition's pending flag is a state hook followed by a hook holding the start function. */
  const isTransitionFlag = ({ next: n, memoizedState: v }: Hook): boolean => n?.queue === null && typeof n.memoizedState === "function" && typeof v === "boolean";

  /** Every state hook of a function component: its field name, the hook, the same one before (`p`: the hooks before). */
  const eachHook = (first: unknown, p: unknown, cb: (name: string, h: Hook, before: Hook | null) => void): void => {
    let s = 0;
    let e = 0;
    let hp = p as Hook | null;
    for (let h = first as Hook | null, n = 0; h && n < 128; h = h.next, hp = hp?.next ?? null, n++) {
      const q = h.queue as AnyObj | null;
      if (!q) continue;
      if (typeof q.dispatch === "function" && typeof q.lastRenderedReducer === "function") {
        if (s++ < MAX_HOOK_FIELDS && !isTransitionFlag(h)) cb(`state${s - 1}`, h, hp);
      } else if (typeof q.getSnapshot === "function" && !("dispatch" in q) && e++ < MAX_HOOK_FIELDS) cb(`external${e - 1}`, h, hp);
    }
  };

  const views = createViews(
    () => host.hub,
    () => host.clock.now(),
  );

  /** Field name -> value for a function component's hook list; `skip`: fields left out. */
  const hookFields = (first: unknown, skip: (name: string, h: Hook) => boolean): AnyObj => {
    const out: AnyObj = {};
    eachHook(first, null, (name, h) => {
      if (!skip(name, h)) out[name] = h.memoizedState;
    });
    return out;
  };

  // ----------------------------------------------------------------------------------------------- stores

  const known = (f: Fiber, p: Fiber): InstRec | undefined => insts.get(f) ?? insts.get(p);
  /** Components without a record that were asked about in this commit. */
  let asked = new Map<TypeRec, number>();
  /**
   * This component is recorded, or could be: only then is it worth asking what its hooks show. At most 3 instances are
   * recorded, so no more than 3 others are asked in a commit: of a thousand rows that read one store, the first say it.
   */
  const counts = (f: Fiber, p: Fiber): boolean => {
    if (known(f, p)) return true;
    const tr = typeRecOf(f);
    if (!tr?.owners.includes(null)) return false;
    const n = asked.get(tr) ?? 0;
    asked.set(tr, n + 1);
    return n < MAX_INSTANCES;
  };

  /** `token`: only empty objects took the place of empty ones (`forceUpdate({})`), which says nothing of the state. */
  const instOf = (f: Fiber, p: Fiber, cls: boolean, token = false): InstRec | null => {
    const key = cls ? (f.stateNode as object | null) : f;
    if (!key) return null;
    let rec = insts.get(key) ?? insts.get(p);
    if (rec) {
      insts.set(key, rec);
      return rec;
    }
    const tr = typeRecOf(f);
    const slot = tr && !(token && tr.extra) ? tr.owners.indexOf(null) : -1;
    if (!tr || slot < 0) return null;
    rec = { type: tr, slot, values: {}, rejected: new Set(), secret: new Set(), started: false };
    tr.owners[slot] = rec;
    insts.set(key, rec);
    if (!cls) insts.set(p, rec);
    else tapClassInstance(key as AnyObj);
    return rec;
  };

  /** The instance's slot is free again: it unmounted, or it holds nothing that can be recorded. */
  const release = (f: Fiber): void => {
    for (const k of [f, f.alternate, f.stateNode] as object[]) {
      const rec = insts.get(k);
      if (rec) rec.type.owners[rec.slot] = null;
      insts.delete(k);
    }
  };

  const storeOf = (u: Pending): ObservedStore | null => {
    const rec = u.rec;
    const tr = rec.type;
    const have = tr.stores[rec.slot];
    if (have) return have;
    if (!tr.places.free) return null;
    // a minified name ("e", "Xt") or none says nothing: name the store after what the instance renders (data-*, id, aria-label)
    let b = tr.base;
    if (tr.minified) {
      const l = storeBase(hostLabel(u.fiber));
      if (l && !held.has(keyOf(l))) b = l;
    }
    // instance slots: Name, Name_2, Name_3 (a second component type with the same name is deduplicated by the host)
    const base = rec.slot > 0 ? `${b}_${rec.slot + 1}` : b;
    const st = host.observed(base, rec.values, "react");
    if (!st) return null;
    tr.places.free--;
    tr.stores[rec.slot] = st;
    return st;
  };

  const filtered = (rec: InstRec, raw: AnyObj): AnyObj => {
    const out: AnyObj = {};
    for (const k in raw) {
      if (rec.rejected.has(k)) continue;
      const v = raw[k];
      try {
        if (isData(v)) {
          out[k] = recordable(rec, k, v);
          continue;
        }
      } catch {
        /* it cannot be read (another site's window, a revoked proxy): not app data */
      }
      rec.rejected.add(k);
    }
    return out;
  };

  interface Pending {
    rec: InstRec;
    fiber: Fiber;
    prev: AnyObj;
    next: AnyObj;
    /** field -> captured writer */
    writers: Map<string, Captured | undefined>;
    /** Fields that a followed store tells of now. */
    views?: Set<string>;
  }

  /** Who called this setter or updater last, once. */
  const take = (key: unknown): Captured | undefined => {
    const w = pending.get(key as object);
    pending.delete(key as object);
    return w;
  };

  const visit = (f: Fiber, p: Fiber, out: Pending[]): void => {
    if (f.memoizedState === p.memoizedState) return;
    const tag = f.tag;
    if (tag === CLASS) {
      const s = f.memoizedState;
      if (!isPlainObject(s)) return;
      const rec = instOf(f, p, true);
      if (!rec) return;
      const w = take(f.stateNode);
      const prev = isPlainObject(p.memoizedState) ? (p.memoizedState as AnyObj) : {};
      const next = s as AnyObj;
      const writers: Pending["writers"] = new Map();
      for (const k in next) if (!Object.is(next[k], prev[k])) writers.set(k, w);
      for (const k in prev) if (!(k in next)) writers.set(k, w);
      if (writers.size) out.push({ rec, fiber: f, prev, next, writers });
      return;
    }
    if (tag !== FUNCTION && tag !== FORWARD_REF && tag !== SIMPLE_MEMO && tag !== INDETERMINATE) return;
    // compare the two hook lists in step
    let token = true;
    let ask: boolean | undefined;
    const first = f.memoizedState as Hook;
    const shown = new Set<string>();
    const writers: Pending["writers"] = new Map();
    eachHook(first, p.memoizedState, (name, h, hp) => {
      if (hp && Object.is(h.memoizedState, hp.memoizedState)) return;
      if (name[0] === "e") {
        if (!(ask ??= counts(f, p))) return;
        if (views.changed(first, h, hp?.memoizedState)) return void shown.add(name);
      }
      token &&= isEmpty(h.memoizedState) && isEmpty(hp?.memoizedState);
      writers.set(name, take((h.queue as AnyObj).dispatch));
    });
    const have = known(f, p);
    const rec = writers.size || (have && [...shown].some((k) => k in have.values)) ? instOf(f, p, false, token) : null;
    if (!rec) return;
    // a hook that did not change: as it was recorded, or, for a component not recorded yet, unless a store tells of it
    const left = new Set<string>();
    const next = hookFields(first, (name, h) => {
      const no = shown.has(name) || (!writers.has(name) && (rec.started ? !(name in rec.values) : name[0] === "e" && views.holds(first, h)));
      if (no) left.add(name);
      return no;
    });
    out.push({ rec, fiber: f, prev: hookFields(p.memoizedState, (name) => left.has(name)), next, writers, views: shown });
  };

  /**
   * The fields of a recorded function component: without the hooks a followed store tells of now, with those it does not
   * (any more), as they stood when nobody asked.
   */
  const fit = (u: Pending): void => {
    const rec = u.rec;
    const gone = [...u.views!].filter((k) => k in rec.values);
    const back = [...u.writers.keys()].filter((k) => !(k in rec.values) && k in u.prev);
    if (!gone.length && !back.length) return;
    const values = { ...rec.values };
    for (const k of gone) delete values[k];
    const was = filtered(rec, Object.fromEntries(back.map((k) => [k, u.prev[k]])));
    rec.values = Object.assign(values, was);
    rec.type.stores[rec.slot]?.shape(rec.values);
  };

  const record = (list: Pending[]): void => {
    let fallback: Captured | null = null;
    for (const u of list) {
      const rec = u.rec;
      if (rec.started && u.views) fit(u);
      // first change of this instance: its previous values are where the store starts (or what a remount overwrites)
      const base = rec.started ? rec.values : filtered(rec, u.prev);
      const nextF = filtered(rec, u.next);
      // one write per writer, in the order the app made them
      const groups = new Map<Captured | null, string[]>();
      for (const [k, w] of u.writers) {
        // a value that is not app data (any more): the field keeps its last data value
        if (rec.rejected.has(k) || Object.is(nextF[k], base[k])) continue;
        const ws = w ?? (fallback ??= host.capture());
        const keys = groups.get(ws);
        if (keys) keys.push(k);
        else groups.set(ws, [k]);
      }
      if (!groups.size) {
        // nothing recordable changed: no store for it (yet), and the only slot of an extra type goes to another instance
        if (rec.type.extra && !rec.started) release(u.fiber);
        continue;
      }
      // the store of an instance that is gone: what this one started with is nobody's write
      const taken = !rec.started && rec.type.stores[rec.slot];
      rec.started = true;
      rec.values = base;
      const st = storeOf(u);
      if (!st) continue;
      if (u.views) st.shape(base); // a component that is back may show other hooks than the one before it did
      if (taken) st.write(base, null);
      const ordered = [...groups].sort((a, b) => (a[0]?.seq ?? 0) - (b[0]?.seq ?? 0));
      let cur = { ...base };
      // fields that changed without a report (a commit skipped at the budget): brought up to date by the first write
      for (const k in nextF) if (!u.writers.has(k) && !Object.is(cur[k], nextF[k])) cur[k] = nextF[k];
      for (const [w, keys] of ordered) {
        cur = { ...cur };
        for (const k of keys) {
          if (k in nextF) cur[k] = nextF[k];
          else delete cur[k];
        }
        rec.values = cur;
        st.write(cur, w);
      }
    }
  };

  // ------------------------------------------------------------------------------------------------ walk

  const now = () => host.clock.now();

  const onCommit = (root: unknown): void => {
    if (!active) return;
    const t0 = now();
    let visited = 0;
    let over = false;
    let mounted = false;
    secretsMemo = null;
    asked = new Map();
    const out: Pending[] = [];
    try {
      const cur = (root as { current?: Fiber } | null)?.current;
      const prev = cur?.alternate;
      if (!cur || !prev) return;
      const stack: Fiber[] = [cur, prev];
      while (stack.length) {
        const p = stack.pop()!;
        const f = stack.pop()!;
        if (++visited > MAX_VISIT || ((visited & 31) === 0 && now() - t0 > COMMIT_BUDGET_MS)) {
          over = true;
          break;
        }
        visit(f, p, out);
        if (f.child !== p.child) {
          // re-rendered children: each one with an alternate is an update; one without was mounted now (skipped)
          for (let c = f.child; c; c = c.sibling) {
            if (c.alternate) stack.push(c, c.alternate);
            else mounted = true;
          }
        }
      }
      if (out.length) record(out);
      if (mounted) secrets(); // an input may come with its value: the first change can be the one that takes it away
    } catch (e) {
      fail("a commit walk", e);
    } finally {
      stats.commits++;
      stats.visited += visited;
      if (over) stats.overBudget++;
      const d = now() - t0;
      if (stats.samples.push(d) > SAMPLES) stats.samples.shift();
      secretsMemo = null;
      views.done();
    }
  };

  const onUnmount = (fiber: unknown): void => {
    try {
      if (fiber) release(fiber as Fiber);
    } catch (e) {
      fail("an unmount", e);
    }
  };

  const onInject = (renderer: unknown, early: boolean): void => {
    renderers++;
    try {
      if (early) tapDispatcherRef((renderer as AnyObj | null)?.currentDispatcherRef);
    } catch (e) {
      fail("tapping a renderer", e);
    }
  };

  // ----------------------------------------------------------------------------------------- the hook itself

  let hook = g[HOOK_KEY] as AnyObj | undefined;
  if (hook === undefined) {
    let nextId = 0;
    const known = new Map<number, unknown>();
    const roots: Record<string, Set<unknown>> = {};
    const getFiberRoots = (id: unknown): Set<unknown> => (roots[id as string] ??= new Set());
    hook = {
      renderers: known,
      supportsFiber: true,
      _genclass: true,
      inject(renderer: unknown): number {
        known.set(++nextId, renderer);
        return nextId;
      },
      onCommitFiberRoot(id: unknown, root: { current?: { memoizedState?: { element?: unknown } | null } } | null): void {
        // as React DevTools has it: a root that was unmounted is not kept (nor is its page)
        if (root?.current) getFiberRoots(id)[root.current.memoizedState?.element == null ? "delete" : "add"](root);
      },
      onCommitFiberUnmount(): void {},
      onPostCommitFiberRoot(): void {},
      onScheduleFiberRoot(): void {},
      setStrictMode(): void {},
      checkDCE(): void {},
      getFiberRoots,
    };
    try {
      // React keeps its reference to the hook: it stays after uninstall
      Object.defineProperty(g, HOOK_KEY, { configurable: true, writable: true, value: hook });
    } catch {
      return null;
    }
  }
  if (!hook || typeof hook !== "object" || hook.isDisabled) return null;
  const on = hook;
  const restore: (() => void)[] = [];
  // renderers that injected before us rendered already: observed, but their setters are not tapped
  try {
    (on.renderers as Map<unknown, unknown> | undefined)?.forEach((r) => onInject(r, false));
  } catch {
    /* ignore */
  }
  // chain onto it (React DevTools, React Refresh, the one just made): a commit goes to theirs first, a renderer to ours
  const wrap = (k: string, ours: (...a: unknown[]) => void, first = false) => {
    const orig = on[k];
    const fn = function (this: unknown, ...a: unknown[]) {
      if (first) ours(...a);
      const r = typeof orig === "function" ? (orig as (...x: unknown[]) => unknown).apply(this, a) : 0;
      if (!first) ours(...a);
      return r;
    };
    try {
      on[k] = fn;
      restore.push(() => {
        if (on[k] === fn) on[k] = orig;
      });
    } catch {
      /* a frozen hook: not chained */
    }
  };
  wrap("inject", (renderer) => onInject(renderer, true), true);
  wrap("onCommitFiberRoot", (_id, root) => onCommit(root));
  wrap("onCommitFiberUnmount", (_id, fiber) => onUnmount(fiber));

  return {
    uninstall() {
      active = false;
      doc.removeEventListener?.("input", onInput, true);
      for (const r of restore) {
        try {
          r();
        } catch {
          /* ignore */
        }
      }
    },
    stats() {
      return { ...stats, samples: stats.samples.slice(), renderers, tapped, components: MAX_COMPONENT_STORES + MAX_EXTRA_STORES - named.free - extra.free };
    },
  };
}
