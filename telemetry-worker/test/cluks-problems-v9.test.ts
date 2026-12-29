// The problems recordings show on plans.json version 9's plans (test/fixtures/plans-v9.json): a plan without the
// entitlement `prompts` reads what broke and what visitors did, and never how to fix it (src/cluks-insights.ts).
import { expect, it, vi } from "vitest";
import { renderReport } from "../src/report-email.js";
import { buildReport, type AccountRow } from "../src/report.js";
import { call, createApp, now, resetClock, sendBatch, setup, signedIn } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

it("a plan without prompts gets the verdict and the evidence, and no fix; one with them gets the fix", async () => {
  resetClock();
  const w = setup();
  const me = await signedIn(w.env, "ada@example.com");
  const app = await createApp(w.env, me.cookie, "Shop");
  await sendBatch(w.env, app.token, [{ t: "session", seq: 0, at: 0, host: "shop.example", route: "/", effectiveMode: "observe" }]);
  const at = now().toISOString();
  const story = { v: 2, chunks: 1, ms: 20_000, pages: [{ i: 0, t: 0, ms: 20_000, route: "/checkout" }], steps: [], clicks: [], problems: [{ t: 12_000, p: 0, r: "/checkout", k: "error", s: "TypeError: x", n: 1 }] };
  await w.env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, 'a1', '2026-12', ?, ?, 'desktop', 20000, 1, 1)").bind(app.token, at, at).run();
  await w.env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, 'a1', ?, ?, ?)").bind(app.token, at, at, JSON.stringify(story)).run();
  const checked = [{ key: "js-error|/checkout|TypeError: x", verdict: "real", seen: "Pay did nothing.", cost: "1 of 1 visit left.", fix: "Guard the null.", visits: 1, of: 12, left: 1, again: 0, recs: [{ rec: "a1", at: 12_000 }] }];
  await w.env.DB!.prepare("INSERT INTO cluks_insights (token, made, visits, result) VALUES (?, ?, 12, ?)").bind(app.token, at, JSON.stringify({ headline: "", intro: "", suggestions: [], v: 3, visits: 12, checked })).run();
  const read = async () => (await (await call(w.env, "GET", `/api/account/projects/${app.id}/cluks/problems?range=7d`, { cookie: me.cookie })).json()) as any;
  // the email report reads the same (src/report.ts): what broke and what it cost, and no word on how to fix it
  const mail = async () => {
    const a = w.sql.db.prepare("SELECT id, email, email_verified, report_every, report_next, report_alerts, report_model, report_sent FROM accounts WHERE id = ?").get(me.account.id) as unknown as AccountRow;
    const r = (await buildReport(w.env, a, { kind: "report", now: now(), model: false, fetch: (async () => new Response("{}", { status: 500 })) as typeof fetch }))!.report;
    return { r, ...renderReport(r) };
  };
  const plain = await mail();
  expect(plain.r.items.find((i) => i.rule.startsWith("recorded:"))).toMatchObject({ p: 1, checked: true, prompt: null, fixLocked: true });
  expect(plain.html).toContain("Pay did nothing.");
  for (const out of [plain.html, plain.text.replace(/\s+/g, " "), JSON.stringify(plain.r)]) expect(out).not.toMatch(/Guard the null|Where to start|Copy the fix prompt/);
  const free = await read();
  expect(free.problems[0]).toMatchObject({ title: "TypeError: x", checked: { verdict: "real", seen: "Pay did nothing.", visits: 1, of: 12, left: 1 } });
  expect(JSON.stringify(free)).not.toContain("Guard the null.");
  w.sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'team' WHERE id = ?").run("2027-06-01T00:00:00.000Z", app.id);
  expect((await read()).problems[0].checked.fix).toBe("Guard the null.");
  expect((await mail()).text.replace(/\s+/g, " ")).toContain("Where to start, says Cluks: \"Guard the null.\"");
});
