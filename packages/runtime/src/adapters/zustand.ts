// @genclass/runtime/zustand: middleware that routes a Zustand store's writes through the GenClass pipeline.
//
//   const useCart = create<Cart>()(genclass(GenClass.runtime, "cart")((set) => ({ items: [], add: (i) => set((s) => ({ items: [...s.items, i] })) })));
//   // with devtools:  create<Cart>()(devtools(genclass(rt, "cart")(creator)))
//
// The store is registered with runtime.adapter(name, …): its state appears in situations and every set() is traced
// as a mutation with its cause. set() and store.setState() keep Zustand's semantics (partial merge, replace,
// functional updates, extra arguments such as devtools action names); a write the runtime holds is applied later
// through the original set (merged on top of the state at that time, so newer fields are kept) or dropped.
// With `runtime` null/undefined the creator runs unchanged.
//
// Put genclass outside immer (`genclass(rt, "cart")(immer(creator))`). Inside it, or inside any middleware that gives
// a function passed to set() its own meaning (immer's draft recipes), a function update is passed to that set()
// unchanged and recorded when the store changes (never held, filtered or decided; under policy.holdWrites the
// store's held writes are applied first, in order, so none lands later over it); object updates still go through
// the pipeline. The store's first function update tells the two apart: when the set() outside calls the function with
// the live state (zustand's own does), the update runs through the pipeline inside that call, which gets the result.
// So a set() outside runs once per update, and never sees an error of ours.

import type { StateCreator, StoreMutatorIdentifier } from "zustand";
import type { AdapterHandle, Runtime, StoreOptions } from "../types.js";

type Genclass = <T, Mps extends [StoreMutatorIdentifier, unknown][] = [], Mcs extends [StoreMutatorIdentifier, unknown][] = []>(
  initializer: StateCreator<T, Mps, Mcs>,
) => StateCreator<T, Mps, Mcs>;

type AnySet = (partial: unknown, replace?: boolean, ...rest: unknown[]) => void;

/** What a function passed to set() returns to turn `from` into `to`: `to` itself, or the fields to merge. */
function changed(from: unknown, to: unknown, replace: boolean | undefined): unknown {
  if (to === from || replace || typeof to !== "object" || to === null) return to;
  const was = from as Record<string, unknown>;
  return Object.fromEntries(Object.entries(to).filter(([k, v]) => !Object.is(v, was[k]) || !(k in was)));
}

export function genclass(runtime: Runtime | null | undefined, name: string, opts?: StoreOptions<unknown>): Genclass {
  const impl =
    <T>(initializer: StateCreator<T, [], []>): StateCreator<T, [], []> =>
    (set, get, api) => {
      if (!runtime) return initializer(set, get, api);
      const outer = set as unknown as AnySet;
      let handle: AdapterHandle<T> | null = null;
      // How the set() outside treats a function: unknown until the store's first one, then true (its own meaning:
      // passed through) or false (called with the live state: previewed through the pipeline, as zustand does).
      let own: boolean | undefined;
      // the value a write commits while the set() outside waits for its function's result: the state, a moment early
      let given: { value: T } | null = null;
      const propose = (partial: unknown, replace: boolean | undefined, commit: (value: T) => void): void => {
        handle!.propose({
          fn: (prev: T) => {
            const next = typeof partial === "function" ? (partial as (s: T) => unknown)(prev) : partial;
            if (Object.is(next, prev)) return prev;
            const whole = replace ?? (typeof next !== "object" || next === null);
            return (whole ? next : Object.assign({}, prev, next)) as T;
          },
          commit,
        });
      };
      const gset: AnySet = (partial, replace, ...rest) => {
        if (!handle) return outer(partial, replace, ...rest); // set() during the store's own creation
        const commit = (value: T): void => outer(value, true, ...rest);
        if (typeof partial !== "function" || own === false) return propose(partial, replace, commit);
        // passed through (or maybe, until the first one tells): the store's held writes apply first, in order, as
        // for any write that never waits (policy.holdWrites; a held write's later commit would overwrite this one)
        handle.flush?.();
        if (own) return outer(partial, replace, ...rest);
        let inside = true;
        let answer: { next: unknown } | undefined;
        try {
          outer(
            (s: T) => {
              if (answer) return answer.next; // (asked again: one update, one answer)
              if (s !== get()) own = true;
              if (own || !inside) return (partial as (s: T) => unknown)(s);
              own = false;
              try {
                propose(partial, replace, (value) => (inside ? void (given = { value }) : commit(value)));
                // held or dropped: the state stays as it is; else what changed, for the set() outside to apply
                answer = { next: given ? changed(s, (given as { value: T }).value, replace) : s };
              } finally {
                given = null;
              }
              return answer.next;
            },
            replace,
            ...rest,
          );
        } finally {
          inside = false;
        }
      };
      api.setState = gset as unknown as typeof api.setState;
      const initial = initializer(gset as unknown as typeof set, get, api);
      handle = runtime.adapter<T>(
        name,
        {
          // Zustand assigns its state after the creator returns: until then the initial state is the state.
          get: () => (given ? given.value : (api.getState() ?? initial)) as T,
          set: (v) => outer(v, true),
          subscribe: (fn) => api.subscribe(() => fn()),
        },
        opts as StoreOptions<T> | undefined,
      );
      (runtime as { knownBy?(name: string, ...fns: unknown[]): void }).knownBy?.(name, api.subscribe, api.getState);
      return initial;
    };
  return impl as unknown as Genclass;
}
