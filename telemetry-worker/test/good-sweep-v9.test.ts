// Good news by email (src/report-sweep.ts, src/report.ts) on plans.json version 9's plans (test/fixtures/plans-v9.json):
// its Free has no visitor analytics, so nothing of visits, purchases or sources is told there, by the
// short email or by the report. Version 10's Free has them (test/good-sweep.test.ts).
import { describe, expect, it, vi } from "vitest";
import { renderReport } from "../src/report-email.js";
import { ACCOUNT_REPORT_COLUMNS, buildReport, type AccountRow, type EmailMessage } from "../src/report.js";
import { reportSweep } from "../src/report-sweep.js";
import { confirmMailbox, createApp, sendBatch, setNow, setup, signedIn } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const T = new Date("2026-10-13T15:00:00Z");
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;

async function world() {
  setNow(T);
  const sent: EmailMessage[] = [];
  const w = setup({ EMAIL: { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; } }, INTEGRATIONS_KEY: KEY });
  const { cookie, account } = await signedIn(w.env);
  confirmMailbox(w.sql, account.id);
  sent.length = 0;
  let n = 0;
  const add = async (name: string) => {
    const app = await createApp(w.env, cookie, name);
    await sendBatch(w.env, app.token, [{ t: "session", seq: 0, at: 0, host: "shop.example", route: "/", effectiveMode: "observe" }]);
    w.sql.db.prepare("UPDATE projects SET wins = ? WHERE id = ?").run(JSON.stringify({ pages: [{ kind: "purchase", step: "/thank-you" }], no: [] }), app.id);
    w.sql.db.prepare("INSERT INTO visits (token, visit_hash, started, updated, entry, exit, pages, routes, source, country, again) VALUES (?, ?, ?, ?, '/', '/', 2, '\t/\t\t/thank-you\t', 'chatgpt.com', 'CA', 0)").run(app.token, String(++n).padStart(16, "0"), T.toISOString(), T.toISOString());
    return app;
  };
  w.sql.db.prepare("UPDATE accounts SET report_next = '2026-10-20T13:00:00.000Z' WHERE id = ?").run(account.id);
  const pay = (id: string) => w.sql.db.prepare("UPDATE projects SET comp_until = '2027-06-01T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(id);
  const row = () => w.sql.db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).get(account.id) as unknown as AccountRow;
  return { ...w, sent, account, add, pay, row };
}

describe("good news on a plan without visitor analytics", () => {
  it("no email, and it is not marked as told; the report says nothing of visits", async () => {
    const w = await world();
    const app = await w.add("Shop");
    expect(await reportSweep(w.env, new Date(T.getTime() + 60_000), noModel)).toEqual({ reports: 0, alerts: 0 });
    expect(w.sent).toEqual([]);
    expect(w.sql.rows("SELECT rule FROM milestones WHERE project_id = ? AND sent IS NULL ORDER BY rule", app.id).map((r) => r.rule)).toEqual(["purchase:1", "source:ChatGPT"]);
    const r = (await buildReport(w.env, w.row(), { kind: "report", now: T, model: false, fetch: noModel }))!.report;
    expect(r.apps[0]).toMatchObject({ analytics: false, good: { line: null, items: [] } });
    const m = renderReport(r);
    expect(m.subject).toBe("GenClass daily report, Shop: all clear");
    expect(`${m.subject}${m.html}${m.text}`).not.toMatch(/first purchase|ChatGPT|Canada|1 visit/);
    // the same app on a plan that has them
    w.pay(app.id);
    expect(await reportSweep(w.env, new Date(T.getTime() + 3_600_000), noModel)).toMatchObject({ good: 1 });
    expect(w.sent[0]!.subject).toBe("Shop: your first purchase and 1 more");
  });
});
