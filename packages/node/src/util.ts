// Small helpers every module uses.
//
// Invariants:
// - Nothing here throws: a value that cannot be read becomes an empty string or a default.
// - Every pattern has bounded repeats and runs on text that is already cut, so the work per call is bounded.

import { randomFillSync } from "node:crypto";
import { performance } from "node:perf_hooks";
import { types } from "node:util";

/** The first n UTF-16 units of a text, never ending in half a surrogate pair. */
export const cut = (s: string, n: number): string => {
  if (s.length <= n) return s;
  const last = s.charCodeAt(n - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n);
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
 * A value the SDK may wait on with `Promise.resolve(v).then(...)`: a native promise, or a thenable that is not an
 * event emitter. An emitter with a `then` (mysql2's non-promise Query, whose `then` throws; a query builder that runs
 * when awaited) is handed back to the app as it is, never awaited by the SDK.
 */
export const awaitable = (v: unknown): boolean => {
  try {
    if (types.isPromise(v)) return true;
    return isThenable(v) && typeof (v as { once?: unknown }).once !== "function" && typeof (v as { on?: unknown }).on !== "function";
  } catch {
    return false;
  }
};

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
