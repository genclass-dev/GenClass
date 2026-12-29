// The report email on a plan without the problem lists (entitlement problems false): Free until plans.json version 9
// (2026-11-29), kept here on a copy of version 8 (test/fixtures/plans-v8-free-totals.json) so the half view
// (src/report.ts problemsHidden, src/report-email.ts) stays covered for any plan file that leaves the lists out.
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/collector.js";
import { esc } from "../src/escape.js";
import { renderReport } from "../src/report-email.js";
import { buildReport, type AccountRow, type EmailMessage } from "../src/report.js";
import { createApp, detection, now, sendBatch, setup, signedIn } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v8-free-totals.json")).default }));

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));

function world(over: Partial<Env> = {}) {
  const sent: EmailMessage[] = [];
  const binding = { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; } };
  return setup({ EMAIL: binding, INTEGRATIONS_KEY: KEY, ...over });
}

const accountRow = (sql: ReturnType<typeof setup>["sql"], id: string): AccountRow =>
  sql.db.prepare("SELECT id, email, email_verified, report_every, report_next, report_alerts, report_model, report_sent FROM accounts WHERE id = ?").get(id) as unknown as AccountRow;

const page = (route: string): Record<string, unknown> => ({ t: "session", seq: 0, at: 0, host: "shop.example", route, effectiveMode: "observe" });
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;

describe("report email on a plan without the problem lists (plans.json version 8 Free)", () => {
  it("sees half: the first half of each app's problems, the rest counted with the upgrade (owner, 2026-11-14)", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Blog");
    // two problems: a failing endpoint (P0) on /api/pay, stale responses (P1) on /secret-admin
    await sendBatch(env, app.token, [page("/secret-admin"), ...detection("stale", "/secret-admin"), ...detection("failing", "/api/pay"), ...detection("failing", "/api/pay"), ...detection("failing", "/api/pay")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.apps[0]).toMatchObject({ pro: false, problems: false });
    const shown = r.items.filter((i) => i.section === "problems");
    expect(shown.map((i) => i.rule)).toEqual(["money:failing"]);
    expect(r.problemsHidden).toEqual([{ appId: app.id, app: "Blog", counts: { 0: 0, 1: 1, 2: 0 } }]);
    expect(r.upgrade).toMatchObject({ plan: "Solo Dev", trialDays: 7 });
    const mail = renderReport(r);
    expect(mail.html).toContain("/api/pay");
    expect(mail.html).not.toContain("/secret-admin");
    expect(mail.html).toContain(esc("Part of this report comes with Solo Dev"));
    expect(mail.html).toContain(esc("Solo Dev adds 1 more problem with its pages and fix prompts."));
    expect(mail.html).toContain("1 more problem on <strong");
    expect(mail.html).toContain("(1 important)");
    expect(mail.html).toContain("Start the 7-day free trial");
    expect(mail.text).toContain("Part of this report comes with Solo Dev. It adds 1 more problem with its pages and fix prompts.");
    expect(mail.text).not.toContain("/secret-admin");
  });
});
