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
import { awaitable, cut, isObject, prop, settled, str, typeName } from "./util.js";

const WRAPPED = Symbol.for("@genclass/node/db-original");
const SHAPES_MAX = 500;
const shapes = new Map<string, string>();

/** A word between double quotes that can be a table's or a column's name ("orders"). */
const QUOTED_NAME = /^"[A-Za-z_][A-Za-z0-9_.]{0,62}"$/;
/** Databases whose statements write text between double quotes (MySQL's default, BigQuery, MongoDB's JSON). */
const QUOTES_TEXT = /mysql|mariadb|tidb|mongo|couch|elastic|opensearch|neo4j|bigquery|hive|spark/i;
/** Databases in which a `#` starts a comment whatever follows it. */
const HASH_COMMENTS = /mysql|mariadb|tidb|bigquery/i;
/** Databases in which double quotes only ever hold a name, and `#` is an operator or part of a name (Oracle's `serial#`). SQLite takes text in double quotes too. */
const STANDARD_SQL = /postgres|pgsql|cockroach|redshift|timescale|yugabyte|oracle|mssql|sqlserver|sql_server/i;
/** Stores whose statement is a command and its arguments: what follows the command is a key or a value. */
const COMMANDS = /redis|valkey|keydb|dragonfly|memcache/i;
/** What stands before a value and not before a name: a comparison, a JSON key's colon (not a `::` cast), a bracket. */
const BEFORE_VALUE = /(?:[=<>[]|(?<!:):|\b(?:like|ilike|regexp|rlike))$/i;
/** How a PostgreSQL dollar quote opens and closes: `$$` or `$tag$`. */
const DOLLAR_QUOTE = /\$(?:[A-Za-z_][A-Za-z0-9_]{0,62})?\$/y;

/** Whether the quoted word `q` names something: `before` is the statement up to it, `after` what follows it. */
const namesColumn = (q: string, before: string, after: string, quotesText: boolean): boolean => {
  if (!QUOTED_NAME.test(q)) return false;
  const next = after.trimStart();
  if (next[0] === ":" && next[1] !== ":") return true; // a JSON key
  return !quotesText && (next[0] === "." || !BEFORE_VALUE.test(before.trimEnd()));
};

/**
 * A statement without its comments and with `?` for each quoted value. It is read once from the start, so a quote
 * inside a comment or inside the other kind of quote opens nothing, and a value with no end (a statement cut short)
 * goes up to the end. Databases differ on whether `\'` ends a value: it is read as MySQL reads it, and when the quotes
 * then do not come out even, everything from the first such value on is one `?`. Quoted names stay (namesColumn).
 */
function withoutValues(s: string, db: string): string {
  const n = s.length;
  // a backtick says MySQL, unless the database is one in which it can only be part of a text
  const standard = STANDARD_SQL.test(db);
  const quotesText = QUOTES_TEXT.test(db) || (!standard && s.includes("`")) || /^\s{0,200}[[{]/.test(s);
  const hash = HASH_COMMENTS.test(db) ? /[^]/ : standard ? null : /[ \t]/;
  let out = "";
  let from = 0;
  /** Where `out` stood at the first thing that may have been read wrongly; -1 for none. */
  let doubt = -1;
  for (let i = 0; i < n; ) {
    const c = s[i]!;
    const next = s[i + 1];
    let end: number;
    let put = "?";
    if (c === "'" && /(?:^|[^A-Za-z0-9_$])n?q$/i.test(s.slice(Math.max(0, i - 3), i))) {
      // Oracle's q'[it's]': what ends it is the bracket's other half, so nothing after it is read
      return `${doubt < 0 ? out + s.slice(from, i) : out.slice(0, doubt)}?`;
    }
    if (c === "'" || c === '"' || c === "`") {
      let sure = true;
      let j = i + 1;
      while (j < n && (s[j] !== c || s[j + 1] === c)) {
        const escape = s[j] === "\\" && c !== "`";
        if (escape && s[j + 1] === c) sure = false;
        j += escape || s[j] === c ? 2 : 1;
      }
      out += s.slice(from, i);
      if (!sure && doubt < 0) doubt = out.length;
      if (j >= n && doubt >= 0) return `${out.slice(0, doubt)}?`;
      end = Math.min(j + 1, n);
      const q = s.slice(i, end);
      if (j < n && (c === "`" ? q.length <= 130 && !/['"?]/.test(q) : c === '"' && namesColumn(q, out.slice(-40), s.slice(end, end + 40), quotesText))) put = q;
    } else if ((c === "-" && next === "-") || (c === "#" && hash?.test(next ?? " "))) {
      const eol = s.slice(i).search(/[\r\n]/);
      if (eol < 0 && doubt < 0 && !out.trim() && !s.slice(from, i).trim()) {
        // a comment in front and no line break: the statement was put on one line, so where the comment ends is not known
        doubt = 0;
        i += c === "#" ? 1 : 2;
        continue;
      }
      // after a quote that may have been read wrongly, this may stand inside a text
      if (doubt >= 0) return `${out.slice(0, doubt)}?`;
      out += s.slice(from, i);
      end = eol < 0 ? n : i + eol;
      put = " ";
    } else if (c === "/" && next === "*") {
      if (doubt >= 0) return `${out.slice(0, doubt)}?`;
      out += s.slice(from, i);
      const close = s.indexOf("*/", i + 2);
      end = close < 0 ? n : close + 2;
      put = " ";
    } else {
      DOLLAR_QUOTE.lastIndex = i;
      const tag = c === "$" && !(i > 0 && /[A-Za-z0-9_$]/.test(s[i - 1]!)) ? DOLLAR_QUOTE.exec(s)?.[0] : undefined;
      if (!tag) {
        i++;
        continue;
      }
      out += s.slice(from, i);
      const close = s.indexOf(tag, i + tag.length);
      end = close < 0 ? n : close + tag.length;
    }
    out += put;
    i = from = end;
  }
  return out + s.slice(from);
}

/**
 * A command of a key-value store: its name, and of its first argument the word before a colon (`GET cart:?`), which
 * says what kind of key it is. No argument of a command that signs in or sets the server up is read.
 */
function commandShape(s: string): string {
  const m = /^\s{0,200}([A-Za-z][A-Za-z0-9._-]{0,40})(?:$|\s{1,200}(\S{0,200}))/.exec(s);
  if (!m) return "";
  if (!m[2]) return m[1]!;
  const kind = /^(?:auth|hello|acl|config|migrate|echo)$/i.test(m[1]!) ? undefined : /^[A-Za-z][A-Za-z_-]{0,30}:/.exec(m[2])?.[0];
  return `${m[1]} ${kind ?? ""}?`;
}

/**
 * A statement without its values: comments go, quoted text, numbers and hex become `?`, a list of them one `?`, `$1`
 * style placeholders `?`. What is left names tables and columns, never a row's values. Cut to 1000 characters. `db`:
 * the database's name, for what double quotes mean there. The collector has the same rules
 * (telemetry-worker/src/platform/model.ts sqlShape): change both.
 */
export function sqlShape(v: unknown, db = ""): string {
  const raw = cut(str(v), 2000);
  const key = `${db}\n${raw}`;
  const had = shapes.get(key);
  if (had !== undefined) return had;
  const shaped = cut(
    (COMMANDS.test(db) || /^\s{0,200}(?:auth|hello)\s/i.test(raw) ? commandShape(raw) : withoutValues(raw, db))
      .replace(/\s{1,2000}/g, " ")
      .trim()
      .replace(/\b0x[0-9a-f]{1,64}\b/gi, "?")
      .replace(/\$\d{1,4}\b/g, "?")
      .replace(/(?<![A-Za-z0-9_$.])-?\d{1,40}(?:\.\d{1,40})?(?:e[+-]?\d{1,4})?\b/gi, "?")
      .replace(/\(\s?\?(?:\s?,\s?\?){1,2000}\s?\)/g, "(?)"),
    1000,
  );
  if (shapes.size >= SHAPES_MAX) shapes.clear();
  shapes.set(key, shaped);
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
    return settled(r, (v) => finish(s, null, v), (e) => finish(s, e ?? new Error("rejected"), undefined));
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
