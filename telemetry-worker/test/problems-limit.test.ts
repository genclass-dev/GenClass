// No plan limits the problems it lists since plans.json version 10 (2026-12-04, the owner: "keep pro limits on
// everything for the Free as well"): Free lists every problem, as Solo Dev did in version 9. Ingest and the counting
// never changed (src/usage.ts problemUsage), so a month past 5,000 is counted the same and nothing is held. The limit's
// mechanics, for a plan file that sets limits.problems_per_month, run on version 9's plans in
// test/problems-limit-v9.test.ts.
import { beforeEach, describe, expect, it } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { FREE, PLANS } from "../src/plans.js";
import { buildReport, type AccountRow } from "../src/report.js";
import { renderReport } from "../src/report-email.js";
import { problemUsage, resetUsageCache } from "../src/usage.js";
import { call, createApp, now, resetClock, setup, signedIn } from "./account-helpers.js";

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
 * October 2026 (the tests' clock is Oct 13): 3,000 double submits on Oct 8 and 1,500 measured scroll locks on Oct 10,
 * then 2,000 stale answers on Oct 12, which take the month to 6,500 (past version 9's 5,000). September's 9,000 are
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

describe("problems a month on plans.json version 10: no plan holds any (src/usage.ts)", () => {
  it("plans.json: no plan has limits.problems_per_month, Free included", () => {
    for (const p of PLANS) expect(p.limits.problems_per_month ?? null, p.id).toBeNull();
  });

  it("problemUsage: Free counts this month's detections and measured checks and holds nothing", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    expect(await problemUsage(t.env.DB!, app.token, FREE, now())).toEqual({ used: 0, limit: null, from: null, shown: 0, resets: "2026-11-01T00:00:00.000Z" });
    month(t.sql, app.token);
    expect(await problemUsage(t.env.DB!, app.token, FREE, now())).toEqual({ used: 6500, limit: null, from: null, shown: 6500, resets: "2026-11-01T00:00:00.000Z" });
  });

  it("the dashboard: a Free app past 5,000 in a month lists every problem, with no lock", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    month(t.sql, app.token);
    const s = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    expect(s.totals.detections + s.totals.checks).toBe(6500);
    expect(s.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 3000 }, { key: "stale\t/cart", count: 2000 }]);
    expect(s.breakdowns.check_issue).toEqual([{ key: "scroll-lock-stuck\t/menu", count: 1500 }]);
    expect(s.recent.map((r: any) => r.route).sort()).toEqual(["/cart", "/checkout"]);
    expect(s.typeSeries.find((b: any) => b.bucket === "2026-10-12").counts).toEqual({ stale: 2000 });
    expect(s.locked?.limit).toBeUndefined();
    expect(s.locked?.problems).toBeUndefined();
  });

  it("an app's Sentry SDK errors past 5,000 are listed in full on Free", async () => {
    const t = setup();
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Worker");
    seed(t.sql, app.token, "2026-10-08", [["errors", "", 4000], ["error_type", "TypeError", 4000], ["error_issue", "TypeError\tload (app.js)", 4000]]);
    seed(t.sql, app.token, "2026-10-12", [["errors", "", 2000], ["error_type", "KeyError", 1500], ["error_issue", "KeyError\tsave (db.py)", 1500], ["error_type", "TypeError", 500], ["error_issue", "TypeError\tload (app.js)", 500]]);
    const err = t.sql.db.prepare("INSERT INTO errors (token, type, place, message, level, first_seen, last_seen) VALUES (?, ?, ?, ?, 'error', ?, ?)");
    err.run(app.token, "TypeError", "load (app.js)", "x is undefined", "2026-10-08T09:00:00.000Z", "2026-10-12T11:00:00.000Z");
    err.run(app.token, "KeyError", "save (db.py)", "'id'", "2026-10-12T10:00:00.000Z", "2026-10-12T11:30:00.000Z");
    expect(await problemUsage(t.env.DB!, app.token, FREE, now())).toMatchObject({ used: 6000, from: null, shown: 6000 });
    const s = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    expect(s.totals.errors).toBe(6000);
    expect(s.errors.map((e: any) => e.type).sort()).toEqual(["KeyError", "TypeError"]);
    expect(s.locked?.limit).toBeUndefined();
  });

  it("the email: a Free app past 5,000 holds nothing, names no paid part and keeps its fix prompts", async () => {
    const t = setup({ EMAIL: { async send() { return { messageId: "m1" }; } } as never });
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    month(t.sql, app.token);
    t.sql.db.prepare("UPDATE projects SET last_event = ? WHERE id = ?").run(now().toISOString(), app.id);
    // a weekly report reads the daily counters (a daily one reads the last 24 hours)
    t.sql.db.prepare("UPDATE accounts SET report_every = 'weekly' WHERE id = ?").run(a.account.id);
    const r = (await buildReport(t.env, accountRow(t.sql, a.account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.apps[0]).toMatchObject({ problems: true, prompts: true, pro: true, limit: null });
    expect(r.items.some((i) => i.rule === "kind:stale")).toBe(true);
    expect(r.items.some((i) => i.rule === "money:duplicate" || i.rule === "kind:duplicate")).toBe(true);
    expect(r.promptsHidden ?? 0).toBe(0);
    const mail = renderReport(r);
    // the week happens to hold 5,000 detections (Oct 8 and 12), so the check is for the limit's words
    expect(mail.html).not.toContain("problems a month");
    expect(mail.text).not.toContain("counted, not listed");
    expect(mail.html).not.toContain("Part of this report comes with");
    expect(mail.text).not.toContain("Part of this report comes with");
    expect(mail.text).not.toContain("Locked:");
  });
});
