// Cluks checks the problems recordings show (src/cluks-problems.ts, src/cluks-insights.ts): what it is asked, what is
// kept of its answer, who gets the fixes, and that nothing says it checked what it never saw.
import { afterEach, describe, expect, it, vi } from "vitest";
import { insightsFor, insightSweep, MIN_VISITS, recordedFor, runInsights, type InsightRow } from "../src/cluks-insights.js";
import { candidates, MAX_CHECKED, onlyNumbersOf, parseChecked, problemsToCheck, recordedProblems } from "../src/cluks-problems.js";
import { evidenceOf, type Evidence } from "../src/evidence.js";
import type { Story } from "../src/watch-story.js";
import { asking, call, createApp, setup, signedIn } from "./account-helpers.js";

const MSG = "TypeError: Cannot read properties of undefined (reading 'price')";
const page = (route: string, i: number, t: number) => ({ i, t, ms: 20000, c: 0, sc: 0, route, load: 1, dev: "desktop", w: 1400, h: 800, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, depth: 1200 });
const row = (rec: string, o: { ms?: number; pages?: unknown[]; clicks?: unknown[]; steps?: unknown[]; problems?: unknown[] } = {}): InsightRow => ({
  rec, started: "2026-12-10T10:00:00.000Z", device: "desktop", country: "CA", dur_ms: 60000, pages: 1, clicks: 1,
  story: JSON.stringify({ v: 3, chunks: 1, ms: 60000, pages: [page("/checkout", 0, 0)], steps: [{ t: 0, k: "open", s: "Opened /checkout" }], clicks: [], problems: [], ...o }),
});
/** Pay fails: an error 1 s after the click, and the visit ends 8 s later. */
const broken = (rec: string): InsightRow =>
  row(rec, {
    ms: 20_000,
    clicks: [{ t: 11_000, p: 0, x: 1, y: 1, w: 1400, k: "pay", g: "button", l: "Pay" }],
    steps: [{ t: 0, k: "open", s: "Opened /checkout" }, { t: 11_000, k: "click", s: "Clicked “Pay” (button)" }, { t: 12_000, k: "error", s: `JavaScript error: ${MSG} (app.js:12)` }, { t: 20_000, k: "leave", s: "Left the page" }],
    problems: [{ t: 12_000, p: 0, r: "/checkout", k: "error", s: `${MSG} (app.js:12)`, n: 1 }],
  });
const dead = (rec: string): InsightRow => row(rec, { clicks: [{ t: 5000, p: 0, x: 1, y: 1, w: 1400, k: "ship", g: "dt", l: "Estimated shipping", d: 1 }] });
const ROWS = [broken("a1"), broken("a2"), dead("d1"), dead("d2"), ...Array.from({ length: MIN_VISITS }, (_, i) => row(`m${i}`))];
const stories = (rows: InsightRow[]) => new Map(rows.map((r) => [r.rec, JSON.parse(r.story) as Story]));
const KEY = `js-error|/checkout|${MSG}`;

const reply = (o: unknown) => new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(o) }] }] }));
const answer = (checked: unknown[]) => ({ headline: "h", intro: "i", suggestions: [], checked });
const REAL = { id: "p1", verdict: "real", recordings: ["a1"], experienced: "They pressed Pay and nothing happened.", cost: "2 of the 2 visitors who hit it left within 30 seconds.", fix: "Check the cart's price before reading it." };

describe("Cluks checks problems: what it is asked", () => {
  it("gets the measured numbers and what happened around each problem, from the stories", () => {
    const asked = candidates(evidenceOf(ROWS));
    expect(asked.map((e) => e.kind)).toEqual(["js-error", "dead-click"]);
    const [p] = problemsToCheck(asked, stories(ROWS)) as any[];
    expect(p).toMatchObject({ id: "p1", kind: "js-error", problem: MSG, page: "/checkout", visits_that_met_it: 2, visits_recorded: ROWS.length, left_within_30_seconds: 2, tried_again: 0, went_on_to_another_page: 0 });
    expect(p.recordings).toHaveLength(2);
    expect(p.recordings[0]).toEqual({ recording: "a1", happens_at: "0:12", visit_ends_at: "0:20", steps: ["0:00 Opened /checkout", "0:11 Clicked “Pay” (button)", `0:12 JavaScript error: "${MSG} (app.js:12)"`, "0:20 Left the page"] });
  });

  it("at most eight, errors first with room for clicks; never one that is cosmetic or a dead click seen once", () => {
    const e = (kind: string, i: number, over: Partial<Evidence> = {}): Evidence => ({ key: `${kind}${i}`, kind, what: `w${i}`, page: "/", impact: "breaks", visits: 3, of: 9, times: 3, left: 0, again: 0, on: 0, recs: [{ rec: "a", at: 0 }], ...over });
    const errors = Array.from({ length: 12 }, (_, i) => e("js-error", i));
    const clicks = Array.from({ length: 5 }, (_, i) => e("rage-click", i, { impact: "slows" }));
    const got = candidates([...errors, ...clicks, e("dead-click", 1, { visits: 1 }), e("js-error", 99, { impact: "cosmetic" })]);
    expect(got).toHaveLength(MAX_CHECKED);
    expect(got.map((x) => x.kind)).toEqual([...Array(5).fill("js-error"), ...Array(3).fill("rage-click")]);
    expect(candidates(errors)).toHaveLength(MAX_CHECKED);
    expect(candidates([...errors, clicks[0]!]).map((x) => x.kind).filter((k) => k === "js-error")).toHaveLength(7);
    expect(candidates([e("dead-click", 1, { visits: 1 }), e("js-error", 99, { impact: "cosmetic" })])).toEqual([]);
  });

  it("one long visit gives the lines around the moment, not its first ones", () => {
    const steps = Array.from({ length: 60 }, (_, i) => ({ t: i * 1000, k: "click", s: `Step ${i}` }));
    const r = row("x", { steps, problems: [{ t: 40_000, p: 0, r: "/checkout", k: "error", s: MSG, n: 1 }] });
    const [p] = problemsToCheck(evidenceOf([r]), stories([r])) as any[];
    expect(p.recordings[0].steps).toHaveLength(12);
    expect(p.recordings[0].steps).toContain("0:40 Step 40");
  });
});

describe("Cluks checks problems: what is kept of its answer", () => {
  const asked = candidates(evidenceOf(ROWS));

  it("keeps an answer about a problem it was asked about, with the evidence's own numbers", () => {
    const [c, ...rest] = parseChecked([REAL, { ...REAL, verdict: "cosmetic" }, { ...REAL, id: "p9" }, { ...REAL, id: "nope" }, null], asked);
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ key: KEY, verdict: "real", seen: REAL.experienced, cost: REAL.cost, fix: REAL.fix, visits: 2, of: ROWS.length, left: 2, again: 0 });
    expect(c!.recs[0]!.rec).toBe("a1");
  });

  it("“real” needs a recording that shows it, one it was given for that problem", () => {
    expect(parseChecked([{ ...REAL, recordings: [] }], asked)[0]!.verdict).toBe("unclear");
    expect(parseChecked([{ ...REAL, recordings: ["d1", "zzz"] }], asked)[0]!.verdict).toBe("unclear");
    expect(parseChecked([{ ...REAL, verdict: "certain" }], asked)[0]!.verdict).toBe("unclear");
    expect(parseChecked([{ ...REAL, recordings: ["a2"] }], asked)[0]).toMatchObject({ verdict: "real", recs: [{ rec: "a2" }, { rec: "a1" }] });
  });

  it("a cost with money or a number that was never measured is dropped", () => {
    const e = { ...asked[0]!, visits: 9, of: 41, left: 4, times: 12, again: 2, on: 3 };
    expect(onlyNumbersOf("4 of the 9 visitors who hit it on /checkout left within 30 seconds.", e)).toBe(true);
    expect(onlyNumbersOf("44% of them left right after.", e)).toBe(true);
    expect(onlyNumbersOf("22 percent of all visits met it.", e)).toBe(true);
    expect(onlyNumbersOf("You lose about 15 orders a week.", e)).toBe(false);
    expect(onlyNumbersOf("Each one is $4 lost.", e)).toBe(false);
    expect(onlyNumbersOf("90% of them left.", e)).toBe(false);
    expect(parseChecked([{ ...REAL, cost: "It costs 1,200 dollars a month." }], asked)[0]!.cost).toBe("");
    expect(parseChecked([{ ...REAL, experienced: "It broke — twice.  Then\nleft." }], asked)[0]!.seen).toBe("It broke, twice. Then left.");
  });
});

describe("Cluks checks problems: what a reader gets", () => {
  const list = evidenceOf(ROWS);
  const checked = (o: object) => parseChecked([{ ...REAL, ...o }], candidates(list));
  const kept = new Set(ROWS.map((r) => r.rec));

  it("no verdict, no word of Cluks; clicks that do nothing are listed only when it says they are real", () => {
    const plain = recordedProblems(list, [], { fix: true, kept });
    expect(plain.problems.map((p) => [p.title, p.checked])).toEqual([[MSG, undefined]]);
    const both = recordedProblems(list, parseChecked([REAL, { ...REAL, id: "p2", recordings: ["d1"], cost: "" }], candidates(list)), { fix: true, kept });
    expect(both.problems.map((p) => p.title)).toEqual([MSG, "Clicks on “Estimated shipping” do nothing"]);
  });

  it("an error it calls cosmetic is cosmetic; a finding keeps its kind's group", () => {
    expect(recordedProblems(list, checked({ verdict: "cosmetic" }), { fix: true, kept }).problems[0]!.impact).toBe("cosmetic");
    const f = evidenceOf([row("f", { problems: [{ t: 1, p: 0, r: "/checkout", k: "finding", s: "Stale response: GET /x", d: "stale", n: 1 }] })]);
    expect(recordedProblems(f, parseChecked([{ ...REAL, verdict: "cosmetic" }], f), { fix: true, kept }).problems[0]!.impact).toBe("breaks");
  });

  it("no fix for a plan that does not show how to fix problems", () => {
    expect(recordedProblems(list, checked({}), { fix: true, kept }).problems[0]!.checked!.fix).toBe(REAL.fix);
    expect(JSON.stringify(recordedProblems(list, checked({}), { fix: false, kept }))).not.toContain(REAL.fix);
  });

  it("opens a recording that is still there", () => {
    const c = parseChecked([{ ...REAL, recordings: ["a2"] }], candidates(list));
    expect(recordedProblems(list, c, { fix: true, kept }).problems[0]!.recs[0]!.rec).toBe("a2");
    expect(recordedProblems(list.map((e) => ({ ...e, recs: [{ rec: "a1", at: 5 }] })), c, { fix: true, kept: new Set(["a1"]) }).problems[0]!.recs).toEqual([{ rec: "a1", at: expect.any(Number) }]);
  });
});

describe("Cluks checks problems: the run, the kept row and the route", () => {
  afterEach(() => vi.unstubAllGlobals());
  const KEYED = { OPENAI_API_KEY: "sk-test-not-a-real-key" } as never;
  const put = async (w: ReturnType<typeof setup>, token: string, rows: InsightRow[], at = new Date().toISOString()) => {
    for (const r of rows) {
      await w.env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, ?, '2026-12', ?, ?, 'desktop', ?, ?, ?)").bind(token, r.rec, r.started, at, r.dur_ms, r.pages, r.clicks).run();
      await w.env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").bind(token, r.rec, at, at, r.story).run();
    }
  };

  it("is one more list in the same single call", async () => {
    const sent: string[] = [];
    const got = await runInsights({ OPENAI_API_KEY: "k" }, async (_u, i) => { sent.push(String(i!.body)); return reply(answer([REAL])); }, ROWS, asking());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("problems_to_check");
    expect(sent[0]).toContain("left_within_30_seconds");
    expect(got!.checked).toMatchObject([{ key: KEY, verdict: "real" }]);
    // an answer with no such list (an older kept copy, a model that left it out) checked nothing
    expect((await runInsights({ OPENAI_API_KEY: "k" }, async () => reply({ headline: "h", intro: "i", suggestions: [] }), ROWS, asking()))!.checked).toEqual([]);
  });

  it("keeps the verdicts with the suggestions; the suggestions' own answer does not carry them", async () => {
    const w = setup(KEYED);
    const me = await signedIn(w.env, "ada@example.com");
    const app = await createApp(w.env, me.cookie, "Shop");
    await put(w, app.token, ROWS);
    const now = new Date();
    const f = async () => reply(answer([REAL]));
    for (const refresh of [false, false]) {
      const out = await insightsFor(w.env.DB as never, w.env as never, f, now, app.token, refresh, { id: me.account.id, runs: `insights:${me.account.id}`, share: "unverified" });
      expect(out).toMatchObject({ ok: true, headline: "h" });
      expect(JSON.stringify(out)).not.toContain(REAL.fix);
    }
    const later = await recordedFor(w.env.DB as never, new Date(now.getTime() + 3.6e6), app.token, 7, { fix: true });
    expect(later).toMatchObject({ visits: ROWS.length, days: 7, checkedAt: now.toISOString(), more: 0 });
    expect(later.problems[0]).toMatchObject({ kind: "js-error", title: MSG, page: "/checkout", visits: 2, left: 2, impact: "breaks", checked: { verdict: "real", seen: REAL.experienced, fix: REAL.fix } });
    // a verdict from more than a week ago is not shown: the evidence alone
    const old = await recordedFor(w.env.DB as never, new Date(now.getTime() + 8 * 864e5), app.token, 30, { fix: true });
    expect(old.checkedAt).toBeNull();
    expect(old.problems[0]!.checked).toBeUndefined();
  });

  it("an app with no recordings, or too few for Cluks, is never said to be checked", async () => {
    const w = setup(KEYED);
    const me = await signedIn(w.env, "ada@example.com");
    const app = await createApp(w.env, me.cookie, "Shop");
    const none = await recordedFor(w.env.DB as never, new Date(), app.token, 30, { fix: true });
    expect(none).toEqual({ visits: 0, days: 30, checkedAt: null, problems: [], more: 0 });
    await put(w, app.token, ROWS.slice(0, 3));
    let asked = 0;
    const f = async () => { asked++; return reply(answer([REAL])); };
    await insightSweep(w.env as never, f, new Date());
    await insightsFor(w.env.DB as never, w.env as never, f, new Date(), app.token, true, { id: me.account.id, runs: `insights:${me.account.id}`, share: "unverified" });
    const few = await recordedFor(w.env.DB as never, new Date(), app.token, 30, { fix: true });
    expect(asked).toBe(0);
    expect(few.problems).toHaveLength(1);
    expect(few.problems[0]!.checked).toBeUndefined();
  });

  it("the route: for anyone who may read the app, no model call, the range's own days", async () => {
    let asked = 0;
    vi.stubGlobal("fetch", async () => { asked++; return reply(answer([])); });
    const w = setup(KEYED);
    const me = await signedIn(w.env, "ada@example.com");
    const other = await signedIn(w.env, "bob@example.com");
    const app = await createApp(w.env, me.cookie, "Shop");
    await put(w, app.token, ROWS);
    const path = `/api/account/projects/${app.id}/cluks/problems`;
    expect((await call(w.env, "GET", path)).status).toBe(401);
    expect((await call(w.env, "GET", path, { cookie: other.cookie })).status).toBe(404);
    expect((await call(w.env, "POST", path, { cookie: me.cookie, body: {} })).status).toBe(405);
    const r = (await (await call(w.env, "GET", `${path}?range=7d`, { cookie: me.cookie })).json()) as any;
    expect(r).toMatchObject({ ok: true, days: 7, visits: ROWS.length, checkedAt: null });
    expect(r.problems.map((p: any) => p.title)).toEqual([MSG]);
    for (const q of ["?range=constructor", "?range=1y", ""]) expect(((await (await call(w.env, "GET", path + q, { cookie: me.cookie })).json()) as any).days).toBe(30);
    expect(asked).toBe(0);
  });
});
