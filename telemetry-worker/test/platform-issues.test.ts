// The issues engine (src/platform/issues.ts, migration 0053): grouping that holds across releases, the app's own
// fingerprint, the limit of 400 issues, the ring of 5 samples, counters that add up when requests come at once, every
// path of the lifecycle (the old-release rule included), the sweep's auto-resolve and retention, the carry-over of
// the `errors` table, impact ordering, the reads, the limits of every call and hostile input.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { addRecords, cleanError, emptyBatch } from "../src/platform/model.js";
import type { PBatch, PError } from "../src/platform/model.js";
import {
  AUTO_RESOLVE_DAYS,
  backfillFromErrors,
  countsFor,
  fingerprintOf,
  forgetIssues,
  getIssue,
  impactOf,
  issueId,
  ISSUES_MAX,
  LIST_MAX,
  listIssues,
  recordErrors,
  RELEASES_KEPT,
  SAMPLE_MAX_BYTES,
  SAMPLES_KEPT,
  setIssueStatus,
  sweepIssues,
  TREND_DAYS,
} from "../src/platform/issues.js";
import type { ImpactInput } from "../src/platform/issues.js";
import { errorEvent } from "../src/sentry.js";
import { d1 } from "./d1.js";

const TOK = "gc_issuesissuesissues0001";
const OTHER = "gc_issuesissuesissues0002";
const NOW = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
const DAY = 86_400_000;
const HOUR = 3_600_000;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

// --------------------------------------------------------------------------------------------- helpers

type Raw = Record<string, unknown>;
type Head = { release?: string | null; environment?: string | null; platform?: string | null; sdk?: string | null; service?: string | null };

/** An error as model.ts keeps it. */
function pe(raw: Raw, now: Date = NOW): PError {
  const e = cleanError(raw, now.getTime());
  if (!e) throw new Error("not an error");
  return e;
}

/** A batch through model.ts's cleaners, as the collector hands one over. */
function batchOf(errors: Raw[], head: Head = {}, now: Date = NOW, source: PBatch["source"] = "node"): PBatch {
  const b = emptyBatch(source, { release: "api@1.0.0", environment: "production", platform: "node", sdk: "genclass-node/0.1.0", service: "api", ...head });
  if (head.release === null) b.release = null;
  return addRecords(b, { errors: errors.map((e) => ({ ts: now.getTime(), ...e })) }, now.getTime());
}

const LIB = { fn: "dispatchEvent", file: "node_modules/react-dom/cjs/react-dom.production.js", line: 100, col: 2 };
const APP = { fn: "handleSubmit", file: "src/checkout/Form.tsx", line: 42, col: 7, app: true };
const INNER = { fn: "parse", file: "node_modules/zod/lib/index.js", line: 9, col: 1 };
const BOOM: Raw = { type: "TypeError", message: "Cannot read properties of undefined (reading 'total')", frames: [LIB, APP, INNER], first: true, handled: false };

/** A key's id the slow way (node:crypto), to check issueId. */
const idOf = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 16);

/**
 * The D1 stand-in with a log: statements per db.batch, statements run on their own (round trips outside a batch),
 * the most bound parameters of one statement and the longest SQL text.
 */
function counted() {
  const sql = d1();
  const log = { batches: [] as number[], single: 0, maxParams: 0, maxSql: 0 };
  const inner = new WeakMap<D1Stmt, D1Stmt>();
  const wrap = (s: D1Stmt, text: string): D1Stmt => {
    const w: D1Stmt = {
      bind: (...v: unknown[]) => {
        log.maxParams = Math.max(log.maxParams, v.length);
        return wrap(s.bind(...v), text);
      },
      first: <T,>() => {
        log.single++;
        return s.first<T>();
      },
      all: <T,>() => {
        log.single++;
        return s.all<T>();
      },
      run: () => {
        log.single++;
        return s.run();
      },
    };
    inner.set(w, s);
    log.maxSql = Math.max(log.maxSql, text.length);
    return w;
  };
  const api: D1Like = {
    prepare: (text) => wrap(sql.api.prepare(text), text),
    batch: (stmts) => {
      log.batches.push(stmts.length);
      return sql.api.batch(stmts.map((s) => inner.get(s) ?? s));
    },
  };
  const reset = (): void => {
    log.batches = [];
    log.single = 0;
    log.maxParams = 0;
    log.maxSql = 0;
  };
  return { ...sql, api, log, reset };
}

/** Seed `n` issues of distinct kinds for an app, 20 a call. */
async function seedKinds(api: D1Like, token: string, n: number, prefix = "Kind"): Promise<void> {
  for (let from = 0; from < n; from += 20) {
    const errors: Raw[] = [];
    for (let i = from; i < Math.min(n, from + 20); i++) errors.push({ type: `${prefix}${i}Error`, message: "x", frames: [APP] });
    await recordErrors(api, token, batchOf(errors), NOW);
  }
}

/** One Sentry event as dashboard.ts writes it to the `errors` table (src/sentry.ts errorEvent, the same INSERT). */
function seedErrorRow(db: ReturnType<typeof d1>["db"], token: string, payload: Raw, first: string, last: string): { type: string; place: string } {
  const r = errorEvent(payload, 0) as Raw & { type: string; place: string; stack: unknown[]; handled: boolean | null };
  db.prepare(
    "INSERT INTO errors (token, type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (token, type, place) DO UPDATE SET message = excluded.message, stack = excluded.stack, last_seen = excluded.last_seen",
  ).run(
    token,
    r.type,
    r.place,
    (r.message as string | null) ?? null,
    r.level as string,
    r.handled === null ? null : r.handled ? 1 : 0,
    JSON.stringify(r.stack),
    (r.platform as string | null) ?? null,
    (r.sdk as string | null) ?? null,
    (r.release as string | null) ?? null,
    (r.environment as string | null) ?? null,
    first,
    last,
  );
  return { type: r.type, place: r.place };
}

/** A Sentry exception event with these frames (function, filename, lineno, in_app). */
const sentryEvent = (type: string, value: string, frames: { fn?: string; file?: string; line?: number; app?: boolean }[], extra: Raw = {}): Raw => ({
  level: "error",
  platform: "python",
  release: "api@0.9.0",
  environment: "production",
  sdk: { name: "sentry.python", version: "2.0.0" },
  exception: { values: [{ type, value, mechanism: { handled: false }, stacktrace: { frames: frames.map((f) => ({ function: f.fn, filename: f.file, lineno: f.line, in_app: f.app })) } }] },
  ...extra,
});

// --------------------------------------------------------------------------------------------- the migration

describe("migration 0053", () => {
  it("makes the four tables, WITHOUT ROWID where the key is the way in, and runs again without harm", () => {
    const sql = d1();
    const tables = sql.rows("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('issues', 'issue_counts', 'issue_events', 'issue_overflow') ORDER BY name");
    expect(tables.map((t) => t.name)).toEqual(["issue_counts", "issue_events", "issue_overflow", "issues"]);
    const by = Object.fromEntries(tables.map((t) => [t.name, String(t.sql)]));
    expect(by.issues).toContain("WITHOUT ROWID");
    expect(by.issue_counts).toContain("WITHOUT ROWID");
    expect(by.issue_overflow).toContain("WITHOUT ROWID");
    expect(by.issue_events).not.toContain("WITHOUT ROWID");
    // additive and repeatable
    sql.db.exec(readFileSync(new URL("../migrations/0053_issues.sql", import.meta.url), "utf8"));
  });
});

// --------------------------------------------------------------------------------------------- grouping

describe("fingerprintOf and issueId", () => {
  it("keys on the type and the app's innermost frame, written as src/sentry.ts placeOf writes it", async () => {
    const f = fingerprintOf(pe(BOOM));
    expect(f).toEqual({ key: "TypeError\nhandleSubmit (src/checkout/Form.tsx)", title: "TypeError", culprit: "handleSubmit (src/checkout/Form.tsx)" });
    expect(await issueId(f.key)).toBe(idOf(f.key));
    expect(await issueId(f.key)).toMatch(/^[0-9a-f]{16}$/);
    // with no app frame: the innermost frame
    expect(fingerprintOf(pe({ type: "TypeError", frames: [LIB, INNER] })).culprit).toBe("parse (node_modules/zod/lib/index.js)");
    // the innermost of several app frames
    expect(fingerprintOf(pe({ type: "E", frames: [{ ...APP, fn: "outer" }, LIB, APP, INNER] })).culprit).toBe("handleSubmit (src/checkout/Form.tsx)");
    // a function alone, a file alone
    expect(fingerprintOf(pe({ type: "E", frames: [{ fn: "main" }] })).culprit).toBe("main");
    expect(fingerprintOf(pe({ type: "E", frames: [{ file: "src/a/b.py", line: 3 }] })).culprit).toBe("(src/a/b.py)");
  });

  it("never lets a line, a column or the message change a key that has a frame", () => {
    const a = fingerprintOf(pe(BOOM));
    const b = fingerprintOf(pe({ ...BOOM, message: "something else entirely", frames: [LIB, { ...APP, line: 420, col: 1 }, { ...INNER, line: 1 }] }));
    expect(b.key).toBe(a.key);
  });

  it("holds across releases: content hashes in file names and minified function names leave the key", () => {
    const release = (hash: string, fn: string, line: number) =>
      fingerprintOf(
        pe({
          type: "TypeError",
          message: "e.map is not a function",
          frames: [
            { fn: "Object.render", file: `https://shop.example.com/assets/vendor-${hash}.js`, line: 1, col: 99 },
            { fn, file: `https://shop.example.com/assets/index-${hash}.js`, line, col: line * 7, app: true },
          ],
        }),
      );
    const v1 = release("DiwrgTda", "a", 1);
    const v2 = release("BkZ3a9Xc", "Zb", 2);
    const v3 = release("4f3a2b1c", "t", 3);
    expect(v1.culprit).toBe("(assets/index-*.js)");
    expect(v2.key).toBe(v1.key);
    expect(v3.key).toBe(v1.key);
    // a bundle of thousands of functions has names of 3 characters
    expect(release("DiwrgTda", "D0n", 1).key).toBe(v1.key);
    expect(release("DiwrgTda", "render", 1).culprit).toBe("render (assets/index-*.js)");
  });

  it("tells the bugs of a minified bundle apart, and finds each again in the next build", () => {
    // one app of seven bugs, minified by esbuild twice with a small change between and run in V8: [function, message]
    // per build, without and with 5,000 other functions in the bundle
    const of = (prop: string, what = "undefined") => `Cannot read properties of ${what} (reading '${prop}')`;
    const builds: [string, [string, string][]][] = [
      ["DiwrgTda", [["o", of("toUpperCase")], ["u", of("length")], ["c", of("focus", "null")], ["a", of("city")], ["l", "e.lines.map is not a function"], ["n.addItem", of("push")], ["s.restore", of("name")]]],
      ["BkZ3a9Xc", [["L", of("toUpperCase")], ["Q", of("length")], ["R", of("focus", "null")], ["X", of("city")], ["Y", "n.lines.map is not a function"], ["H.addItem", of("push")], ["K.restore", of("name")]]],
      ["Cq7Lw2Pd", [["D0n", of("toUpperCase")], ["F0n", of("length")], ["G0n", of("focus", "null")], ["K0n", of("city")], ["L0n", "n.lines.map is not a function"], ["q0n.addItem", of("push")], ["z0n.restore", of("name")]]],
      ["Vt5Nx8Rb", [["vmn", of("toUpperCase")], ["wmn", of("length")], ["Emn", of("focus", "null")], ["Mmn", of("city")], ["Amn", "n.lines.map is not a function"], ["Cmn.addItem", of("push")], ["Pmn.restore", of("name")]]],
    ];
    const keys = builds.map(([hash, bugs]) => bugs.map(([fn, message]) => fingerprintOf(pe({ type: "TypeError", message, frames: [{ fn, file: `https://shop.example.com/assets/index-${hash}.js`, line: 1, col: 9, app: true }] })).key));
    expect(new Set(keys[0]).size).toBe(7);
    for (const k of keys) expect(k).toEqual(keys[0]);
  });

  it("reads a built file's names and messages as minified, and no other file's", () => {
    const f = (fn: string, message = "boom", file = "assets/index-DiwrgTda.js") => fingerprintOf(pe({ type: "TypeError", message, frames: [{ fn, file, line: 1, app: true }] }));
    // names a minifier wrote: a class of up to 3 characters before a method, a constructor, an export, no name at all
    expect(f("n.get").culprit).toBe("get (assets/index-*.js)");
    expect(f("CartService.addItem").culprit).toBe("CartService.addItem (assets/index-*.js)");
    for (const fn of ["D0n", "new n", "Object.a", "n.<anonymous>", "Object.<anonymous>", "?"]) expect(f(fn).culprit, fn).toBe("(assets/index-*.js)");
    // the variable at the start is another one in each build; Firefox and Safari word it their own way
    const same = (a: string, b: string) => f("a", a).key === f("b", b).key;
    expect(same("n is not a function", "e is not a function")).toBe(true);
    expect(same("e.total is undefined", "t.total is undefined")).toBe(true);
    expect(same("e.total is undefined", "e.price is undefined")).toBe(false);
    expect(same("undefined is not an object (evaluating 'e.total')", "undefined is not an object (evaluating 'n.total')")).toBe(true);
    expect(same("undefined is not an object (evaluating 'e.total')", "undefined is not an object (evaluating 'e.price')")).toBe(false);
    expect(same(`can't access property "total", e is undefined`, `can't access property "total", n is undefined`)).toBe(true);
    expect(same(`can't access property "total", e.order is null`, `can't access property "price", e.order is null`)).toBe(false);
    expect(same("Order 12 of 'bob' failed", "Order 7 of 'alice' failed")).toBe(true);
    // the culprit shown is the place alone, and a function's name still keeps the message out
    expect(f("a", "e.total is undefined").key).toBe("TypeError\n(assets/index-*.js)\n*.total is undefined");
    expect(f("render", "one").key).toBe(f("render", "two").key);
    // a file no hash was taken out of, whatever its functions are called, and a file that is no script: as before
    expect(f("run", "one", "src/jobs.js").key).toBe("TypeError\nrun (src/jobs.js)");
    expect(f("a", "one", "src/jobs.js").key).toBe("TypeError\n(src/jobs.js)");
    expect(f("db.query", "one", "src/jobs.js").key).toBe("TypeError\ndb.query (src/jobs.js)");
    expect(f("run", "one", "releases/4f3a2b1c9d/app.py").key).toBe("TypeError\nrun (releases/*/app.py)");
  });

  it("takes the hash out of the file names bundlers write, and leaves names that read as words", () => {
    const place = (file: string) => fingerprintOf(pe({ type: "E", frames: [{ fn: "load", file, app: true }] })).culprit;
    const hashed: [string, string][] = [
      ["assets/index-DiwrgTda.js", "assets/index-*.js"],
      ["assets/index.4f3a2b1c.js", "assets/index-*.js"],
      ["assets/index-4f3a2b1c.js", "assets/index-*.js"],
      ["assets/style-DiwrgTda.css", "assets/style-*.css"],
      ["static/js/main.8a3b2c1d.js", "static/js/main-*.js"],
      ["static/js/787.4f3a2b1c.chunk.js", "static/js/787-*.chunk.js"],
      ["dist/main.4f3a2b1c9d8e7f6a5b4c.js", "dist/main-*.js"],
      ["_next/static/chunks/pages/index-4f3a2b1c9d8e7f6a.js", "_next/static/chunks/pages/index-*.js"],
      ["_nuxt/CxYz12Ab.js", "_nuxt/*.js"],
      ["_app/immutable/chunks/index.BkZ3a9Xc.js", "_app/immutable/chunks/index-*.js"],
      ["_astro/hoisted.DiwrgTda.js", "_astro/hoisted-*.js"],
      ["build/chunk-ABCD1234.js", "build/chunk-*.js"],
      ["build/root-ABCDEFGH.mjs", "build/root-*.mjs"],
      ["cdn/4f3a2b1c9d/app.js", "cdn/*/app.js"],
      ["uploads/3f2b9c4e-1d2a-4b3c-9e8f-0a1b2c3d4e5f/app.js", "uploads/*/app.js"],
    ];
    for (const [file, want] of hashed) expect(place(file), file).toBe(`load (${want})`);
    const words = [
      "src/components/UserCard.js",
      "src/pages/user-settings.js",
      "src/lib/my-DataGrid.js",
      "src/lib/my-ToDoList.js",
      "src/routes/index.js",
      "src/components/Settings.vue",
      "assets/settings.js",
      "app/handlers/user.py",
      "lib/Model2.js",
      "src/util/Formatter12.js",
    ];
    for (const file of words) expect(place(file), file).toBe(`load (${file})`);
    // the same file in two builds is one place, in either form of its name
    expect(place("assets/index-DiwrgTda.js")).toBe(place("assets/index.Ab3_c-9Z.js"));
  });

  it("passes over a frame with nothing left for the next one outward", () => {
    const f = fingerprintOf({ type: "E", message: null, level: "error", handled: null, ts: 0, frames: [{ fn: "outerMost", file: "src/a.js" }, { fn: "x" }] });
    expect(f.culprit).toBe("outerMost (src/a.js)");
  });

  it("with no frame, keys on the message with its values evened out", () => {
    const m = (message: string) => fingerprintOf(pe({ type: "NotFound", message })).culprit;
    expect(m("User 42 not found")).toBe(m("User 7 not found"));
    expect(m("User 42 not found")).toBe("User 0 not found");
    expect(m("No order 'A-1029' for \"bob\"")).toBe(m("No order 'Z-7' for \"alice\""));
    expect(m("lock 3f2b9c4e-1d2a-4b3c-9e8f-0a1b2c3d4e5f held")).toBe(m("lock 0a1b2c3d-1d2a-4b3c-9e8f-3f2b9c4e1d2a held"));
    expect(m("bad hash deadbeef01 at 0xff12")).toBe(m("bad hash 99aa77bb66 at 0x1"));
    // a word made of hex letters only is not a value
    expect(m("facade failed")).toBe("facade failed");
    expect(m("User 42 not found")).not.toBe(m("Order 42 not found"));
    expect(fingerprintOf(pe({ type: "Boom" })).culprit).toBe("(unknown)");
    expect(fingerprintOf(pe({ type: "Boom", message: "x".repeat(300) })).culprit).toHaveLength(68);
  });

  it("with no frame and a template, keys on the text before its values were filled in, as the `errors` table does", async () => {
    const said = (name: string): PError => pe({ type: "Message", message: `User ${name} not found in 7 of 9 shops`, template: "User %s not found in 7 of 9 shops" });
    const f = fingerprintOf(said("alice"));
    expect(f).toEqual({ key: "Message\nUser %s not found in 0 of 0 shops", title: "Message", culprit: "User %s not found in 0 of 0 shops" });
    expect(fingerprintOf(said("bob")).key).toBe(f.key);
    const row = errorEvent({ logentry: { message: "User %s not found in 7 of 9 shops", formatted: "User bob not found in 7 of 9 shops" } }, 0) as Raw;
    expect(f.key).toBe(`${row.type}\n${row.place}`);
    // a frame says more than the text does
    expect(fingerprintOf({ ...said("alice"), frames: [APP] }).culprit).toBe("handleSubmit (src/checkout/Form.tsx)");
    // it groups the event and is not kept with it
    const sql = d1();
    await recordErrors(sql.api, TOK, batchOf(["alice", "bob", "carol"].map((n) => ({ type: "Message", message: `User ${n} not found`, template: "User %s not found" }))), NOW);
    expect(sql.rows("SELECT culprit, message, events FROM issues")).toEqual([{ culprit: "User %s not found", message: "User carol not found", events: 3 }]);
    expect(sql.rows("SELECT data FROM issue_events").some((r) => String(r.data).includes("%s"))).toBe(false);
  });

  it("lets the app's fingerprint win, with {{ default }} standing for the default key", () => {
    const a = fingerprintOf(pe({ ...BOOM, fingerprint: ["checkout", "payment-declined"] }));
    const b = fingerprintOf(pe({ type: "RangeError", message: "other", frames: [INNER], fingerprint: ["checkout", "payment-declined"] }));
    expect(a.key).toBe("\nfingerprint\ncheckout\npayment-declined");
    expect(b.key).toBe(a.key);
    // title and culprit stay the error's own
    expect(a.title).toBe("TypeError");
    expect(a.culprit).toBe("handleSubmit (src/checkout/Form.tsx)");
    expect(fingerprintOf(pe({ ...BOOM, fingerprint: ["checkout", "card-expired"] })).key).not.toBe(a.key);
    // {{ default }} adds to the default key; alone it is the default key
    const plain = fingerprintOf(pe(BOOM)).key;
    expect(fingerprintOf(pe({ ...BOOM, fingerprint: ["{{ default }}", "eu"] })).key).toBe(`\nfingerprint\n${plain}\neu`);
    expect(fingerprintOf(pe({ ...BOOM, fingerprint: ["{{default}}"] })).key).toBe(plain);
    // a fingerprint key cannot be any default key: a type is never empty
    expect(fingerprintOf(pe({ type: "fingerprint", message: "x", frames: [{ fn: "checkout" }] })).key).not.toBe(fingerprintOf(pe({ ...BOOM, fingerprint: ["checkout"] })).key);
  });

  it("gives the key of the `errors` table, type + newline + place, to the same Sentry event", () => {
    const cases: { type: string; frames: { fn?: string; file?: string; line?: number; app?: boolean }[] }[] = [
      { type: "ValueError", frames: [{ fn: "main", file: "app/cli.py", line: 3 }, { fn: "parse_row", file: "app/import/rows.py", line: 88, app: true }, { fn: "int", file: "builtins.py" }] },
      { type: "KeyError", frames: [{ fn: "handler", file: "lib/server.py", line: 1 }] },
      { type: "ZeroDivisionError", frames: [{ fn: "<module>", file: "scripts/report.py", line: 9, app: true }] },
      { type: "Error", frames: [{ file: "src/worker/queue.ts", line: 12, app: true }] },
      // a place longer than the table's 68 characters, and a type longer than its 50
      { type: "SomeVeryLongExceptionClassNameThatKeepsGoingAndGoingError", frames: [{ fn: "processIncomingWebhookEvent", file: "packages/server/src/handlers/webhooks/stripe/events.ts", line: 4, app: true }] },
    ];
    for (const c of cases) {
      const row = errorEvent(sentryEvent(c.type, "message", c.frames), 0) as Raw & { type: string; place: string };
      const e = pe({ type: c.type, message: "message", frames: c.frames.map((f) => ({ fn: f.fn, file: f.file, line: f.line, app: f.app })) });
      expect(fingerprintOf(e).key, c.type).toBe(`${row.type}\n${row.place}`);
    }
    // the culprit shown is the whole place; only the key is cut
    const long = fingerprintOf(pe({ type: "E", frames: [{ fn: "processIncomingWebhookEvent", file: "packages/server/src/handlers/webhooks/stripe/events.ts", app: true }] }));
    expect(long.culprit).toBe("processIncomingWebhookEvent (server/src/handlers/webhooks/stripe/events.ts)");
    expect(long.key.split("\n")[1]).toHaveLength(68);
  });

  it("is pure and never throws, whatever it is given", () => {
    const hostile: unknown[] = [
      null,
      undefined,
      5,
      "TypeError",
      [],
      { type: 5, message: {}, frames: "not a list", fingerprint: "x" },
      { type: "E", frames: [null, 5, "x", { fn: 7, file: {} }, { fn: "y".repeat(50_000), file: "z/".repeat(20_000) }] },
      { type: "E", fingerprint: [null, 5, "", { a: 1 }, "{{ default }}"] },
      { type: "\u0000\n\t", message: "'".repeat(5000) + "\"`".repeat(5000) },
    ];
    for (const h of hostile) {
      const a = fingerprintOf(h as PError);
      const b = fingerprintOf(h as PError);
      expect(a).toEqual(b);
      expect(typeof a.key).toBe("string");
      expect(a.title.length).toBeGreaterThan(0);
      expect(a.key.length).toBeLessThan(2000);
    }
    expect(fingerprintOf(null as unknown as PError)).toEqual({ key: "Error\n(unknown)", title: "Error", culprit: "(unknown)" });
  });

  it("does its work in bounded time on the worst messages and paths", () => {
    const worst = [
      "'a".repeat(150),
      "\"".repeat(300),
      "0x".repeat(150),
      "a1".repeat(150),
      "deadbeef".repeat(37),
      "3f2b9c4e-1d2a-4b3c-9e8f-".repeat(12),
      "`'\"".repeat(100),
    ];
    const files = ["a-".repeat(60), "-.".repeat(60), "abcdef01".repeat(15), `${"x/".repeat(59)}index-DiwrgTda.js`, "AAAAAAA1".repeat(15)];
    const start = performance.now();
    for (let i = 0; i < 200; i++) {
      for (const message of worst) fingerprintOf(pe({ type: "E", message }));
      for (const file of files) fingerprintOf({ type: "E", message: null, level: "error", handled: null, ts: 0, frames: [{ fn: "load", file }] });
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

// --------------------------------------------------------------------------------------------- recording

describe("recordErrors", () => {
  it("creates an issue, counts the hour and the day, and keeps the event as a sample, in one db.batch", async () => {
    const sql = counted();
    const changes = await recordErrors(sql.api, TOK, batchOf([BOOM]), NOW);
    expect(sql.log.batches).toHaveLength(1);
    expect(sql.log.single).toBe(0);
    const id = await issueId("TypeError\nhandleSubmit (src/checkout/Form.tsx)");
    expect(changes).toEqual([{ id, isNew: true, regressed: false, title: "TypeError", culprit: "handleSubmit (src/checkout/Form.tsx)", level: "error", handled: false, events: 1 }]);
    const [row] = sql.rows("SELECT * FROM issues WHERE token = ?", TOK);
    expect(row).toMatchObject({
      id,
      status: "open",
      source: "node",
      platform: "node",
      sdk: "genclass-node/0.1.0",
      service: "api",
      release: "api@1.0.0",
      environment: "production",
      first_release: "api@1.0.0",
      releases: '["api@1.0.0"]',
      first_seen: NOW.toISOString(),
      last_seen: NOW.toISOString(),
      events: 1,
      sessions: 1,
      handled: 0,
      regressions: 0,
    });
    expect(sql.rows("SELECT bucket, events, sessions FROM issue_counts WHERE token = ? ORDER BY bucket", TOK)).toEqual([
      { bucket: "2026-12-05", events: 1, sessions: 1 },
      { bucket: "2026-12-05T12", events: 1, sessions: 1 },
    ]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE token = ?", TOK)[0]!.n).toBe(1);
  });

  it("adds a later batch to the same issue: counts add, first_seen and first_release stay, the latest fields win", async () => {
    const sql = d1();
    await recordErrors(sql.api, TOK, batchOf([BOOM]), ago(3 * HOUR));
    const later = await recordErrors(
      sql.api,
      TOK,
      batchOf([{ ...BOOM, message: "second", level: "fatal", handled: true, first: undefined }, { ...BOOM, message: "third", first: true, handled: undefined }], { release: "api@1.1.0", environment: "staging", service: "worker" }, NOW, "python"),
      NOW,
    );
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ isNew: false, regressed: false, events: 2, level: "error", handled: false });
    const [row] = sql.rows("SELECT * FROM issues WHERE token = ?", TOK);
    expect(row).toMatchObject({
      events: 3,
      sessions: 2,
      message: "third",
      level: "error",
      source: "python",
      release: "api@1.1.0",
      environment: "staging",
      service: "worker",
      first_release: "api@1.0.0",
      first_seen: ago(3 * HOUR).toISOString(),
      last_seen: NOW.toISOString(),
      releases: '["api@1.0.0","api@1.1.0"]',
    });
  });

  it("keeps handled false once an event was not caught, true only when every one that said was", async () => {
    const sql = d1();
    const ok = { ...BOOM, handled: true };
    await recordErrors(sql.api, TOK, batchOf([ok]), NOW);
    expect(sql.rows("SELECT handled FROM issues")[0]!.handled).toBe(1);
    await recordErrors(sql.api, TOK, batchOf([{ ...BOOM, handled: undefined }]), NOW);
    expect(sql.rows("SELECT handled FROM issues")[0]!.handled).toBe(1);
    await recordErrors(sql.api, TOK, batchOf([{ ...BOOM, handled: false }]), NOW);
    await recordErrors(sql.api, TOK, batchOf([ok]), NOW);
    expect(sql.rows("SELECT handled FROM issues")[0]!.handled).toBe(0);
  });

  it("groups a batch's errors by issue and returns them in the order they first appear", async () => {
    const sql = d1();
    const other = { type: "RangeError", message: "x", frames: [INNER] };
    const changes = await recordErrors(sql.api, TOK, batchOf([other, BOOM, other, BOOM, BOOM]), NOW);
    expect(changes.map((c) => [c.title, c.events])).toEqual([
      ["RangeError", 2],
      ["TypeError", 3],
    ]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues")[0]!.n).toBe(2);
  });

  it("holds one issue across releases, end to end", async () => {
    const sql = d1();
    const build = (hash: string, fn: string, col: number): Raw => ({
      type: "TypeError",
      message: "e.map is not a function",
      frames: [{ fn, file: `https://shop.example.com/assets/index-${hash}.js`, line: 1, col, app: true }],
    });
    const a = await recordErrors(sql.api, TOK, batchOf([build("DiwrgTda", "a", 10)], { release: "web@1" }), ago(2 * DAY));
    const b = await recordErrors(sql.api, TOK, batchOf([build("BkZ3a9Xc", "Qe", 99)], { release: "web@2" }), ago(DAY));
    const c = await recordErrors(sql.api, TOK, batchOf([build("4f3a2b1c", "n", 7)], { release: "web@3" }), NOW);
    expect(b[0]!.id).toBe(a[0]!.id);
    expect(c[0]!.id).toBe(a[0]!.id);
    expect(c[0]!.isNew).toBe(false);
    expect(sql.rows("SELECT events, releases FROM issues")).toEqual([{ events: 3, releases: '["web@1","web@2","web@3"]' }]);
  });

  it("adds up two calls for the same issue that run at the same time", async () => {
    const sql = d1();
    const one = batchOf([BOOM, BOOM, { ...BOOM, first: undefined }]);
    const two = batchOf([BOOM, { ...BOOM, first: undefined }]);
    const [a, b] = await Promise.all([recordErrors(sql.api, TOK, one, NOW), recordErrors(sql.api, TOK, two, NOW)]);
    expect([a[0]!.isNew, b[0]!.isNew].filter(Boolean)).toHaveLength(1);
    expect(a[0]!.id).toBe(b[0]!.id);
    expect(sql.rows("SELECT events, sessions FROM issues")).toEqual([{ events: 5, sessions: 3 }]);
    expect(sql.rows("SELECT bucket, events, sessions FROM issue_counts ORDER BY bucket")).toEqual([
      { bucket: "2026-12-05", events: 5, sessions: 3 },
      { bucket: "2026-12-05T12", events: 5, sessions: 3 },
    ]);
    // ten at once
    await Promise.all(Array.from({ length: 10 }, () => recordErrors(sql.api, TOK, batchOf([BOOM]), NOW)));
    expect(sql.rows("SELECT events, sessions FROM issues")).toEqual([{ events: 15, sessions: 13 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events")[0]!.n).toBeLessThanOrEqual(SAMPLES_KEPT);
  });

  it("keeps the latest 5 samples of an issue, across calls and within one batch", async () => {
    const sql = d1();
    for (let i = 0; i < 7; i++) await recordErrors(sql.api, TOK, batchOf([{ ...BOOM, message: `call ${i}` }]), new Date(NOW.getTime() + i * 1000));
    const issue = (await listIssues(sql.api, TOK, { now: NOW }))[0]!;
    let detail = await getIssue(sql.api, TOK, issue.id, NOW);
    expect(detail!.samples.map((s) => s.message)).toEqual(["call 6", "call 5", "call 4", "call 3", "call 2"]);
    // one batch of eight: its last five, the last first
    await recordErrors(sql.api, TOK, batchOf(Array.from({ length: 8 }, (_, i) => ({ ...BOOM, message: `batch ${i}` }))), new Date(NOW.getTime() + 60_000));
    detail = await getIssue(sql.api, TOK, issue.id, NOW);
    expect(detail!.samples.map((s) => s.message)).toEqual(["batch 7", "batch 6", "batch 5", "batch 4", "batch 3"]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events")[0]!.n).toBe(SAMPLES_KEPT);
    // the same event sent twice is one sample
    const same = batchOf([{ ...BOOM, message: "twice", ts: NOW.getTime() - 5000 }, { ...BOOM, message: "twice", ts: NOW.getTime() - 5000 }]);
    await recordErrors(sql.api, OTHER, same, NOW);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE token = ?", OTHER)[0]!.n).toBe(1);
  });

  it("keeps in a sample what model.ts kept of the event, and nothing it did not", async () => {
    const sql = d1();
    const raw: Raw = {
      ...BOOM,
      route: "/orders/98765?token=abc",
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      rec: "0123456789abcdef",
      recAt: 4200,
      crumbs: [{ ago: 1200, kind: "click", label: "button#pay" }, { ago: 300, kind: "request", label: "POST /api/orders/987?x=1", status: 500, ms: 81 }],
      debugIds: { "src/checkout/Form.tsx": "3F2B9C4E-1D2A-4B3C-9E8F-0A1B2C3D4E5F" },
      vars: { password: "hunter2" },
      user: { email: "a@b.co" },
    };
    const e = pe(raw);
    const [c] = await recordErrors(sql.api, TOK, batchOf([raw]), NOW);
    const detail = await getIssue(sql.api, TOK, c!.id, NOW);
    const s = detail!.samples[0]!;
    expect(s).toMatchObject({
      at: NOW.toISOString(),
      ts: NOW.getTime(),
      type: "TypeError",
      message: e.message,
      level: "error",
      handled: false,
      release: "api@1.0.0",
      environment: "production",
      route: e.route,
      traceId: e.traceId,
      spanId: e.spanId,
      rec: e.rec,
      recAt: 4200,
      frames: e.frames,
      crumbs: e.crumbs,
      debugIds: e.debugIds,
    });
    expect(s.id).toMatch(/^[0-9a-f]{16}$/);
    const stored = String(sql.rows("SELECT data FROM issue_events")[0]!.data);
    expect(stored).not.toContain("hunter2");
    expect(stored).not.toContain("a@b.co");
    expect(stored).not.toContain("token=abc");
    expect(stored).not.toContain("98765");
  });

  it("keeps every sample under 16 KB: the largest event model.ts can keep, and hostile ones that bypass it", async () => {
    const sql = d1();
    const big: Raw = {
      type: "E".repeat(60),
      message: "m".repeat(300),
      frames: Array.from({ length: 50 }, (_, i) => ({ fn: `f${i}${"x".repeat(98)}`, file: `src/${"d".repeat(40)}/${"e".repeat(40)}/file${i}.ts`, line: 9_999_999, col: 9_999_999, app: true })),
      crumbs: Array.from({ length: 30 }, (_, i) => ({ ago: i, kind: "other", label: `${"l".repeat(58)}${i}` })),
      debugIds: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`src/${"d".repeat(40)}/${"e".repeat(40)}/file${i}.ts`, "3f2b9c4e-1d2a-4b3c-9e8f-0a1b2c3d4e5f"])),
      route: `/${"r".repeat(50)}/`.repeat(12),
    };
    await recordErrors(sql.api, TOK, batchOf([big]), NOW);
    // hostile: built by hand, past every cleaner
    const huge = (fnLen: number, frames: number): PError => ({
      type: "Hostile",
      message: null,
      level: "error",
      handled: null,
      ts: NOW.getTime(),
      frames: Array.from({ length: frames }, (_, i) => ({ fn: `g${i}${"y".repeat(fnLen)}`, file: `h${i}.js` })),
      crumbs: Array.from({ length: 100 }, () => ({ ago: 1, kind: "other" as const, label: "z".repeat(5000) })),
    });
    const hostile: PBatch = { ...emptyBatch("other"), errors: [huge(5000, 60)] };
    const [h] = await recordErrors(sql.api, TOK, hostile, NOW);
    expect(h!.isNew).toBe(true);
    for (const r of sql.rows("SELECT data FROM issue_events")) expect(Buffer.byteLength(String(r.data))).toBeLessThanOrEqual(SAMPLE_MAX_BYTES);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events")[0]!.n).toBe(2);
    // one frame that alone is over the limit: the issue is counted, no sample is kept
    const [x] = await recordErrors(sql.api, OTHER, { ...emptyBatch("other"), errors: [huge(40_000, 1)] }, NOW);
    expect(x!.events).toBe(1);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE token = ?", OTHER)[0]!.n).toBe(0);
  });

  it("stops at 400 issues per app: new kinds go to one overflow counter, known kinds keep counting", async () => {
    const sql = counted();
    await seedKinds(sql.api, TOK, ISSUES_MAX - 5);
    // twenty new kinds at 395: five fit
    const twenty = Array.from({ length: 20 }, (_, i) => ({ type: `Late${i}Error`, message: "x", frames: [APP] }));
    const changes = await recordErrors(sql.api, TOK, batchOf(twenty), NOW);
    expect(changes.map((c) => c.title)).toEqual(["Late0Error", "Late1Error", "Late2Error", "Late3Error", "Late4Error"]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", TOK)[0]!.n).toBe(ISSUES_MAX);
    expect(sql.rows("SELECT events FROM issue_overflow WHERE token = ?", TOK)).toEqual([{ events: 15 }]);
    // at 400: a new kind is not stored, a known one still counts
    const more = await recordErrors(sql.api, TOK, batchOf([{ type: "BrandNewError", message: "x", frames: [APP] }, { type: "Kind0Error", message: "x", frames: [APP] }, { type: "BrandNewError", message: "x", frames: [APP] }]), NOW);
    expect(more.map((c) => [c.title, c.events])).toEqual([["Kind0Error", 1]]);
    expect(sql.rows("SELECT events FROM issue_overflow WHERE token = ?", TOK)).toEqual([{ events: 17 }]);
    expect(sql.rows("SELECT events FROM issues WHERE token = ? AND title = 'Kind0Error'", TOK)).toEqual([{ events: 2 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", TOK)[0]!.n).toBe(ISSUES_MAX);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_counts WHERE token = ? AND id NOT IN (SELECT id FROM issues WHERE token = ?)", TOK, TOK)[0]!.n).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE token = ? AND issue_id NOT IN (SELECT id FROM issues WHERE token = ?)", TOK, TOK)[0]!.n).toBe(0);
    // another app is not held by this one's limit
    expect(await recordErrors(sql.api, OTHER, batchOf([{ type: "BrandNewError", message: "x", frames: [APP] }]), NOW)).toHaveLength(1);
    expect((await countsFor(sql.api, TOK, NOW)).overflow).toBe(17);
  });

  it("at 400 issues, new kinds take the place of resolved ones, then of open ones quiet for a day", async () => {
    const sql = counted();
    const real = [{ type: "PaymentFailedError", message: "declined", frames: [APP] }];
    const has = (title: string) => sql.rows("SELECT 1 AS n FROM issues WHERE token = ? AND title = ?", TOK, title).length === 1;
    const total = () => sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", TOK)[0]!.n;
    // an app at its limit: none of its issues is resolved, and all were seen within the day
    await seedKinds(sql.api, TOK, ISSUES_MAX, "Fake");
    await seedKinds(sql.api, OTHER, 1, "Fake");
    expect(await recordErrors(sql.api, TOK, batchOf(real), NOW)).toEqual([]);
    // resolving one gives its place to the next new kind, in the same call
    const one = String(sql.rows("SELECT id FROM issues WHERE token = ? AND title = 'Fake7Error'", TOK)[0]!.id);
    await setIssueStatus(sql.api, TOK, one, "resolved", {}, NOW);
    expect((await recordErrors(sql.api, TOK, batchOf(real), NOW)).map((c) => [c.title, c.isNew])).toEqual([["PaymentFailedError", true]]);
    expect([has("Fake7Error"), has("PaymentFailedError"), total()]).toEqual([false, true, ISSUES_MAX]);
    // no row of the one that left stays behind
    for (const [table, col] of [["issue_counts", "id"], ["issue_events", "issue_id"]]) expect(sql.rows(`SELECT 1 FROM ${table} WHERE token = ? AND ${col} = ?`, TOK, one)).toEqual([]);

    // a day later: one still happens, one is ignored and one happened twice; the quiet ones with one event go first
    const later = new Date(NOW.getTime() + DAY + HOUR);
    const kind = (n: number): Raw => ({ type: `Fake${n}Error`, message: "x", frames: [APP] });
    await recordErrors(sql.api, TOK, batchOf([kind(1)]), NOW);
    await recordErrors(sql.api, TOK, batchOf([kind(0)]), later);
    await setIssueStatus(sql.api, TOK, String(sql.rows("SELECT id FROM issues WHERE token = ? AND title = 'Fake2Error'", TOK)[0]!.id), "ignored", {}, NOW);
    for (let i = 0; i < 380; i += 20) await recordErrors(sql.api, TOK, batchOf(Array.from({ length: 20 }, (_, k) => ({ type: `Next${i + k}Error`, message: "x", frames: [APP] })), {}, later), later);
    expect([has("Fake0Error"), has("Fake1Error"), has("Fake2Error"), total()]).toEqual([true, true, true, ISSUES_MAX]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ? AND title LIKE 'Next%'", TOK)[0]!.n).toBe(380);
    // an issue of the batch itself is never the one that leaves: a resolved one that comes back is set open again
    const back = String(sql.rows("SELECT id FROM issues WHERE token = ? AND title = 'Fake1Error'", TOK)[0]!.id);
    await setIssueStatus(sql.api, TOK, back, "resolved", { release: "api@2" }, later);
    const c = await recordErrors(sql.api, TOK, batchOf([kind(1), { type: "OneMoreError", message: "x", frames: [APP] }], { release: "api@2" }, later), later);
    expect(c.map((x) => [x.title, x.isNew, x.regressed])).toEqual([["Fake1Error", false, true], ["OneMoreError", true, false]]);
    expect(total()).toBe(ISSUES_MAX);
    // below the limit nothing leaves, resolved or quiet, and another app keeps its own
    await setIssueStatus(sql.api, OTHER, String(sql.rows("SELECT id FROM issues WHERE token = ?", OTHER)[0]!.id), "resolved", {}, NOW);
    await recordErrors(sql.api, OTHER, batchOf(real), later);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", OTHER)[0]!.n).toBe(2);
  });

  it("stays within its statement and parameter bounds whatever the batch holds", async () => {
    const sql = counted();
    const twenty = Array.from({ length: 20 }, (_, i) => ({ type: `Bound${i}Error`, message: "x", frames: [APP], first: true, crumbs: [{ ago: 1, kind: "nav", label: "/a" }] }));
    await recordErrors(sql.api, TOK, batchOf(twenty), NOW);
    expect(sql.log.batches).toEqual([31]);
    expect(sql.log.single).toBe(0);
    expect(sql.log.maxParams).toBeLessThanOrEqual(100);
    expect(sql.log.maxSql).toBeLessThan(100_000);
    // more errors than a batch may carry (a caller that skipped model.ts): only the first 20 are read
    sql.reset();
    const hostile: PBatch = { ...emptyBatch("other"), errors: Array.from({ length: 500 }, (_, i) => pe({ type: `Many${i}Error`, message: "x" })) };
    const changes = await recordErrors(sql.api, OTHER, hostile, NOW);
    expect(changes).toHaveLength(20);
    expect(sql.log.batches[0]).toBeLessThanOrEqual(31);
    expect(sql.log.maxParams).toBeLessThanOrEqual(100);
  });

  it("does nothing for a batch with no errors, and passes over entries that are not errors", async () => {
    const sql = counted();
    expect(await recordErrors(sql.api, TOK, batchOf([]), NOW)).toEqual([]);
    expect(await recordErrors(sql.api, TOK, null as unknown as PBatch, NOW)).toEqual([]);
    expect(await recordErrors(sql.api, TOK, { errors: "x" } as unknown as PBatch, NOW)).toEqual([]);
    expect(sql.log.batches).toEqual([]);
    const mixed = { ...emptyBatch("other"), release: "r".repeat(10_000), sdk: 5, errors: [null, 5, "TypeError", [], pe(BOOM)] } as unknown as PBatch;
    const changes = await recordErrors(sql.api, TOK, mixed, NOW);
    expect(changes).toHaveLength(1);
    const [row] = sql.rows("SELECT release, sdk, source FROM issues");
    expect(String(row!.release).length).toBe(128);
    expect(row!.sdk).toBeNull();
    expect(row!.source).toBe("other");
  });

  it("keeps apps apart", async () => {
    const sql = d1();
    const [a] = await recordErrors(sql.api, TOK, batchOf([BOOM]), NOW);
    const [b] = await recordErrors(sql.api, OTHER, batchOf([BOOM, BOOM]), NOW);
    expect(b!.id).toBe(a!.id);
    expect(b!.isNew).toBe(true);
    expect(sql.rows("SELECT token, events FROM issues ORDER BY token")).toEqual([
      { token: TOK, events: 1 },
      { token: OTHER, events: 2 },
    ]);
    expect(await getIssue(sql.api, OTHER, a!.id, NOW)).toMatchObject({ events: 2 });
    await setIssueStatus(sql.api, TOK, a!.id, "ignored", {}, NOW);
    expect((await getIssue(sql.api, OTHER, a!.id, NOW))!.status).toBe("open");
  });

  it("keeps hourly counts 48 hours and daily counts 30 days", async () => {
    const sql = d1();
    await recordErrors(sql.api, TOK, batchOf([BOOM]), ago(40 * DAY));
    await recordErrors(sql.api, TOK, batchOf([BOOM]), ago(3 * DAY));
    await recordErrors(sql.api, TOK, batchOf([BOOM]), NOW);
    const buckets = sql.rows("SELECT bucket FROM issue_counts ORDER BY bucket").map((r) => r.bucket);
    expect(buckets).toEqual(["2026-12-02", "2026-12-05", "2026-12-05T12"]);
    expect(sql.rows("SELECT events FROM issues")[0]!.events).toBe(3);
  });
});

// --------------------------------------------------------------------------------------------- lifecycle

describe("lifecycle", () => {
  async function oneIssue(sql: { api: D1Like }, release: string | null = "api@1.0.0", at: Date = ago(2 * DAY)): Promise<string> {
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release }), at);
    return c!.id;
  }

  it("resolves, remembering the releases seen, and comes back on an event of a new release", async () => {
    const sql = d1();
    const id = await oneIssue(sql);
    await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.1.0" }), ago(DAY));
    expect(await setIssueStatus(sql.api, TOK, id, "resolved", {}, ago(12 * HOUR))).toBe(true);
    let d = await getIssue(sql.api, TOK, id, NOW);
    expect(d).toMatchObject({ status: "resolved", resolvedAt: ago(12 * HOUR).toISOString(), resolvedBy: "user", resolvedRelease: null, regressions: 0, regressedAt: null });
    expect(sql.rows("SELECT resolved_releases FROM issues")[0]!.resolved_releases).toBe('["api@1.0.0","api@1.1.0"]');
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.2.0" }), NOW);
    expect(c).toMatchObject({ id, isNew: false, regressed: true });
    d = await getIssue(sql.api, TOK, id, NOW);
    expect(d).toMatchObject({ status: "open", regressedAt: NOW.toISOString(), regressions: 1, resolvedAt: ago(12 * HOUR).toISOString(), resolvedBy: "user" });
    // a second event while open is no second regression
    const [again] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.2.0" }), NOW);
    expect(again!.regressed).toBe(false);
    expect((await getIssue(sql.api, TOK, id, NOW))!.regressions).toBe(1);
  });

  it("is no regression when the event's release is one the resolve remembered: an old client still running", async () => {
    const sql = d1();
    const id = await oneIssue(sql, "api@1.0.0");
    await setIssueStatus(sql.api, TOK, id, "resolved", { release: "api@1.1.0" }, ago(DAY));
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM, BOOM], { release: "api@1.0.0" }), NOW);
    expect(c).toMatchObject({ regressed: false, events: 2 });
    const d = await getIssue(sql.api, TOK, id, NOW);
    expect(d).toMatchObject({ status: "resolved", events: 3, resolvedRelease: "api@1.1.0", regressions: 0 });
    // the release named as holding the fix is not remembered: its events bring the issue back
    const [fix] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.1.0" }), NOW);
    expect(fix!.regressed).toBe(true);
  });

  it("forgets the fix release even when the issue was already seen in it", async () => {
    const sql = d1();
    const id = await oneIssue(sql, "api@2.0.0");
    await setIssueStatus(sql.api, TOK, id, "resolved", { release: "api@2.0.0" }, ago(DAY));
    expect(sql.rows("SELECT resolved_releases FROM issues")[0]!.resolved_releases).toBe("[]");
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@2.0.0" }), NOW);
    expect(c!.regressed).toBe(true);
  });

  it("comes back on any event with no release", async () => {
    const sql = d1();
    const id = await oneIssue(sql, "api@1.0.0");
    await setIssueStatus(sql.api, TOK, id, "resolved", {}, ago(DAY));
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: null }), NOW);
    expect(c!.regressed).toBe(true);
    expect((await getIssue(sql.api, TOK, id, NOW))!.status).toBe("open");
  });

  it("leaves an event received before the resolve as it is", async () => {
    const sql = d1();
    const id = await oneIssue(sql, null);
    await setIssueStatus(sql.api, TOK, id, "resolved", {}, NOW);
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: null }), ago(1000));
    expect(c!.regressed).toBe(false);
    expect((await getIssue(sql.api, TOK, id, NOW))!.status).toBe("resolved");
  });

  it("keeps an ignored issue counting and never brings it back", async () => {
    const sql = d1();
    const id = await oneIssue(sql);
    expect(await setIssueStatus(sql.api, TOK, id, "ignored", {}, ago(DAY))).toBe(true);
    for (const release of ["api@9.0.0", null]) {
      const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release }), NOW);
      expect(c!.regressed).toBe(false);
    }
    const d = await getIssue(sql.api, TOK, id, NOW);
    expect(d).toMatchObject({ status: "ignored", events: 3, regressions: 0, resolvedAt: null });
    // the sweep does not resolve an ignored issue
    await sweepIssues(sql.api, new Date(NOW.getTime() + 30 * DAY), 90);
    expect((await getIssue(sql.api, TOK, id, NOW))!.status).toBe("ignored");
  });

  it("forgets the resolve when set open or ignored by hand", async () => {
    const sql = d1();
    const id = await oneIssue(sql);
    await setIssueStatus(sql.api, TOK, id, "resolved", { release: "api@1.1.0" }, ago(DAY));
    expect(await setIssueStatus(sql.api, TOK, id, "open", {}, NOW)).toBe(true);
    expect(await getIssue(sql.api, TOK, id, NOW)).toMatchObject({ status: "open", resolvedAt: null, resolvedBy: null, resolvedRelease: null });
    expect(sql.rows("SELECT resolved_releases FROM issues")[0]!.resolved_releases).toBe("[]");
  });

  it("refuses an unknown issue, another app's issue, a malformed id and a status that is not one", async () => {
    const sql = counted();
    const id = await oneIssue(sql);
    sql.reset();
    expect(await setIssueStatus(sql.api, OTHER, id, "resolved", {}, NOW)).toBe(false);
    expect(await setIssueStatus(sql.api, TOK, "0123456789abcdef", "resolved", {}, NOW)).toBe(false);
    expect(sql.log.single).toBe(2);
    expect(await setIssueStatus(sql.api, TOK, `${id}' OR 1=1 --`, "resolved", {}, NOW)).toBe(false);
    expect(await setIssueStatus(sql.api, TOK, id.toUpperCase(), "resolved", {}, NOW)).toBe(false);
    expect(await setIssueStatus(sql.api, TOK, id, "deleted" as never, {}, NOW)).toBe(false);
    expect(await setIssueStatus(sql.api, TOK, 5 as never, "open", {}, NOW)).toBe(false);
    expect(sql.log.single).toBe(2);
    expect((await getIssue(sql.api, TOK, id, NOW))!.status).toBe("open");
    // a release named by hand is read as a batch's is
    expect(await setIssueStatus(sql.api, TOK, id, "resolved", { release: "  api@1.0.0\n" }, NOW)).toBe(true);
    expect(sql.rows("SELECT resolved_release FROM issues")[0]!.resolved_release).toBe("api@1.0.0");
  });

  it("remembers the 20 releases seen most recently, a release seen again moving last", async () => {
    const sql = d1();
    const id = await oneIssue(sql, "r0");
    for (let i = 1; i < 25; i++) await recordErrors(sql.api, TOK, batchOf([BOOM], { release: `r${i}` }), ago(DAY - i * 1000));
    // r3 comes up again: it is kept and moves last
    await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "r3" }), ago(DAY - 30_000));
    const releases = JSON.parse(String(sql.rows("SELECT releases FROM issues")[0]!.releases)) as string[];
    expect(releases).toHaveLength(RELEASES_KEPT);
    expect(releases).toEqual([...Array.from({ length: 19 }, (_, i) => `r${i + 6}`), "r3"]);
    // the same release twice in a row changes nothing
    await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "r3" }), ago(DAY - 31_000));
    expect(JSON.parse(String(sql.rows("SELECT releases FROM issues")[0]!.releases))).toEqual(releases);
    await setIssueStatus(sql.api, TOK, id, "resolved", {}, ago(HOUR));
    // r3 was remembered, r5 had dropped out
    expect((await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "r3" }), NOW))[0]!.regressed).toBe(false);
    expect((await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "r5" }), NOW))[0]!.regressed).toBe(true);
  });
});

// --------------------------------------------------------------------------------------------- the sweep

describe("sweepIssues and forgetIssues", () => {
  it("resolves, as auto, an open issue with no event for 14 days, and a later event brings it back", async () => {
    const sql = counted();
    const [quiet] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.0.0" }), ago((AUTO_RESOLVE_DAYS + 1) * DAY));
    const [recent] = await recordErrors(sql.api, TOK, batchOf([{ type: "RangeError", message: "x", frames: [INNER] }]), ago((AUTO_RESOLVE_DAYS - 1) * DAY));
    sql.reset();
    expect(await sweepIssues(sql.api, NOW, 90)).toEqual({ resolved: 1, deleted: 0 });
    expect(sql.log.batches).toEqual([8]);
    expect(sql.log.single).toBe(0);
    expect(await getIssue(sql.api, TOK, quiet!.id, NOW)).toMatchObject({ status: "resolved", resolvedBy: "auto", resolvedAt: NOW.toISOString(), resolvedRelease: null });
    expect((await getIssue(sql.api, TOK, recent!.id, NOW))!.status).toBe("open");
    // the same old release: an auto-resolve remembers none, so it comes back
    const later = new Date(NOW.getTime() + HOUR);
    const [back] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.0.0" }), later);
    expect(back!.regressed).toBe(true);
    expect(await getIssue(sql.api, TOK, quiet!.id, later)).toMatchObject({ status: "open", regressions: 1, regressedAt: later.toISOString() });
    // a resolved issue is not resolved again
    expect(await sweepIssues(sql.api, NOW, 90)).toEqual({ resolved: 0, deleted: 0 });
  });

  it("deletes an issue not seen for keepDays, with its counts and samples, and old overflow counters", async () => {
    const sql = d1();
    const [old] = await recordErrors(sql.api, TOK, batchOf([BOOM]), ago(100 * DAY));
    const [kept] = await recordErrors(sql.api, TOK, batchOf([{ type: "RangeError", message: "x", frames: [INNER] }]), ago(80 * DAY));
    sql.db.prepare("INSERT INTO issue_overflow (token, events, first_at, last_at) VALUES (?, 5, ?, ?), (?, 2, ?, ?)").run(TOK, ago(200 * DAY).toISOString(), ago(100 * DAY).toISOString(), OTHER, ago(DAY).toISOString(), ago(DAY).toISOString());
    expect(await sweepIssues(sql.api, NOW, 90)).toEqual({ resolved: 1, deleted: 1 });
    expect(await getIssue(sql.api, TOK, old!.id, NOW)).toBeNull();
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_counts WHERE id = ?", old!.id)[0]!.n).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE issue_id = ?", old!.id)[0]!.n).toBe(0);
    expect(await getIssue(sql.api, TOK, kept!.id, NOW)).toMatchObject({ status: "resolved", resolvedBy: "auto" });
    expect(sql.rows("SELECT token FROM issue_overflow")).toEqual([{ token: OTHER }]);
    // a keepDays that is not a number of at least 1 deletes nothing by age
    for (const keep of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, "90" as unknown as number]) expect((await sweepIssues(sql.api, NOW, keep)).deleted).toBe(0);
    expect(await getIssue(sql.api, TOK, kept!.id, NOW)).not.toBeNull();
  });

  it("deletes the hourly counts older than 48 hours and the daily ones older than 30 days of an issue that went quiet", async () => {
    const sql = d1();
    // three issues, each seen once and then never again: no later event of theirs deletes their old counts
    const kind = (t: string): Raw => ({ type: t, message: "x", frames: [APP] });
    await recordErrors(sql.api, TOK, batchOf([kind("MonthError")]), ago(35 * DAY));
    await recordErrors(sql.api, TOK, batchOf([kind("DaysError")]), ago(3 * DAY));
    const [hours] = await recordErrors(sql.api, OTHER, batchOf([kind("HoursError")]), ago(10 * HOUR));
    const buckets = (): unknown[] => sql.rows("SELECT bucket FROM issue_counts ORDER BY bucket").map((r) => r.bucket);
    expect(buckets()).toEqual(["2026-10-31", "2026-10-31T12", "2026-12-02", "2026-12-02T12", "2026-12-05", "2026-12-05T02"]);
    const before = [await listIssues(sql.api, TOK, { now: NOW, status: "all" }), await listIssues(sql.api, OTHER, { now: NOW, status: "all" })];
    // with a long plan's keepDays the issues stay; their counts past 48 hours and 30 days go, across apps
    expect(await sweepIssues(sql.api, NOW, 365)).toMatchObject({ deleted: 0 });
    expect(buckets()).toEqual(["2026-12-02", "2026-12-05", "2026-12-05T02"]);
    // what the reads return is the same: they never read past those windows
    const after = [await listIssues(sql.api, TOK, { now: NOW, status: "all" }), await listIssues(sql.api, OTHER, { now: NOW, status: "all" })];
    expect(after.map((l) => l.map((s) => [s.id, s.events, s.events24h, s.events7d, s.trend]))).toEqual(before.map((l) => l.map((s) => [s.id, s.events, s.events24h, s.events7d, s.trend])));
    // forty days on, every count is past its window and the issues are still there
    const later = new Date(NOW.getTime() + 40 * DAY);
    await sweepIssues(sql.api, later, 365);
    expect(buckets()).toEqual([]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues")[0]!.n).toBe(3);
    expect(await getIssue(sql.api, OTHER, hours!.id, later)).toMatchObject({ events: 1, events24h: 0, trend: Array.from({ length: TREND_DAYS }, () => 0) });
  });

  it("forgets everything of one app and nothing of another", async () => {
    const sql = counted();
    await recordErrors(sql.api, TOK, batchOf([BOOM]), NOW);
    await recordErrors(sql.api, OTHER, batchOf([BOOM]), NOW);
    sql.db.prepare("INSERT INTO issue_overflow (token, events, first_at, last_at) VALUES (?, 1, ?, ?)").run(TOK, NOW.toISOString(), NOW.toISOString());
    sql.reset();
    await forgetIssues(sql.api, TOK);
    expect(sql.log.batches).toEqual([4]);
    for (const t of ["issues", "issue_counts", "issue_events", "issue_overflow"]) {
      expect(sql.rows(`SELECT COUNT(*) AS n FROM ${t} WHERE token = ?`, TOK)[0]!.n, t).toBe(0);
    }
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", OTHER)[0]!.n).toBe(1);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE token = ?", OTHER)[0]!.n).toBe(1);
  });
});

// --------------------------------------------------------------------------------------------- reading

describe("listIssues, getIssue and countsFor", () => {
  it("returns the counts of the last 24 hours and 7 days, a trend of 14 days, and whether it is new", async () => {
    const sql = d1();
    for (const [when, n] of [
      [ago(20 * DAY), 1],
      [ago(13 * DAY), 2],
      [ago(6 * DAY), 3],
      [ago(30 * HOUR), 4],
      [ago(5 * HOUR), 5],
      [NOW, 6],
    ] as [Date, number][]) {
      await recordErrors(sql.api, TOK, batchOf(Array.from({ length: n }, () => BOOM)), when);
    }
    const [s] = await listIssues(sql.api, TOK, { now: NOW });
    expect(s).toMatchObject({ title: "TypeError", events: 21, sessions: 21, events24h: 11, events7d: 18, sessions7d: 18, isNew: false, regressedAt: null, status: "open", source: "node", release: "api@1.0.0" });
    expect(s!.trend).toHaveLength(TREND_DAYS);
    expect(s!.trend).toEqual([2, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 11]);
    expect(s!.firstSeen).toBe(ago(20 * DAY).toISOString());
    expect(s!.lastSeen).toBe(NOW.toISOString());
    const fresh = await recordErrors(sql.api, OTHER, batchOf([BOOM]), ago(23 * HOUR));
    expect((await listIssues(sql.api, OTHER, { now: NOW }))[0]).toMatchObject({ id: fresh[0]!.id, isNew: true, events24h: 1 });
    expect((await listIssues(sql.api, OTHER, { now: new Date(NOW.getTime() + 2 * HOUR) }))[0]).toMatchObject({ isNew: false, events24h: 0, events7d: 1 });
  });

  it("filters by status, open when not named, and sorts by impact, recency, newness or events", async () => {
    const sql = d1();
    const [a] = await recordErrors(sql.api, TOK, batchOf(Array.from({ length: 6 }, () => ({ type: "AError", message: "x", frames: [APP] }))), ago(10 * DAY));
    const [b] = await recordErrors(sql.api, TOK, batchOf([{ type: "BError", message: "x", frames: [APP], handled: false }]), ago(HOUR));
    const [c] = await recordErrors(sql.api, TOK, batchOf([{ type: "CError", message: "x", frames: [APP] }, { type: "CError", message: "x", frames: [APP] }]), ago(3 * DAY));
    const [d] = await recordErrors(sql.api, TOK, batchOf([{ type: "DError", message: "x", frames: [APP] }]), ago(2 * DAY));
    await setIssueStatus(sql.api, TOK, c!.id, "resolved", {}, NOW);
    await setIssueStatus(sql.api, TOK, d!.id, "ignored", {}, NOW);
    const ids = async (o: Parameters<typeof listIssues>[2]) => (await listIssues(sql.api, TOK, o)).map((s) => s.id);
    expect(await ids({ now: NOW, sort: "recent" })).toEqual([b!.id, a!.id]);
    expect(await ids({ now: NOW, status: "resolved" })).toEqual([c!.id]);
    expect(await ids({ now: NOW, status: "ignored" })).toEqual([d!.id]);
    expect(await ids({ now: NOW, status: "all", sort: "recent" })).toEqual([b!.id, d!.id, c!.id, a!.id]);
    expect(await ids({ now: NOW, status: "all", sort: "new" })).toEqual([b!.id, d!.id, c!.id, a!.id]);
    expect(await ids({ now: NOW, status: "all", sort: "events" })).toEqual([a!.id, c!.id, b!.id, d!.id]);
    // a, last seen ten days ago, has no event in 7 days: impact 0
    const all = await listIssues(sql.api, TOK, { now: NOW, status: "all" });
    expect(all[0]!.id).toBe(b!.id);
    expect(all.find((s) => s.id === a!.id)!.impact).toBe(0);
    for (let i = 1; i < all.length; i++) expect(all[i - 1]!.impact).toBeGreaterThanOrEqual(all[i]!.impact);
    // an unknown status or sort is the default
    expect(await ids({ now: NOW, status: "deleted" as never, sort: "nonsense" as never })).toEqual(await ids({ now: NOW }));
  });

  it("reads a sort or a status named like an object's own property as unknown: the default, never a throw", async () => {
    const sql = d1();
    // three issues whose impact order differs from the order they were stored in
    await recordErrors(sql.api, TOK, batchOf([{ type: "AError", message: "x", frames: [APP], handled: true, level: "info" }]), ago(2 * HOUR));
    await recordErrors(sql.api, TOK, batchOf(Array.from({ length: 5 }, () => ({ type: "BError", message: "x", frames: [APP], handled: false, first: true }))), ago(3 * HOUR));
    await recordErrors(sql.api, TOK, batchOf([{ type: "CError", message: "x", frames: [APP], handled: true, level: "warning" }]), ago(HOUR));
    const titles = async (o: Parameters<typeof listIssues>[2]) => (await listIssues(sql.api, TOK, o)).map((s) => s.title);
    const byImpact = await titles({ now: NOW });
    expect(byImpact).toEqual(["BError", "CError", "AError"]);
    for (const sort of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "__defineGetter__"]) {
      expect(await titles({ now: NOW, sort: sort as never }), sort).toEqual(byImpact);
      expect(await titles({ now: NOW, status: sort as never }), sort).toEqual(byImpact);
    }
  });

  it("returns at most 100 issues, 50 when no limit is given, at least 1", async () => {
    const sql = d1();
    await seedKinds(sql.api, TOK, 120);
    expect(await listIssues(sql.api, TOK, { now: NOW })).toHaveLength(50);
    expect(await listIssues(sql.api, TOK, { now: NOW, limit: 1000 })).toHaveLength(LIST_MAX);
    expect(await listIssues(sql.api, TOK, { now: NOW, limit: 7 })).toHaveLength(7);
    expect(await listIssues(sql.api, TOK, { now: NOW, limit: 0 })).toHaveLength(1);
    expect(await listIssues(sql.api, TOK, { now: NOW, limit: Number.NaN })).toHaveLength(50);
    expect(await listIssues(sql.api, OTHER, { now: NOW })).toEqual([]);
  });

  it("reads in one round trip each: a list in one db.batch of 2, an issue in one of 3, the summary in 1 statement", async () => {
    const sql = counted();
    await seedKinds(sql.api, TOK, ISSUES_MAX);
    sql.reset();
    const list = await listIssues(sql.api, TOK, { now: NOW, status: "all", sort: "impact", limit: 100 });
    expect(list).toHaveLength(100);
    expect(sql.log.batches).toEqual([2]);
    expect(sql.log.single).toBe(0);
    sql.reset();
    expect(await getIssue(sql.api, TOK, list[0]!.id, NOW)).not.toBeNull();
    expect(sql.log.batches).toEqual([3]);
    expect(sql.log.single).toBe(0);
    sql.reset();
    expect((await countsFor(sql.api, TOK, NOW)).open).toBe(ISSUES_MAX);
    expect(sql.log.batches).toEqual([]);
    expect(sql.log.single).toBe(1);
  });

  it("returns an issue's detail, and null for one the app does not have", async () => {
    const sql = d1();
    const [c] = await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.0.0" }), ago(DAY));
    await recordErrors(sql.api, TOK, batchOf([BOOM], { release: "api@1.1.0", sdk: "sentry.python/2.0.0", service: "jobs", environment: "staging" }), NOW);
    const d = await getIssue(sql.api, TOK, c!.id, NOW);
    expect(d).toMatchObject({
      id: c!.id,
      environment: "staging",
      sdk: "sentry.python/2.0.0",
      service: "jobs",
      firstRelease: "api@1.0.0",
      release: "api@1.1.0",
      resolvedAt: null,
      resolvedRelease: null,
      resolvedBy: null,
      regressions: 0,
      events: 2,
    });
    expect(d!.samples.map((s) => s.release)).toEqual(["api@1.1.0", "api@1.0.0"]);
    expect(await getIssue(sql.api, OTHER, c!.id, NOW)).toBeNull();
    expect(await getIssue(sql.api, TOK, "ffffffffffffffff", NOW)).toBeNull();
    expect(await getIssue(sql.api, TOK, "nope", NOW)).toBeNull();
    // a sample that is not what this file wrote is passed over
    sql.db.prepare("INSERT INTO issue_events (token, issue_id, id, at, seq, data) VALUES (?, ?, 'bad', ?, 0, 'not json')").run(TOK, c!.id, new Date(NOW.getTime() + 1).toISOString());
    expect((await getIssue(sql.api, TOK, c!.id, NOW))!.samples).toHaveLength(2);
  });

  it("counts the summary's numbers: open, new in 24 hours, regressed in 7 days, unhandled and open", async () => {
    const sql = d1();
    const kind = (t: string, more: Raw = {}): Raw => ({ type: t, message: "x", frames: [APP], ...more });
    await recordErrors(sql.api, TOK, batchOf([kind("NewError", { handled: false })]), ago(HOUR));
    await recordErrors(sql.api, TOK, batchOf([kind("OldError")]), ago(3 * DAY));
    const [back] = await recordErrors(sql.api, TOK, batchOf([kind("BackError")], { release: "a" }), ago(5 * DAY));
    await setIssueStatus(sql.api, TOK, back!.id, "resolved", {}, ago(4 * DAY));
    await recordErrors(sql.api, TOK, batchOf([kind("BackError", { handled: false })], { release: "b" }), ago(2 * DAY));
    const [done] = await recordErrors(sql.api, TOK, batchOf([kind("DoneError", { handled: false })]), ago(HOUR));
    await setIssueStatus(sql.api, TOK, done!.id, "resolved", {}, NOW);
    const [quiet] = await recordErrors(sql.api, TOK, batchOf([kind("QuietError", { handled: false })]), ago(HOUR));
    await setIssueStatus(sql.api, TOK, quiet!.id, "ignored", {}, NOW);
    expect(await countsFor(sql.api, TOK, NOW)).toEqual({ open: 3, new24h: 1, regressed7d: 1, unhandledOpen: 2, overflow: 0 });
    expect(await countsFor(sql.api, OTHER, NOW)).toEqual({ open: 0, new24h: 0, regressed7d: 0, unhandledOpen: 0, overflow: 0 });
    expect((await countsFor(sql.api, TOK, new Date(NOW.getTime() + 6 * DAY))).regressed7d).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------- impact

describe("impactOf", () => {
  const base: ImpactInput = { events24h: 0, events7d: 0, sessions7d: 0, handled: true, level: "error", isNew: false, regressed: false };

  it("ranks an unhandled error hitting many sessions today over a handled warning seen twice last week", () => {
    const loud = impactOf({ events24h: 300, events7d: 900, sessions7d: 250, handled: false, level: "error", isNew: false, regressed: false });
    const quiet = impactOf({ events24h: 0, events7d: 2, sessions7d: 0, handled: true, level: "warning", isNew: false, regressed: false });
    expect(loud).toBeGreaterThan(quiet);
    // 35 * 0.62 + 15 * 0.59 + 25 * 0.60 + 10 = 55.6; 0.6 * 15 * 0.095 = 0.9
    expect(loud).toBe(56);
    expect(quiet).toBe(1);
  });

  it("is 0 with no event in 7 days and stays within 0 to 100 on any input", () => {
    expect(impactOf({ ...base, handled: false, level: "fatal", isNew: true, regressed: true })).toBe(0);
    const top = impactOf({ events24h: 1e12, events7d: 1e12, sessions7d: 1e12, handled: false, level: "fatal", isNew: true, regressed: true });
    expect(top).toBe(100);
    for (const v of [Number.NaN, -5, Number.POSITIVE_INFINITY, "7" as unknown as number, null as unknown as number]) {
      const x = impactOf({ events24h: v, events7d: v, sessions7d: v, handled: null, level: "nonsense", isNew: false, regressed: false });
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(100);
    }
    expect(impactOf(null as unknown as ImpactInput)).toBe(0);
  });

  it("weighs a level named like an object's own property as an unknown level, never as NaN", () => {
    const at = { ...base, events24h: 20, events7d: 50, sessions7d: 10, handled: false };
    const unknown = impactOf({ ...at, level: "nonsense" });
    expect(unknown).toBe(impactOf({ ...at, level: "error" }));
    for (const level of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf", "__lookupGetter__"]) {
      const x = impactOf({ ...at, level });
      expect(Number.isInteger(x), level).toBe(true);
      expect(x, level).toBe(unknown);
    }
  });

  it("never falls when events or sessions grow, and weighs level, handling, newness and regression", () => {
    const one = { ...base, events7d: 1 };
    let last = -1;
    for (const n of [1, 2, 5, 10, 100, 1000, 10_000, 100_000]) {
      const x = impactOf({ ...one, events24h: n, events7d: n, sessions7d: n });
      expect(x).toBeGreaterThanOrEqual(last);
      last = x;
    }
    const at = { ...base, events24h: 20, events7d: 50, sessions7d: 10 };
    expect(impactOf({ ...at, handled: false })).toBeGreaterThan(impactOf(at));
    expect(impactOf({ ...at, level: "fatal" })).toBeGreaterThan(impactOf(at));
    expect(impactOf(at)).toBeGreaterThan(impactOf({ ...at, level: "warning" }));
    expect(impactOf({ ...at, level: "warning" })).toBeGreaterThan(impactOf({ ...at, level: "info" }));
    expect(impactOf({ ...at, isNew: true })).toBeGreaterThan(impactOf(at));
    expect(impactOf({ ...at, regressed: true })).toBeGreaterThan(impactOf(at));
  });

  it("orders a real list that way too", async () => {
    const sql = d1();
    const [warn] = await recordErrors(sql.api, TOK, batchOf([{ type: "Deprecation", message: "x", level: "warning", handled: true, frames: [INNER] }, { type: "Deprecation", message: "x", level: "warning", handled: true, frames: [INNER] }]), ago(5 * DAY));
    const crash: Raw = { ...BOOM, handled: false, first: true };
    for (let i = 0; i < 3; i++) await recordErrors(sql.api, TOK, batchOf(Array.from({ length: 20 }, () => crash)), ago(i * HOUR));
    const list = await listIssues(sql.api, TOK, { now: NOW });
    expect(list.map((s) => s.title)).toEqual(["TypeError", "Deprecation"]);
    expect(list[0]!.impact).toBeGreaterThan(list[1]!.impact);
    expect(list[1]!.id).toBe(warn!.id);
    expect(list[0]).toMatchObject({ events24h: 60, sessions7d: 60, handled: false });
  });
});

// --------------------------------------------------------------------------------------------- the `errors` table

describe("backfillFromErrors", () => {
  const FIRST = ago(20 * DAY).toISOString();
  const LAST = ago(2 * DAY).toISOString();

  function seeded() {
    const sql = counted();
    const rows = [
      seedErrorRow(sql.db, TOK, sentryEvent("ValueError", "invalid literal for int() with base 10: 'x'", [{ fn: "main", file: "app/cli.py", line: 3 }, { fn: "parse_row", file: "app/import/rows.py", line: 88, app: true }]), FIRST, LAST),
      seedErrorRow(sql.db, TOK, { level: "warning", message: { message: "Disk %s at %d%%", formatted: "Disk /dev/sda at 91%" }, release: "api@0.9.0" }, FIRST, LAST),
      seedErrorRow(sql.db, TOK, { exception: { values: [{ type: "TimeoutError", value: "timed out after 30 s" }] } }, FIRST, LAST),
    ];
    return { sql, rows };
  }

  it("carries each row over once, with its counts from 1, its times and its stack as a sample, in 2 round trips", async () => {
    const { sql, rows } = seeded();
    const before = sql.rows("SELECT * FROM errors ORDER BY place");
    sql.reset();
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(3);
    expect(sql.log.batches).toEqual([2, 5]);
    expect(sql.log.single).toBe(0);
    expect(sql.log.maxParams).toBeLessThanOrEqual(100);
    expect(sql.rows("SELECT * FROM errors ORDER BY place")).toEqual(before);
    // a row with a place has the key type + newline + place; an exception with no stack ("(unknown)") the one its
    // message gives, as a new event of it does
    expect(rows[2]).toEqual({ type: "TimeoutError", place: "(unknown)" });
    const ids = await Promise.all([
      issueId(`${rows[0]!.type}\n${rows[0]!.place}`),
      issueId(`${rows[1]!.type}\n${rows[1]!.place}`),
      issueId(fingerprintOf(pe({ type: "TimeoutError", message: "timed out after 30 s" })).key),
    ]);
    const got = sql.rows("SELECT id, title, culprit, events, sessions, first_seen, last_seen, source, status FROM issues ORDER BY title");
    expect(got.map((r) => r.id).sort()).toEqual([...ids].sort());
    for (const r of got) expect(r).toMatchObject({ events: 1, sessions: 0, first_seen: FIRST, last_seen: LAST, source: "sentry", status: "open" });
    expect(sql.rows("SELECT bucket, events FROM issue_counts WHERE id = ?", ids[0])).toEqual([{ bucket: LAST.slice(0, 10), events: 1 }]);
    const d = await getIssue(sql.api, TOK, ids[0]!, NOW);
    expect(d).toMatchObject({ title: "ValueError", culprit: "parse_row (app/import/rows.py)", level: "error", handled: false, platform: "python", sdk: "sentry.python/2.0.0", release: "api@0.9.0", firstRelease: "api@0.9.0" });
    expect(d!.samples).toHaveLength(1);
    expect(d!.samples[0]).toMatchObject({ at: LAST, frames: [{ fn: "main", file: "app/cli.py", line: 3 }, { fn: "parse_row", file: "app/import/rows.py", line: 88 }] });
    // the message's place is its key as it stands
    expect(rows[1]).toEqual({ type: "Message", place: "Disk %s at %d%%" });
    // idempotent: a second call creates nothing and changes nothing
    const issues = sql.rows("SELECT * FROM issues ORDER BY id");
    const events = sql.rows("SELECT token, issue_id, id, at, data FROM issue_events ORDER BY issue_id");
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(0);
    expect(sql.rows("SELECT * FROM issues ORDER BY id")).toEqual(issues);
    expect(sql.rows("SELECT token, issue_id, id, at, data FROM issue_events ORDER BY issue_id")).toEqual(events);
    expect(sql.rows("SELECT * FROM errors ORDER BY place")).toEqual(before);
  });

  it("gives a row the id a new event of the same type and place gets", async () => {
    const { sql, rows } = seeded();
    await backfillFromErrors(sql.api, TOK, NOW);
    // the same error now arrives through the platform, mapped as an adapter maps a Sentry frame
    const [c] = await recordErrors(
      sql.api,
      TOK,
      batchOf([{ type: "ValueError", message: "invalid literal for int() with base 10: 'y'", frames: [{ fn: "main", file: "app/cli.py", line: 4 }, { fn: "parse_row", file: "app/import/rows.py", line: 90, app: true }] }], { release: "api@1.0.0" }),
      NOW,
    );
    expect(c).toMatchObject({ id: await issueId(`${rows[0]!.type}\n${rows[0]!.place}`), isNew: false, events: 1 });
    expect(await getIssue(sql.api, TOK, c!.id, NOW)).toMatchObject({ events: 2, firstSeen: FIRST, lastSeen: NOW.toISOString(), firstRelease: "api@0.9.0", release: "api@1.0.0" });
    // and an exception with no stack ("(unknown)") has the id its message gives
    const [t] = await recordErrors(sql.api, TOK, batchOf([{ type: "TimeoutError", message: "timed out after 45 s" }]), NOW);
    expect(t!.isNew).toBe(false);
  });

  it("gives a row of a minified bundle, and of a log message with values, the id its next event gets", async () => {
    const sql = d1();
    const long = `Cannot read properties of undefined (reading 'total') of '${"x".repeat(240)}'`;
    const build = (hash: string, fn: string, value: string) => sentryEvent("TypeError", value, [{ fn, file: `assets/index-${hash}.js`, line: 1, app: true }]);
    const seed = (payload: Raw) => seedErrorRow(sql.db, TOK, payload, FIRST, LAST);
    seed(build("DiwrgTda", "a", "e.lines.map is not a function"));
    seed(build("DiwrgTda", "n.addItem", "Cannot read properties of undefined (reading 'push')"));
    seed(build("DiwrgTda", "D0n", long));
    seed({ logentry: { message: "User %s not found", formatted: "User alice not found" } });
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(4);
    const frame = (fn: string) => [{ fn, file: "assets/index-BkZ3a9Xc.js", line: 1, app: true }];
    const next = await recordErrors(
      sql.api,
      TOK,
      batchOf([
        { type: "TypeError", message: "n.lines.map is not a function", frames: frame("Qe") },
        { type: "TypeError", message: "Cannot read properties of undefined (reading 'push')", frames: frame("H.addItem") },
        { type: "TypeError", message: long, frames: frame("vmn") },
        { type: "Message", message: "User bob not found", template: "User %s not found" },
      ]),
      NOW,
    );
    expect(next.map((c) => c.isNew)).toEqual([false, false, false, false]);
  });

  it("merges rows of one place in two builds, keeps the earliest first_seen and the latest row's fields", async () => {
    const sql = d1();
    const at = (hash: string, release: string) => sentryEvent("TypeError", "x is undefined", [{ fn: "loadCart", file: `assets/index-${hash}.js`, line: 1, app: true }], { release, platform: "javascript" });
    seedErrorRow(sql.db, TOK, at("DiwrgTda", "web@1"), ago(30 * DAY).toISOString(), ago(10 * DAY).toISOString());
    seedErrorRow(sql.db, TOK, at("BkZ3a9Xc", "web@2"), ago(9 * DAY).toISOString(), ago(DAY).toISOString());
    expect(sql.rows("SELECT COUNT(*) AS n FROM errors")[0]!.n).toBe(2);
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(1);
    const [row] = sql.rows("SELECT culprit, first_seen, last_seen, release, events FROM issues");
    expect(row).toEqual({ culprit: "loadCart (assets/index-*.js)", first_seen: ago(30 * DAY).toISOString(), last_seen: ago(DAY).toISOString(), release: "web@2", events: 1 });
    // a new build's event joins it
    const [c] = await recordErrors(sql.api, TOK, batchOf([{ type: "TypeError", message: "x", frames: [{ fn: "loadCart", file: "assets/index-Zz9Yy8Xx.js", line: 1, col: 5, app: true }] }]), NOW);
    expect(c!.isNew).toBe(false);
  });

  it("counts a row seen in the last hours in its hour too, so its last 24 hours are not empty", async () => {
    const sql = counted();
    const recent = seedErrorRow(sql.db, TOK, sentryEvent("RecentError", "x", [{ fn: "tick", file: "app/clock.py", app: true }]), ago(3 * DAY).toISOString(), ago(HOUR).toISOString());
    seedErrorRow(sql.db, TOK, sentryEvent("OlderError", "x", [{ fn: "tock", file: "app/clock.py", app: true }]), ago(3 * DAY).toISOString(), ago(50 * HOUR).toISOString());
    sql.reset();
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(2);
    expect(sql.log.maxParams).toBeLessThanOrEqual(100);
    const id = await issueId(`${recent.type}\n${recent.place}`);
    expect(sql.rows("SELECT bucket, events, sessions FROM issue_counts WHERE id = ? ORDER BY bucket", id)).toEqual([
      { bucket: "2026-12-05", events: 1, sessions: 0 },
      { bucket: "2026-12-05T11", events: 1, sessions: 0 },
    ]);
    const list = await listIssues(sql.api, TOK, { now: NOW });
    expect(list.find((s) => s.id === id)).toMatchObject({ events: 1, events24h: 1, events7d: 1 });
    // a row last seen 50 hours ago is past the hours kept: its day only
    expect(list.find((s) => s.title === "OlderError")).toMatchObject({ events: 1, events24h: 0, events7d: 1 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_counts WHERE length(bucket) = 13")[0]!.n).toBe(1);
    // and a second call writes no count again
    await backfillFromErrors(sql.api, TOK, NOW);
    expect(sql.rows("SELECT SUM(events) AS n FROM issue_counts")[0]!.n).toBe(3);
  });

  it("keeps a time from the future at the collector's clock, and stops at 400 issues", async () => {
    const sql = d1();
    seedErrorRow(sql.db, TOK, sentryEvent("FutureError", "x", [{ fn: "tick", file: "app/clock.py", app: true }]), ago(DAY).toISOString(), new Date(NOW.getTime() + 30 * DAY).toISOString());
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(1);
    expect(sql.rows("SELECT first_seen, last_seen FROM issues")).toEqual([{ first_seen: ago(DAY).toISOString(), last_seen: NOW.toISOString() }]);
    const full = d1();
    await seedKinds(full.api, TOK, ISSUES_MAX - 3);
    for (let i = 0; i < 10; i++) seedErrorRow(full.db, TOK, sentryEvent(`Old${i}Error`, "x", [{ fn: "job", file: "app/jobs.py", app: true }]), FIRST, LAST);
    expect(await backfillFromErrors(full.api, TOK, NOW)).toBe(3);
    expect(full.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", TOK)[0]!.n).toBe(ISSUES_MAX);
    expect(await backfillFromErrors(full.api, TOK, NOW)).toBe(0);
  });

  it("reads 200 rows and writes them in one db.batch of at most 29 statements, and passes over broken rows", async () => {
    const sql = counted();
    for (let i = 0; i < 200; i++) {
      const frames = Array.from({ length: 30 }, (_, k) => ({ fn: `step${k}_${"w".repeat(90)}`, file: `app/${"p".repeat(50)}/${"q".repeat(50)}/m${k}.py`, line: 1000 + k, app: k === 29 }));
      seedErrorRow(sql.db, TOK, sentryEvent(`Wide${i}Error`, `'${"v".repeat(150)}' "${"u".repeat(40)}"`, frames), FIRST, LAST);
    }
    // rows older code could have left: a stack that is not JSON, one that is not a list
    sql.db.prepare("INSERT INTO errors (token, type, place, stack, first_seen, last_seen) VALUES (?, 'BrokenError', 'f (a.py)', 'not json', ?, ?), (?, 'OddError', 'g (b.py)', '{\"a\":1}', ?, ?)").run(OTHER, FIRST, LAST, OTHER, FIRST, LAST);
    sql.reset();
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(200);
    expect(sql.log.batches.length).toBe(2);
    expect(sql.log.batches[1]).toBeLessThanOrEqual(29);
    expect(sql.log.maxParams).toBeLessThanOrEqual(100);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE token = ?", TOK)[0]!.n).toBe(200);
    for (const r of sql.rows("SELECT data FROM issue_events")) expect(Buffer.byteLength(String(r.data))).toBeLessThanOrEqual(SAMPLE_MAX_BYTES);
    expect(await backfillFromErrors(sql.api, OTHER, NOW)).toBe(2);
    expect(sql.rows("SELECT culprit FROM issues WHERE token = ? ORDER BY culprit", OTHER)).toEqual([{ culprit: "f (a.py)" }, { culprit: "g (b.py)" }]);
    expect(await backfillFromErrors(sql.api, "gc_nothingnothingnothing0", NOW)).toBe(0);
  });

  it("splits its writes by bytes when the samples are large, and still stays within 29 statements", async () => {
    const sql = counted();
    // stacks as large as a sample may be, of quotes (which JSON text doubles, and doubles again inside a list)
    const stack = JSON.stringify(Array.from({ length: 36 }, (_, k) => ({ fn: `"${k}${'"'.repeat(196)}`, file: `app/m${k}.py`, line: k + 1 })));
    const put = sql.db.prepare("INSERT INTO errors (token, type, place, message, level, stack, release, first_seen, last_seen) VALUES (?, ?, ?, ?, 'error', ?, 'api@1', ?, ?)");
    for (let i = 0; i < 200; i++) put.run(TOK, `Big${i}Error`, `p${i} (app/m35.py)`, '"'.repeat(200), stack, FIRST, LAST);
    sql.reset();
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(200);
    expect(sql.log.batches[0]).toBe(2);
    // more parts than 200 rows in parts of 50 (14 statements): the byte limit split them
    expect(sql.log.batches[1]).toBeGreaterThan(14);
    expect(sql.log.batches[1]).toBeLessThanOrEqual(29);
    const data = sql.rows("SELECT data FROM issue_events WHERE token = ?", TOK);
    expect(data).toHaveLength(200);
    for (const r of data) {
      expect(Buffer.byteLength(String(r.data))).toBeGreaterThan(15_000);
      expect(Buffer.byteLength(String(r.data))).toBeLessThanOrEqual(SAMPLE_MAX_BYTES);
      expect((JSON.parse(String(r.data)) as { frames: unknown[] }).frames).toHaveLength(36);
    }
  });

  it("leaves an issue that already exists as it is and carries over the rest", async () => {
    const { sql, rows } = seeded();
    // the first row's error arrived through the platform before the backfill ran
    const [live] = await recordErrors(sql.api, TOK, batchOf([{ type: "ValueError", message: "now", frames: [{ fn: "parse_row", file: "app/import/rows.py", line: 1, app: true }] }, { type: "ValueError", message: "now", frames: [{ fn: "parse_row", file: "app/import/rows.py", line: 1, app: true }] }]), NOW);
    expect(live!.id).toBe(await issueId(`${rows[0]!.type}\n${rows[0]!.place}`));
    const before = await getIssue(sql.api, TOK, live!.id, NOW);
    expect(await backfillFromErrors(sql.api, TOK, NOW)).toBe(2);
    expect(await getIssue(sql.api, TOK, live!.id, NOW)).toEqual(before);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issue_events WHERE issue_id = ?", live!.id)[0]!.n).toBe(1);
  });
});
