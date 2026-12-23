// Recordings are kept RECORDING_DAYS (src/watch.ts recordingSweep, docs/runtime/LIVE-WATCH.md section 6): the sweep
// deletes the oldest first, keeps up with what the plans record, never leaves a chunk that no row finds, is never held
// up by a recording it cannot delete, and no read answers for a recording past its days.
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { SWEEP_CRON } from "../src/github/handlers.js";
import worker from "../src/index.js";
import { resetOwnerCache } from "../src/paid.js";
import { chunkKey, forgetAccountVisits, forgetRecordings, RECORDING_DAYS, recordingSweep, resetWatchCaches, SWEEP_CALLS, watchRetention } from "../src/watch.js";
import { bucket, call, createApp, now, resetClock, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetWatchCaches();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const T = "gc_AAAAAAAAAAAAAAAAAAAAAA";
const U = "gc_BBBBBBBBBBBBBBBBBBBBBB";
const REC = (i: number) => i.toString(16).padStart(16, "0");

/** R2 as the sweep uses it: list() by prefix and startAfter; `poison`: a delete that names such a key fails. */
function r2() {
  const b = bucket();
  const o = {
    calls: 0,
    poison: (_key: string): boolean => false,
    /** After each delete: what the storage holds now. */
    after: () => {},
  };
  return Object.assign(b, {
    o,
    async list(q: { prefix: string; startAfter?: string; limit?: number }) {
      o.calls++;
      const keys = [...b.objects.keys()].filter((k) => k.startsWith(q.prefix) && (!q.startAfter || k > q.startAfter)).sort();
      const lim = Math.min(q.limit ?? 1000, 1000);
      return { objects: keys.slice(0, lim).map((key) => ({ key })), truncated: keys.length > lim };
    },
    async delete(k: string | string[]) {
      o.calls++;
      const keys = typeof k === "string" ? [k] : k;
      if (keys.length > 1000) throw new Error("R2 deletes at most 1,000 keys a call");
      if (keys.some(o.poison)) throw new Error("internal error");
      for (const x of keys) b.objects.delete(x);
      o.after();
    },
  });
}
function env() {
  const sql = d1();
  const b = r2();
  const add = (i: number, days: number, chunks = 2, token = T) => {
    const at = new Date(Date.now() - days * DAY).toISOString();
    sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, country, city, entry) VALUES (?, ?, '2026-10', ?, ?, 'CA', 'Toronto', '/x')").run(token, REC(i), at, at);
    for (let s = 0; s < chunks; s++) b.objects.set(chunkKey(token, REC(i), s), new Uint8Array(1));
  };
  const rows = () => sql.rows("SELECT token, rec FROM watch_recordings ORDER BY token, rec").map((r) => r.rec as string);
  /** Recordings with a chunk that no row finds. */
  const orphans = () => {
    const have = new Set(sql.rows("SELECT token, rec FROM watch_recordings").map((r) => `${r.token}/${r.rec}`));
    return [...new Set([...b.objects.keys()].filter((k) => k.startsWith("watch/")).map((k) => k.split("/").slice(1, 3).join("/")))].filter((x) => !have.has(x));
  };
  return { env: { BUCKET: b, DB: sql.api } as unknown as Env, sql, b, add, rows, orphans };
}
/** R2 with recordings of thousands of chunks: chunk numbers only, a recording's list in order. */
function longR2() {
  const left = new Map<string, number[]>();
  const o = { lists: 0, deletes: 0, tick: () => {} };
  const split = (key: string): [string, number] => [key.slice(0, key.lastIndexOf("/") + 1), Number(key.slice(key.lastIndexOf("/") + 1, key.indexOf(".json")))];
  return {
    o,
    left,
    chunks: () => [...left.values()].reduce((n, x) => n + x.length, 0),
    async put() {},
    async get() {
      return null;
    },
    async list(q: { prefix: string; startAfter?: string; limit?: number }) {
      o.lists++;
      o.tick();
      const from = q.startAfter ? split(q.startAfter)[1] : -1;
      const got = (left.get(q.prefix) ?? []).filter((x) => x > from);
      const lim = Math.min(q.limit ?? 1000, 1000);
      const [, token, rec] = q.prefix.split("/");
      return { objects: got.slice(0, lim).map((x) => ({ key: chunkKey(token!, rec!, x) })), truncated: got.length > lim };
    },
    async delete(k: string | string[]) {
      o.deletes++;
      o.tick();
      const by = new Map<string, Set<number>>();
      for (const key of typeof k === "string" ? [k] : k) {
        const [prefix, x] = split(key);
        by.set(prefix, (by.get(prefix) ?? new Set()).add(x));
      }
      for (const [prefix, gone] of by) left.set(prefix, left.get(prefix)!.filter((x) => !gone.has(x)));
    },
  };
}
async function cron(e: Env, expression: string) {
  const waits: Promise<unknown>[] = [];
  await worker.scheduled({ cron: expression }, e, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
}

describe("recordings past their 30 days (LIVE-WATCH.md section 6)", () => {
  it("a day of the 20-minute trigger deletes thousands of recordings, the oldest first; one app at Solo Dev's limit records 670 a day", async () => {
    const x = env();
    // 1,500 expired recordings of two apps, written in no order, and 30 that are not
    for (let i = 0; i < 1500; i++) x.add(i, 31 + ((i * 7) % 1500) / 100, 2, i % 2 ? T : U);
    for (let i = 5000; i < 5030; i++) x.add(i, 29);
    const age = (rec: string) => 31 + ((parseInt(rec, 16) * 7) % 1500) / 100;
    await cron(x.env, SWEEP_CRON);
    let left = x.rows().filter((r) => parseInt(r, 16) < 5000);
    const gone = 1500 - left.length;
    expect(gone).toBeGreaterThanOrEqual(200);
    // the oldest went: nothing that is left is older than what is gone
    const kept = new Set(left);
    const oldestLeft = Math.max(...left.map(age));
    for (let i = 0; i < 1500; i++) if (!kept.has(REC(i))) expect(age(REC(i))).toBeGreaterThanOrEqual(oldestLeft - 0.001);
    expect(x.orphans()).toEqual([]);
    let runs = 1;
    while (left.length && runs < 72) {
      await cron(x.env, SWEEP_CRON);
      runs++;
      left = x.rows().filter((r) => parseInt(r, 16) < 5000);
    }
    expect(left).toEqual([]);
    // 72 runs a day
    expect((1500 / runs) * 72).toBeGreaterThan(10_000);
    // nothing newer was touched, row or chunk
    expect(x.rows()).toHaveLength(30);
    expect([...x.b.objects.keys()].filter((k) => k.startsWith("watch/"))).toHaveLength(60);
  });

  it("the daily run alone (a self-hosted collector's only trigger) deletes a few hundred", async () => {
    const x = env();
    for (let i = 0; i < 700; i++) x.add(i, 40, 1);
    expect(await watchRetention(x.env.DB!, x.env.BUCKET, new Date())).toBeGreaterThanOrEqual(500);
    expect(x.orphans()).toEqual([]);
  });

  it("recordings that cannot be deleted never hold up the others, and go once they can be", async () => {
    const x = env();
    // the 300 oldest fail on every try: more than one run looks at
    for (let i = 0; i < 300; i++) x.add(i, 60, 1);
    for (let i = 1000; i < 1300; i++) x.add(i, 35, 1);
    const bad = (key: string) => parseInt(key.split("/")[2]!, 16) < 1000;
    x.b.o.poison = bad;
    for (let i = 0; i < 6; i++) await cron(x.env, SWEEP_CRON);
    expect(x.rows().filter((r) => parseInt(r, 16) >= 1000)).toEqual([]);
    // each keeps its row and its chunk, and no list or read shows it
    expect(x.rows()).toHaveLength(300);
    expect([...x.b.objects.keys()].filter((k) => k.startsWith("watch/"))).toHaveLength(300);
    expect(x.sql.rows("SELECT rec FROM watch_recordings WHERE last_at >= ?", new Date(Date.now() - RECORDING_DAYS * DAY).toISOString())).toEqual([]);
    x.b.o.poison = () => false;
    for (let i = 0; i < 6; i++) await cron(x.env, SWEEP_CRON);
    expect(x.rows()).toEqual([]);
    expect(x.b.objects.size).toBe(0);
  });

  it("a chunk is never without the row that finds it, also in the middle of a run and with thousands of chunks", async () => {
    const x = env();
    x.add(1, 50, 2500);
    for (let i = 2; i < 80; i++) x.add(i, 40, 30);
    let seen = 0;
    const alone: string[] = [];
    x.b.o.after = () => {
      seen++;
      alone.push(...x.orphans());
    };
    for (let i = 0; i < 4 && x.rows().length; i++) {
      await cron(x.env, SWEEP_CRON);
      expect(x.orphans()).toEqual([]);
    }
    expect(seen).toBeGreaterThan(2);
    expect(alone).toEqual([]);
    expect(x.rows()).toEqual([]);
    expect(x.b.objects.size).toBe(0);
  });

  it("one run stays within a Worker's calls: about 240 to R2 and D1 with the trigger's other work", async () => {
    const x = env();
    for (let i = 0; i < 600; i++) x.add(i, 40, 15);
    let queries = 0;
    const db = x.env.DB!;
    const count = { ...db, prepare: (q: string) => (/watch_(?:recordings|stories|vitals|accounts)/.test(q) && queries++, db.prepare(q)) };
    await cron({ ...x.env, DB: count } as Env, SWEEP_CRON);
    expect(x.b.o.calls).toBeGreaterThan(150);
    expect(x.b.o.calls + queries).toBeLessThan(270);
  });

  it("very long recordings at the head: every run deletes some of what it lists, and those behind them get their turn", async () => {
    const x = env();
    const b = longR2();
    const e = { ...x.env, BUCKET: b } as unknown as Env;
    const add = (i: number, days: number, chunks: number) => {
      x.add(i, days, 0);
      b.left.set(`watch/${T}/${REC(i)}/`, Array.from({ length: chunks }, (_, s) => s));
    };
    // 30 of about a day each, the oldest, then 300 ordinary ones
    for (let i = 0; i < 30; i++) add(i, 60, 9500);
    for (let i = 1000; i < 1300; i++) add(i, 35, 3);
    let runs = 0;
    while (x.rows().length && runs < 12) {
      const before = b.chunks();
      const [lists, deletes] = [b.o.lists, b.o.deletes];
      await cron(e, SWEEP_CRON);
      runs++;
      expect(b.chunks()).toBeLessThan(before);
      expect(b.o.lists - lists + b.o.deletes - deletes).toBeLessThanOrEqual(SWEEP_CALLS);
    }
    expect(x.rows()).toEqual([]);
    expect(b.chunks()).toBe(0);
    expect(runs).toBeLessThanOrEqual(6);
  });

  it("slow storage: a run does not spend all its time on finding chunks", async () => {
    const x = env();
    const b = longR2();
    for (let i = 0; i < 30; i++) {
      x.add(i, 60, 0);
      b.left.set(`watch/${T}/${REC(i)}/`, Array.from({ length: 9500 }, (_, s) => s));
    }
    const now0 = new Date();
    let clock = now0.getTime();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    // each call takes 200 ms of the run's 20 s, 100 calls: fewer than one page needs to be listed
    b.o.tick = () => void (clock += 200);
    await recordingSweep(x.env.DB!, b as never, now0);
    expect(b.o.deletes).toBeGreaterThan(20);
    expect(b.chunks()).toBeLessThan(30 * 9500 - 20_000);
  });

  it("no read answers for a recording past its days, swept or not: not its chunks, not its story", async () => {
    const x = env();
    const { cookie } = await signedIn(x.env);
    const app = await createApp(x.env, cookie);
    const at = (days: number) => new Date(now().getTime() - days * DAY).toISOString();
    for (const [i, days] of [[1, 31], [2, 29]] as const) {
      x.sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at) VALUES (?, ?, '2026-10', ?, ?)").run(app.token, REC(i), at(days), at(days));
      x.b.objects.set(chunkKey(app.token, REC(i), 0), gzipSync(JSON.stringify([["S", 0, { w: 1, h: 1, url: "https://shop.example/", route: "/" }, [[1, 0, 1, "html", {}]], [0, 0]]])));
    }
    const get = async (rec: string, q = "") => (await call(x.env, "GET", `/api/account/projects/${app.id}/watch/${rec}${q}`, { cookie })).status;
    expect([await get(REC(2)), await get(REC(2), "?story=1")]).toEqual([200, 200]);
    expect([await get(REC(1)), await get(REC(1), "?story=1")]).toEqual([404, 404]);
  });

  it("a deleted app's recordings: when the storage does not answer, the rows wait without the city and the next run finds the chunks", async () => {
    const x = env();
    for (let i = 0; i < 3; i++) x.add(i, 1, 2);
    x.b.o.poison = () => true;
    await forgetRecordings(x.env.DB!, x.env.BUCKET, [T]);
    expect(x.orphans()).toEqual([]);
    expect(x.sql.rows("SELECT country, city, entry FROM watch_recordings GROUP BY 1, 2, 3")).toEqual([{ country: null, city: null, entry: null }]);
    x.b.o.poison = () => false;
    await cron(x.env, SWEEP_CRON);
    expect(x.rows()).toEqual([]);
    expect(x.b.objects.size).toBe(0);
    // and when it answers, both go at once
    for (let i = 0; i < 3; i++) x.add(i, 1, 2);
    await forgetRecordings(x.env.DB!, x.env.BUCKET, [T]);
    expect(x.rows()).toEqual([]);
    expect(x.b.objects.size).toBe(0);
  });

  it("a deleted account's own visits: when the storage does not answer, only a row that says nothing waits, and the next run finishes", async () => {
    const x = env();
    const at = new Date(Date.now() - DAY).toISOString();
    for (let i = 0; i < 4; i++) {
      x.add(i, 1, 2);
      x.sql.db.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, '{}')").run(T, REC(i), at, at);
      x.sql.db.prepare("INSERT INTO watch_vitals (token, rec, load, view, at, route) VALUES (?, ?, 1, 0, ?, '/account')").run(T, REC(i), at);
      x.sql.db.prepare("INSERT INTO watch_accounts (token, rec, account_id, at) VALUES (?, ?, ?, ?)").run(T, REC(i), i < 3 ? "bo" : "cy", at);
    }
    x.b.o.poison = () => true;
    // at most 2 are deleted at once: the third goes with the next run too
    await forgetAccountVisits(x.env.DB!, x.env.BUCKET, "bo", 2);
    const left = (table: string) => x.sql.rows(`SELECT rec FROM ${table} ORDER BY rec`).map((r) => r.rec);
    expect(x.sql.rows("SELECT rec, country, city, entry FROM watch_recordings WHERE last_at < '2000' ORDER BY rec")).toEqual([0, 1, 2].map((i) => ({ rec: REC(i), country: null, city: null, entry: null })));
    expect([left("watch_stories"), left("watch_vitals"), left("watch_accounts")]).toEqual([[REC(3)], [REC(3)], [REC(3)]]);
    expect(x.orphans()).toEqual([]);
    x.b.o.poison = () => false;
    await cron(x.env, SWEEP_CRON);
    // someone else's visit stays
    expect(x.rows()).toEqual([REC(3)]);
    expect([...x.b.objects.keys()].filter((k) => k.startsWith("watch/"))).toHaveLength(2);
  });

  it("Cluks's suggestions made from an app's recordings go with the app; what an app that is gone left goes with the daily run", async () => {
    const x = env();
    const { cookie } = await signedIn(x.env);
    const [app, other] = [await createApp(x.env, cookie), await createApp(x.env, cookie, "Other")];
    const keep = (token: string) => x.sql.db.prepare("INSERT INTO cluks_insights (token, made, visits, result) VALUES (?, ?, 12, '{}')").run(token, now().toISOString());
    const kept = () => x.sql.rows("SELECT token FROM cluks_insights").map((r) => r.token);
    keep(app.token);
    keep(other.token);
    expect((await call(x.env, "DELETE", `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie })).status).toBe(204);
    expect(kept()).toEqual([other.token]);
    // a run that was under way when the app was deleted
    keep(app.token);
    await watchRetention(x.env.DB!, x.env.BUCKET, now());
    expect(kept()).toEqual([other.token]);
    expect((await call(x.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie })).status).toBeLessThan(300);
    expect(kept()).toEqual([]);
  });
});
