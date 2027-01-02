// instrumentDb: database spans around a client's query and execute functions, with callbacks, promises and
// emitters, and statements sent without their literals.

import { EventEmitter } from "node:events";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { close, init, instrumentDb, sqlShape, withMonitor, withSpan, type GenClassClient } from "../src/index.js";
import { KEY, settle, startCollector, type Collector } from "./helpers.js";

interface SentSpan {
  traceId: string;
  spanId: string;
  parentId?: string;
  name: string;
  kind: string;
  op?: string;
  status: string;
  attrs?: Record<string, unknown>;
}

type Cb = (err: unknown, res?: unknown, extra?: unknown) => void;

/** Shaped like pg's Client: query(text | config, values?, callback?) returns a promise when there is no callback. */
class FakePg {
  seen: unknown[] = [];
  query(text: unknown, values?: unknown, cb?: Cb): unknown {
    this.seen.push(this);
    const callback = typeof values === "function" ? (values as Cb) : cb;
    const sql = typeof text === "string" ? text : (text as { text: string }).text;
    if (sql.includes("THROW")) throw new SyntaxError("bad call");
    const fail = sql.includes("FAIL");
    const result = { rowCount: 3, rows: [{}, {}, {}] };
    if (callback) {
      setTimeout(() => (fail ? callback(new Error("relation missing")) : callback(null, result, "fields")), 1);
      return undefined;
    }
    return fail ? Promise.reject(new Error("relation missing")) : Promise.resolve(result);
  }
}

/** Shaped like mysql2: execute resolves to [rows, fields]; query without a callback returns an emitter. */
class FakeMysql {
  execute(_sql: string, _values?: unknown): Promise<unknown> {
    return Promise.resolve([[{ id: 1 }, { id: 2 }], [{ name: "id" }]]);
  }
  query(_sql: string): EventEmitter {
    const q = new EventEmitter();
    setTimeout(() => q.emit("end"), 2);
    return q;
  }
}

let collector: Collector;
let client: GenClassClient | null = null;
beforeAll(async () => {
  collector = await startCollector();
});
afterAll(async () => {
  await collector.close();
});
beforeEach(async () => {
  await collector.reset();
  client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, tracesSampleRate: 1, checks: false });
});
afterEach(async () => {
  await client?.close();
  client = null;
});

const spans = () => collector.all<SentSpan>("spans");
const dbSpans = () => spans().filter((s) => s.op === "db");

describe("instrumentDb", () => {
  it("a promise call: same result, a db span under the active span, the statement without its literals", async () => {
    const db = instrumentDb(new FakePg(), { system: "postgresql" });
    const res = await withSpan("handler", () => db.query("SELECT * FROM users WHERE id = $1 AND email = 'ann@example.com' AND age > 30", [5]));
    expect(res).toEqual({ rowCount: 3, rows: [{}, {}, {}] });
    expect(db.seen[0]).toBe(db);
    await settle(client!, () => dbSpans().length === 1 && spans().length === 2);
    const parent = spans().find((s) => s.name === "handler")!;
    expect(dbSpans()[0]).toMatchObject({
      name: "SELECT * FROM users WHERE id = ? AND email = ? AND age > ?",
      kind: "client",
      op: "db",
      status: "ok",
      parentId: parent.spanId,
      traceId: parent.traceId,
      attrs: { db: "postgresql", "db.op": "SELECT", "db.query": "SELECT * FROM users WHERE id = ? AND email = ? AND age > ?", rows: 3 },
    });
    expect(collector.received.some((r) => r.text.includes("ann@example.com"))).toBe(false);
  });

  it("a callback call: returns what the original returns, calls the callback with its arguments, ends at the callback", async () => {
    const db = instrumentDb(new FakePg(), { system: "postgresql" });
    const got = await new Promise<unknown[]>((resolve) => {
      const ret = db.query({ text: "UPDATE accounts SET balance = 10 WHERE id = 7" } as never, [], (...args: unknown[]) => resolve([ret, ...args]));
    });
    expect(got).toEqual([undefined, null, { rowCount: 3, rows: [{}, {}, {}] }, "fields"]);
    const err = await new Promise<unknown>((resolve) => db.query("DELETE FROM FAIL", (e: unknown) => resolve(e)));
    expect((err as Error).message).toBe("relation missing");
    await settle(client!, () => dbSpans().length === 2);
    expect(dbSpans()[0]).toMatchObject({ name: "UPDATE accounts SET balance = ? WHERE id = ?", status: "ok", attrs: { "db.op": "UPDATE", rows: 3 } });
    expect(dbSpans()[1]).toMatchObject({ status: "error", attrs: { error: "Error", "db.op": "DELETE" } });
  });

  it("a rejection and a synchronous throw reach the app unchanged and end the span as an error", async () => {
    const db = instrumentDb(new FakePg(), { system: "postgresql" });
    await expect(db.query("SELECT FAIL") as Promise<unknown>).rejects.toThrow("relation missing");
    expect(() => db.query("THROW")).toThrow(SyntaxError);
    await settle(client!, () => dbSpans().length === 2);
    expect(dbSpans().map((s) => [s.status, s.attrs?.error])).toEqual([
      ["error", "Error"],
      ["error", "SyntaxError"],
    ]);
  });

  it("mysql2 shapes: [rows, fields] counts rows, an emitter ends at its end event and gets no error listener", async () => {
    const db = instrumentDb(new FakeMysql(), { system: "mysql" });
    const [rows] = (await db.execute("SELECT id FROM t WHERE x IN (1, 2, 3)", [1])) as [unknown[]];
    expect(rows).toHaveLength(2);
    const q = db.query("SELECT 1");
    expect(q).toBeInstanceOf(EventEmitter);
    expect(q.listenerCount("error")).toBe(0);
    await new Promise((r) => q.once("end", r));
    await settle(client!, () => dbSpans().length === 2);
    expect(dbSpans()[0]).toMatchObject({ name: "SELECT id FROM t WHERE x IN (?)", attrs: { db: "mysql", rows: 2 } });
    expect(dbSpans()[1]).toMatchObject({ name: "SELECT ?", status: "ok" });
  });

  it("mysql2's non-promise Query (an emitter whose `then` throws) comes back as it is; its `then` is never called", async () => {
    // mysql2: connection.query(sql) without a callback returns a Query, an emitter of rows with a `then` that logs
    // and throws, so that `await` on it fails loudly. The app streams rows from it with .on("result").
    let thenCalls = 0;
    class Query extends EventEmitter {
      then(): never {
        thenCalls++;
        throw new Error("You have tried to call .then() on the result of query that is not a promise");
      }
    }
    const conn = instrumentDb(
      {
        query(_sql: string): Query {
          const q = new Query();
          setTimeout(() => {
            q.emit("result", { id: 1 });
            q.emit("result", { id: 2 });
            q.emit("end");
          }, 2);
          return q;
        },
      },
      { system: "mysql" },
    );
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      const q = conn.query("SELECT id FROM orders WHERE total > 100");
      expect(q).toBeInstanceOf(Query);
      const rows: unknown[] = [];
      q.on("result", (row: unknown) => rows.push(row));
      await new Promise((r) => q.once("end", r));
      await new Promise((r) => setTimeout(r, 20));
      expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
      expect(thenCalls).toBe(0);
      expect(unhandled).toEqual([]);
      await settle(client!, () => dbSpans().length === 1);
      expect(dbSpans()[0]).toMatchObject({ name: "SELECT id FROM orders WHERE total > ?", status: "ok", attrs: { db: "mysql" } });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("withSpan and withMonitor hand back an emitter with a `then` as it is, without calling it", () => {
    let thenCalls = 0;
    const builder = Object.assign(new EventEmitter(), {
      then() {
        thenCalls++;
        return Promise.resolve([]);
      },
      where() {
        return builder;
      },
    });
    expect(withSpan("build", () => builder)).toBe(builder);
    expect(withMonitor("build-job", () => builder)).toBe(builder);
    expect(thenCalls).toBe(0);
  });

  it("wraps once, keeps the function's name, and does nothing but call the original when no client is active", async () => {
    const pg = new FakePg();
    const db = instrumentDb(instrumentDb(pg, { system: "postgresql" }), { system: "postgresql" });
    expect(db).toBe(pg);
    expect(db.query.name).toBe("query");
    await db.query("SELECT 1");
    await settle(client!, () => dbSpans().length === 1);
    expect(dbSpans()).toHaveLength(1);

    await close();
    const sentinel = Promise.resolve("same");
    const raw = { query: () => sentinel };
    instrumentDb(raw, { system: "x" });
    expect(raw.query()).toBe(sentinel);
    expect(instrumentDb(null, { system: "x" })).toBeNull();
    const frozen = Object.freeze({ query: () => 1 });
    expect(() => instrumentDb(frozen, { system: "x" })).not.toThrow();
  });
});

describe("sqlShape", () => {
  it("replaces literals and keeps names", () => {
    expect(sqlShape(`SELECT "user"."name" FROM "user" WHERE "token" = "abc def" AND id IN (1, 2, 3) AND hash = 0xDEADBEEF AND t > -4.5e3`)).toBe(
      `SELECT "user"."name" FROM "user" WHERE "token" = ? AND id IN (?) AND hash = ? AND t > ?`,
    );
    expect(sqlShape("INSERT INTO t (a, b) VALUES ('it''s', 'x\\'y')")).toBe("INSERT INTO t (a, b) VALUES (?)");
    expect(sqlShape("SELECT * FROM t2 WHERE c = $12")).toBe("SELECT * FROM t2 WHERE c = ?");
    expect(sqlShape("  SELECT\n\t1  ")).toBe("SELECT ?");
  });

  // the same cases as the collector's, telemetry-worker/test/platform-model.test.ts: the two have the same rules
  it("a value goes when it is cut short, in double or dollar quotes, and behind a quote in a comment", () => {
    expect(sqlShape("INSERT INTO notes (author, body) VALUES (7, 'My name is Alice Smith and")).toBe("INSERT INTO notes (author, body) VALUES (?, ?");
    expect(sqlShape(`INSERT INTO notes (body) VALUES ('${"Alice Smith ".repeat(400)}')`)).toBe("INSERT INTO notes (body) VALUES (?");
    expect(sqlShape('SELECT * FROM users WHERE last_name = "Smith"')).toBe("SELECT * FROM users WHERE last_name = ?");
    expect(sqlShape('INSERT INTO users (last_name, city) VALUES ("Smith", "Oslo")', "mysql")).toBe("INSERT INTO users (last_name, city) VALUES (?)");
    expect(sqlShape('INSERT INTO `users` (`last_name`) VALUES ("Smith")')).toBe("INSERT INTO `users` (`last_name`) VALUES (?)");
    expect(sqlShape("/* it's */ SELECT * FROM users WHERE name = 'Alice Smith'")).toBe("SELECT * FROM users WHERE name = ?");
    expect(sqlShape("SELECT * -- it's the owner\nFROM users WHERE name = 'Alice Smith'")).toBe("SELECT * FROM users WHERE name = ?");
    expect(sqlShape("SELECT $$Alice Smith$$, $tag$it's Bob$tag$ FROM t WHERE a = $1")).toBe("SELECT ?, ? FROM t WHERE a = ?");
    expect(sqlShape("INSERT INTO t (a, b) VALUES ('it\\'s Alice', 'x')")).toBe("INSERT INTO t (a, b) VALUES (?)");
    expect(sqlShape("SELECT * FROM files WHERE dir = 'C:\\' AND owner = 'Alice Smith'")).toBe("SELECT * FROM files WHERE dir = ?");
    expect(sqlShape("AUTH hunter2")).toBe("AUTH ?");
    expect(sqlShape("SET cart:48213 opaquevalue EX 60", "redis")).toBe("SET cart:?");
  });

  it("names, placeholders, operators and casts stay, and a shape is its own shape", () => {
    for (const q of [
      'SELECT "a"."id", "b"."name" AS "n" FROM "a" JOIN "b" ON "a"."id" = "b"."a_id" WHERE "b"."x" = ?',
      'UPDATE "t" SET "status" = ?::"OrderStatus" WHERE "id" = ?',
      "SELECT data->>? FROM events WHERE tags @> ? AND data #>> ? IS NOT NULL",
      "SELECT `id` FROM `shop`.`orders` WHERE `ref` = ?",
    ]) {
      expect(sqlShape(q)).toBe(q);
    }
    expect(sqlShape("-- name: GetUser :one\nSELECT * FROM users WHERE id = $1")).toBe("SELECT * FROM users WHERE id = ?");
    // the database's name is a part of what is remembered
    expect(sqlShape('SELECT "id" FROM t')).toBe('SELECT "id" FROM t');
    expect(sqlShape('SELECT "id" FROM t', "mysql")).toBe("SELECT ? FROM t");
  });

  it("a backtick and a # are read as the statement's own database reads them", () => {
    expect(sqlShape("UPDATE \"posts\" SET \"body\" = 'run `npm i`' WHERE \"id\" = 5", "postgresql")).toBe('UPDATE "posts" SET "body" = ? WHERE "id" = ?');
    expect(sqlShape("SELECT a # b FROM t WHERE x = 5", "postgresql")).toBe("SELECT a # b FROM t WHERE x = ?");
    expect(sqlShape("SELECT serial# FROM v WHERE sid = 5", "oracle")).toBe("SELECT serial# FROM v WHERE sid = ?");
    expect(sqlShape("SELECT * FROM users #secret comment", "mysql")).toBe("SELECT * FROM users");
    expect(sqlShape("SELECT * FROM users # secret comment")).toBe("SELECT * FROM users");
    expect(sqlShape("SELECT q'[it's secret]', nq'{more's here}' FROM dual", "oracle")).toBe("SELECT q?");
    // a quote behind a backslash: whether it ends the text depends on the database's settings, so what follows goes
    expect(sqlShape("SELECT * FROM t WHERE p = 'C:\\' AND r = 'SECRET' AND h = '/*'", "postgresql")).toBe("SELECT * FROM t WHERE p = ?");
    expect(sqlShape("#'SECRET' x SELECT 'a", "mysql")).toBe("?");
    // SQLite takes text in double quotes, so there a backtick still means that they may hold some
    expect(sqlShape('INSERT INTO `t` (`a`) VALUES ("Alice")', "sqlite")).toBe("INSERT INTO `t` (`a`) VALUES (?)");
  });

  it("is bounded on hostile input", () => {
    const t0 = performance.now();
    for (const w of ["'\\\\", "\\\\'", "$$", "$a", "--", "/*", "`", '"a" ']) sqlShape(w.repeat(3000));
    sqlShape("'".repeat(5000));
    sqlShape("(?".repeat(3000));
    sqlShape("1".repeat(5000));
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
