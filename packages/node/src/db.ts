// Database spans: `instrumentDb(client, { system })` wraps the `query` and `execute` functions of one client or pool
// object the app hands in (pg, mysql2 and anything of that shape).
//
// Invariants:
// - Only the object given is changed, and only those two functions; a function is wrapped once. The wrapper calls the
//   original with the same `this` and arguments and returns what it returns: the same value for a callback call, an
//   emitter (ended at its "end" event, no "error" listener is added; also an emitter with a `then`, such as mysql2's
//   non-promise Query, whose `then` is never called), or a plain value; for a promise, a promise that settles the
//   same way. An error the original throws or rejects with reaches the app unchanged.
// - The statement is sent without its literals (`sqlShape`); bound values are never read.
// - With no active client the wrapper only calls the original.

import { registry } from "./context.js";
import type { OpenSpan } from "./trace.js";
import { awaitable, cut, isObject, prop, str, typeName } from "./util.js";

const WRAPPED = Symbol.for("@genclass/node/db-original");
const SHAPES_MAX = 500;
const shapes = new Map<string, string>();

/**
 * A statement without its literals: quoted text, numbers and hex become `?`, a list of them one `?`, `$1` style
 * placeholders `?`. What is left names tables and columns, never a row's values. Cut to 1000 characters.
 */
export function sqlShape(v: unknown): string {
  const raw = cut(str(v), 2000);
  const had = shapes.get(raw);
  if (had !== undefined) return had;
  const shaped = cut(
    raw
      .replace(/\s{1,2000}/g, " ")
      .trim()
      .replace(/'(?:[^'\\]|\\.|''){0,2000}'/g, "?")
      .replace(/"(?:[^"\\]|\\.){0,2000}"/g, (m) => (/^"[A-Za-z_][A-Za-z0-9_.]{0,62}"$/.test(m) ? m : "?"))
      .replace(/\$\d{1,4}\b/g, "?")
      .replace(/\b0x[0-9a-f]{1,64}\b/gi, "?")
      .replace(/(?<![A-Za-z0-9_$.])-?\d{1,40}(?:\.\d{1,40})?(?:e[+-]?\d{1,4})?\b/gi, "?")
      .replace(/\(\s?\?(?:\s?,\s?\?){1,2000}\s?\)/g, "(?)"),
    1000,
  );
  if (shapes.size >= SHAPES_MAX) shapes.clear();
  shapes.set(raw, shaped);
  return shaped;
}

/** The statement of a query call's first argument: a string, or a config object's `text` (pg) or `sql` (mysql2). */
export function statementOf(arg: unknown): string {
  if (typeof arg === "string") return arg;
  const t = prop(arg, "text");
  if (typeof t === "string") return t;
  const s = prop(arg, "sql");
  return typeof s === "string" ? s : "";
}

/** Rows returned or changed, from a pg result, a mysql2 result or a `[rows, fields]` pair; undefined when unknown. */
export function rowsOf(res: unknown): number | undefined {
  try {
    if (Array.isArray(res)) {
      const head = res[0];
      if (res.length === 2 && (Array.isArray(head) || typeof prop(head, "affectedRows") === "number") && (Array.isArray(res[1]) || res[1] === undefined)) return rowsOf(head);
      return res.length;
    }
    if (!isObject(res)) return undefined;
    const rowCount = prop(res, "rowCount");
    if (typeof rowCount === "number" && rowCount >= 0) return rowCount;
    const affected = prop(res, "affectedRows");
    if (typeof affected === "number" && affected >= 0) return affected;
    const rows = prop(res, "rows");
    return Array.isArray(rows) ? rows.length : undefined;
  } catch {
    return undefined;
  }
}

function finish(span: OpenSpan, err: unknown, res: unknown): void {
  try {
    if (err) {
      span.setStatus("error");
      span.setAttrs({ error: typeName(err) });
    } else {
      const n = rowsOf(res);
      if (n !== undefined) span.setAttrs({ rows: n });
    }
    span.end();
  } catch {
    /* a span that cannot be ended is dropped */
  }
}

interface DbSpans {
  dbSpan(system: string, statement: string): OpenSpan | null;
}

function call(system: string, orig: (...a: unknown[]) => unknown, self: unknown, args: unknown[]): unknown {
  let span: OpenSpan | null = null;
  try {
    const c = registry.client as DbSpans | null;
    span = c ? c.dbSpan(system, statementOf(args[0])) : null;
  } catch {
    span = null;
  }
  if (!span) return Reflect.apply(orig, self, args);
  const s = span;
  const cb = args.length ? args[args.length - 1] : undefined;
  let callArgs = args;
  if (typeof cb === "function") {
    callArgs = args.slice();
    callArgs[callArgs.length - 1] = function (this: unknown, ...cbArgs: unknown[]) {
      finish(s, cbArgs[0], cbArgs[1]);
      return Reflect.apply(cb, this, cbArgs);
    };
  }
  let r: unknown;
  try {
    r = Reflect.apply(orig, self, callArgs);
  } catch (e) {
    finish(s, e ?? new Error("thrown"), undefined);
    throw e;
  }
  if (typeof cb === "function") return r;
  if (awaitable(r)) {
    return Promise.resolve(r).then(
      (v) => {
        finish(s, null, v);
        return v;
      },
      (e: unknown) => {
        finish(s, e ?? new Error("rejected"), undefined);
        throw e;
      },
    );
  }
  // an emitter is returned as it is, even one with a `then` (mysql2's non-promise Query has one that throws)
  const once = prop(r, "once");
  if (typeof once === "function") {
    try {
      Reflect.apply(once, r, ["end", () => finish(s, null, undefined)]);
    } catch {
      finish(s, null, undefined);
    }
    return r;
  }
  finish(s, null, undefined);
  return r;
}

/**
 * Wraps `client.query` and `client.execute` (whichever are functions) so each call is a database span with the
 * statement without its literals. Returns the same object. `system` names the database: "postgresql", "mysql"...
 */
export function instrumentDb<T>(client: T, options: { system: string }): T {
  try {
    if (!isObject(client)) return client;
    const system = cut(str(prop(options, "system")), 40) || "sql";
    for (const name of ["query", "execute"]) {
      const orig = prop(client, name);
      if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[WRAPPED]) continue;
      const fn = orig as (...a: unknown[]) => unknown;
      const wrapped = function (this: unknown, ...args: unknown[]): unknown {
        return call(system, fn, this, args);
      };
      Object.defineProperty(wrapped, WRAPPED, { value: fn });
      try {
        Object.defineProperty(wrapped, "name", { value: fn.name });
        Object.defineProperty(wrapped, "length", { value: fn.length });
      } catch {
        /* a name that cannot be set stays the wrapper's */
      }
      (client as Record<string, unknown>)[name] = wrapped;
    }
  } catch {
    /* an object that cannot be changed is left as it is */
  }
  return client;
}
