// The stores of an app that knows nothing of GenClass, with the semantics of rt.atom and rt.guard: a write applies at
// once, an updater gets the current value, and every subscriber hears of every write.
import type { Atom, StoreIO } from "@genclass/runtime";
import { own } from "./way";

type Next<T> = T | ((prev: T) => T);
const next = <T>(v: Next<T>, prev: T): T => (typeof v === "function" ? (v as (p: T) => T)(prev) : v);

function subscribers<T>() {
  const subs = new Set<(v: T) => void>();
  return {
    subscribe(fn: (v: T) => void) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    /** One that throws does not keep the others, or the writer, from going on. */
    tell(v: T) {
      for (const fn of [...subs])
        try {
          fn(v);
        } catch (e) {
          console.error(e);
        }
    },
  };
}

const atoms = new Map<string, Atom<unknown>>();
/** One store for each name, as rt.atom has it. */
export function atom<T>(name: string, initial: T): Atom<T> {
  const have = atoms.get(name) as Atom<T> | undefined;
  if (have) return have;
  let value = initial;
  const { subscribe, tell } = subscribers<T>();
  const get = () => value;
  const set = (v: Next<T>) => {
    const before = value;
    const after = next(v, before);
    own.write(name, before, after);
    value = after;
    tell(after);
  };
  const a: Atom<T> = { name, get, set, update: set, subscribe };
  atoms.set(name, a as Atom<unknown>);
  own.add(name, get);
  return a;
}

/** A handle on a store the app keeps elsewhere (a signal, an observable, a query cache). */
export function guard<T>(name: string, io: StoreIO<T>): Atom<T> {
  const { subscribe, tell } = subscribers<T>();
  let writing = false;
  let last = io.get();
  const set = (v: Next<T>) => {
    const before = io.get();
    const after = next(v, before);
    own.write(name, before, after);
    writing = true;
    try {
      io.set(after);
    } finally {
      writing = false;
    }
    tell((last = io.get()));
  };
  own.add(name, io.get);
  io.subscribe?.(() => {
    if (writing) return;
    own.changed(name);
    const v = io.get();
    if (v === last) return;
    tell((last = v));
  });
  return { name, get: io.get, set, update: set, subscribe };
}
