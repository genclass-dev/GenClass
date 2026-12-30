// How many rows one app's public key can add to D1, whatever is sent with it (src/rows.ts): batches made to add rows
// go through the real routes and what the tables hold is counted; a normal app's numbers are what they always were.
// The limits are written out here on purpose: changing one is a decision, not a refactoring.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { advance as fold, aggregate, createProject, parseState, projectBySecret, resetTokenCache, retention, stats, summarize, type AggBatch, type D1Like, type D1Stmt, type SidState } from "../src/dashboard.js";
import { addCounters } from "../src/rows.js";
import { resetOwnerCache } from "../src/paid.js";
import { RECORDINGS_MOST, resetWatchCaches } from "../src/watch.js";
import { vitalsPerDay } from "../src/watch-heat.js";
import { bucket, call, createApp, now, ORIGIN, resetClock, sendBatch, setNow, setPlan, setup, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetWatchCaches();
});

type Ev = Record<string, unknown>;
type Sql = ReturnType<typeof d1>;
const TODAY = "2026-10-13";
const YESTERDAY = "2026-10-12";
let n = 0;
/** A page-load id nobody used: the sender chooses it, so the limit per page load never applies. */
const sid = () => `sid-${String(++n).padStart(12, "0")}`;

async function app(over: Partial<Env> = {}) {
  const t = setup(over);
  const p = await createProject(t.sql.api, "Shop", now());
  const one = (sql: string, ...a: unknown[]) => Number(Object.values(t.sql.rows(sql, ...a)[0] ?? {})[0] ?? 0);
  return {
    ...t,
    p,
    /** Rows of a table's metric, or of the whole table. */
    rows: (table: string, metric?: string) => (metric ? one(`SELECT COUNT(*) FROM ${table} WHERE metric = ?`, metric) : one(`SELECT COUNT(*) FROM ${table}`)),
    sum: (table: string, metric: string) => one(`SELECT COALESCE(SUM(count), 0) FROM ${table} WHERE metric = ? AND key != ''`, metric),
    count: (table: string, metric: string, key: string) => one(`SELECT count FROM ${table} WHERE metric = ? AND key = ?`, metric, key),
    project: async () => (await projectBySecret(t.sql.api, p.secret))!,
  };
}

/** Set how many rows of a kind the app has added today, as a day's traffic would have. */
const added = (sql: Sql, token: string, kind: string, count: number) =>
  sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, '#rows', ?, ?) ON CONFLICT DO UPDATE SET count = excluded.count").run(token, TODAY, kind, count);

/** A batch in which every text the sender chooses is new: decisions with detections, and interactions. */
function hostile(i: number): Ev[] {
  const out: Ev[] = [{ t: "session", seq: 0, host: `h${i}.example`, route: `/s${i}`, runtime: `r${i}`, modelVersion: `v${i}`, effectiveMode: `m${i}`, model: `k${i}` }];
  for (let k = 0; k < 40; k++) {
    const x = `${i}-${k}`;
    out.push(
      { t: "decision", seq: out.length, id: x, trigger: `t${x}`, route: `/r${x}`, fn: `f${x}`, diagnosis: `d${x}`, effectiveMode: `e${x}`, acted: true, ran: `a${x}`, latencyMs: 5 },
      { t: "detect", seq: out.length + 1, decision: x, trigger: `t${x}`, diagnosis: `d${x}`, ...(k % 2 ? { tier: "possible" } : {}) },
    );
  }
  for (let k = 0; k < 40; k++) out.push({ t: "interactions", seq: out.length, route: `/i${i}-${k}`, start: true, nav: "push", clicks: { [`b${k}`]: 1 }, rage: { [`b${k}`]: 1 }, dead: { [`b${k}`]: 1 }, scroll: [25], engagedMs: 10, from: `/q${i}-${k}`, fromMs: 5, first: `#b${k}`, firstMs: 3, exit: true, path: [`/i${i}-${k}`] });
  return out;
}

/** What a batch adds up to: metric, key, count (read as the counters hold them, so that older code can be compared). */
const counted = (c: unknown): [string, string, number][] => [...(c as { m: Map<string, number> }).m].map(([k, n]) => [k.slice(0, k.indexOf("\u0000")), k.slice(k.indexOf("\u0000") + 1), n]);

/** Batches that use up one metric at a time, as fast as a batch can (it touches at most 200 analytics counters). */
const FLOODS: [batches: number, events: (i: number) => Ev[]][] = [
  [130, hostile],
  [40, (i) => Array.from({ length: 30 }, (_, k) => ({ t: "session", seq: k, host: `h${i}-${k}.example`, route: `/s${i}-${k}`, runtime: `r${i}-${k}`, modelVersion: `v${i}-${k}`, effectiveMode: `m${i}-${k}`, model: `k${i}-${k}` }))],
  [125, (i) => Array.from({ length: 98 }, (_, k) => ({ t: "interactions", seq: k, route: "/r", start: true, from: `/f${i}-${k}`, fromMs: 5 }))],
  [45, (i) => Array.from({ length: 4 }, (_, k) => ({ t: "interactions", seq: k, route: `/c${i % 9}`, clicks: Object.fromEntries(Array.from({ length: 49 }, (_, x) => [`b${i}-${k}-${x}`, 1])) }))],
  [55, (i) => [{ t: "interactions", seq: 0, route: "/c", rage: Object.fromEntries(Array.from({ length: 60 }, (_, x) => [`b${i}-${x}`, 1])), dead: Object.fromEntries(Array.from({ length: 60 }, (_, x) => [`b${i}-${x}`, 1])) }]],
  [35, (i) => Array.from({ length: 196 }, (_, k) => ({ t: "interactions", seq: k, route: "/r", first: `b${i}-${k}` }))],
  [45, (i) => Array.from({ length: 196 }, (_, k) => ({ t: "interactions", seq: k, route: "/r", exit: true, path: ["/r", `/p${i}-${k}`] }))],
  [28, (i) => Array.from({ length: 39 }, (_, k) => ({ t: "interactions", seq: k, route: `/v${i}-${k}`, start: true, scroll: [25, 50, 75, 100] }))],
  [28, (i) => Array.from({ length: 24 }, (_, k) => ({ t: "interactions", seq: k, route: `/w${i}-${k}`, scroll: [25, 50, 75, 100] }))],
  [110, (i) => Array.from({ length: 39 }, (_, k) => ({ t: "interactions", seq: k, route: `/a${i}-${k}`, start: true, nav: "push" }))],
];

describe("different keys one app can add to its counters (daily, hourly)", () => {
  it("batches of made-up pages: a day has at most 1,000 of them and an hour 500, the rest count under (other), and no decision is lost", async () => {
    const t = await app();
    const decide = (route: string, seq: number): Ev => ({ t: "decision", seq, id: `d${seq}`, trigger: "delivery", route, diagnosis: "expected", effectiveMode: "observe", latencyMs: 10 });
    await sendBatch(t.env, t.p.token, [decide("/checkout", 1), decide("/checkout", 2)], { sid: sid() });
    for (let i = 0; i < 12; i++) await sendBatch(t.env, t.p.token, Array.from({ length: 200 }, (_, k) => decide(`/junk/${i}/${k}`, k)), { sid: sid() });
    // an app that had no page yesterday has the whole limit for new ones
    expect(t.rows("daily", "route")).toBe(1001);
    expect(t.rows("hourly", "route")).toBe(501);
    for (const table of ["daily", "hourly"]) {
      expect(t.sum(table, "route"), table).toBe(2402);
      expect(t.count(table, "decisions", ""), table).toBe(2402);
      expect(t.count(table, "(other)", "") || t.count(table, "route", "(other)"), table).toBe(table === "daily" ? 2402 - 2 - 999 : 2402 - 2 - 499);
    }
    // a page the day already has goes on counting, in the middle of all this and after it
    await sendBatch(t.env, t.p.token, [decide("/checkout", 1), decide("/checkout", 2), decide("/new-page", 3)], { sid: sid() });
    expect(t.count("daily", "route", "/checkout")).toBe(4);
    expect(t.count("hourly", "route", "/checkout")).toBe(4);
    expect(t.count("daily", "route", "/new-page")).toBe(0);
    // more of the same adds no row at all
    const before = t.rows("daily") + t.rows("hourly");
    for (let i = 20; i < 24; i++) await sendBatch(t.env, t.p.token, Array.from({ length: 200 }, (_, k) => decide(`/junk/${i}/${k}`, k)), { sid: sid() });
    expect(t.rows("daily") + t.rows("hourly")).toBe(before);
  });

  it("every text a sender chooses at once, from a new page load each time: the tables stop growing", async () => {
    const t = await app();
    const size = () => t.rows("daily") + t.rows("hourly");
    await sendBatch(t.env, t.p.token, hostile(0), { sid: sid() });
    const first = size();
    expect(first).toBeGreaterThan(1200); // what one accepted batch adds to an empty day
    for (const [batches, events] of FLOODS) for (let i = 1; i <= batches; i++) await sendBatch(t.env, t.p.token, events(i), { sid: sid() });
    const full = [t.rows("daily"), t.rows("hourly")];
    // the code before the limits had 160,000 in each here
    expect(full[0]).toBeLessThan(90_000);
    expect(full[1]).toBeLessThan(35_000);
    // every metric has all it may have: more of the same adds no row at all
    const totals = () => ["decisions", "detections", "ix_views", "ix_click", "ix_scroll"].map((m) => [t.count("daily", m, "") || t.sum("daily", m), t.count("daily", m, "") && t.sum("daily", m)]);
    const before = totals();
    for (const [, events] of FLOODS) for (let i = 1000; i < 1003; i++) await sendBatch(t.env, t.p.token, events(i), { sid: sid() });
    expect([t.rows("daily"), t.rows("hourly")]).toEqual(full);
    const most = (table: string) => Object.fromEntries(t.sql.rows(`SELECT metric, COUNT(*) AS n FROM ${table} WHERE metric NOT LIKE '#%' AND key NOT IN ('', '(other)') GROUP BY metric`).map((r) => [r.metric, Number(r.n)]));
    const day = most("daily");
    const hour = most("hourly");
    for (const m of ["route", "fn", "fn_acted", "detect_issue", "possible_issue", "ix_views", "ix_engaged_ms", "ix_exit"]) expect([m, day[m], hour[m]]).toEqual([m, 1000, 500]);
    for (const m of ["ix_rage", "ix_dead"]) expect([m, day[m], hour[m]]).toEqual([m, 3000, 1000]);
    for (const m of ["trigger", "diagnosis", "decision_mode", "acted_action"]) expect([m, day[m], hour[m]]).toEqual([m, 200, 100]);
    const pairs = { ix_scroll: [4000, 2000], ix_nav: [12_000, 2500], ix_nav_ms: [12_000, 2500], ix_click: [8000, 2500], ix_first: [6000, 2000], ix_path: [8000, 2000] };
    for (const [m, n] of Object.entries(pairs)) expect([m, day[m], hour[m]]).toEqual([m, ...n]);
    // the totals are every event's, and a metric's keys add up to its total
    expect(totals().map(([x], i) => x! - before[i]![0]!)).toEqual([3 * 40, 3 * 20, 3 * (40 + 98 + 39 + 39), 3 * (40 + 4 * 49), 3 * (40 + 39 * 4 + 24 * 4)]);
    for (const m of ["ix_views", "ix_click", "ix_engaged_ms", "ix_exit"]) expect([m, t.sum("daily", m)]).toEqual([m, t.count("daily", m, "")]);
    expect(t.sum("daily", "route")).toBe(t.count("daily", "decisions", ""));
  }, 60_000);

  it("made-up pages do not use up the places of the pages the app had yesterday", async () => {
    const t = await app();
    const views = (list: string[]): Ev[] => list.map((route, i) => ({ t: "interactions", seq: i, route, start: true }));
    const pages = Array.from({ length: 300 }, (_, i) => `/product/${i}`);
    setNow(new Date(`${YESTERDAY}T12:00:00Z`));
    for (let i = 0; i < 300; i += 60) await sendBatch(t.env, t.p.token, views(pages.slice(i, i + 60)), { sid: sid() });
    resetClock();
    // the flood comes first today, from midnight on
    for (let i = 0; i < 15; i++) await sendBatch(t.env, t.p.token, views(Array.from({ length: 60 }, (_, k) => `/junk/${i}/${k}`)), { sid: sid() });
    for (let i = 0; i < 300; i += 60) await sendBatch(t.env, t.p.token, views(pages.slice(i, i + 60)), { sid: sid() });
    const today = new Set(t.sql.rows("SELECT key FROM daily WHERE day = ? AND metric = 'ix_views'", TODAY).map((r) => String(r.key)));
    expect(pages.filter((p) => !today.has(p))).toEqual([]);
    // yesterday's 300 pages kept as many places, the made-up ones had the other 700; "(other)" and the total
    expect(today.size).toBe(700 + 300 + 2);
    // an app with more pages yesterday than half of the limit keeps half of it for them
    const many = Array.from({ length: 900 }, (_, i) => `/many/${i}`);
    setNow(new Date("2026-10-14T12:00:00Z"));
    for (let i = 0; i < 900; i += 60) await sendBatch(t.env, t.p.token, views(many.slice(i, i + 60)), { sid: sid() });
    setNow(new Date("2026-10-15T00:01:00Z"));
    for (let i = 0; i < 20; i++) await sendBatch(t.env, t.p.token, views(Array.from({ length: 60 }, (_, k) => `/junk2/${i}/${k}`)), { sid: sid() });
    const junk = () => t.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE day = '2026-10-15' AND metric = 'ix_views' AND key LIKE '/junk2/%'")[0]!.n;
    expect(junk()).toBe(500);
    for (let i = 0; i < 480; i += 60) await sendBatch(t.env, t.p.token, views(many.slice(i, i + 60)), { sid: sid() });
    expect(t.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE day = '2026-10-15' AND metric = 'ix_views' AND key LIKE '/many/%'")[0]!.n).toBe(480);
    expect(junk()).toBe(500);
  });

  it("no character in a sender's text gets round a limit: with every limit used up, a control character in each text adds no row", async () => {
    const t = await app();
    const text = (v: unknown, f: (s: string) => string): unknown => (typeof v === "string" ? f(v) : Array.isArray(v) ? v.map((x) => text(x, f)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [f(k), text(x, f)])) : v);
    /** hostile(i) with f applied to every value and every key that is a sender's own. */
    const odd = (i: number, f: (s: string) => string): Ev[] =>
      hostile(i).map((e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, k === "t" || k === "tier" ? v : k === "nav" ? v : text(v, f)])));
    const summary = (i: number, f: (s: string) => string): Ev => {
      const m = (k: string) => ({ [f(`${k}${i}`)]: 1 });
      return { t: "summary", seq: 900, at: 1000, counts: { byTrigger: m("t"), byDiagnosis: m("d"), detectionsByDiagnosis: m("dd"), failOpen: m("o"), modelErrors: m("e"), limits: m("l"), checks: m("k"), checksByRoute: { [f(`/c${i}`)]: m("k") } } };
    };
    const plain = (s: string) => s;
    await sendBatch(t.env, t.p.token, [...odd(1, plain), summary(1, plain)], { sid: sid() });
    // as if a day's flood had taken every place there is
    for (const [table, col, at] of [["daily", "day", TODAY], ["hourly", "hour", `${TODAY}T12`]])
      t.sql.db.exec(`INSERT INTO ${table} (token, ${col}, metric, key, count) SELECT token, '${at}', '#keys', metric, 1000000 FROM ${table} WHERE metric NOT LIKE '#%' GROUP BY token, metric ON CONFLICT DO UPDATE SET count = excluded.count`);
    await sendBatch(t.env, t.p.token, [...odd(2, plain), summary(2, plain)], { sid: sid() });
    const rows = () => Object.fromEntries(["daily", "hourly"].flatMap((table) => t.sql.rows(`SELECT metric, COUNT(*) AS n FROM ${table} WHERE metric NOT LIKE '#%' GROUP BY metric`).map((r) => [`${table} ${r.metric}`, r.n])));
    const full = rows();
    expect(Object.keys(full).length).toBeGreaterThan(80);
    let i = 10;
    const views = t.count("daily", "ix_views", "");
    for (const c of ["\u0000", "\u0001", "\t", "\n", "\r", "\u001b", "\u001f", "\u007f", "\u0085", "\u200b", "\u2028", "\ud800", "\ufffd", "\ufeff"])
      for (const f of [(x: string) => x + c, (x: string) => c + x, (x: string) => `${x.slice(0, 2)}${c}${x.slice(2)}`]) {
        await sendBatch(t.env, t.p.token, [...odd(i++, f), summary(i, f)], { sid: sid() });
        expect(rows(), JSON.stringify(f("text"))).toEqual(full);
      }
    expect(t.count("daily", "ix_views", "") - views).toBe(42 * 40);
    expect(t.sum("daily", "ix_views")).toBe(t.count("daily", "ix_views", ""));
  });

  it("the pages a view was reached on have a limit too, and a route that ends in a NUL is not one of the ways in", async () => {
    const t = await app();
    const arrive = async (end: string) => {
      for (let i = 0; i < 90; i++) await sendBatch(t.env, t.p.token, Array.from({ length: 60 }, (_, k): Ev => ({ t: "interactions", seq: k, route: `/p/${i}/${k}${end}`, start: true, nav: "push" })), { sid: sid() });
    };
    // the way it was done: "<route>NUL" TAB "push" read back as "<route>", which has no tab. No page is named so: one row
    await arrive("\u0000");
    expect(t.rows("hourly", "ix_arrive")).toBe(2); // "push" and the unusual name reached by it
    expect(t.count("daily", "ix_arrive", "(unusual page name)\tpush")).toBe(5400);
    // names a page can have, as many
    await arrive("");
    expect(t.rows("hourly", "ix_arrive")).toBe(2000 + 2); // four a page, "push" and the pair of "(other)"
    expect(t.rows("daily", "ix_arrive")).toBe(4000 + 2);
    expect(t.count("daily", "ix_arrive", "push")).toBe(10_800);
    expect(t.count("daily", "ix_arrive", "(other)\t(other)")).toBe(1401); // the unusual name has a place
  });

  it("a long text takes the places of the bytes it has, so the limits bound the bytes too", async () => {
    const t = await app();
    const wide = "\u3042".repeat(90); // 270 bytes and the rest of the route: two places
    for (let i = 0; i < 12; i++) await sendBatch(t.env, t.p.token, Array.from({ length: 100 }, (_, k): Ev => ({ t: "decision", seq: k, id: `d${k}`, route: `/${i}-${k}-${wide}` })), { sid: sid() });
    expect(t.rows("daily", "route")).toBe(501);
    expect(t.count("daily", "#keys", "route")).toBe(1000);
    // two routes of a hundred characters and the tab between them take one
    await sendBatch(t.env, t.p.token, [{ t: "interactions", seq: 0, route: `/${"a".repeat(99)}`, from: `/${"b".repeat(99)}`, start: true }], { sid: sid() });
    expect(t.count("daily", "#keys", "ix_nav")).toBe(1);
  });

  it("batches handled at the same moment add no more than the limit between them", async () => {
    const t = await app();
    await Promise.all(Array.from({ length: 12 }, (_, i) => sendBatch(t.env, t.p.token, Array.from({ length: 150 }, (_, k): Ev => ({ t: "session", seq: k, host: `h${i}-${k}.example`, route: "/" })), { sid: sid() })));
    expect(t.rows("daily", "host")).toBe(301); // and "(other)"
    expect(t.sum("daily", "host")).toBe(12 * 150);
    expect(t.count("daily", "#keys", "host")).toBe(300);
  });

  it("one batch with more different counters than it may touch keeps its totals and its sums", async () => {
    const t = await app();
    await sendBatch(t.env, t.p.token, [...Array.from({ length: 498 }, (_, k): Ev => ({ t: "decision", seq: k, id: `d${k}`, trigger: "delivery", route: `/p/${k}`, fn: `fn${k}`, diagnosis: "expected", effectiveMode: "observe", executed: true, latencyMs: 30 })), { t: "model", seq: 499, state: "error" }], { sid: sid() });
    expect(t.sum("daily", "route")).toBe(498);
    expect(t.sum("daily", "fn")).toBe(498);
    expect(t.count("daily", "executed", "")).toBe(498);
    expect(t.count("daily", "latency_ms_sum", "")).toBe(498 * 30);
    expect(t.count("daily", "model_load_failed", "")).toBe(1); // its first event came after every place was taken
  });

  it("how page views were reached keeps its few words apart from the pages past the limit", async () => {
    const t = await app();
    for (let i = 0; i < 84; i++) await sendBatch(t.env, t.p.token, Array.from({ length: 50 }, (_, k): Ev => ({ t: "interactions", seq: k, route: `/p/${i}/${k}`, start: true, nav: i < 83 ? "push" : k % 2 ? "reload" : "teleport" })), { sid: sid() });
    const words = t.sql.rows("SELECT key, count FROM daily WHERE metric = 'ix_arrive' AND instr(key, char(9)) = 0 ORDER BY key");
    expect(words).toEqual([{ key: "(other)", count: 25 }, { key: "push", count: 4150 }, { key: "reload", count: 25 }]);
    expect(t.count("daily", "ix_arrive", "(other)\t(other)")).toBe(200);
    expect(t.rows("daily", "ix_arrive")).toBe(4000 + 1 + 3);
  });

  it("a count no page can have is kept finite, so the batch's other counters are written", async () => {
    const t = await app();
    await sendBatch(t.env, t.p.token, [{ t: "decision", seq: 1, id: "a", route: "/", latencyMs: 1.7e308 }, { t: "decision", seq: 2, id: "b", route: "/", latencyMs: 1.7e308 }], { sid: sid() });
    expect(t.count("daily", "route", "/")).toBe(2);
    expect(Number.isFinite(t.count("daily", "latency_ms_sum", ""))).toBe(true);
  });

  it("text that is not well formed is stored as a bound text is, and counted", async () => {
    const t = await app();
    const names = ["\ud800x", "emoji \u{1f600}", `quote"'\\`];
    await t.sql.api.batch(addCounters(t.sql.api, "daily", t.p.token, TODAY, names.map((k) => ["fn", k, 1] as const)));
    const kept = ["\ufffdx", names[1]!, names[2]!];
    expect(t.sql.rows("SELECT key, count FROM daily WHERE metric = 'fn' ORDER BY key")).toEqual(kept.map((key) => ({ key, count: 1 })).sort((a, b) => (Buffer.from(a.key) < Buffer.from(b.key) ? -1 : 1)));
    // as pages' names they are none a browser sends: one row (names.mjs storedKey)
    await sendBatch(t.env, t.p.token, names.map((k, i): Ev => ({ t: "decision", seq: i, id: `d${i}`, route: `/${k}` })), { sid: sid() });
    expect(t.sql.rows("SELECT key, count FROM daily WHERE metric = 'route'")).toEqual([{ key: "(unusual page name)", count: 3 }]);
  });

  it("the daily sweep deletes yesterday's bookkeeping and none of today's; the dashboard never shows it", async () => {
    const t = await app();
    setNow(new Date("2026-10-11T12:00:00Z"));
    await sendBatch(t.env, t.p.token, hostile(1), { sid: sid() });
    resetClock();
    await sendBatch(t.env, t.p.token, hostile(2), { sid: sid() });
    const s = await stats(t.sql.api, await t.project(), "7d", now());
    expect(Object.keys({ ...s.totals, ...s.breakdowns, ...s.distinct }).filter((k) => k.startsWith("#"))).toEqual([]);
    const days = () => t.sql.rows("SELECT DISTINCT day FROM daily WHERE metric LIKE '#%' ORDER BY day").map((r) => r.day);
    expect(days()).toEqual(["2026-10-11", TODAY]);
    const counters = t.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE metric NOT LIKE '#%'");
    await retention(t.sql.api, now());
    expect(days()).toEqual([TODAY]);
    expect(t.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE metric NOT LIKE '#%'")).toEqual(counters);
  });
});

describe("errors from a Sentry SDK (POST /api/<number>/envelope/)", () => {
  it("made-up types and places: at most 500 kinds and 200 types a day in the counters, every error counted, and the listed kinds have a count", async () => {
    const t = await app();
    const send = async (events: Ev[]) => {
      const lines = events.flatMap((e) => [JSON.stringify({ type: "event" }), JSON.stringify(e)]);
      const r = await handle(new Request(`${ORIGIN}/api/1/envelope/`, { method: "POST", body: [JSON.stringify({ event_id: String(++n).padStart(32, "a") }), ...lines].join("\n") + "\n", headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_key=${t.p.token}, sentry_version=7` } }), t.env, { now });
      expect(r.status).toBe(200);
    };
    const event = (type: string): Ev => ({ event_id: String(++n).padStart(32, "b"), platform: "python", exception: { values: [{ type, value: "x", stacktrace: { frames: [{ filename: `${type}.py`, function: "run", lineno: 1, in_app: true }] } }] } });
    await send([event("RealError")]);
    for (let i = 0; i < 60; i++) await send(Array.from({ length: 10 }, (_, k) => event(`Junk${i}x${k}`)));
    await send([event("RealError")]);
    expect(t.count("daily", "errors", "")).toBe(602);
    expect(t.rows("daily", "error_issue")).toBe(501);
    expect(t.rows("daily", "error_type")).toBe(201);
    expect(t.rows("hourly", "error_issue")).toBe(201);
    expect(t.rows("hourly", "error_type")).toBe(101);
    expect(t.sum("daily", "error_issue")).toBe(602);
    expect(t.count("daily", "error_type", "RealError")).toBe(2);
    expect(t.rows("errors")).toBe(200);
    const s = await stats(t.sql.api, await t.project(), "7d", now());
    expect(s.errors!.find((e) => e.type === "RealError")!.count).toBe(2);
    expect(s.errors!.every((e) => e.count >= 1)).toBe(true);
  });
});

describe("rows made one at a time: page loads, visits, the export's index, a coding agent's findings", () => {
  const load = (route: string): Ev[] => [
    { t: "session", seq: 0, host: "shop.example", route },
    { t: "decision", seq: 1, id: "d1", trigger: "delivery", route, diagnosis: "expected" },
  ];

  /** The shared row a page load falls on past the day's limit. */
  const slotOf = (token: string, id: string) => parseInt(createHash("sha256").update(`${token}:${id}`).digest("hex").slice(0, 8), 16) % 65_536;
  const summary = (seq: number, decisions: number, over: Ev = {}): Ev => ({ t: "summary", seq, at: seq * 1000, counts: { decisions, ...over } });

  it("past 50,000 page loads a day a new one is counted as exactly as before, in a row it shares; one that has its own goes on", async () => {
    const t = await app();
    const known = sid();
    await sendBatch(t.env, t.p.token, load("/a"), { sid: known });
    expect(t.count("daily", "#rows", "page_loads")).toBe(1);
    added(t.sql, t.p.token, "page_loads", 50_000);
    // a real page load: its routine decisions were sampled out, so only its summary carries them, and its checks
    const real = sid();
    const checks = { checks: { "text-invisible": 2 }, checksByRoute: { "/checkout": { "text-invisible": 2 } } };
    await sendBatch(t.env, t.p.token, [...load("/checkout"), summary(2, 40, checks)], { sid: real });
    expect(t.count("daily", "decisions", "")).toBe(41);
    expect(t.count("daily", "check_issue", "text-invisible\t/checkout")).toBe(2);
    // sent twice: nothing. A minute later: what is new
    await sendBatch(t.env, t.p.token, [...load("/checkout"), summary(2, 40, checks)], { sid: real });
    await sendBatch(t.env, t.p.token, [{ t: "decision", seq: 3, id: "d2", route: "/checkout" }, summary(4, 55, { ...checks, checks: { "text-invisible": 3 } })], { sid: real });
    expect(t.count("daily", "decisions", "")).toBe(56);
    expect(t.count("daily", "checks", "")).toBe(3);
    expect(t.count("daily", "sessions", "")).toBe(2);
    expect(t.rows("sessions")).toBe(2);
    expect(t.count("daily", "#rows", "page_loads")).toBe(50_000);
    // the page load with a row of its own grows as much as any other's
    await sendBatch(t.env, t.p.token, load("/a"), { sid: known });
    expect(t.count("daily", "decisions", "")).toBe(56);
    const kinds = Object.fromEntries(Array.from({ length: 20 }, (_, k) => [`diagnosis-number-${k}`, 5]));
    await sendBatch(t.env, t.p.token, [summary(2, 30, { byDiagnosis: kinds, byTrigger: kinds, failOpen: kinds })], { sid: known });
    await sendBatch(t.env, t.p.token, [summary(3, 100, { byDiagnosis: kinds, byTrigger: kinds, failOpen: kinds })], { sid: known });
    expect(t.count("daily", "decisions", "")).toBe(55 + 100);
    expect(t.count("daily", "fail_open", "diagnosis-number-7")).toBe(5);
  });

  it("two page loads that share a row take turns in it: nothing is counted twice, and only what a summary alone says can be missed", async () => {
    const t = await app();
    added(t.sql, t.p.token, "page_loads", 50_000);
    const seen = new Map<number, string>();
    let pair: [string, string] | undefined;
    while (!pair) {
      const s = sid();
      const was = seen.get(slotOf(t.p.token, s));
      if (was) pair = [was, s];
      seen.set(slotOf(t.p.token, s), s);
    }
    const [a, b] = pair;
    const total = () => t.count("daily", "decisions", "");
    await sendBatch(t.env, t.p.token, [...load("/a"), summary(2, 10)], { sid: a });
    expect(total()).toBe(10);
    await sendBatch(t.env, t.p.token, [...load("/b"), summary(2, 20)], { sid: b });
    expect(total()).toBe(30);
    expect(t.rows("sessions")).toBe(1);
    // a comes back: its summary (25, of which 10 were counted) is where it goes on from, its one event is counted
    await sendBatch(t.env, t.p.token, [{ t: "decision", seq: 3, id: "x", route: "/a" }, summary(4, 25)], { sid: a });
    expect(total()).toBe(31);
    await sendBatch(t.env, t.p.token, [summary(5, 32)], { sid: a });
    expect(total()).toBe(38);
    expect(t.count("daily", "sessions", "")).toBe(2);
    // both at once: each batch is counted once
    await Promise.all([sendBatch(t.env, t.p.token, [{ t: "decision", seq: 6, id: "y", route: "/a" }], { sid: a }), sendBatch(t.env, t.p.token, [{ t: "decision", seq: 9, id: "z", route: "/b" }], { sid: b })]);
    expect(total()).toBe(40);
  });

  it("a page load from before midnight goes on the day after, and one that lost its row then is not counted again", async () => {
    const t = await app();
    setNow(new Date(`${YESTERDAY}T23:58:00Z`));
    t.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, '#rows', 'page_loads', 50000)").run(t.p.token, YESTERDAY);
    const [stays, loses] = [sid(), sid()];
    await sendBatch(t.env, t.p.token, [...load("/a"), summary(2, 10)], { sid: stays });
    await sendBatch(t.env, t.p.token, [...load("/a"), summary(2, 10)], { sid: loses });
    t.sql.db.prepare("DELETE FROM sessions WHERE sid_hash = ?").run(`${t.p.token}:${slotOf(t.p.token, loses)}`);
    resetClock();
    await sendBatch(t.env, t.p.token, [summary(3, 14)], { sid: stays });
    expect(t.sql.rows("SELECT SUM(count) AS n FROM daily WHERE metric = 'decisions'")).toEqual([{ n: 24 }]);
    await sendBatch(t.env, t.p.token, [summary(3, 14)], { sid: loses });
    await sendBatch(t.env, t.p.token, [summary(4, 15)], { sid: loses });
    // a page load that begins today counts in full
    await sendBatch(t.env, t.p.token, [...load("/a"), summary(2, 7)], { sid: sid() });
    expect(t.sql.rows("SELECT SUM(count) AS n FROM daily WHERE metric = 'decisions'")).toEqual([{ n: 24 + 1 + 7 }]);
  });

  it("a flood of page loads: the table stops at the shared rows, however many come", async () => {
    const t = await app();
    added(t.sql, t.p.token, "page_loads", 49_990);
    for (let i = 0; i < 400; i++) await sendBatch(t.env, t.p.token, load("/junk"), { sid: sid() });
    expect(t.count("daily", "#rows", "page_loads")).toBe(50_000);
    const names = t.sql.rows("SELECT sid_hash FROM sessions WHERE instr(sid_hash, ':') > 0").map((r) => Number(String(r.sid_hash).split(":")[1]));
    expect(t.rows("sessions")).toBe(10 + names.length);
    expect(names.every((x) => x >= 0 && x < 65_536)).toBe(true);
    expect(t.count("daily", "sessions", "")).toBe(400);
  });

  it("the largest page load the runtime can make, 20 pages with findings on each and every count there is, keeps all of its state", async () => {
    const t = await app();
    const s = sid();
    const triggers = ["mutation", "delivery", "store", "navigation", "duplicate", "stale", "late", "race", "manual-check"];
    const kinds = ["image-broken", "image-css-broken", "stylesheet-failed", "icon-font-failed", "text-template-leak", "viewport-meta-missing", "pointer-events-leak", "control-unreachable", "request-stalled", "scroll-lock-stuck", "page-overflow-x", "css-var-undefined"];
    const each = (l: string[], n: number) => Object.fromEntries(l.map((k) => [k, n]));
    const routes = Array.from({ length: 20 }, (_, i) => `/shop-${i}/collections/winter-and-snow/products/insulated-jackets`);
    const full = (seq: number, n: number): Ev => ({
      t: "summary", seq, at: seq * 1000,
      counts: { decisions: n, acted: n, detections: n, possibleDetections: n, actionsOk: n, actionsFailed: n, undos: n, vetoes: n, breakerTrips: n, byTrigger: each(triggers, n), byDiagnosis: each(triggers.map((x) => `diagnosis-${x}`), n), detectionsByDiagnosis: each(triggers.map((x) => `diagnosis-${x}`), n), limits: each(["per-minute", "per-page", "cooldown"], n), modelErrors: each(["timeout", "worker-crash", "load"], n), failOpen: each(triggers.flatMap((x) => [`timeout:${x}`, `model-error:${x}`]), n), checks: each(kinds, n), checksByRoute: Object.fromEntries(routes.map((r, i) => [r, { [kinds[i % 12]!]: n, [kinds[(i + 5) % 12]!]: n }])), fixes: { applied: n, undone: n } },
      telemetry: { dropped: n, decisionsSampledOut: n, decisionsCapped: n }, runtime: { model: { hiddenSkipped: n, dropped: n }, visual: { tier: "full", partial: n, ms: n } },
    });
    await sendBatch(t.env, t.p.token, [full(2, 100_000)], { sid: s });
    const [row] = t.sql.rows("SELECT counts FROM sessions");
    expect(String(row!.counts).length).toBeGreaterThan(4096);
    expect(JSON.parse(String(row!.counts)).cut).toBeUndefined();
    await sendBatch(t.env, t.p.token, [full(3, 100_007)], { sid: s });
    for (const m of ["decisions", "detections", "acted"]) expect(t.count("daily", m, ""), m).toBe(100_007);
    expect(t.sql.rows("SELECT metric, COUNT(*) AS n, MIN(count) AS a, MAX(count) AS b FROM daily WHERE metric IN ('trigger', 'diagnosis', 'fail_open', 'check_kind', 'check_issue') AND key != '' GROUP BY metric ORDER BY metric")).toEqual(
      [["check_issue", 24], ["check_kind", 12], ["diagnosis", 9], ["fail_open", 18], ["trigger", 9]].map(([metric, n]) => ({ metric, n, a: 100_007, b: 100_007 })),
    );
  });

  it("a made-up page load's state stays small, its plain totals stay exact, and what it counted stays counted", async () => {
    const t = await app();
    const s = sid();
    const many = (p: string, i: number) => Object.fromEntries(Array.from({ length: 24 }, (_, k) => [`${p}${i}-${k}-${"\u{1f600}".repeat(50)}`, k + 1]));
    const fields = ["byTrigger", "byDiagnosis", "detectionsByDiagnosis", "possibleByDiagnosis", "failOpen", "modelErrors", "limits", "checks"];
    const all = (i: number) => Object.fromEntries(fields.map((f) => [f, many(f, i)]));
    const size = () => Math.max(...t.sql.rows("SELECT length(CAST(counts AS BLOB)) AS b FROM sessions").map((r) => Number(r.b)));
    await sendBatch(t.env, t.p.token, [{ t: "decision", seq: 1, id: "a", route: "/" }, { t: "summary", seq: 2, at: 1000, counts: { decisions: 3, ...all(0) } }], { sid: s });
    expect(size()).toBeLessThanOrEqual(8 * 1024);
    expect(t.count("daily", "decisions", "")).toBe(3);
    const failOpen = t.sum("daily", "fail_open");
    // its later events count; the ones already sent are not counted again
    await sendBatch(t.env, t.p.token, [{ t: "decision", seq: 1, id: "a", route: "/" }, { t: "decision", seq: 3, id: "b", route: "/" }], { sid: s });
    expect(t.count("daily", "decisions", "")).toBe(4);
    // and so does what only its next summary says of a plain total; the made-up keys are not counted twice
    await sendBatch(t.env, t.p.token, [{ t: "summary", seq: 4, at: 2000, counts: { decisions: 50, ...all(0) } }], { sid: s });
    expect(t.count("daily", "decisions", "")).toBe(50);
    expect(t.sum("daily", "fail_open")).toBe(failOpen);
    expect(size()).toBeLessThanOrEqual(8 * 1024);
  });

  it("past 40,000 visits a day a new one gets no row and is counted: the dashboard's Visits is right, and says how many its pages cover", async () => {
    const t = await app();
    const view = (route: string, visit: string, seq = 0): Ev => ({ t: "interactions", seq, route, start: true, entry: seq === 0, visit });
    const id = (i: number) => String(i).padStart(16, "0");
    await sendBatch(t.env, t.p.token, [view("/a", id(1))], { sid: sid() });
    const visits = async (range: "24h" | "7d" | "1y") => {
      const s = await stats(t.sql.api, await t.project(), range, now());
      expect(Object.keys(s.totals)).not.toContain("ix_unkept");
      return s.visits;
    };
    expect(await visits("7d")).toEqual({ sessions: 1, pages: 1, bounces: 1, entry: [{ key: "/a", count: 1 }], exit: [{ key: "/a", count: 1 }] });
    added(t.sql, t.p.token, "visits", 40_000);
    for (let i = 2; i < 6; i++) await sendBatch(t.env, t.p.token, [view("/b", id(i))], { sid: sid() });
    await sendBatch(t.env, t.p.token, [view("/b", id(5), 1)], { sid: sid() }); // the same visit's next page
    await sendBatch(t.env, t.p.token, [view("/c", id(1), 1)], { sid: sid() });
    expect(t.sql.rows("SELECT entry, exit, pages, routes FROM visits")).toEqual([{ entry: "/a", exit: "/c", pages: 2, routes: "\t/a\t\t/c\t" }]);
    expect(t.count("daily", "ix_views", "")).toBe(7);
    expect(t.count("daily", "ix_sessions", "")).toBe(5);
    for (const range of ["24h", "7d", "1y"] as const) expect(await visits(range), range).toEqual({ sessions: 5, kept: 1, pages: 2, bounces: 0, entry: [{ key: "/a", count: 1 }], exit: [{ key: "/c", count: 1 }] });
    // a row takes the places of the text it has: an ordinary visit one, fifty pages with long names nineteen
    added(t.sql, t.p.token, "visits", 0);
    await sendBatch(t.env, t.p.token, Array.from({ length: 8 }, (_, k) => view(`/category/product-${k}`, id(8), k)), { sid: sid() });
    expect(t.count("daily", "#rows", "visits")).toBe(1);
    await sendBatch(t.env, t.p.token, Array.from({ length: 50 }, (_, k) => view(`/${"x".repeat(88)}${k}`, id(9), k)), { sid: sid() });
    expect(t.count("daily", "#rows", "visits")).toBe(1 + 19);
    await sendBatch(t.env, t.p.token, [view(`/${"\u{1f600}".repeat(99)}`, id(10))], { sid: sid() }); // 397 bytes, as entry, exit and route
    expect(t.count("daily", "#rows", "visits")).toBe(1 + 19 + 5);
    // past the limit a visit that has a row gets no more text into it: its page views go on being counted
    added(t.sql, t.p.token, "visits", 40_000);
    await sendBatch(t.env, t.p.token, [view(`/${"\u{1f600}".repeat(99)}`, id(1), 2)], { sid: sid() });
    expect(t.sql.rows("SELECT entry, exit, pages, routes FROM visits WHERE entry = '/a'")).toEqual([{ entry: "/a", exit: "/c", pages: 3, routes: "\t/a\t\t/c\t" }]);
    expect(t.count("daily", "#rows", "visits")).toBe(40_000);
  });

  it("the export's index: one row an app and day, however many batches come; the export has them all", async () => {
    for (const plan of ["free", "business"]) {
      const t = setup();
      const { cookie, account } = await signedIn(t.env, `${plan}@example.com`);
      const a = await createApp(t.env, cookie);
      setPlan(t.sql, account.id, "free", plan === "free" ? {} : { comp_until: "2027-06-01T00:00:00.000Z", comp_plan: plan });
      resetOwnerCache();
      for (let i = 0; i < 60; i++) await sendBatch(t.env, a.token, load(`/p${i}`), { sid: sid(), runtime: `0.3.${i % 7}` } as never);
      expect(t.sql.rows("SELECT received, key, events FROM event_batches"), plan).toEqual([{ received: `${TODAY}T00:00:00.000Z`, key: `export/${a.token}/t=${TODAY}`, events: 0 }]);
      // a copy of each batch where the plan keeps a year; else a name, which holds nothing
      const mine = [...t.r2.objects].filter(([k]) => k.startsWith(`export/${a.token}/`));
      expect(mine).toHaveLength(60);
      expect(mine.every(([, v]) => (plan === "free" ? v.length === 0 : gunzipSync(v).toString().includes(a.token)))).toBe(true);
      const routes: string[] = [];
      let cursor: string | null = "";
      let pages = 0;
      while (cursor !== null) {
        const r = await call(t.env, "GET", `/api/account/projects/${a.id}/events?limit=25${cursor ? `&cursor=${cursor}` : ""}`, { cookie });
        expect(r.status).toBe(200);
        for (const l of (await r.text()).split("\n").filter(Boolean)) if (JSON.parse(l).event.t === "session") routes.push(JSON.parse(l).event.route);
        cursor = r.headers.get("x-genclass-next-cursor");
        pages++;
      }
      expect(pages).toBe(3);
      expect(routes.sort()).toEqual(Array.from({ length: 60 }, (_, i) => `/p${i}`).sort());
    }
  });

  it("what a coding agent reports: an app keeps the 1,000 findings changed last", async () => {
    const t = await app();
    const post = (from: number) =>
      call(t.env, "POST", `/api/projects/${t.p.secret}/agent`, { origin: null, body: { schema: "genclass-agent/1", events: Array.from({ length: 50 }, (_, k) => ({ t: "found", at: now().getTime(), id: `f${from + k}`, kind: "race", route: "/x" })) } });
    for (let i = 0; i < 30; i++) {
      setNow(new Date(Date.parse(`${TODAY}T12:00:00Z`) + i * 1000));
      expect((await post(1 + i * 50)).status).toBe(200);
    }
    expect(t.rows("agent_reports")).toBe(1000);
    expect(t.sql.rows("SELECT MIN(CAST(substr(finding, 2) AS INTEGER)) AS a, MAX(CAST(substr(finding, 2) AS INTEGER)) AS b FROM agent_reports")).toEqual([{ a: 501, b: 1500 }]);
    // another app's findings are its own
    const other = await createProject(t.sql.api, "Other", now());
    await call(t.env, "POST", `/api/projects/${other.secret}/agent`, { origin: null, body: { schema: "genclass-agent/1", events: [{ t: "found", at: now().getTime(), id: "f1", kind: "race", route: "/x" }] } });
    await post(2001);
    expect(t.sql.rows("SELECT token, COUNT(*) AS n FROM agent_reports GROUP BY token ORDER BY n")).toEqual([{ token: other.token, n: 1 }, { token: t.p.token, n: 1000 }]);
  });

  it("a command's runs in Get started: an account keeps its newest five", async () => {
    const { env, sql } = setup({ ONBOARD_CLI: "on" });
    const { cookie } = await signedIn(env);
    const made = (await (await call(env, "POST", "/api/account/onboard", { cookie })).json()) as any;
    const bearer = ((await (await call(env, "POST", "/api/device/token", { body: { device_code: made.code }, origin: null })).json()) as any).access_token;
    for (let i = 0; i < 12; i++) expect((await call(env, "POST", "/api/cli/onboard", { bearer, origin: null, body: { run: `run-${String(i).padStart(6, "0")}`, steps: [] } })).status).toBe(200);
    const runs = sql.rows("SELECT challenge FROM challenges WHERE kind = 'onboard' ORDER BY id").map((r) => r.challenge);
    expect(runs).toHaveLength(5);
    expect(runs).toContain("run-000011");
  });
});

describe("paint timings of recordings (watch_vitals)", () => {
  const REC = (i: number) => `b${String(i).padStart(15, "0")}`;
  const watchEnv = () => {
    const sql = d1();
    return { sql, env: { BUCKET: { ...bucket(), list: async () => ({ objects: [], truncated: false }) }, DB: sql.api } as unknown as Env };
  };
  const send = async (env: Env, token: string, rec: number, seq: number, events: unknown[][]) => {
    const q = new URLSearchParams({ t: token, r: REC(rec), s: String(seq), z: "1", d: "9000", n: "1", c: "0", g: "0", dev: "desktop", w: "1280", h: "800", u: "/" });
    const r = await handle(new Request(`${ORIGIN}/api/v1/watch?${q}`, { method: "POST", body: gzipSync(JSON.stringify(events)), headers: { "content-type": "text/plain" } }), env, { now });
    expect(r.status).toBe(202);
  };
  const paints = (load: number, from: number, lcp = 900) => Array.from({ length: 20 }, (_, k) => ["T", 1, { n: load, v: from + k, r: `/p${k}`, fcp: 500, lcp }]);
  const kept = (sql: Sql) => Number(sql.rows("SELECT COUNT(*) AS n FROM watch_vitals")[0]!.n);

  it("a recording keeps at most 400, however many chunks say more; a page view it has is still updated", async () => {
    const { sql, env } = watchEnv();
    const p = await createProject(sql.api, "Shop", now());
    for (let i = 0; i < 50; i++) await send(env, p.token, 1, i, paints(1 + Math.floor(i / 2), (i % 2) * 20));
    expect(kept(sql)).toBe(400);
    await send(env, p.token, 1, 60, paints(1, 0, 4321));
    expect(sql.rows("SELECT DISTINCT lcp FROM watch_vitals WHERE load = 1 AND view < 20")).toEqual([{ lcp: 4321 }]);
    expect(kept(sql)).toBe(400);
    // the refused ones did not use up the day
    expect(sql.rows("SELECT count FROM daily WHERE metric = '#rows' AND key = 'paint_timings'")).toEqual([{ count: 400 }]);
  });

  it("an app keeps at most five a day for each recording its plan has a month, however many recordings send them", async () => {
    const { sql, env } = watchEnv();
    const p = await createProject(sql.api, "Shop", now()); // on Free: 5,000 recordings a month
    await send(env, p.token, 1, 0, paints(1, 0));
    added(sql, p.token, "paint_timings", 24_990);
    // two chunks at the same moment: ten places between them
    await Promise.all([send(env, p.token, 2, 0, paints(1, 0)), send(env, p.token, 3, 0, paints(1, 0))]);
    expect(kept(sql)).toBe(30);
    await send(env, p.token, 4, 0, paints(1, 0));
    await send(env, p.token, 1, 1, paints(1, 0, 4321));
    expect(kept(sql)).toBe(30);
    expect(sql.rows("SELECT DISTINCT lcp FROM watch_vitals WHERE rec = ?", REC(1))).toEqual([{ lcp: 4321 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM watch_recordings")).toEqual([{ n: 4 }]);
  });

  it("a timing is stored as it was: every column, and a name cut in the middle of an emoji", async () => {
    const { sql, env } = watchEnv();
    const p = await createProject(sql.api, "Shop", now());
    await send(env, p.token, 1, 0, [["T", 1, { n: 1, v: 0, r: "/a", fcp: 500, lcp: 900, ttfb: 90, tag: "img", key: `${"k".repeat(119)}\u{1f600}`, url: "https://cdn.example/a.jpg?x=1", size: 12, rd: 1, rl: 2, ed: 3, nt: "navigate" }], ["T", 2, { n: 1, v: 1, r: "/b", fcp: 700 }]]);
    const rest = { token: p.token, rec: REC(1), at: now().toISOString(), device: "desktop", load: 1 };
    expect(sql.rows("SELECT * FROM watch_vitals ORDER BY view")).toEqual([
      { ...rest, view: 0, route: "/a", fcp: 500, lcp: 900, ttfb: 90, lcp_tag: "img", lcp_key: `${"k".repeat(119)}\ufffd`, lcp_url: "https://cdn.example/a.jpg", lcp_size: 12, lcp_delay: 1, lcp_load: 2, lcp_render: 3, nav: "navigate" },
      { ...rest, view: 1, route: "/b", fcp: 700, lcp: null, ttfb: null, lcp_tag: null, lcp_key: null, lcp_url: null, lcp_size: null, lcp_delay: null, lcp_load: null, lcp_render: null, nav: null },
    ]);
  });

  it("a plan without a monthly limit on recordings still has an end for their rows", async () => {
    expect(RECORDINGS_MOST).toBe(1_000_000);
    expect([vitalsPerDay(5000), vitalsPerDay(20_000), vitalsPerDay(null), vitalsPerDay(5)]).toEqual([25_000, 50_000, 50_000, 1000]);
  });
});

/** Page loads of three batches each, as a busy app sends them: always the same ones. */
function normal(loads: number, routes = 120): AggBatch[] {
  let seed = 11;
  const r = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)]!;
  const R = Array.from({ length: routes }, (_, i) => `/section-${i % 8}/page-${i}`);
  const out: AggBatch[] = [];
  for (let i = 0; i < loads; i++) {
    let seq = 0;
    let decisions = 0;
    const found: Record<string, number> = {};
    let from = pick(R);
    for (let b = 0; b < 3; b++) {
      const events: Ev[] = [];
      if (b === 0) events.push({ t: "session", seq: ++seq, host: "shop.example", route: from, runtime: "0.3.2", effectiveMode: "observe", model: "local", device: { webgpu: r() > 0.3 } });
      for (let k = 0; k < 4; k++) {
        const diagnosis = pick(["expected", "expected", "stale-response", "duplicate-submit"]);
        const id = `d${seq}`;
        events.push({ t: "decision", seq: ++seq, id, trigger: pick(["delivery", "submit", "tap"]), route: pick(R), fn: `load${Math.floor(r() * 30)}`, diagnosis, diagnosisConfidence: 0.9, effectiveMode: "observe", latencyMs: Math.floor(r() * 900) });
        decisions++;
        if (diagnosis !== "expected") {
          events.push({ t: "detect", seq: ++seq, decision: id, trigger: "delivery", diagnosis, p: 0.9 });
          found[diagnosis] = (found[diagnosis] ?? 0) + 1;
        }
      }
      const route = pick(R);
      events.push({ t: "interactions", seq: ++seq, route, start: true, entry: b === 0, visit: String(i).padStart(16, "0"), device: "mobile", browser: "Chrome", os: "iOS", ref: "news.example", returning: false, from: b ? from : undefined, nav: b ? "push" : "load", engagedMs: Math.floor(r() * 9000), scroll: [25, 50], clicks: { [`#go-${Math.floor(r() * 6)}`]: 1 } });
      from = route;
      events.push({ t: "summary", seq: ++seq, at: 10_000 * (b + 1), counts: { decisions, detections: Object.values(found).reduce((x, y) => x + y, 0), detectionsByDiagnosis: { ...found }, checks: { "text-invisible": b }, checksByRoute: { [route]: { "text-invisible": b } } } });
      out.push({ sid: `sid-load-${String(i).padStart(6, "0")}`, runtime: "0.3.2", model: null, events, country: "CA" });
    }
  }
  return out;
}

describe("a normal app", () => {
  it("a busy day's counters are what adding every batch up gives, key by key, in both tables, with nothing under (other)", async () => {
    const t = await app();
    // the sums, from the pure half of the aggregation: no table, no limit
    const want = { daily: new Map<string, number>(), hourly: new Map<string, number>() };
    const states = new Map<string, SidState>();
    const T0 = Date.parse(`${TODAY}T01:00:00Z`);
    for (const [i, b] of normal(400).entries()) {
      const at = new Date(T0 + i * 45_000);
      const add = (metric: string, key: string, c: number) => {
        for (const [m, bucket] of [[want.daily, at.toISOString().slice(0, 10)], [want.hourly, at.toISOString().slice(0, 13)]] as const) m.set(`${bucket}|${metric}|${key}`, (m.get(`${bucket}|${metric}|${key}`) ?? 0) + c);
      };
      const x = summarize(b);
      for (const c of [x.counters, x.ix]) for (const e of counted(c)) add(...e);
      const { next, delta } = fold(states.get(b.sid) ?? parseState(null, x.summary), x.exact, x.seqs, x.summary);
      states.set(b.sid, next);
      for (const [m, r] of Object.entries(delta)) for (const [k, c] of Object.entries(r)) add(m, k, c);
      await aggregate(t.sql.api, t.p.token, b, at);
    }
    const dump = (table: string, col: string) => new Map(t.sql.rows(`SELECT ${col} AS b, metric, key, count FROM ${table} WHERE metric NOT LIKE '#%'`).map((r) => [`${r.b}|${r.metric}|${r.key}`, Number(r.count)]));
    const sorted = (m: Map<string, number>) => [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    expect(want.daily.size).toBeGreaterThan(1500);
    expect(sorted(dump("daily", "day"))).toEqual(sorted(want.daily));
    expect(sorted(dump("hourly", "hour"))).toEqual(sorted(want.hourly));
    expect([...want.daily.keys()].filter((k) => k.endsWith("(other)"))).toEqual([]);
    // and the dashboard says so
    const s = await stats(t.sql.api, await t.project(), "7d", new Date(`${TODAY}T23:00:00Z`));
    expect(s.totals.sessions).toBe(400);
    expect(s.totals.decisions).toBe(4800);
    const routes = [...want.daily].filter(([k]) => k.startsWith(`${TODAY}|route|`)).map(([k, count]) => ({ key: k.split("|")[2]!, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
    expect(s.breakdowns.route).toEqual(routes.slice(0, 25));
    expect(s.distinct.route).toBe(routes.length);
    expect(s.visits!.sessions).toBe(400);
  });

  it("a site of 320 pages with 3,000 page views an hour: every list is what adding the batches up gives, with nothing under (other)", async () => {
    const t = await app();
    let seed = 5;
    const r = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const R = Array.from({ length: 320 }, (_, i) => `/section-${i % 9}/page-${i}`);
    // the first pages are visited most, and each links to eight others
    const pick = () => Math.floor(320 * r() ** 2);
    const want = { daily: new Map<string, number>(), hourly: new Map<string, number>() };
    let id = 0;
    let at = now();
    for (const [day, hour] of [[YESTERDAY, 14], [YESTERDAY, 15], [TODAY, 0], [TODAY, 1], [TODAY, 2]] as const)
      for (let i = 0; i < 750; i++) {
        at = new Date(Date.parse(`${day}T00:00:00Z`) + hour * 3_600_000 + i * 4000);
        const visit = String(++id).padStart(16, "0");
        const events: Ev[] = [];
        let from = -1;
        for (let k = 0; k < 4; k++) {
          const page = from < 0 || r() < 0.1 ? pick() : (from * 7 + Math.floor(r() * r() * 8) * 5) % 320;
          const deep = r();
          events.push({ t: "interactions", seq: k, route: R[page], start: true, entry: k === 0, visit, device: "mobile", browser: "Chrome", os: "iOS", nav: k ? "push" : "load", ...(from < 0 ? {} : { from: R[from], fromMs: 900 }), engagedMs: 5000, scroll: [25, 50, 75, 100].slice(0, Math.floor(deep * 5)), clicks: r() < 0.7 ? { [`button#b${Math.floor(r() * r() * 12)}`]: 1 } : {}, first: `a#f${Math.floor(r() * 4)}`, firstMs: 400, exit: k === 3 });
          from = page;
        }
        const b: AggBatch = { sid: `sid-${visit}`, runtime: "0.3.2", model: null, events, country: "CA" };
        for (const [metric, key, c] of counted(summarize(b).ix))
          for (const [m, bucket] of [[want.daily, day], [want.hourly, at.toISOString().slice(0, 13)]] as const) m.set(`${bucket}|${metric}|${key}`, (m.get(`${bucket}|${metric}|${key}`) ?? 0) + c);
        await aggregate(t.sql.api, t.p.token, b, at);
      }
    for (const [table, col] of [["daily", "day"], ["hourly", "hour"]] as const) {
      const got = new Map(t.sql.rows(`SELECT ${col} AS b, metric, key, count FROM ${table} WHERE metric LIKE 'ix\\_%' ESCAPE '\\'`).map((x) => [`${x.b}|${x.metric}|${x.key}`, Number(x.count)]));
      expect([...want[table]].filter(([k, c]) => got.get(k) !== c), table).toEqual([]);
      expect(got.size, table).toBe(want[table].size);
    }
    expect([...want.daily.keys()].filter((k) => k.startsWith(`${TODAY}|ix_nav|`)).length).toBeGreaterThan(2400);
    // and so are the lists of a day and of a week
    for (const [range, table] of [["24h", want.hourly], ["7d", want.daily]] as const) {
      const s = await stats(t.sql.api, await t.project(), range, at);
      for (const metric of ["ix_views", "ix_scroll", "ix_click", "ix_nav", "ix_nav_ms", "ix_first", "ix_arrive"]) {
        const sums = new Map<string, number>();
        for (const [k, c] of table) {
          const [, m, key] = k.split("|") as [string, string, string];
          if (m === metric && key) sums.set(key, (sums.get(key) ?? 0) + c);
        }
        expect(s.breakdowns[metric], `${range} ${metric}`).toEqual([...sums].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)).slice(0, 200));
        expect(s.distinct[metric], `${range} ${metric}`).toBe(sums.size);
      }
    }
  }, 60_000);

  it("a year of a normal app, more rows than one pass reads: the 90-day and 1-year lists are what a plain GROUP BY gives", async () => {
    const t = await app();
    // 90 days of 5,700 rows and the 275 before them of 1,000: pages, marks, clicks, steps. The names of the pages people
    // visit most are not the first by name, and which are ahead changes from day to day
    const seed = (days: string, metric: string, keys: number, unit: number) =>
      t.sql.db
        .prepare(
          `WITH RECURSIVE d(i) AS (${days}), n(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM n WHERE k < ?1 - 1) ` +
            "INSERT INTO daily (token, day, metric, key, count) SELECT ?2, date(?3, '-' || i || ' days'), ?4, '/' || char(97 + (k * 11) % 26) || '/page-' || k || CASE WHEN ?1 > 300 THEN char(9) || '/x' ELSE '' END, ?5 * (1 + (?1 * 40) / (k + 5) + (k * 7 + i * 13) % 11) FROM d CROSS JOIN n",
        )
        .run(keys, t.p.token, TODAY, metric, unit);
    const recent = "SELECT 0 UNION ALL SELECT i + 1 FROM d WHERE i < 89";
    const before = "SELECT 90 UNION ALL SELECT i + 1 FROM d WHERE i < 364";
    for (const [metric, keys, unit] of [["ix_views", 300, 1], ["ix_engaged_ms", 300, 900], ["route", 300, 2], ["ix_scroll", 1200, 1], ["ix_click", 2100, 1], ["ix_nav", 1500, 1]] as const) {
      seed(recent, metric, keys, unit);
      seed(before, metric, Math.min(keys, 200), unit);
    }
    t.sql.db.exec("INSERT INTO daily (token, day, metric, key, count) SELECT token, day, metric, '', SUM(count) FROM daily WHERE metric IN ('ix_views', 'ix_click', 'ix_engaged_ms') GROUP BY token, day, metric");
    for (const [range, days] of [["90d", 90], ["180d", 180], ["1y", 365]] as const) {
      const from = new Date(Date.parse(`${TODAY}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
      expect(Number(t.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE day >= ?", from)[0]!.n)).toBeGreaterThan(500_000);
      const s = await stats(t.sql.api, await t.project(), range, now());
      expect(s.partial).toBeUndefined();
      for (const metric of ["ix_views", "ix_engaged_ms", "route", "ix_scroll", "ix_click", "ix_nav"]) {
        const all = t.sql.rows("SELECT key, SUM(count) AS count FROM daily WHERE day >= ? AND metric = ? AND key != '' GROUP BY key", from, metric).map((x) => ({ key: String(x.key), count: Number(x.count) }));
        expect(s.breakdowns[metric], `${range} ${metric}`).toEqual(all.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)).slice(0, metric === "route" ? 25 : 200));
        if (metric !== "ix_click" && metric !== "ix_nav") expect(s.distinct[metric], `${range} ${metric}`).toBe(all.length);
      }
      expect(s.totals.ix_click).toBe(Number(t.sql.rows("SELECT SUM(count) AS n FROM daily WHERE day >= ? AND metric = 'ix_click' AND key != ''", from)[0]!.n));
    }
  }, 60_000);

  it("a batch costs four counter statements, however many counters it has, one read before its transaction, and at most two rows more", async () => {
    const t = await app();
    const all = normal(200);
    const at = new Date(`${TODAY}T10:00:00Z`);
    for (const b of all) await aggregate(t.sql.api, t.p.token, b, at);
    // the last ten page loads again, as other visitors': every page and element of theirs is known
    const again = all.slice(-30).map((b) => ({ ...b, sid: `again-${b.sid}`, events: b.events.map((e) => (e.visit ? { ...e, visit: `f${String(e.visit).slice(1)}` } : e)) }));
    let statements = 0;
    let trips = 0;
    const metered: D1Like = {
      prepare: (q) => {
        const wrap = (x: D1Stmt): D1Stmt => ({ raw: x, bind: (...v: unknown[]) => wrap(x.bind(...v)), first: async () => (statements++, trips++, x.first()), all: async () => x.all(), run: async () => x.run() }) as unknown as D1Stmt;
        return wrap(t.sql.api.prepare(q));
      },
      batch: async (l) => (trips++, (statements += l.length), t.sql.api.batch(l.map((x) => (x as unknown as { raw: D1Stmt }).raw))),
    };
    const written = () => Number(t.sql.rows("SELECT total_changes() AS n")[0]!.n);
    const before = written();
    const keys = t.sql.rows("SELECT SUM(count) AS n FROM daily WHERE metric = '#keys'");
    const states = new Map<string, SidState>();
    let recents = 0;
    let counters = 0;
    for (const b of again) {
      const x = summarize(b);
      const { next, delta } = fold(states.get(b.sid) ?? parseState(null, x.summary), x.exact, x.seqs, x.summary);
      states.set(b.sid, next);
      recents += x.recent.length;
      counters += x.counters.m.size + x.ix.m.size + Object.values(delta).reduce((c, r) => c + Object.keys(r).length, 0);
      await aggregate(metered, t.p.token, b, at);
    }
    expect(trips).toBe(2 * 30);
    // the read, four for the counters, the project, the visit, the page load, the oldest detections' delete
    expect(statements - recents).toBeLessThanOrEqual(9 * 30);
    // each counter twice (day and hour), a detection in and the oldest out, the project, the visit, the page load
    const more = written() - before - (2 * counters + 2 * recents + 3 * 30);
    // and with a page load's first batch the day's number of page loads and of visits
    expect(more).toBe(2 * 10);
    expect(t.sql.rows("SELECT SUM(count) AS n FROM daily WHERE metric = '#keys'")).toEqual(keys);
  });
});

describe("an app that was flooded before there were limits", () => {
  it("its dashboard opens: D1 answers with a few thousand rows, the totals are right and its own pages are listed", async () => {
    const t = await app();
    for (const b of normal(60)) await aggregate(t.sql.api, t.p.token, b, now());
    const calm = await stats(t.sql.api, await t.project(), "7d", now());
    for (const [i, metric] of ["route", "detect_issue", "fn", "ix_click", "error_issue", "host"].entries())
      t.sql.db
        .prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 90000) INSERT INTO daily (token, day, metric, key, count) SELECT ?, ?, ?, 'junk-' || i || char(9) || '/x', 1 FROM n")
        .run(t.p.token, i % 2 ? TODAY : YESTERDAY, metric);
    expect(t.rows("daily")).toBeGreaterThan(540_000);
    let answered = 0;
    const seen = <T,>(r: T): T => ((answered += (r as { results?: unknown[] })?.results?.length ?? 0), r);
    const wrap = (s: D1Stmt): D1Stmt => ({ raw: s, bind: (...v: unknown[]) => wrap(s.bind(...v)), first: () => s.first(), all: async () => seen(await s.all()), run: () => s.run() }) as unknown as D1Stmt;
    const metered: D1Like = { prepare: (q) => wrap(t.sql.api.prepare(q)), batch: async (l) => (await t.sql.api.batch(l.map((x) => (x as unknown as { raw: D1Stmt }).raw))).map(seen) };
    const s = await stats(metered, await t.project(), "7d", now());
    expect(answered).toBeLessThan(15_000);
    expect(s.totals).toMatchObject({ sessions: calm.totals.sessions, decisions: calm.totals.decisions, detections: calm.totals.detections, ix_views: calm.totals.ix_views });
    expect(s.series).toEqual(calm.series);
    expect(s.typeSeries).toEqual(calm.typeSeries);
    // names that are no page's path are one row (src/names.mjs), so they take one of the 25 places and no more
    expect(s.breakdowns.route!.filter((x) => x.key.startsWith("/"))).toEqual(calm.breakdowns.route!.slice(0, 24));
    expect(s.breakdowns.route!.filter((x) => !x.key.startsWith("/")).map((x) => x.key)).toEqual(["(unusual page name)"]);
    expect(s.breakdowns.trigger).toEqual(calm.breakdowns.trigger);
    expect(s.distinct.route).toBeGreaterThan(1000);
    // and it says that these lists may miss names
    expect(s.partial!.sort()).toEqual(["detect_issue", "error_issue", "fn", "host", "ix_click", "route"]);
    expect(calm.partial).toBeUndefined();
  }, 60_000);
});
