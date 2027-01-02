// What the SDK holds must not keep what the app handed it alive: in V8 a short piece cut from a long text keeps the
// whole text. Heap readings after a forced collection, against a bound far under what the long texts take.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { captureException, init, instrumentDb, logger, type GenClassClient } from "../src/index.js";
import { cut } from "../src/util.js";
import { KEY } from "./helpers.js";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const heapMb = (): number => {
  gc();
  gc();
  return process.memoryUsage().heapUsed / 1024 / 1024;
};
/** A text of 1 MB that no other text shares. */
const long = (i: number): string => `INSERT INTO t${i} (body) VALUES (${Buffer.alloc(1024 * 1024, 97 + (i % 26)).toString("latin1")})`;

let client: GenClassClient | null = null;
afterEach(async () => {
  await client?.close(0);
  client = null;
});

describe("memory: a short text that is kept never holds the long one it was cut from", () => {
  it("cut: the same text as before, and no half surrogate pair", () => {
    expect(cut("abcdef", 3)).toBe("abc");
    expect(cut("abc", 3)).toBe("abc");
    expect(cut("ab😀", 3)).toBe("ab");
    expect(cut("é€😀x", 4)).toBe("é€😀");
    const before = heapMb();
    const kept = Array.from({ length: 100 }, (_, i) => cut(long(i), 100));
    expect(heapMb() - before).toBeLessThan(20);
    expect(kept[99]).toHaveLength(100);
  });

  it("100 statements, 100 log lines and 40 errors of 1 MB each, held because nothing is sent", async () => {
    client = init({ key: KEY, endpoint: "http://127.0.0.1:9", flushMs: 600_000, tracesSampleRate: 1, checks: false, crashFlushMs: 0 });
    const db = instrumentDb({ query: async (_sql: string) => ({ rowCount: 1 }) }, { system: "postgresql" });
    const before = heapMb();
    for (let i = 0; i < 100; i++) await db.query(long(i));
    for (let i = 0; i < 100; i++) logger.info(long(i));
    for (let i = 0; i < 40; i++) captureException(new Error(long(i)));
    expect(heapMb() - before).toBeLessThan(40);
  });
});
