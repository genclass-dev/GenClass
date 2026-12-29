// "@genclass/runtime/react" of these apps: the adapter where the app is wired, else the same state the way an app
// without GenClass holds it.
import { useReducer, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import type { Atom } from "@genclass/runtime";
import * as adapter from "@genclass/runtime/react-adapter";
import { atom } from "./plain";
import { own, wired } from "./way";

/** The app's own store, read with useSyncExternalStore. */
function useStore<T>(a: Atom<T>): [T, (next: SetStateAction<T>) => void] {
  return [useSyncExternalStore(a.subscribe, a.get, a.get), a.set];
}

// The harness hears each write when the app makes it, as with an atom: React applies it at its next render. One wrapper
// for each setter, so that the app gets the same function at every render, as it does from React.
interface Kept<T, X> {
  /** The state with every write the app made so far. */
  now: T;
  /** The states before it that no render has shown yet. */
  due: T[];
  set(x: X): void;
}
const kept = new WeakMap<object, Kept<unknown, unknown>>();
const alike = (a: unknown, b: unknown): boolean => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
export function heard<T, X>(name: string, state: T, set: (x: X) => void, after: (state: T, x: X) => T): (x: X) => void {
  let k = kept.get(set) as Kept<T, X> | undefined;
  if (!k) {
    const mine: Kept<T, X> = {
      now: state,
      due: [],
      set(x) {
        const before = mine.now;
        mine.due.push(before);
        mine.now = after(before, x);
        own.write(name, before, mine.now);
        set(x);
      },
    };
    k = mine;
    kept.set(set, k as Kept<unknown, unknown>);
    own.add(name, () => mine.now);
  } else if (alike(state, k.now)) {
    k.now = state;
    k.due = [];
  } else if (!k.due.some((x) => alike(x, state))) {
    // not a write of the app: GenClass put something back through React's own setter
    k.now = state;
    k.due = [];
    own.changed(name);
  }
  return k.set;
}

// useState is what every one of these stores would be: one component each, mounted all the time. But for the review
// (actions-comments): it is written inside form actions, where React keeps a useState update back until the action is
// over. The visitor is to see it at once, so that app would keep it outside React.
const OUTSIDE = new Set(["review"]);
function usePlainState<T>(name: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  if (OUTSIDE.has(name)) return useStore(atom(name, initial as T));
  const [state, set] = useState(initial);
  return [state, heard(name, state, set, (s, x: SetStateAction<T>) => (typeof x === "function" ? (x as (p: T) => T)(s) : x))];
}
function usePlainReducer<S, A>(name: string, reducer: (s: S, a: A) => S, initial: S): [S, (a: A) => void] {
  const [state, dispatch] = useReducer(reducer, initial);
  return [state, heard(name, state, dispatch as (a: A) => void, reducer)];
}

export const useAtom = wired ? adapter.useAtom : useStore;
export const useGenClassState = wired ? adapter.useGenClassState : usePlainState;
/** Set only where useReducer takes the place of react-genclass-reducer.ts. */
export const usePlain = wired ? null : usePlainReducer;
