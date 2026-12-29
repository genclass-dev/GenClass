// D1 stand-in backed by node:sqlite running every migration in migrations/ (in order), so the SQL itself is under
// test. batch() runs in a transaction like D1's, one after another when several are asked for at once. `before` + `seed` run the migrations older than `before`, then seed
// (rows written the way older code wrote them), then the rest: the migrations are tested on a populated database too.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { D1Like, D1Stmt } from "../src/dashboard.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const DIR = new URL("../migrations/", import.meta.url);
export const MIGRATION_FILES = readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => ({ name: f, sql: readFileSync(new URL(f, DIR), "utf8") }));
export const MIGRATIONS = MIGRATION_FILES.map((m) => m.sql).join("\n");

type Db = InstanceType<typeof DatabaseSync>;

/** Cloudflare builds SQLite with patterns of at most 50 bytes; node:sqlite takes any, so the stand-in checks it itself. */
const PATTERN_MAX = 50;
const matcher = (name: "glob" | "like", re: (p: string) => RegExp) => (pattern: unknown, text: unknown) => {
  if (Buffer.byteLength(String(pattern)) > PATTERN_MAX) throw new Error(`${name}: LIKE or GLOB pattern too complex: SQLITE_ERROR`);
  return text == null || pattern == null ? null : re(String(pattern)).test(String(text)) ? 1 : 0;
};
const lit = (s: string) => s.replace(/[.+^${}()|\\]/g, "\\$&");

export function d1(o: { before?: string; seed?: (db: Db) => void } = {}) {
  const db = new DatabaseSync(":memory:");
  if (o.before) {
    for (const m of MIGRATION_FILES) if (m.name < o.before) db.exec(m.sql);
    o.seed?.(db);
    for (const m of MIGRATION_FILES) if (m.name >= o.before) db.exec(m.sql);
  } else {
    db.exec(MIGRATIONS);
  }
  db.function("glob", { deterministic: true }, matcher("glob", (p) => new RegExp(`^${lit(p).replace(/\*/g, "[^]*").replace(/\?/g, "[^]")}$`)));
  db.function("like", { deterministic: true }, matcher("like", (p) => new RegExp(`^${lit(p).replace(/[[\]*?]/g, "\\$&").replace(/%/g, "[^]*").replace(/_/g, "[^]")}$`, "i")));
  let batches = 0;
  const stmt = (sql: string, params: unknown[] = []): D1Stmt => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    first: async <T>() => (db.prepare(sql).get(...(params as never[])) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(params as never[])) as T[] }),
    run: async () => db.prepare(sql).run(...(params as never[])),
  });
  // D1 runs the batches of requests that arrive at once one after another, each in its own transaction; node:sqlite
  // cannot hold two transactions open, so batches sent together (stores that run at once) wait for the one before
  let last: Promise<unknown> = Promise.resolve();
  const run = async (stmts: D1Stmt[]) => {
    db.exec("BEGIN");
    try {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const api: D1Like = {
    prepare: (sql) => stmt(sql),
    batch(stmts) {
      batches++;
      const out = last.then(() => run(stmts));
      last = out.catch(() => undefined);
      return out as ReturnType<D1Like["batch"]>;
    },
  };
  return { api, db, rows: (sql: string, ...p: unknown[]) => db.prepare(sql).all(...(p as never[])) as Record<string, unknown>[], batches: () => batches };
}
