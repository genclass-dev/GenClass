// Small helpers every module uses.
//
// Invariants:
// - Nothing here throws: a value that cannot be read becomes an empty string or a default.
// - Every pattern has bounded repeats and runs on text that is already cut, so the work per call is bounded.

import { randomFillSync } from "node:crypto";
import { performance } from "node:perf_hooks";
import { types } from "node:util";

/**
 * A part of a text as a text of its own. In V8 `slice` gives a view that keeps the whole text it was cut from in
 * memory: a short piece of a 1 MB statement or message, held in a queue or a map, would hold the 1 MB. Joining it to
 * another text and cutting that makes V8 write the characters out once, so only they are held.
 */
export const ownCopy = (part: string): string => ` ${part}`.slice(1);

/** The first n UTF-16 units of a text, never ending in half a surrogate pair. Never keeps the longer text alive. */
export const cut = (s: string, n: number): string => {
  if (s.length <= n) return s;
  const last = s.charCodeAt(n - 1);
  return ownCopy(s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n));
};

/** A value as text; "" when it has none or reading it throws. */
export const str = (v: unknown): string => {
  try {
    return typeof v === "string" ? v : v === null || v === undefined ? "" : String(v);
  } catch {
    return "";
  }
};

export const isObject = (v: unknown): v is Record<string, unknown> => v !== null && (typeof v === "object" || typeof v === "function");

/** A native promise or anything else with a `then` function. */
export const isThenable = (v: unknown): v is PromiseLike<unknown> => {
  try {
    return isObject(v) && typeof (v as { then?: unknown }).then === "function";
  } catch {
    return false;
  }
};

/**
 * A value whose outcome the SDK may watch (`settled`): a native promise, or a thenable that is not an event emitter.
 * An emitter with a `then` (mysql2's non-promise Query, whose `then` throws; a query builder that runs when awaited)
 * is handed back to the app as it is, its `then` never touched.
 */
export const awaitable = (v: unknown): boolean => {
  try {
    if (types.isPromise(v)) return true;
    return isThenable(v) && typeof (v as { once?: unknown }).once !== "function" && typeof (v as { on?: unknown }).on !== "function";
  } catch {
    return false;
  }
};

/** A native promise of the plain class, not a subclass; read from the depth of its prototypes, so any realm's counts. */
const plainClass = (v: unknown): boolean => {
  if (!types.isPromise(v)) return false;
  const up = Object.getPrototypeOf(Object.getPrototypeOf(v) ?? {}) as object | null;
  return up !== null && Object.getPrototypeOf(up) === null;
};

type Fn = (...a: unknown[]) => unknown;

/**
 * Tells `ok` or `fail` how an awaitable value came out, and returns what the app gets in its place:
 * - a plain promise: a promise that settles the same way (not the same object: a watcher on the app's own promise
 *   would count as its handler, and Node would no longer end the process for a rejection nobody else handles);
 * - a lazy thenable or a subclass of Promise (a query that runs when it is awaited, a promise with `.json()`): the
 *   same object, and nothing is started. Its `then` is replaced until the app first calls it (`await` does), which
 *   puts it back and sees the outcome. When the app never awaits it, neither function is called;
 * - a plain promise with fields of its own: `await` never calls its `then`, so its outcome cannot be seen from the same
 *   object. It comes back as it is and `ok` is called at once, or with `sure` as a plain promise without those fields.
 */
export function settled<T>(r: T, ok: (v: unknown) => void, fail: (e: unknown) => void, sure = false): T {
  const plain = plainClass(r);
  if (plain && (sure || !Object.getOwnPropertyNames(r).length)) {
    return Promise.resolve(r).then(
      (v) => {
        ok(v);
        return v;
      },
      (e: unknown) => {
        fail(e);
        throw e;
      },
    ) as T;
  }
  try {
    if (!plain) {
      const o = r as { then: unknown };
      const had = Object.getOwnPropertyDescriptor(o, "then");
      const then = o.then as Fn;
      const watched = function (this: unknown, onOk?: Fn, onFail?: Fn, ...rest: unknown[]): unknown {
        try {
          if (had) Object.defineProperty(o, "then", had);
          else delete (o as { then?: unknown }).then;
        } catch {
          /* it stays: it only calls the original */
        }
        try {
          return Reflect.apply(then, this, [
            (...v: unknown[]) => {
              ok(v[0]);
              return typeof onOk === "function" ? onOk(...v) : v[0];
            },
            (...e: unknown[]) => {
              fail(e[0]);
              if (typeof onFail === "function") return onFail(...e);
              throw e[0];
            },
            ...rest,
          ]);
        } catch (e) {
          fail(e);
          throw e;
        }
      };
      Object.defineProperty(o, "then", { value: watched, configurable: true, writable: true, enumerable: had?.enumerable ?? false });
      return r;
    }
  } catch {
    /* an object that takes no change is left as it is */
  }
  ok(undefined);
  return r;
}

/** A property of an object the app gave, read without letting a getter's throw escape. */
export const prop = (o: unknown, key: string): unknown => {
  try {
    return isObject(o) ? (o as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
};

/** An error's class name: its own `name` unless that is the plain "Error", then its constructor's. */
export const typeName = (err: unknown): string => {
  try {
    if (!isObject(err)) return "Error";
    const name = (err as { name?: unknown }).name;
    if (typeof name === "string" && name && name !== "Error") return cut(name, 60);
    const ctor = (err as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof ctor === "string" && ctor && ctor !== "Object" && ctor !== "Function") return cut(ctor, 60);
    return "Error";
  } catch {
    return "Error";
  }
};

// The wall clock with the monotonic clock's steps: readings come from performance.now() on a base taken from
// Date.now(). The base is checked once a minute and moved only when the system clock has drifted by more than a
// second from it, so two readings in the same minute never go backwards.
let base = Date.now() - performance.now();
let checked = performance.now();
/** Epoch milliseconds with fractions. */
export const wallClock = (): number => {
  const p = performance.now();
  if (p - checked > 60_000) {
    checked = p;
    const b = Date.now() - p;
    if (Math.abs(b - base) > 1000) base = b;
  }
  return base + p;
};

/** Where trace and span ids come from. Tests pass their own. */
export interface Ids {
  /** 32 lower-case hex characters, not all zeros. */
  trace(): string;
  /** 16 lower-case hex characters, not all zeros. */
  span(): string;
}

const POOL = Buffer.alloc(2048);
let at = POOL.length;
const hex = (bytes: number): string => {
  for (;;) {
    if (at + bytes > POOL.length) {
      randomFillSync(POOL);
      at = 0;
    }
    const s = POOL.toString("hex", at, at + bytes);
    at += bytes;
    if (!/^0+$/.test(s)) return s;
  }
};

/** Random ids from the system's generator, read in blocks so one id costs no system call. */
export const randomIds: Ids = { trace: () => hex(16), span: () => hex(8) };

/** A part of a path that names one thing, not a kind of thing (a number, an id, a token, an address). */
const ID_PART = /^(?:\d{1,40}|[0-9a-f]{8,128}|[0-9a-f-]{32,128}|[a-z0-9_-]{24,200}|[^@]{0,200}(?:@|%40)[^@]{0,200})$/i;

/**
 * A route as it is sent: the path only (no query or fragment), at most 12 parts, a part that names one thing as
 * `:id`; a template part (`:id`, `{id}`, `[id]`, `*`) stays. The collector applies the same rule; doing it here means
 * an id in a path does not leave the app.
 */
export function normRoute(v: unknown): string {
  let s = cut(str(v), 2000);
  const end = s.search(/[?#]/);
  if (end >= 0) s = s.slice(0, end);
  const parts = s
    .split("/")
    .filter(Boolean)
    .slice(0, 12)
    .map((p) => (/^[:{[*<]/.test(p) ? cut(p, 60) : ID_PART.test(cut(p, 200)) ? ":id" : cut(p, 60)));
  return `/${parts.join("/")}`;
}

/** The path of a request target: what comes before `?` or `#`. */
export const pathOf = (target: unknown): string => {
  const s = cut(str(target), 2000);
  const end = s.search(/[?#]/);
  const p = end >= 0 ? s.slice(0, end) : s;
  return p || "/";
};
