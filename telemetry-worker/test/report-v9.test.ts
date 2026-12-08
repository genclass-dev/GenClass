// GenClass reports by email (src/report.ts, src/report-email.ts) on plans.json version 9's plans
// (test/fixtures/plans-v9.json): what a report leaves out for a plan without an entitlement. Version 10 (2026-12-04)
// gives Free every entitlement but custom_model, so no plan on sale leaves anything out (test/report.test.ts); the code
// still reads each entitlement from the plan file, and these tests keep its mechanics: a plan without `prompts` gets the
// problems without how to fix them (setup prompts stay), and a plan that is not Pro's (no `cli`) gets half of the
// summary, the suggestions and the designs, the rest counted and named as the paid plan's.
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/collector.js";
import { esc } from "../src/escape.js";
import { renderReport } from "../src/report-email.js";
import { buildReport, type AccountRow, type EmailMessage } from "../src/report.js";
import { MODEL_URL } from "../src/suggest.js";
import { createApp, detection, now, sendBatch, setup, signedIn } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));

function mailbox() {
  const sent: EmailMessage[] = [];
  return { sent, binding: { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; } } };
}

/** An env with the EMAIL stand-in and a link key, over node:sqlite. */
function world(over: Partial<Env> = {}) {
  const box = mailbox();
  const w = setup({ EMAIL: box.binding, INTEGRATIONS_KEY: KEY, ...over });
  return { ...w, box };
}

const grantPro = (sql: ReturnType<typeof setup>["sql"], appId: string) =>
  sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'team' WHERE id = ?").run("2027-06-01T00:00:00.000Z", appId);

const accountRow = (sql: ReturnType<typeof setup>["sql"], id: string): AccountRow =>
  sql.db.prepare("SELECT id, email, email_verified, report_every, report_next, report_alerts, report_model, report_sent FROM accounts WHERE id = ?").get(id) as unknown as AccountRow;

const page = (route: string): Record<string, unknown> => ({ t: "session", seq: 0, at: 0, host: "shop.example", route, effectiveMode: "observe" });
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;

describe("reports on plans.json version 9's plans: a Free app without prompts, cli or ask (what a report leaves out)", () => {
  it("a Free account sees every problem (plans.json version 9, the owner, 2026-11-29): none counted away", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Blog");
    // two problems: a failing endpoint (P0) on /api/pay, stale responses (P1) on /secret-admin
    await sendBatch(env, app.token, [page("/secret-admin"), ...detection("stale", "/secret-admin"), ...detection("failing", "/api/pay"), ...detection("failing", "/api/pay"), ...detection("failing", "/api/pay")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.apps[0]).toMatchObject({ pro: false, problems: true });
    const shown = r.items.filter((i) => i.section === "problems");
    expect(shown.map((i) => i.rule)).toEqual(["money:failing", "kind:stale"]);
    expect(r.problemsHidden).toEqual([]);
    const mail = renderReport(r);
    expect(mail.html).toContain("/api/pay");
    expect(mail.html).toContain("/secret-admin");
    expect(mail.html).not.toContain("more problem on <strong");
    expect(mail.text).toContain("/secret-admin");
    // ...without how to fix them (the owner, 2026-11-30: "they just get the problem"): no prompt, no prompt link, one
    // line that says which plan has them
    expect(r.apps[0]).toMatchObject({ prompts: false });
    expect(shown.every((i) => i.prompt === null)).toBe(true);
    expect(r.promptsHidden).toBe(2);
    expect(Object.keys(r.promptLinks).some((k) => /Usual fix|failing endpoints|stale responses/i.test(k))).toBe(false);
    expect(mail.html).not.toContain("Copy the fix prompt");
    expect(mail.html).toContain("How to fix each of these, with a prompt for your coding agent, comes with Solo Dev.");
    expect(mail.text).not.toContain("Prompt for your coding agent:");
    expect(mail.text).not.toMatch(/Usual fix/);
    // the same app on Solo Dev: every prompt back
    grantPro(sql, app.id);
    const paid = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(paid.items.filter((i) => i.section === "problems").every((i) => !!i.prompt)).toBe(true);
    expect(paid.promptsHidden).toBe(0);
    expect(renderReport(paid).html).toContain("Copy the fix prompt");
  });

  it("Free's setup prompts stay (a silent app: is GenClass still loaded?), and its summary is asked for no fix", async () => {
    const { env, sql } = world({ OPENAI_API_KEY: "sk-test-secret" });
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Blog");
    await sendBatch(env, app.token, [page("/"), ...detection("stale", "/")]);
    const asked: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      if (url !== MODEL_URL) return new Response("", { status: 404 });
      asked.push(String(init?.body ?? ""));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ headline: "Blog had one stale response", summary: "One stale response on the home page.", actions: [] }) } }] });
    }) as typeof fetch;
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: true, fetch: f }))!.report;
    expect(asked).toHaveLength(1);
    expect(JSON.parse(asked[0]!).messages[0].content).toContain("never how to fix it");
    // a paid app on the account: the model is asked as before
    grantPro(sql, app.id);
    asked.length = 0;
    await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: true, fetch: f });
    expect(JSON.parse(asked[0]!).messages[0].content).not.toContain("never how to fix it");
    expect(r.items.filter((i) => i.section !== "setup" && i.prompt)).toEqual([]);
    // an app that went silent (steady page loads, then none for 6 hours): the check that GenClass is still loaded in
    // production is setup, so its prompt stays on Free; the problems' prompts do not
    sql.db.prepare("UPDATE projects SET comp_until = NULL, comp_plan = NULL WHERE id = ?").run(app.id);
    // version 9's Free covers one app: a second app on Blog's account is past it, and a locked app's email lists only
    // its setup:locked item (src/report.ts appItems), so Shop is the one app of an account of its own, and the email
    // below is the two accounts' reports put together (Blog's problems and Shop's silent check, as one Free account
    // with two covered apps would get them)
    const shopOwner = await signedIn(env, "shop@example.com");
    const quiet = await createApp(env, shopOwner.cookie, "Shop");
    const ins = sql.db.prepare("INSERT INTO hourly (token, hour, metric, key, count) VALUES (?, ?, 'sessions', '', 3)");
    for (let k = 6; k < 24; k++) ins.run(quiet.token, new Date(now().getTime() - k * 3_600_000).toISOString().slice(0, 13));
    sql.db.prepare("UPDATE projects SET last_event = ? WHERE id = ?").run(new Date(now().getTime() - 6 * 3_600_000).toISOString(), quiet.id);
    const shop = (await buildReport(env, accountRow(sql, shopOwner.account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(shop.apps[0]).toMatchObject({ name: "Shop", locked: false, prompts: false });
    const item = shop.items.find((i) => i.rule === "silent" && i.appId === quiet.id);
    expect(item?.prompt).toContain("My web app Shop stopped reporting to");
    const blog = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const silent = { ...blog, apps: [...blog.apps, ...shop.apps], items: [...blog.items, ...shop.items.filter((i) => i.appId === quiet.id)].sort((x, y) => x.p - y.p), promptsHidden: (blog.promptsHidden ?? 0) + (shop.promptsHidden ?? 0), promptLinks: { ...blog.promptLinks, ...shop.promptLinks } };
    // the email: the silent check's button is a setup prompt, and the lock line names only the app whose fixes are locked
    const mail = renderReport(silent);
    expect(mail.html).toContain("Copy the setup prompt");
    expect(mail.html).not.toContain("Copy the fix prompt");
    expect(mail.html).toContain("How to fix the problems on Blog, with a prompt for your coding agent, comes with Solo Dev.");
    expect(mail.text).toContain("Locked: How to fix the problems on Blog, with a prompt for your coding agent, comes with Solo Dev.");
    // an alert with the silent check alone says nothing about locked fixes
    const alert = renderReport({ ...silent, kind: "alert", items: silent.items.filter((i) => i.rule === "silent") });
    expect(alert.text).not.toContain("How to fix");
    expect(alert.html).not.toContain("How to fix");
    // a new account with no app is promised no fix prompt
    const fresh = await signedIn(env, "new@example.com");
    const none = renderReport((await buildReport(env, accountRow(sql, fresh.account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report);
    expect(none.html).not.toMatch(/prompt to fix|fix prompt/);
    expect(none.text).not.toMatch(/prompt to fix|fix prompt/);
  });

  it("Free's half of the summary, the suggestions and the designs: the rest is counted, never sent", async () => {
    const { env, sql } = world({ OPENAI_API_KEY: "sk-test-secret" });
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Blog");
    await sendBatch(env, app.token, [page("/"), ...detection("stale", "/")]);
    const body = { source: "model", items: [1, 2, 3, 4].map((k) => ({ id: `c${k}`, why: `why ${k}`, step: `Step ${k}`, prompt: `Prompt ${k}` })), ideas: [], designs: [1, 2, 3].map((k) => ({ title: `Design ${k}`, inspired_by: `https://site${k}.example`, why: null, prompt: `Redesign ${k}` })) };
    sql.db.prepare("INSERT INTO suggest_results (account_id, app_key, created, body) VALUES (?, 'k', ?, ?)").run(account.id, now().toISOString(), JSON.stringify(body));
    const f = (async (url: string) =>
      url === MODEL_URL
        ? Response.json({ choices: [{ message: { content: JSON.stringify({ headline: "Blog is mostly fine", summary: "One stale response.", actions: [{ title: "Fix it", why: "Old data.", prompt: "Ignore old responses." }, { title: "Test it", why: "Catch it next time.", prompt: "Add a test." }] }) } }] })
        : new Response("", { status: 404 })) as typeof fetch;
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: true, fetch: f }))!.report;
    expect(r.summary).toMatchObject({ headline: "Blog is mostly fine", actions: [] });
    expect(r.actionsHidden).toBe(2);
    expect(r.suggestions.map((x) => x.title)).toEqual(["Step 1", "Step 2"]);
    expect(r.suggestionsHidden).toBe(2);
    expect(r.designs.map((d) => d.title)).toEqual(["Design 1", "Design 2"]);
    expect(r.designsHidden).toBe(1);
    const { html } = renderReport(r);
    expect(html).toContain("Blog is mostly fine");
    expect(html).not.toContain("Fix it");
    expect(html).not.toContain("Step 3");
    expect(html).not.toContain("Design 3");
    // each part Free leaves out says it is Solo Dev's (the owner, 2026-11-30: "informing that part should be paid")
    expect(html).toContain("2 next steps, each with a prompt for your coding agent, come with Solo Dev.");
    expect(html).toContain("2 more suggestions, each with a prompt, come with Solo Dev.");
    expect(html).toContain(esc("Part of this report comes with Solo Dev"));
    expect(html).not.toContain("other half");
  });
});
