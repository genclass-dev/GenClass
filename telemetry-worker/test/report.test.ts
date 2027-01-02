// GenClass reports by email (src/report.ts, src/report-email.ts, src/report-sweep.ts, src/report-routes.ts): the
// schedule, the priority rules, what a plan sees, the email, the hourly run (claims, alerts once a day, the cap), the
// settings routes, the signed links, and that the model gets numbers and never an email or a key.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/collector.js";
import type { Stats } from "../src/dashboard.js";
import { esc } from "../src/escape.js";
import { renderReport } from "../src/report-email.js";
import {
  accountToken,
  appItems,
  buildReport,
  CHECK_KINDS,
  claimSend,
  KINDS,
  MAX_APPS,
  nextSlot,
  PRIORITY_WORDS,
  promptSignature,
  setupOnly,
  setupReminderDue,
  showcaseFor,
  summaryFromAnswer,
  type AccountRow,
  type AppReport,
  type EmailMessage,
} from "../src/report.js";
import { reportSweep } from "../src/report-sweep.js";
import { MODEL_URL } from "../src/suggest.js";
import { fakeApp, fakeStats, NOW } from "./report-helpers.js";
import { call, cliToken, confirmMailbox, createApp, detection, now, resetClock, sendBatch, setNow, setPlan, setup, signedIn } from "./account-helpers.js";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));

/** What was sent: the reports, and apart from them the "confirm your address" a sign-up sends (test/report-confirm.test.ts). */
function mailbox() {
  const sent: EmailMessage[] = [], asked: EmailMessage[] = [];
  return { sent, asked, binding: { async send(m: EmailMessage) { (m.headers?.["X-GenClass-Report"] === "confirm" ? asked : sent).push(m); return { messageId: `m${sent.length}` }; } } };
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

const rules = (s: Stats, over: Partial<AppReport> = {}) => appItems(fakeApp(s, over), s, null, "https://genclass.dev", NOW).map((i) => `${i.p} ${i.rule}`);

beforeEach(() => resetClock());

describe("reports: the schedule", () => {
  it("gives each schedule its next slot, strictly after now", () => {
    const at = new Date("2026-11-13T09:30:00Z"); // a Friday
    expect(nextSlot(at, "hourly")).toBe("2026-11-13T10:00:00.000Z");
    expect(nextSlot(at, "daily")).toBe("2026-11-13T13:00:00.000Z");
    expect(nextSlot(new Date("2026-11-13T13:00:00Z"), "daily")).toBe("2026-11-14T13:00:00.000Z");
    expect(nextSlot(at, "weekly")).toBe("2026-11-16T13:00:00.000Z");
    expect(nextSlot(new Date("2026-11-16T13:00:00Z"), "weekly")).toBe("2026-11-23T13:00:00.000Z");
    expect(nextSlot(at, "monthly")).toBe("2026-12-01T13:00:00.000Z");
    expect(nextSlot(new Date("2026-12-31T23:59:00Z"), "monthly")).toBe("2027-01-01T13:00:00.000Z");
    expect(nextSlot(at, "off")).toBeNull();
  });

  it("shows three showcase sites a day, one of them 3D, a different set the next day", () => {
    const a = showcaseFor(NOW), b = showcaseFor(new Date(NOW.getTime() + 86_400_000));
    expect(a).toHaveLength(3);
    expect(a.filter((s) => s.three)).toHaveLength(1);
    expect(a.map((s) => s.site)).not.toEqual(b.map((s) => s.site));
    for (const s of a) expect(s.site).toMatch(/^https:\/\/[a-z0-9.-]+\.[a-z]+$/);
  });
});

describe("reports: the names and fixes are the dashboard's own", () => {
  const pages = readFileSync(new URL("../src/pages.ts", import.meta.url), "utf8");
  it("problem kinds", () => {
    for (const [k, v] of Object.entries(KINDS)) {
      expect(pages, k).toContain(`${k}: { name: "${v.name}"`);
      expect(pages, k).toContain(v.fix.replace(/\.$/, ""));
      expect(pages, k).toContain(v.what.replace(/\.$/, "").split(". ")[0]!);
    }
  });
  it("measured checks", () => {
    for (const [k, v] of Object.entries(CHECK_KINDS)) {
      expect(pages, k).toContain(`"${k}": { name: "${v.name}"`);
      expect(pages, k).toContain(v.fix.replace(/\.$/, ""));
    }
  });
});

describe("reports: the priority rules", () => {
  it("an endpoint failing 3 times is critical, once is important; a race on a payment page is critical", () => {
    expect(rules(fakeStats({ kinds: [["failing", "/api/items", 3]] }))).toContain("0 kind:failing");
    expect(rules(fakeStats({ kinds: [["failing", "/api/items", 1]] }))).toContain("1 kind:failing");
    expect(rules(fakeStats({ kinds: [["duplicate", "/checkout", 1]] }))).toContain("0 money:duplicate");
    expect(rules(fakeStats({ kinds: [["duplicate", "/search", 1]] }))).toContain("1 kind:duplicate");
    expect(rules(fakeStats({ kinds: [["stale", "/search", 2]] }))).toContain("1 kind:stale");
    expect(rules(fakeStats({ kinds: [["slow", "/search", 9]] }))).toContain("2 kind:slow");
  });

  it("a blank page is critical at once; a page that stops taking clicks from 3; invisible text is important; layout shifts are worth a look", () => {
    expect(rules(fakeStats({ checks: [["page-blank", "/", 1]] }))).toContain("0 check:page-blank");
    expect(rules(fakeStats({ checks: [["pointer-events-leak", "/", 3]] }))).toContain("0 check:pointer-events-leak");
    expect(rules(fakeStats({ checks: [["pointer-events-leak", "/", 2]] }))).toContain("1 check:pointer-events-leak");
    expect(rules(fakeStats({ checks: [["text-invisible", "/pricing", 4]] }))).toContain("1 check:text-invisible");
    expect(rules(fakeStats({ checks: [["layout-shift", "/", 40]] }))).toContain("2 check:layout-shift");
  });

  it("an app that went silent after steady traffic is critical; a quiet app is not", () => {
    const hours = [...Array.from({ length: 18 }, () => ({ sessions: 3 })), ...Array.from({ length: 6 }, () => ({ sessions: 0 }))];
    expect(rules(fakeStats({ hours }))).toContain("0 silent");
    const quiet = [...Array.from({ length: 18 }, () => ({ sessions: 1 })), ...Array.from({ length: 6 }, () => ({ sessions: 0 }))];
    expect(rules(fakeStats({ hours: quiet }))).not.toContain("0 silent");
    // a burst is not steady traffic: a small site's real day (30 of 38 loads in two hours while it was set up, then a
    // load every few hours) must not tell its owner the site went down
    const burst = [1, 0, 1, 1, 1, 0, 0, 0, 0, 14, 16, 1, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((sessions) => ({ sessions }));
    expect(rules(fakeStats({ hours: burst }))).not.toContain("0 silent");
  });

  it("neither rule on the hours counts pages on localhost: a developer's day that ends is no outage, their bugs no jump", () => {
    const day = (local: boolean) => fakeStats({ series: Array.from({ length: 24 }, (_, i) => ({ ...fakeStats().series[0]!, bucket: String(i), sessions: i < 18 ? 3 : 0, ...(local && i < 18 ? { local_sessions: 3 } : {}) })) });
    expect(rules(day(false))).toContain("0 silent");
    expect(rules(day(true))).not.toContain("0 silent");
    const jump = (local: boolean) => fakeStats({ series: Array.from({ length: 24 }, (_, i) => ({ ...fakeStats().series[0]!, bucket: String(i), sessions: 2, detections: i === 23 ? 12 : 0, checks: i === 23 ? 8 : 0, ...(local && i === 23 ? { local_detections: 12, local_checks: 8 } : {}) })) });
    expect(rules(jump(false))).toContain("0 spike");
    expect(rules(jump(true))).not.toContain("0 spike");
  });

  it("problems that jumped within the hour are critical; a steady level is not", () => {
    const spike = [...Array.from({ length: 22 }, () => ({ detections: 1 })), { detections: 12 }, { detections: 8 }];
    expect(rules(fakeStats({ hours: spike }))).toContain("0 spike");
    const steady = Array.from({ length: 24 }, () => ({ detections: 6 }));
    expect(rules(fakeStats({ hours: steady }))).not.toContain("0 spike");
  });

  it("an app with no data has only its setup item, with the setup prompt naming its key", () => {
    const s = fakeStats({ lastEvent: null, kinds: [["failing", "/x", 5]] });
    const items = appItems(fakeApp(s, { lastEvent: null }), s, null, "https://genclass.dev", NOW);
    expect(items.map((i) => i.rule)).toEqual(["setup:no-data"]);
    expect(items[0]!.prompt).toContain("gc_AAAAAAAAAAAAAAAAAAAAAA");
    expect(items[0]!.section).toBe("setup");
  });

  it("the recorded demo's estimate gives no problem, hour or traffic item, only setup; an app unconnected for two weeks is a reminder", () => {
    const hours = [...Array.from({ length: 22 }, () => ({ detections: 1 })), { detections: 30 }, { detections: 30 }];
    const demo = fakeStats({ demo: true, kinds: [["failing", "/", 40]], hours, totals: { sessions: 900 } });
    expect(rules(demo)).toEqual([]);
    const fresh = fakeStats({ lastEvent: null });
    expect(rules(fresh, { lastEvent: null, created: "2026-10-12T00:00:00.000Z" })).toEqual(["1 setup:no-data"]);
    expect(rules(fresh, { lastEvent: null, created: "2026-09-01T00:00:00.000Z" })).toEqual(["2 setup:no-data"]);
  });

  it("setup: no data for 3 days, the model failing to load; security: traffic that tripled, request storms", () => {
    const old = fakeStats({ lastEvent: "2026-10-09T00:00:00.000Z" });
    expect(rules(old, { lastEvent: old.lastEvent })).toContain("1 setup:stopped");
    expect(rules(fakeStats({ totals: { model_ready: 3, model_load_failed: 40 } }))).toContain("1 setup:model");
    const busy = fakeStats({ totals: { sessions: 900 }, previous: { sessions: 100, detections: 0, acted: 0, checks: 0, ix_views: 0, ix_sessions: 0 } });
    const items = appItems(fakeApp(busy), busy, null, "https://genclass.dev", NOW);
    expect(items.find((i) => i.rule === "traffic")).toMatchObject({ p: 1, section: "security" });
    const storm = appItems(fakeApp(fakeStats({ kinds: [["overload", "/feed", 30]] })), fakeStats({ kinds: [["overload", "/feed", 30]] }), null, "https://genclass.dev", NOW);
    expect(storm.find((i) => i.rule === "kind:overload")).toMatchObject({ p: 1, section: "security" });
  });
});

describe("reports: one account's report", () => {
  it("a Pro app's report lists its problems with pages and prompts; the email escapes what came from the site", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Shop <script>alert(1)</script>");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/checkout"), ...detection("duplicate", "/checkout"), ...detection("duplicate", "/checkout")]);
    const built = await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel });
    const r = built!.report;
    expect(r.items.find((i) => i.rule === "money:duplicate")).toMatchObject({ p: 0, pages: ["/checkout"] });
    const mail = renderReport(r);
    expect(mail.subject).toContain("1 critical");
    expect(mail.html).not.toContain("<script>alert(1)</script>");
    expect(mail.html).toContain("Shop &#60;script&#62;");
    expect(mail.html).toContain("/checkout");
    expect(mail.html).toContain("Website design");
    expect(mail.text).toContain("Prompt for your coding agent:");
    // every prompt has a signed link to the prompt page
    const prompt = r.items.find((i) => i.prompt)!.prompt!;
    expect(r.promptLinks[prompt]).toContain(`s=${await promptSignature(env, prompt)}`);
  });

  it("the email is short: a linked prompt is a button, never its text; one setup step on several apps is one row", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const shop = await createApp(env, cookie, "Shop");
    grantPro(sql, shop.id);
    for (const name of ["Blog", "Docs", "Admin"]) grantPro(sql, (await createApp(env, cookie, name)).id);
    await sendBatch(env, shop.token, [page("/cart"), ...detection("stale", "/cart"), ...detection("stale", "/cart")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const { html, text } = renderReport(r);
    const fix = r.items.find((i) => i.rule === "kind:stale")!.prompt!;
    expect(html).toContain("Copy the fix prompt");
    expect(html).not.toContain(fix.slice(0, 60));
    expect(text).toContain(fix.slice(0, 60));
    // three apps without data: one row that names them, a signed setup prompt per app
    const noData = r.items.filter((i) => i.rule === "setup:no-data");
    expect(noData).toHaveLength(3);
    expect(html.split("No page has reported to GenClass yet")).toHaveLength(2);
    expect(html).toContain("On Blog, Docs and Admin.");
    for (const i of noData) expect(html).toContain(esc(r.promptLinks[i.prompt!]!));
    expect(html.length).toBeLessThan(102_000);
  });

  it("before an app sends anything, the report is about that app: no generic ideas, what the next reports hold", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    grantPro(sql, (await createApp(env, cookie, "Harbor site")).id);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const { subject, html, text } = renderReport(r);
    expect(subject).toBe("Connect Harbor site to GenClass");
    expect(html).toContain("Harbor site is in your account, but GenClass has not had a page load from it yet.");
    expect(html).toContain("Your first report follows within a day.");
    for (const generic of ["Sites to learn from", "Website design", "Suggestions for your app", "Ideas before the data"]) expect(html).not.toContain(generic);
    expect(text).not.toContain("WEBSITE DESIGN");
    // once it has measured data, the ideas and the showcase come back
    await sendBatch(env, (sql.db.prepare("SELECT token FROM projects WHERE name = 'Harbor site'").get() as { token: string }).token, [page("/")]);
    const later = renderReport((await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report);
    expect(later.html).toContain("Sites to learn from");
    expect(later.html).not.toContain("Ideas before the data");
  });

  it("a reviewed pull request without an open finding is no good news: what is stored does not say whether its tests could be checked", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/cart")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const pr = (number: number, flagged: number, fresh: number, unchecked = 0) => ({ repo: "acme/shop", number, url: `https://github.com/acme/shop/pull/${number}`, flagged, fresh, unchecked, closed: false, updated: now().toISOString() });
    r.apps[0]!.prs = [pr(12, 0, 0), pr(13, 1, 1), pr(14, 2, 0, 1), pr(15, 0, 0, 1), pr(16, 0, 0, 2)];
    const { html, text } = renderReport(r);
    expect(html).toMatch(/acme\/shop#12<\/a>.{1,40}<span class="gc-i3" style="[^"]*">no open finding<\/span>/);
    expect(html).toContain("1 race flagged, 1 new</span>");
    expect(text).toContain("- acme/shop#12: no open finding https://github.com/acme/shop/pull/12\n- acme/shop#13: 1 race flagged https://github.com/acme/shop/pull/13\n- acme/shop#14: 2 races flagged https://github.com/acme/shop/pull/14\n");
    // an earlier finding the last run could not look at again is no closed one
    expect(html).toMatch(/acme\/shop#15<\/a>.{1,40}<span class="gc-i3" style="[^"]*">1 earlier finding not checked at the last commit<\/span>/);
    expect(text).toContain("- acme/shop#15: 1 earlier finding not checked at the last commit https://github.com/acme/shop/pull/15\n- acme/shop#16: 2 earlier findings not checked at the last commit https://github.com/acme/shop/pull/16\n");
    expect(html + text).not.toContain("nothing flagged");
  });

  it("without signed links a short prompt is printed and a long one is left to the text part", async () => {
    const { env, sql } = world({ INTEGRATIONS_KEY: undefined });
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/cart"), ...detection("stale", "/cart")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.promptLinks).toEqual({});
    const long = "Redesign the site. ".repeat(60);
    r.designs = [{ title: "Calm", inspired_by: "https://example.com", why: null, prompt: long } as (typeof r.designs)[number]];
    const { html, text } = renderReport(r);
    const fix = r.items.find((i) => i.rule === "kind:stale")!.prompt!;
    expect(html).toContain(fix.slice(0, 60));
    expect(html).not.toContain(long.slice(0, 200));
    expect(html).toContain("The full prompt is in the plain-text part of this email.");
    expect(text).toContain(long.trim().slice(0, 200));
  });

  // Version 10 (2026-12-04, the owner: "keep pro limits on everything for the Free as well"): Free has what Solo Dev had,
  // so its report leaves nothing out. What a report leaves out for a plan without an entitlement runs on version 9's
  // plans in test/report-v9.test.ts.
  it("a Free account sees every problem with how to fix it (plans.json version 10): nothing counted away, no upgrade box", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Blog");
    // two problems: a failing endpoint (P0) on /api/pay, stale responses (P1) on /secret-admin
    await sendBatch(env, app.token, [page("/secret-admin"), ...detection("stale", "/secret-admin"), ...detection("failing", "/api/pay"), ...detection("failing", "/api/pay"), ...detection("failing", "/api/pay")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.apps[0]).toMatchObject({ plan: "Free", pro: true, problems: true, prompts: true, locked: false });
    const shown = r.items.filter((i) => i.section === "problems");
    expect(shown.map((i) => i.rule)).toEqual(["money:failing", "kind:stale"]);
    expect(r.problemsHidden).toEqual([]);
    expect(shown.every((i) => !!i.prompt)).toBe(true);
    expect(r.promptsHidden).toBe(0);
    expect(r.upgrade).toBeNull();
    const mail = renderReport(r);
    expect(mail.html).toContain("/api/pay");
    expect(mail.html).toContain("/secret-admin");
    expect(mail.html).toContain("Copy the fix prompt");
    expect(mail.text).toContain("Prompt for your coding agent:");
    for (const out of ["comes with Solo Dev", "come with Solo Dev", "Part of this report comes with"]) {
      expect(mail.html).not.toContain(out);
      expect(mail.text).not.toContain(out);
    }
    expect(mail.text).not.toContain("Locked:");
  });

  it("Free's summary is asked for fixes like a paid plan's, and its setup prompts stay (a silent app)", async () => {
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
    expect(JSON.parse(asked[0]!).messages[0].content).not.toContain("never how to fix it");
    expect(r.items.find((i) => i.rule === "kind:stale")?.prompt).toBeTruthy();
    // an app that went silent (steady page loads, then none for 6 hours), Free's second app (Free covers 3)
    const quiet = await createApp(env, cookie, "Shop");
    const ins = sql.db.prepare("INSERT INTO hourly (token, hour, metric, key, count) VALUES (?, ?, 'sessions', '', 3)");
    for (let k = 6; k < 24; k++) ins.run(quiet.token, new Date(now().getTime() - k * 3_600_000).toISOString().slice(0, 13));
    sql.db.prepare("UPDATE projects SET last_event = ? WHERE id = ?").run(new Date(now().getTime() - 6 * 3_600_000).toISOString(), quiet.id);
    const silent = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(silent.apps.map((a) => [a.name, a.locked])).toEqual([["Blog", false], ["Shop", false]]);
    expect(silent.items.find((i) => i.rule === "silent" && i.appId === quiet.id)?.prompt).toContain("My web app Shop stopped reporting to");
    const mail = renderReport(silent);
    expect(mail.html).toContain("Copy the setup prompt");
    expect(mail.html).toContain("Copy the fix prompt");
    expect(mail.html).not.toContain("How to fix");
    expect(mail.text).not.toContain("Locked:");
  });

  it("Free gets the whole summary, every suggestion and design: nothing counted away", async () => {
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
    expect(r.summary?.actions.map((x) => x.title)).toEqual(["Fix it", "Test it"]);
    expect(r.actionsHidden).toBe(0);
    expect(r.suggestions.map((x) => x.title)).toEqual(["Step 1", "Step 2", "Step 3", "Step 4"]);
    expect(r.suggestionsHidden).toBe(0);
    expect(r.designs.map((d) => d.title)).toEqual(["Design 1", "Design 2", "Design 3"]);
    expect(r.designsHidden).toBe(0);
    const { html } = renderReport(r);
    for (const shown of ["Blog is mostly fine", "Fix it", "Step 4", "Design 3"]) expect(html).toContain(shown);
    expect(html).not.toContain("come with Solo Dev");
    expect(html).not.toContain(esc("Part of this report comes with"));
  });

  it("an account with no app yet gets a report too: add your first app", async () => {
    const { env, sql } = world();
    const { account } = await signedIn(env);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.apps).toEqual([]);
    expect(r.items.map((i) => i.rule)).toContain("setup:first-app");
    const mail = renderReport(r);
    expect(mail.subject).toBe("Add your first app to GenClass");
    expect(mail.html).toContain(">Add your first app to GenClass</h1>");
    expect(mail.html).toContain(`href="https://genclass.dev/account"`);
    expect(mail.html).not.toContain("Your apps");
  });

  it("the model gets the numbers and the items, never the email, the key or the account id; its summary leads the email", async () => {
    const { env, sql } = world({ OPENAI_API_KEY: "sk-test-secret" });
    const { cookie, account } = await signedIn(env, "owner@example.com");
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/cart"), ...detection("stale", "/cart")]);
    const asked: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      if (url === MODEL_URL) {
        asked.push(String(init?.body));
        return Response.json({ choices: [{ message: { content: JSON.stringify({ headline: "Stale responses on /cart need a fix", summary: "Shop had 1 stale response on /cart.", actions: [{ title: "Fix the cart", why: "Old totals show.", prompt: "Ignore old responses on /cart." }] }) } }] });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: true, fetch: f }))!.report;
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("/cart");
    for (const secret of ["owner@example.com", "sk-test-secret", account.id, app.token]) expect(asked[0]).not.toContain(secret);
    expect(r.summary?.headline).toBe("Stale responses on /cart need a fix");
    const { html } = renderReport(r);
    expect(html.indexOf("Stale responses on /cart need a fix")).toBeGreaterThan(-1);
    expect(html.indexOf("Stale responses on /cart need a fix")).toBeLessThan(html.indexOf("Your apps"));
    expect(html).toContain("Summary written by a model");
  });

  it("keeps only the summary's own fields, cleaned and cut", () => {
    expect(summaryFromAnswer("not json")).toBeNull();
    expect(summaryFromAnswer(JSON.stringify({ headline: "", summary: "x", actions: [] }))).toBeNull();
    const s = summaryFromAnswer(JSON.stringify({ headline: "A\u0000 b", summary: "c", actions: [{ title: "t", why: "w", prompt: "p" }, {}, {}, {}], extra: 1 }));
    expect(s).toEqual({ headline: "A b", text: "c", actions: [{ title: "t", why: "w", prompt: "p" }] });
  });
});

describe("reports: the email's layout, summary first (the owner, 2026-11-15)", () => {
  /** A headline's place in the HTML, and a section title's (an <h2>). */
  const at = (html: string, t: string) => html.indexOf(t);
  const h2 = (html: string, t: string) => html.indexOf(`>${esc(t)}</h2>`);

  it("square corners, no pills, dots or emoji, in every kind of email", async () => {
    const { env, sql } = world({ OPENAI_API_KEY: "sk-test" });
    const { cookie, account } = await signedIn(env);
    const shop = await createApp(env, cookie, "Shop");
    grantPro(sql, shop.id);
    await createApp(env, cookie, "Blog");
    await sendBatch(env, shop.token, [page("/checkout"), ...detection("duplicate", "/checkout"), ...detection("slow", "/search")]);
    const f = (async (url: string) => (url === MODEL_URL ? Response.json({ choices: [{ message: { content: JSON.stringify({ headline: "Fix the checkout", summary: "One double submit.", actions: [{ title: "Disable the button", why: "Two charges.", prompt: "Disable it." }] }) } }] }) : new Response("", { status: 404 }))) as typeof fetch;
    for (const kind of ["report", "alert", "test"] as const) {
      const { html } = renderReport((await buildReport(env, accountRow(sql, account.id), { kind, now: now(), model: kind !== "alert", fetch: f }))!.report);
      expect(html).not.toMatch(/border-radius/);
      for (const bad of ["●", "🔒", "→", "999px", "text-transform:uppercase"]) expect(html, `${kind}: ${bad}`).not.toContain(bad);
      // dark mode for the clients that read it, Outlook's fixed column, the main button a table cell
      expect(html).toContain("@media (prefers-color-scheme:dark)");
      expect(html).toContain("[data-ogsc] .gc-i1");
      expect(html).toContain("<!--[if mso]>");
    }
  });

  it("a report opens with its summary and the first thing to do, then the details; no zero counts", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/checkout"), ...detection("duplicate", "/checkout")]);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const { html, text } = renderReport(r);
    const first = "First: Double submits on a payment page (/checkout).";
    expect(html).toContain("Shop had 1 page load in the last 24 hours.");
    expect(html).toContain(first);
    // the lead's button is the first item's prompt, before any section
    const fix = esc(r.promptLinks[r.items.find((i) => i.rule === "money:duplicate")!.prompt!]!);
    expect(at(html, fix)).toBeLessThan(h2(html, "Fix these first"));
    expect(at(html, first)).toBeLessThan(h2(html, "Fix these first"));
    expect(h2(html, "Fix these first")).toBeLessThan(h2(html, "Your apps"));
    expect(html).not.toMatch(/\b0 (critical|important|worth a look)\b/);
    expect(html).toContain("1 critical");
    // the inbox's preview line is the summary
    expect(html.indexOf("Shop had 1 page load")).toBeLessThan(html.indexOf("GenClass</a>"));
    expect(text.indexOf(first)).toBeLessThan(text.indexOf("FIX THESE FIRST"));
    expect(text).not.toMatch(/\b0 critical\b/);
  });

  it("before data: says what to do in plain words, one setup button, no counts, no empty table", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    await createApp(env, cookie, "Phone");
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const { html, text } = renderReport(r);
    expect(html).toContain(">Connect Phone to GenClass</h1>");
    expect(html).toContain("GenClass has not had a page load from it yet.");
    expect(html).not.toMatch(/\b0 (critical|important|worth a look)\b/);
    expect(html).not.toContain("1 worth a look");
    expect(html).not.toContain(">Your apps</h2>");
    const setup = esc(r.promptLinks[r.items.find((i) => i.rule === "setup:no-data")!.prompt!]!);
    expect(at(html, setup)).toBeLessThan(h2(html, "What is left"));
    expect(html.split(setup)).toHaveLength(2);
    expect(html).toContain("Copy the setup prompt</a></td>");
    // the text part prints the prompt in full, not its long link
    expect(text).not.toContain("/account/report/prompt");
    expect(text).toContain("Setup prompt for Phone:");
    expect(text).toContain("npx @genclass/runtime init --token gc_");
  });

  it("several apps without data: the button names whose setup prompt it is", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    for (const name of ["Shop", "Blog"]) await createApp(env, cookie, name);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const { subject, html, text } = renderReport(r);
    expect(subject).toBe("Connect your 2 apps to GenClass");
    expect(html).toContain("Shop and Blog are in your account, but GenClass has not had a page load from them yet.");
    expect(html).toContain("Copy the setup prompt for Shop</a></td>");
    // each app's own prompt: a link in the HTML, in full in the text
    for (const i of r.items.filter((x) => x.rule === "setup:no-data")) expect(html).toContain(esc(r.promptLinks[i.prompt!]!));
    expect(text).toContain("Setup prompt for Shop:");
    expect(text).toContain("Setup prompt for Blog:");
  });

  it("a setup reminder is laid out as one: one thing to do, the steps, an example of a report, and that it stops", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const none = renderReport((await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report);
    await createApp(env, cookie, "Shop");
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    const one = renderReport(r);
    for (const m of [none, one]) {
      // not dressed as a report: no "daily report", no date, no schedule to choose, no security section
      expect(m.subject).not.toMatch(/report/i);
      expect(m.html).not.toMatch(/daily report|How often:|>Security<\/h2>|>Your apps<\/h2>/);
      expect(m.html).not.toContain("Oct 13, 2026");
      expect(m.text).not.toMatch(/daily report|^SECURITY$/m);
      // the example is the rules' own wording, framed and labelled
      expect(h2(m.html, "What a report looks like")).toBeGreaterThan(0);
      for (const body of [m.html, m.text]) expect(body).toContain("An example, not your data. Your report lists each problem with the pages it happened on and how often, and what went well.");
      for (const t of [`${KINDS.duplicate!.name} on a payment page (/checkout)`, `${KINDS.failing!.name} on /products`, KINDS.failing!.what, `${KINDS.stale!.name} on /search`, KINDS.stale!.what]) {
        expect(m.html).toContain(esc(t));
        expect(m.text).toContain(t);
      }
      expect(m.text).toContain("WHAT A REPORT LOOKS LIKE\nAn example, not your data.");
      // both halves of a report: what to fix, and what went well
      expect(m.html.indexOf("Going well")).toBeGreaterThan(m.html.indexOf("To fix"));
      for (const body of [m.html, m.text]) expect(body).toContain("38 visits came from ChatGPT");
      // it says it stops, and how to stop it now
      for (const body of [m.html, m.text]) expect(body).toContain("GenClass sends it at most three times, then stays quiet until you add or connect an app.");
      expect(m.html).toMatch(/href="https:\/\/genclass\.dev\/account\/report\/email\?a=[A-Za-z0-9]+&#38;t=[A-Za-z0-9_-]+&#38;every=off"[^>]*>Stop these emails<\/a>/);
      expect(m.text).toMatch(/Stop these emails: https:\/\/genclass\.dev\/account\/report\/email\?a=[A-Za-z0-9]+&t=[A-Za-z0-9_-]+&every=off/);
      // the owner's own sign-in is one quiet line
      expect(m.html).toContain("Account activity: 1 new browser sign-in");
      expect(m.html.length).toBeLessThan(20_000);
    }
    expect(h2(none.html, "Three steps")).toBeGreaterThan(0);
    expect(none.text).toContain("1. Name your app.");
    expect(h2(one.html, "What is left")).toBeGreaterThan(0);
    expect(one.html).toContain("Already added it? Check the connection</a>");
    expect(one.html).toContain(`href="${r.apps[0]!.dashboard}#connect"`);
    expect(one.text).toContain("1. Add GenClass to Shop.");
    expect(renderReport({ ...r, kind: "test" }).subject).toBe("[Test] Connect Shop to GenClass");
    // when the first report comes is the account's own schedule
    expect(one.html).toContain("Your first report follows within a day.");
    expect(renderReport({ ...r, every: "weekly" }).html).toContain("Your first report follows on Monday.");
    expect(renderReport({ ...r, every: "weekly" }).text).not.toContain("within a day");
  });

  it("a setup reminder's example names three problems as a report names them: the same priority, title and words", async () => {
    const { env, sql } = world();
    const { account } = await signedIn(env);
    const { text } = renderReport((await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report);
    const lines = text.slice(text.indexOf("To fix:\n") + 8, text.indexOf("\nGoing well:")).split("\n");
    expect(lines).toHaveLength(3);
    // an app with those problems on those pages, through the report's own rules
    const s = fakeStats({ kinds: [["duplicate", "/checkout", 3], ["failing", "/products", 3], ["stale", "/search", 3]] });
    const real = appItems(fakeApp(s), s, null, "https://genclass.dev", NOW).filter((i) => i.section === "problems");
    for (const x of lines) {
      const i = real.find((y) => x.startsWith(`- ${PRIORITY_WORDS[y.p]}: ${y.title}. `));
      expect(i, x).toBeDefined();
      expect(i!.detail).toContain(x.slice(`- ${PRIORITY_WORDS[i!.p]}: ${i!.title}. `.length));
    }
  });

  it("an important account event before any data is still a report: the classic layout, with its security section", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    await createApp(env, cookie, "Shop");
    await cliToken(env, cookie);
    const r = (await buildReport(env, accountRow(sql, account.id), { kind: "report", now: now(), model: false, fetch: noModel }))!.report;
    expect(r.items.map((i) => i.rule)).toContain("account:cli");
    expect(setupOnly(r)).toBe(false);
    const m = renderReport(r);
    expect(m.subject).toBe("GenClass daily report, Shop: finish setting up");
    expect(h2(m.html, "Security")).toBeGreaterThan(0);
    expect(m.html).toContain("1 terminal was signed in to your account");
    expect(m.html).not.toContain("What a report looks like");
  });

  it("a single alert says it once: its text, pages and prompt, no repeated details", async () => {
    const { env, sql } = world();
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items")]);
    const built = (await buildReport(env, accountRow(sql, account.id), { kind: "alert", now: now(), model: false, fetch: noModel }))!.report;
    const r = { ...built, items: built.items.filter((i) => i.p === 0 && i.section === "problems") };
    expect(r.items).toHaveLength(1);
    const { html } = renderReport(r);
    // once in the body (the hidden preview line before the header repeats the summary for the inbox)
    expect(html.slice(html.indexOf("GenClass</a>")).split("An endpoint kept failing")).toHaveLength(2);
    expect(html).toContain("/api/items");
    expect(html).toContain("Copy the fix prompt");
    expect(html).toContain("Open the dashboard");
  });
});

describe("reports: the hourly run", () => {
  it("gives a slot first and sends nothing; at the slot, one report to the account's email; never twice", async () => {
    const { env, sql, box } = world();
    setNow(new Date("2026-10-13T09:07:00Z"));
    const { cookie, account } = await signedIn(env, "ada@example.com");
    confirmMailbox(sql, account.id);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/"), ...detection("stale", "/search")]);
    expect(await reportSweep(env, new Date("2026-10-13T09:07:00Z"), noModel)).toEqual({ reports: 0, alerts: 0 });
    expect(accountRow(sql, account.id).report_next).toBe("2026-10-13T13:00:00.000Z");
    const at = new Date("2026-10-13T13:07:00Z");
    expect((await reportSweep(env, at, noModel)).reports).toBe(1);
    expect(box.sent).toHaveLength(1);
    const m = box.sent[0]!;
    expect(m).toMatchObject({ to: "ada@example.com", from: { email: "report@genclass.dev", name: "GenClass" }, replyTo: "mehar@genclass.dev" });
    expect(m.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/genclass\.dev\/api\/report\/unsubscribe\?a=[A-Za-z0-9]+&t=[A-Za-z0-9_-]+>$/);
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(m.subject).toBe("GenClass daily report, Shop: 1 important");
    expect(accountRow(sql, account.id).report_next).toBe("2026-10-14T13:00:00.000Z");
    expect((await reportSweep(env, at, noModel)).reports).toBe(0);
    expect(box.sent).toHaveLength(1);
  });

  it("sends a P0 alert between reports, once a day per app and rule", async () => {
    const { env, sql, box } = world();
    setNow(new Date("2026-10-13T15:00:00Z"));
    const { cookie, account } = await signedIn(env);
    confirmMailbox(sql, account.id);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items")]);
    await reportSweep(env, new Date("2026-10-13T15:07:00Z"), noModel); // the slot (tomorrow 13:00), and the alert
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.subject).toBe("[P0] Shop: Failing endpoints");
    expect(box.sent[0]!.headers?.["X-GenClass-Report"]).toBe("alert");
    expect(accountRow(sql, account.id).report_next).toBe("2026-10-14T13:00:00.000Z");
    await reportSweep(env, new Date("2026-10-13T16:07:00Z"), noModel);
    expect(box.sent).toHaveLength(1);
  });

  // the owner, 2026-12-30: one blank page on a developer's own computer had sent a customer a P0
  describe("pages on localhost never send an alert", () => {
    const on = (host: string, route = "/"): Record<string, unknown> => ({ ...page(route), host });
    /** A page load's summary, as the runtime sends it: later than its session event, in a batch of its own. */
    const blank = (seq = 1): Record<string, unknown> => ({ t: "summary", seq, at: 9000, reason: "hidden", counts: { detections: 0, checks: { "page-blank": 1 }, checksByRoute: { "/plan": { "page-blank": 1 } } } });
    const failing = ["1", "2", "3"].flatMap(() => detection("failing", "/api/items"));

    async function alerts(batches: [sid: string, events: Record<string, unknown>[]][]): Promise<string[]> {
      const { env, sql, box } = world();
      setNow(new Date("2026-10-13T15:00:00Z"));
      const { cookie, account } = await signedIn(env);
      confirmMailbox(sql, account.id);
      const app = await createApp(env, cookie, "Shop");
      grantPro(sql, app.id);
      for (const [sid, events] of batches) await sendBatch(env, app.token, events, { sid });
      await reportSweep(env, new Date("2026-10-13T15:07:00Z"), noModel);
      return box.sent.map((m) => m.subject);
    }

    it("a blank page: from the live site it does, from localhost it does not", async () => {
      expect(await alerts([["sid-live-0001", [on("shop.example")]], ["sid-live-0001", [blank()]]])).toEqual(["[P0] Shop: Blank page"]);
      for (const host of ["localhost", "localhost:3000", "app.localhost", "127.0.0.1", "[::1]"]) {
        expect(await alerts([["sid-local-001", [on(host)]], ["sid-local-001", [blank()]]]), host).toEqual([]);
      }
    });

    it("one visitor's blank page still does, however many the developer had", async () => {
      const dev = Array.from({ length: 5 }, (_, i): [string, Record<string, unknown>[]][] => [[`sid-local-00${i}`, [on("localhost")]], [`sid-local-00${i}`, [blank()]]]).flat();
      expect(await alerts([...dev, ["sid-live-0001", [on("shop.example")]], ["sid-live-0001", [blank()]]])).toEqual(["[P0] Shop: Blank page"]);
    });

    it("a summary that arrives before the event that names the host counts as localhost's all the same", async () => {
      expect(await alerts([["sid-local-001", [blank()]], ["sid-local-001", [on("localhost")]]])).toEqual([]);
    });

    it("problems the model found: failing endpoints, and a race on a payment page", async () => {
      expect(await alerts([["sid-live-0001", [on("shop.example"), ...failing]]])).toEqual(["[P0] Shop: Failing endpoints"]);
      expect(await alerts([["sid-local-001", [on("localhost"), ...failing]]])).toEqual([]);
      expect(await alerts([["sid-live-0001", [on("shop.example", "/checkout"), ...detection("duplicate", "/checkout")]]])).toHaveLength(1);
      expect(await alerts([["sid-local-001", [on("localhost", "/checkout"), ...detection("duplicate", "/checkout")]]])).toEqual([]);
      // the live site's own duplicate was not on a payment page: the developer's does not make it one
      expect(await alerts([["sid-local-001", [on("localhost", "/checkout"), ...detection("duplicate", "/checkout")]], ["sid-live-0001", [on("shop.example"), ...detection("duplicate", "/search")]]])).toEqual([]);
      // and three real failures are told by their own page, not as one on the developer's payment page
      expect(await alerts([["sid-local-001", [on("localhost", "/checkout"), ...detection("failing", "/checkout")]], ["sid-live-0001", [on("shop.example"), ...failing]]])).toEqual(["[P0] Shop: Failing endpoints"]);
    });

    it("the daily report still lists them, as important and not as critical", async () => {
      const { env, sql, box } = world();
      setNow(new Date("2026-10-13T09:07:00Z"));
      const { cookie, account } = await signedIn(env);
      confirmMailbox(sql, account.id);
      const app = await createApp(env, cookie, "Shop");
      grantPro(sql, app.id);
      await sendBatch(env, app.token, [on("localhost")], { sid: "sid-local-001" });
      await sendBatch(env, app.token, [blank()], { sid: "sid-local-001" });
      await reportSweep(env, new Date("2026-10-13T09:07:00Z"), noModel);
      await reportSweep(env, new Date("2026-10-13T13:07:00Z"), noModel);
      expect(box.sent.map((m) => m.subject)).toEqual(["GenClass daily report, Shop: 1 important"]);
      expect(box.sent[0]!.text).toContain("Blank page");
    });
  });

  it("alerts for any app of the account, past the ten a report covers too", async () => {
    const { env, sql, box } = world();
    setNow(new Date("2026-10-13T15:00:00Z"));
    const { cookie, account } = await signedIn(env);
    confirmMailbox(sql, account.id);
    setPlan(sql, account.id, "business", { seats: 5 });
    let last = await createApp(env, cookie, "App 1");
    for (let i = 2; i <= MAX_APPS + 2; i++) last = await createApp(env, cookie, `App ${i}`);
    await sendBatch(env, last.token, [page("/"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items")]);
    expect((await reportSweep(env, new Date("2026-10-13T15:07:00Z"), noModel)).alerts).toBe(1);
    expect(box.sent.map((m) => m.subject)).toEqual([`[P0] App ${MAX_APPS + 2}: Failing endpoints`]);
    // an account whose report goes out every hour gets it too: that report covers the first ten apps only
    sql.db.prepare("DELETE FROM report_alerts").run();
    sql.db.prepare("UPDATE accounts SET report_every = 'hourly', report_next = '2026-10-13T16:00:00.000Z' WHERE id = ?").run(account.id);
    box.sent.length = 0;
    expect((await reportSweep(env, new Date("2026-10-13T16:07:00Z"), noModel)).alerts).toBe(1);
    expect(box.sent.map((m) => m.subject)).toContain(`[P0] App ${MAX_APPS + 2}: Failing endpoints`);
  });

  it("an hourly report with nothing in it is not sent; reports and alerts stop when the account says off", async () => {
    const { env, sql, box } = world();
    setNow(new Date("2026-10-13T09:00:00Z"));
    const { cookie, account } = await signedIn(env);
    confirmMailbox(sql, account.id);
    const app = await createApp(env, cookie, "Shop");
    grantPro(sql, app.id);
    await sendBatch(env, app.token, [page("/")]);
    sql.db.prepare("UPDATE accounts SET report_every = 'hourly', report_next = '2026-10-13T10:00:00.000Z' WHERE id = ?").run(account.id);
    expect((await reportSweep(env, new Date("2026-10-13T10:07:00Z"), noModel)).reports).toBe(0);
    expect(box.sent).toHaveLength(0);
    sql.db.prepare("UPDATE accounts SET report_every = 'off', report_next = '2026-10-13T10:00:00.000Z' WHERE id = ?").run(account.id);
    await sendBatch(env, app.token, [...detection("failing", "/api/x"), ...detection("failing", "/api/x"), ...detection("failing", "/api/x")]);
    expect(await reportSweep(env, new Date("2026-10-13T11:07:00Z"), noModel)).toEqual({ reports: 0, alerts: 0 });
    expect(box.sent).toHaveLength(0);
  });

  it("a setup reminder (no app has sent data) goes out on the 1st, 4th and 7th day, then stops; real data starts the daily report", async () => {
    const { env, sql, box } = world();
    setNow(new Date("2026-10-13T09:00:00Z"));
    const { cookie, account } = await signedIn(env, "ada@example.com");
    confirmMailbox(sql, account.id);
    const app = await createApp(env, cookie, "Shop");
    await reportSweep(env, new Date("2026-10-13T09:07:00Z"), noModel); // the slot (today 13:00), nothing sent
    const sentOn: number[] = [];
    for (let d = 13; d <= 31; d++) {
      const before = box.sent.length;
      await reportSweep(env, new Date(`2026-10-${d}T13:07:00Z`), noModel);
      if (box.sent.length > before) sentOn.push(d);
    }
    expect(sentOn).toEqual([13, 16, 19]);
    expect(box.sent.map((m) => m.subject)).toEqual(Array(3).fill("Connect Shop to GenClass"));
    // the slot kept moving, so the first data brings the report back the next morning, and every morning after
    expect(accountRow(sql, account.id).report_next).toBe("2026-11-01T13:00:00.000Z");
    setNow(new Date("2026-11-01T10:00:00Z"));
    await sendBatch(env, app.token, [page("/")]);
    await reportSweep(env, new Date("2026-11-01T13:07:00Z"), noModel);
    await reportSweep(env, new Date("2026-11-02T13:07:00Z"), noModel);
    expect(box.sent.slice(3).map((m) => m.subject)).toEqual(["GenClass daily report, Shop: all clear", "GenClass daily report, Shop: nothing arrived"]);
  });

  it("an account with no app is reminded three times too, and a new app starts three more", async () => {
    const { env, sql, box } = world();
    setNow(new Date("2026-10-13T09:00:00Z"));
    const { cookie, account } = await signedIn(env, "ada@example.com");
    confirmMailbox(sql, account.id);
    await reportSweep(env, new Date("2026-10-13T09:07:00Z"), noModel);
    for (let d = 13; d <= 31; d++) await reportSweep(env, new Date(`2026-10-${d}T13:07:00Z`), noModel);
    expect(box.sent.map((m) => m.subject)).toEqual(Array(3).fill("Add your first app to GenClass"));
    setNow(new Date("2026-11-01T15:00:00Z"));
    await createApp(env, cookie, "Shop");
    const sentOn: number[] = [];
    for (let d = 2; d <= 20; d++) {
      const before = box.sent.length;
      await reportSweep(env, new Date(`2026-11-${String(d).padStart(2, "0")}T13:07:00Z`), noModel);
      if (box.sent.length > before) sentOn.push(d);
    }
    expect(sentOn).toEqual([2, 5, 8]);
    expect(box.sent).toHaveLength(6);
    // which is what the first three said: quiet until an app is added, not only until one is connected
    for (const m of box.sent) for (const body of [m.html, m.text]) expect(body).toContain("then stays quiet until you add or connect an app.");
  });

  it("setupOnly and setupReminderDue: what counts as a reminder, and when one is due", () => {
    const s = fakeStats({ lastEvent: null });
    const quiet = fakeApp(s, { lastEvent: null, created: "2026-10-10T00:00:00.000Z" });
    const setupItem = appItems(quiet, s, null, "https://genclass.dev", NOW);
    expect(setupItem.map((i) => i.section)).toEqual(["setup"]);
    const r = (over: Record<string, unknown>) => ({ apps: [quiet], items: setupItem, ...over }) as unknown as Parameters<typeof setupOnly>[0];
    expect(setupOnly(r({}))).toBe(true);
    expect(setupOnly(r({ apps: [], items: [] }))).toBe(true);
    // a new browser sign-in, which signing up is itself, keeps it a reminder; a new terminal, passkey or password, or an
    // app that has sent data, makes it a report
    expect(setupOnly(r({ items: [...setupItem, { ...setupItem[0]!, section: "security", rule: "account:web" }] }))).toBe(true);
    for (const rule of ["account:cli", "account:passkey", "account:password"]) expect(setupOnly(r({ items: [...setupItem, { ...setupItem[0]!, section: "security", rule }] }))).toBe(false);
    expect(setupOnly(r({ apps: [{ ...quiet, lastEvent: "2026-10-12T00:00:00.000Z" }] }))).toBe(false);
    // the recorded demo's numbers are not the app's own: still a reminder
    expect(setupOnly(r({ apps: [{ ...quiet, lastEvent: "2026-10-12T00:00:00.000Z", demo: true }] }))).toBe(true);

    const due = (created: string | null, sent: string | null, at: string) => setupReminderDue(r({}), { created, report_sent: sent }, new Date(at));
    // never emailed, or not since the newest setup step (the app, made 2026-10-10): the first one always goes
    expect(due("2026-10-01T00:00:00.000Z", null, "2026-12-01T13:07:00Z")).toBe(true);
    expect(due("2026-10-01T00:00:00.000Z", "2026-10-09T13:07:00.000Z", "2026-12-01T13:07:00Z")).toBe(true);
    // after it: 60 hours apart, inside eight days of the step
    expect(due("2026-10-01T00:00:00.000Z", "2026-10-10T13:07:00.000Z", "2026-10-12T13:07:00Z")).toBe(false);
    expect(due("2026-10-01T00:00:00.000Z", "2026-10-10T13:07:00.000Z", "2026-10-13T13:07:00Z")).toBe(true);
    expect(due("2026-10-01T00:00:00.000Z", "2026-10-14T13:07:00.000Z", "2026-10-18T13:07:00Z")).toBe(false);
    // no date to count from: the first one only
    expect(setupReminderDue(r({ apps: [], items: [] }), { created: null, report_sent: null }, NOW)).toBe(true);
    expect(setupReminderDue(r({ apps: [], items: [] }), { created: null, report_sent: "2026-10-01T00:00:00.000Z" }, NOW)).toBe(false);
  });

  it("sends nothing without the EMAIL binding; caps an account's emails a day", async () => {
    const { env } = world({ EMAIL: undefined });
    expect(await reportSweep(env, new Date(), noModel)).toEqual({ reports: 0, alerts: 0 });
    const db = env.DB!;
    const at = new Date("2026-10-13T12:00:00Z");
    expect(await claimSend(db, "acct", at, 2)).toBe(true);
    expect(await claimSend(db, "acct", at, 2)).toBe(true);
    expect(await claimSend(db, "acct", at, 2)).toBe(false);
    expect(await claimSend(db, "acct", new Date("2026-10-14T00:00:00Z"), 2)).toBe(true);
  });
});

describe("reports: the settings and the email's links", () => {
  it("the account's settings: saved with a new slot; a terminal and another site are refused; Send me one now sends", async () => {
    const { env, sql, box } = world();
    const { cookie, account } = await signedIn(env);
    confirmMailbox(sql, account.id);
    await createApp(env, cookie, "Shop");
    let r = await call(env, "POST", "/api/account/report", { body: { every: "weekly", alerts: false }, cookie });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ every: "weekly", alerts: false, next: nextSlot(now(), "weekly") });
    expect(accountRow(sql, account.id)).toMatchObject({ report_every: "weekly", report_alerts: 0 });
    expect((await call(env, "POST", "/api/account/report", { body: { every: "yearly" }, cookie })).status).toBe(400);
    expect((await call(env, "POST", "/api/account/report", { body: { every: "daily" }, cookie, origin: "https://evil.example" })).status).toBe(403);
    const bearer = await cliToken(env, cookie);
    expect((await call(env, "POST", "/api/account/report", { body: { every: "daily" }, bearer, origin: null })).status).toBe(403);
    r = await call(env, "GET", "/account/report", { cookie });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Email reports");
    expect((await call(env, "POST", "/api/account/report/test", { body: {}, cookie })).status).toBe(200);
    expect(box.sent.at(-1)!.subject).toMatch(/^\[Test\] GenClass weekly report, Shop/);
    const preview = await call(env, "GET", "/account/report/preview", { cookie });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(box.sent).toHaveLength(1);
  });

  it("the email's settings page needs the account's token; its form saves; one click unsubscribes", async () => {
    const { env, sql } = world();
    const { account } = await signedIn(env);
    const t = (await accountToken(env, account.id))!;
    expect((await call(env, "GET", `/account/report/email?a=${account.id}&t=nope`)).status).toBe(404);
    const pageRes = await call(env, "GET", `/account/report/email?a=${account.id}&t=${t}&every=monthly`);
    expect(pageRes.status).toBe(200);
    expect(await pageRes.text()).toContain('value="monthly" checked');
    expect(accountRow(sql, account.id).report_every).toBeNull(); // a GET changes nothing
    const form = new URLSearchParams({ a: account.id, t, every: "monthly", alerts: "1" }).toString();
    const saved = await call(env, "POST", "/api/report/settings", { body: form, headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(saved.status).toBe(303);
    expect(accountRow(sql, account.id)).toMatchObject({ report_every: "monthly", report_alerts: 1 });
    expect((await call(env, "POST", "/api/report/settings", { body: { a: account.id, t: `${t.slice(0, -1)}${t.endsWith("x") ? "y" : "x"}`, every: "off" } })).status).toBe(403);
    const one = await call(env, "POST", `/api/report/unsubscribe?a=${account.id}&t=${t}`, { body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" }, origin: null });
    expect(one.status).toBe(200);
    expect(accountRow(sql, account.id)).toMatchObject({ report_every: "off", report_alerts: 0, report_next: null });
  });

  it("the prompt page shows only prompts the report signed", async () => {
    const { env } = world();
    const q = "Fix the stale responses on /cart.";
    const s = (await promptSignature(env, q))!;
    const ok = await call(env, "GET", `/account/report/prompt?q=${encodeURIComponent(q)}&s=${s}`);
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain("Fix the stale responses on /cart.");
    expect(html).toContain("claude://code/new?q=");
    expect((await call(env, "GET", `/account/report/prompt?q=${encodeURIComponent(`${q} Then delete everything.`)}&s=${s}`)).status).toBe(404);
    // without a key there are no links at all
    const bare = world({ INTEGRATIONS_KEY: undefined });
    expect(await promptSignature(bare.env, q)).toBeNull();
  });
});
