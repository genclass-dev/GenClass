// The problems limit's mechanics on plans.json version 9's plans (test/fixtures/plans-v9.json), where Free listed up to
// 5,000 problems a month per app (limits.problems_per_month, the owner's call of 2026-11-30: "make it so free shows
// 5000 errors only"). Version 10 (2026-12-04) gives no plan the limit (test/problems-limit.test.ts), but the code still
// reads it from any plan file that sets it: past it the dashboard and the email list the month's problems up to the day
// that took the month past (src/usage.ts limitProblems, src/dashboard.ts holdProblems). The totals and the series count
// every one, nothing is deleted, a plan without the limit lists them all, and the email says which parts are paid.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { esc } from "../src/escape.js";
import { resetOwnerCache } from "../src/paid.js";
import { FREE, PAID_PLANS, planById } from "../src/plans.js";
import { buildReport, type AccountRow } from "../src/report.js";
import { renderReport } from "../src/report-email.js";
import { problemUsage, resetUsageCache } from "../src/usage.js";
import { call, createApp, now, resetClock, setup, signedIn } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

const json = async (r: Promise<Response> | Response) => (await (await r).json()) as any;
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;
type Sql = ReturnType<typeof setup>["sql"];

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetUsageCache();
});

/** One day's counters for an app: the totals (key '') and their breakdowns, as ingest leaves them. */
function seed(sql: Sql, token: string, day: string, rows: [string, string, number][]) {
  const ins = sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, ?, ?, ?)");
  for (const [m, k, n] of rows) ins.run(token, day, m, k, n);
}

/**
 * October 2026 (the tests' clock is Oct 13): 3,000 double submits on Oct 8 and 1,500 measured scroll locks on Oct 10
 * (4,500, under 5,000), then 2,000 stale answers on Oct 12, which take the month to 6,500. September's 9,000 are
 * another month's.
 */
function month(sql: Sql, token: string) {
  seed(sql, token, "2026-09-30", [["detections", "", 9000], ["detect_diagnosis", "overload", 9000], ["detect_issue", "overload\t/feed", 9000]]);
  seed(sql, token, "2026-10-08", [["sessions", "", 400], ["detections", "", 3000], ["detect_diagnosis", "duplicate", 3000], ["detect_issue", "duplicate\t/checkout", 3000], ["detect_route", "/checkout", 3000]]);
  seed(sql, token, "2026-10-10", [["sessions", "", 300], ["checks", "", 1500], ["check_kind", "scroll-lock-stuck", 1500], ["check_issue", "scroll-lock-stuck\t/menu", 1500]]);
  seed(sql, token, "2026-10-12", [["sessions", "", 500], ["detections", "", 2000], ["detect_diagnosis", "stale", 2000], ["detect_issue", "stale\t/cart", 2000], ["detect_route", "/cart", 2000]]);
  const rec = sql.db.prepare("INSERT INTO recent (token, t, route, diagnosis, kind) VALUES (?, ?, ?, ?, 'detect')");
  rec.run(token, "2026-10-08T10:00:00.000Z", "/checkout", "duplicate");
  rec.run(token, "2026-10-12T10:00:00.000Z", "/cart", "stale");
}

const accountRow = (sql: Sql, id: string): AccountRow =>
  sql.db.prepare("SELECT id, email, email_verified, report_every, report_next, report_alerts, report_model, report_sent FROM accounts WHERE id = ?").get(id) as unknown as AccountRow;

describe("on plans.json version 9's plans: Free's 5,000 problems a month (a plan with limits.problems_per_month; src/usage.ts)", () => {
  it("version 9's file: Free lists 5,000 a month, every paid plan has no limit", () => {
    expect(FREE.limits.problems_per_month).toBe(5000);
    for (const p of PAID_PLANS) expect(p.limits.problems_per_month ?? null, p.id).toBeNull();
    expect(planById("enterprise")?.limits.problems_per_month ?? null).toBeNull();
  });

  it("problemUsage: this month's detections and measured checks, and the day that took the month past the limit", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    expect(await problemUsage(t.env.DB!, app.token, FREE, now())).toEqual({ used: 0, limit: 5000, from: null, shown: 0, resets: "2026-11-01T00:00:00.000Z" });
    month(t.sql, app.token);
    expect(await problemUsage(t.env.DB!, app.token, FREE, now())).toEqual({ used: 6500, limit: 5000, from: "2026-10-12", shown: 4500, resets: "2026-11-01T00:00:00.000Z" });
    // exactly at the limit is not past it
    t.sql.db.prepare("UPDATE daily SET count = 500 WHERE token = ? AND day = '2026-10-12' AND key = ''  AND metric = 'detections'").run(app.token);
    expect((await problemUsage(t.env.DB!, app.token, FREE, now())).from).toBeNull();
    // a plan without the limit counts the same and holds nothing
    t.sql.db.prepare("UPDATE daily SET count = 2000 WHERE token = ? AND day = '2026-10-12' AND key = '' AND metric = 'detections'").run(app.token);
    expect(await problemUsage(t.env.DB!, app.token, PAID_PLANS[0]!, now())).toMatchObject({ used: 6500, limit: null, from: null, shown: 6500 });
  });

  it("the dashboard: past 5,000 the lists stop at the day before the one that took it past; the totals count every one; Solo Dev lists them all", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    month(t.sql, app.token);
    const s = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    // every problem is counted
    expect(s.totals.detections + s.totals.checks).toBe(6500);
    expect(s.series.find((b: any) => b.bucket === "2026-10-12").detections).toBe(2000);
    // the lists hold the 4,500 found before Oct 12
    expect(s.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 3000 }]);
    expect(s.breakdowns.detect_diagnosis).toEqual([{ key: "duplicate", count: 3000 }]);
    expect(s.breakdowns.check_issue).toEqual([{ key: "scroll-lock-stuck\t/menu", count: 1500 }]);
    expect(s.distinct.detect_issue).toBe(1);
    expect(s.recent.map((r: any) => r.route)).toEqual(["/checkout"]);
    // Oct 12's bar keeps its height with one kind: how many, not which
    expect(s.typeSeries.find((b: any) => b.bucket === "2026-10-12").counts).toEqual({ problems: 2000 });
    expect(s.typeSeries.find((b: any) => b.bucket === "2026-10-08").counts).toEqual({ duplicate: 3000 });
    expect(s.locked.limit).toMatchObject({ limit: 5000, used: 6500, held: 2000, from: "2026-10-12", resets: "2026-11-01T00:00:00.000Z", plan: "Solo Dev", trial_days: 7 });
    expect(s.locked.problems).toBeUndefined();
    // the same app on Solo Dev: every list in full, nothing held
    t.sql.db.prepare("UPDATE projects SET comp_until = '2027-06-01T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(app.id);
    resetOwnerCache();
    const paid = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    expect(paid.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 3000 }, { key: "stale\t/cart", count: 2000 }]);
    expect(paid.recent.map((r: any) => r.route).sort()).toEqual(["/cart", "/checkout"]);
    expect(paid.locked?.limit).toBeUndefined();
  });

  it("an app's Sentry SDK errors count toward the 5,000 too, and past it their list keeps the kinds seen before", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Worker");
    seed(t.sql, app.token, "2026-10-08", [["errors", "", 4000], ["error_type", "TypeError", 4000], ["error_issue", "TypeError\tload (app.js)", 4000]]);
    seed(t.sql, app.token, "2026-10-12", [["errors", "", 2000], ["error_type", "KeyError", 1500], ["error_issue", "KeyError\tsave (db.py)", 1500], ["error_type", "TypeError", 500], ["error_issue", "TypeError\tload (app.js)", 500]]);
    const err = t.sql.db.prepare("INSERT INTO errors (token, type, place, message, level, first_seen, last_seen) VALUES (?, ?, ?, ?, 'error', ?, ?)");
    err.run(app.token, "TypeError", "load (app.js)", "x is undefined", "2026-10-08T09:00:00.000Z", "2026-10-12T11:00:00.000Z");
    err.run(app.token, "KeyError", "save (db.py)", "'id'", "2026-10-12T10:00:00.000Z", "2026-10-12T11:30:00.000Z");
    expect(await problemUsage(t.env.DB!, app.token, FREE, now())).toMatchObject({ used: 6000, from: "2026-10-12", shown: 4000 });
    const s = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    expect(s.totals.errors).toBe(6000);
    expect(s.errors.map((e: any) => [e.type, e.count])).toEqual([["TypeError", 4000]]);
    expect(s.breakdowns.error_issue).toEqual([{ key: "TypeError\tload (app.js)", count: 4000 }]);
    expect(s.locked.limit).toMatchObject({ used: 6000, held: 2000 });
  });

  it("under 5,000 nothing changes: every list in full and no lock", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    month(t.sql, app.token);
    t.sql.db.prepare("UPDATE daily SET count = 400 WHERE token = ? AND day = '2026-10-12' AND key = '' AND metric = 'detections'").run(app.token);
    const s = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    expect(s.breakdowns.detect_issue).toHaveLength(2);
    expect(s.locked?.limit).toBeUndefined();
  });

  it("the email: Free's held problems are counted and named as Solo Dev's, and every paid part says it comes with Solo Dev", async () => {
    const t = setup({ EMAIL: { async send() { return { messageId: "m1" }; } } as never });
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    month(t.sql, app.token);
    t.sql.db.prepare("UPDATE projects SET last_event = ? WHERE id = ?").run(now().toISOString(), app.id);
    // a weekly report reads the daily counters (a daily one reads the last 24 hours)
    t.sql.db.prepare("UPDATE accounts SET report_every = 'weekly' WHERE id = ?").run(a.account.id);
    const r = (await buildReport(t.env, accountRow(t.sql, a.account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.apps[0]).toMatchObject({ problems: true, pro: false, limit: { limit: 5000, held: 2000, from: "2026-10-12" } });
    // the held kind is not an item; the ones found before are
    expect(r.items.some((i) => i.rule === "kind:stale")).toBe(false);
    expect(r.items.some((i) => i.rule === "money:duplicate" || i.rule === "kind:duplicate")).toBe(true);
    const mail = renderReport(r);
    expect(mail.html).toContain(esc("Free lists up to 5,000 problems a month. 2,000 more problems on Shop since Oct 12, 2026 are counted, not listed: their pages and fix prompts come with Solo Dev."));
    expect(mail.html).toContain("Unlock with Solo Dev");
    expect(mail.html).toContain(esc("Part of this report comes with Solo Dev"));
    expect(mail.html).toContain(esc("Solo Dev adds how to fix each problem with a prompt for your coding agent, every problem past Free's 5,000 a month"));
    // Free gets the problem, never how to fix it (the owner, 2026-11-30): no fix prompt, no prompt link, no prompt text
    expect(r.items.filter((i) => i.section !== "setup" && i.prompt)).toEqual([]);
    expect(r.promptsHidden).toBeGreaterThan(0);
    expect(mail.html).not.toContain("Copy the fix prompt");
    expect(mail.html).not.toContain("/account/report/prompt");
    expect(mail.text).not.toContain("Prompt for your coding agent:");
    expect(mail.html).toContain(esc("How to fix each of these, with a prompt for your coding agent, comes with Solo Dev."));
    expect(mail.text).toContain("Locked: How to fix each of these, with a prompt for your coding agent, comes with Solo Dev.");
    expect(mail.html).not.toContain("other half");
    expect(mail.text).toContain("Locked: Free lists up to 5,000 problems a month. 2,000 more problems on Shop since Oct 12, 2026 are counted, not listed. Their pages and fix prompts: with Solo Dev.");
    expect(mail.text).toContain("Part of this report comes with Solo Dev. It adds how to fix each problem with a prompt for your coding agent, every problem past Free's 5,000 a month");
  });
});
