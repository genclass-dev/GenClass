// Which React hooks show a store that GenClass follows already (src/discover/react.ts). The store's write was recorded
// where it happened; the hook would tell of it a second time, at React's commit, with whatever cause that has.
//
// A hook is such a view for one change, and only when both of these are certain. Else it is recorded as ever.
// 1. It reads that store (`storeOf`): by the store's own functions, compared and not called. A hook subscribes with the
//    store's `subscribe`, or the library behind it keeps the store's `getState` beside it (react-redux,
//    use-sync-external-store's with-selector, Zustand 5). Properties are read without running a getter. The one thing
//    called is `getState` of a Zustand store that its devtools middleware marked, because devtools tell of states only.
// 2. The store's own record says what the hook shows (`says`): the same value took the place of the same value in one
//    of the store's fields just now; or a library's selector, which is given the state and nothing else, made it when
//    only fields that say all they hold had changed. A field that holds more than it says (an entity map of more than
//    32, an instance, a Map) or what stands in one row of a list is not said by the store: there only the hook tells it.
//
// Nothing is remembered about a hook, so a hook that turns to another store, or a store that is gone, is seen as it is.

import { MAX_DEPTH, MAX_KEYS_EXPAND } from "../state/fields.js";
import type { StoreHub, StoreRec } from "../state/hub.js";
import { isPlainObject } from "../util.js";

/** Redux Toolkit's batching tells hooks of a write up to 100 ms later: what a store held is remembered a little longer. */
const PAST_MS = 250;
const PAST_MAX = 16;

export interface Hook {
  memoizedState: unknown;
  queue: unknown;
  next: Hook | null;
}

export interface Views {
  /** A followed store tells that the external hook `h` went from `prev` to what it shows (`first`: the component's first hook). */
  changed(first: Hook, h: Hook, prev: unknown): boolean;
  /** A followed store tells what the external hook `h` shows. */
  holds(first: Hook, h: Hook): boolean;
  /** A commit was looked at: what the stores hold now is what the next one starts from. */
  done(): void;
}

/** The store a hook reads; `selector`: through a library's selector, which is given the state and nothing else. */
interface Reads {
  store: StoreRec;
  selector: boolean;
}

/** App data: primitives, arrays, plain objects, dates, maps, sets, without elements/promises/nodes/instances inside. */
export function isData(v: unknown, depth = 0, budget = { n: 64 }): boolean {
  if (v === null || typeof v !== "object") return typeof v !== "function" && typeof v !== "symbol";
  if (--budget.n < 0) return true;
  const o = v as Record<string, unknown>;
  if ("$$typeof" in o || typeof (o as { then?: unknown }).then === "function" || typeof (o as { nodeType?: unknown }).nodeType === "number") return false;
  if (Array.isArray(v)) {
    if (depth >= 2) return true;
    for (let i = 0; i < v.length && i < 16; i++) if (!isData(v[i], depth + 1, budget)) return false;
    return true;
  }
  if (v instanceof Date || v instanceof Map || v instanceof Set) return true;
  if (!isPlainObject(v)) return false;
  if (depth >= 2) return true;
  let k = 0;
  for (const key in o) {
    if (++k > 64) break;
    const x = o[key];
    if (typeof x === "function") continue; // callbacks kept in state objects are dropped by flatten as "f"
    if (!isData(x, depth + 1, budget)) return false;
  }
  return true;
}

/** An own property that is a plain value: no getter of the app runs. */
const own = (x: unknown, k: string): unknown => (x !== null && typeof x === "object" ? Object.getOwnPropertyDescriptor(x, k)?.value : undefined);

/** What useMemo or useCallback keeps: [value, dependencies]. */
const memo = (h: Hook | null): [unknown, unknown[]] | null => {
  const m = h && !h.queue ? h.memoizedState : null;
  return Array.isArray(m) && m.length === 2 && Array.isArray(m[1]) ? (m as [unknown, unknown[]]) : null;
};

/** One field of a store says all of `v`: a primitive, a date, a list of data, an empty object. */
const saysAll = (v: unknown): boolean =>
  v === null || typeof v !== "object" || v instanceof Date || (Array.isArray(v) ? isData(v) : isPlainObject(v) && !Object.keys(v).length);

/** `v` is a row of the list `is`, or stands in a row that is not the one `was` had there. */
const picked = (was: unknown, is: unknown, v: unknown): boolean =>
  Array.isArray(is) && is.some((r, i) => Object.is(r, v) || (isPlainObject(r) && !(Array.isArray(was) && was[i] === r) && Object.values(r).includes(v)));

/** What became of a store's state. */
interface Diff {
  /** Every place of the state that is another value now: before and after. */
  moved: [unknown, unknown][];
  /** Fields among them. */
  fields: number;
  /** Each of these fields says all it holds. */
  plain: boolean;
}

export function createViews(hub: () => StoreHub | null, now: () => number): Views {
  /** What each store held, oldest first, and when it was found to hold something else. */
  const past = new WeakMap<StoreRec, { v: unknown; until: number }[]>();
  /** The comparisons of this commit: many components read one store. */
  let diffs = new Map<StoreRec, Diff[]>();
  let wholes = new Map<StoreRec, Diff>();
  const state = (s: StoreRec): unknown => ("raw" in s ? s.raw : s.value);

  /** Walks what src/state/fields.ts makes fields of, only where something is another value. */
  const compare = (s: StoreRec, was: unknown, is: unknown): Diff => {
    const d: Diff = { moved: [], fields: 0, plain: true };
    const few = (v: unknown): v is Record<string, unknown> => {
      const n = isPlainObject(v) ? Object.keys(v).length : 0;
      return n > 0 && n <= MAX_KEYS_EXPAND;
    };
    const walk = (x: unknown, y: unknown, path: string, depth: number): void => {
      if (Object.is(x, y)) return;
      const a = few(x) && depth < MAX_DEPTH;
      const b = few(y) && depth < MAX_DEPTH && !s.leaves.has(path);
      if (!(a || saysAll(x)) || !(b || saysAll(y))) d.plain = false;
      // an object the store keeps as one field for its depth: a hook that shows it tells its fields apart
      if (b || !few(y)) d.moved.push([x, y]);
      if (!a && !b) {
        d.fields++;
        return;
      }
      for (const k of new Set([...(a ? Object.keys(x) : []), ...(b ? Object.keys(y) : [])])) walk(a ? x[k] : undefined, b ? y[k] : undefined, `${path}.${k}`, depth + 1);
    };
    walk(was, is, s.name, 0);
    return d;
  };

  /** Of what the store went through (`ds`), `same` finds the hook's own step, or a selector made `next` from it. */
  const says = (ds: Diff[], r: Reads, next: unknown, same: (m: [unknown, unknown]) => boolean): boolean => {
    if (ds.some((d) => d.moved.some(same))) return true;
    return r.selector && ds.length > 0 && ds.every((d) => d.plain && d.fields > 0 && !d.moved.some(([x, y]) => picked(x, y, next)));
  };

  /** `getState` of the Zustand store behind a hook of Zustand 5, once its devtools' store is known. */
  const zustand = (h: StoreHub, api: unknown, sub: unknown): unknown => {
    const get = own(api, "getState");
    if (typeof get !== "function" || !sub || own(api, "subscribe") !== sub) return undefined;
    if (!h.storeOf(get) && own(api, "devtools")) {
      const at = (get as () => unknown)();
      const s = at !== null && typeof at === "object" ? [...h.stores.values()].filter((x) => x.raw === at) : [];
      if (s.length === 1) h.knownBy(s[0], get);
    }
    return get;
  };

  /** The followed store that `h` reads for certain. */
  const storeOf = (first: Hook, h: Hook): Reads | null => {
    const hb = hub();
    if (!hb) return null;
    const sub = (own(h.next?.memoizedState, "deps") as unknown[] | null | undefined)?.[0]; // the effect that subscribes
    let get: unknown;
    let subscribe: unknown = sub;
    let before: Hook | null = null;
    let before2: Hook | null = null;
    let pair: [unknown[], unknown[]] | null = null;
    for (let m: Hook | null = first; m && m !== h; before2 = before, before = m, m = m.next) {
      const a = memo(m);
      if (!a) continue;
      // connect() of react-redux: a subscription made (in a pair) from [store, ...], and what subscribes from it
      if (Array.isArray(a[0]) && typeof own(a[0][0], "addNestedSub") === "function") pair = a as [unknown[], unknown[]];
      if (a[0] !== sub || a[1].length !== 1 || !sub) continue;
      if (pair && a[1][0] === pair[0][0]) get = own(pair[1][0], "getState");
      else subscribe = own(a[1][0], "subscribe") ?? sub; // a function of the component's that subscribes to one thing
    }
    const made = memo(before);
    const snapshot = own(own(before?.memoizedState, "current"), "snapshot");
    if (typeof own(snapshot, "getSnapshot") === "function") get = own(snapshot, "getState"); // useSelector, react-redux 9.3
    else if (made && made[1].length === 4 && typeof own(own(before2?.memoizedState, "current"), "hasValue") === "boolean") get = made[1][0]; // with-selector
    else if (made && made[1].length === 2) get = zustand(hb, made[1][0], sub) ?? get;
    const s = hb.storeOf(get);
    // devtools are not told of every state (one put in place by persist, time travel): then the record is behind
    if (s && (!("raw" in s) || s.raw === (get as () => unknown)())) return { store: s, selector: true };
    const t = hb.storeOf(subscribe);
    return t ? { store: t, selector: false } : null;
  };

  /** What cannot be read is not known to be a view. */
  const certain = (f: () => boolean): boolean => {
    try {
      return f();
    } catch {
      return false;
    }
  };

  return {
    changed: (first, h, prev) =>
      certain(() => {
        const r = storeOf(first, h);
        if (!r) return false;
        const s = r.store;
        let ds = diffs.get(s);
        if (!ds) {
          const is = state(s);
          const t = now() - PAST_MS;
          ds = (past.get(s) ?? [{ v: undefined, until: Infinity }]).filter((p) => p.until >= t && p.v !== is).map((p) => compare(s, p.v, is));
          diffs.set(s, ds);
        }
        return says(ds, r, h.memoizedState, ([x, y]) => Object.is(x, prev) && Object.is(y, h.memoizedState));
      }),
    holds: (first, h) =>
      certain(() => {
        const r = storeOf(first, h);
        if (!r) return false;
        let d = wholes.get(r.store);
        if (!d) wholes.set(r.store, (d = compare(r.store, undefined, state(r.store))));
        return says([d], r, h.memoizedState, ([, y]) => Object.is(y, h.memoizedState));
      }),
    done() {
      diffs = new Map();
      wholes = new Map();
      const t = now();
      for (const s of hub()?.stores.values() ?? []) {
        if (s.source === "react") continue;
        const v = state(s);
        const list = past.get(s);
        if (!list) {
          past.set(s, [{ v, until: Infinity }]);
          continue;
        }
        const last = list[list.length - 1];
        if (last.v !== v) {
          last.until = t;
          list.push({ v, until: Infinity });
        }
        while (list[0].until < t - PAST_MS || list.length > PAST_MAX) list.shift();
      }
    },
  };
}
