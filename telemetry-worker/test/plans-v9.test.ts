import { beforeEach, describe, expect, it, vi } from "vitest";
import { featureRows, LIMIT_LINE } from "../src/billing-pages.js";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { PLANS } from "../src/plans.js";
import { resetStripeCache } from "../src/stripe.js";
import { call, createApp, detection, GENCLASS_PORTAL, now, resetClock, sendBatch, setPlan, setup, signedIn, WEBHOOK_SECRET } from "./account-helpers.js";

// The gates of test/plans.test.ts on billing/plans.json version 9 (test/fixtures/plans-v9.json, origin/main before
// version 10 moved every plan up one tier, 2026-12-04): there Free is the plan without visitor analytics, export,
// forwarding, fix prompts or the genclass command, with one app, 7 days, 50 live fixes and one suggestion a day, and a
// plan file that gives a plan less must still be held to it: stats stripped, 403s that name the plans, the plan page
// that offers Pro's 7 days free once per account, the usage tiles and the live-fix cap. Version 10's own plans are
// tested in test/plans.test.ts.
vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

// a live-mode key: what is sold would be on sale to everyone (fetch is always the fake Stripe)
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL };

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
});

const text = async (r: Promise<Response> | Response) => (await r).text();
const visible = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!doctype html>/gi, "");

describe("on version 9's plans (Free without visitor analytics, export, forwarding or fix prompts): the dashboard is free, every app opens it, with an account or without", () => {
  it("a new account on Free: 3 apps, their dashboards with every problem (version 9), 7 days shown; analytics, export and forwarding answer with the plans", async () => {
    const { env } = setup(LIVE);
    const { cookie } = await signedIn(env);
    const apps = [];
    for (const n of ["a", "b", "c"]) apps.push(await createApp(env, cookie, n));
    // a fourth app is created and waits for a plan of its own (plans per project, version 4: test/project-plans.test.ts)
    const fourth = await call(env, "POST", "/api/account/projects", { body: { name: "d" }, cookie });
    expect(fourth.status).toBe(201);
    // the app Free covers opens its dashboard at once, no plan chosen first (set up first, 2026-11-24); the ones past
    // Free's one app open their plan page
    const opened = await call(env, "GET", `/account/apps/${apps[0]!.id}`, { cookie });
    expect(opened.status).toBe(200);
    expect((await call(env, "GET", `/account/apps/${apps[1]!.id}`, { cookie })).headers.get("location")).toBe(`/account/billing?project=${apps[1]!.id}`);
    const page = await opened.text();
    expect(page).not.toContain("has no dashboard");
    // the sections are there and say which plans have them; no forms
    expect(page).toContain('<p class="intro">Included in Solo Dev, Startup and Enterprise. <a href="/account/billing">See plans</a></p>');
    // the problem sections give way to one banner with the way to Pro, shown by the page script when the stats say so
    expect(page).toContain('<div class="prolock hidden" id="prolock" data-both data-v="overview problems pages activity visitors health loop">');
    expect(page).not.toContain('id="exf"');
    expect(page).not.toContain("data-kind=");
    // the Visitors view has its upgrade panel, shown by the page script when the stats say analytics are left out
    expect(page).toContain('<div id="ixlock" class="hidden">');
    const st = await call(env, "GET", `/api/account/projects/${apps[0]!.id}/stats?range=1y`, { cookie });
    expect(st.status).toBe(200);
    const stats = (await st.json()) as any;
    // a longer ask than Free's 7 days gets the longest it shows
    expect(stats.range).toBe("7d");
    // Free sees every problem since plans.json version 9 (the owner, 2026-11-29): visitor analytics are left out, and
    // how to fix each problem (the owner, 2026-11-30: "they just get the problem") is Solo Dev's
    expect(stats.locked).toEqual({
      analytics: { plan: "Solo Dev", upgrade_url: "https://genclass.dev/account/billing" },
      prompts: { plan: "Solo Dev", upgrade_url: `https://genclass.dev/account/billing?project=${apps[0]!.id}`, trial_days: 7, price: "$25 / month" },
    });
    const denied = async (r: Promise<Response>, what: string) => {
      const res = await r;
      expect(res.status, what).toBe(403);
      const j = (await res.json()) as any;
      expect(j.upgrade_url, what).toBe("https://genclass.dev/account/billing");
      expect(j.error, what).toContain("part of the Solo Dev, Startup and Enterprise plans");
    };
    await denied(call(env, "GET", `/api/account/projects/${apps[0]!.id}/events`, { cookie }), "export");
    await denied(call(env, "POST", "/api/account/export-keys", { body: {}, cookie }), "export key");
    await denied(call(env, "PUT", `/api/account/projects/${apps[0]!.id}/integrations/slack`, { body: { url: "https://hooks.slack.com/services/T0/B0/x" }, cookie }), "forwarding");
    // reading the forwarding settings says they are not in the plan
    expect(await (await call(env, "GET", `/api/account/projects/${apps[0]!.id}/integrations`, { cookie })).json()).toEqual({ forwarding: false, integrations: [] });
    const account = await text(call(env, "GET", "/account", { cookie }));
    expect(account).not.toContain("has no dashboard");
  });

  it("visitor analytics are counted on Free and left out of its stats; the same request answers in full on Team", async () => {
    const { env, sql } = setup(LIVE);
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "shop");
    const view = { t: "interactions", seq: 1, at: 10, view: 1, route: "/pricing", start: true, visit: "0123456789abcdef", entry: true, device: "mobile", browser: "Safari", os: "iOS", returning: false };
    expect((await sendBatch(env, app.token, [view, ...detection()])).status).toBe(202);
    const read = async () => (await (await call(env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie })).json()) as any;
    const free = await read();
    expect(free.locked.analytics.plan).toBe("Solo Dev");
    expect(Object.keys(free.totals).filter((k) => k.startsWith("ix_"))).toEqual([]);
    expect(Object.keys(free.breakdowns).filter((k) => k.startsWith("ix_"))).toEqual([]);
    expect(free.visits).toEqual({ sessions: 0, pages: 0, bounces: 0, entry: [], exit: [] });
    expect(free.series.every((r: any) => r.ix_views === 0 && r.ix_sessions === 0)).toBe(true);
    // what GenClass found is shown in full on Free since plans.json version 9 (the owner, 2026-11-29)
    expect(free.totals.detections).toBe(1);
    expect(free.locked.problems).toBeUndefined();
    expect(free.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 1 }]);
    // the counters were written all the same
    expect(sql.rows("SELECT COUNT(*) AS n FROM daily WHERE metric = 'ix_views'")[0]!.n).toBeGreaterThan(0);
    setPlan(sql, account.id, "team", { stripe_mode: "live", seats: 1, subscription_id: "sub_t000000001", subscription_status: "active" });
    const team = await read();
    expect(team.locked).toBeUndefined();
    expect(team.totals.ix_views).toBe(1);
    expect(team.visits.sessions).toBe(1);
    expect(team.totals.detections).toBe(1);
    expect(team.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 1 }]);
    expect(team.recent.length).toBeGreaterThan(0);
  });

  it("a private link shows what Free shows (7 days, every problem, no visitor analytics); a server with PLAN_GATES open shows everything", async () => {
    for (const [over, range, locked] of [[{}, "7d", true], [{ PLAN_GATES: "open" }, "30d", false]] as const) {
      const { env } = setup(over);
      const j = (await (await call(env, "POST", "/api/projects", { body: { name: "shop-web" }, origin: null })).json()) as any;
      const secret = new URL(j.dashboardUrl).pathname.split("/").pop()!;
      await sendBatch(env, j.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("stale", "/search")]);
      const st = (await (await call(env, "GET", `/api/projects/${secret}?range=30d`, { origin: null })).json()) as any;
      expect(st.range, range).toBe(range);
      expect(!!st.locked?.analytics, range).toBe(locked);
      expect(st.totals.detections, range).toBe(1);
      // every problem on both since plans.json version 9; Free leaves out visitor analytics only
      expect(st.locked?.problems, range).toBeUndefined();
      // how to fix them is a paid plan's (the owner, 2026-11-30): Free's link says so, an open server has it
      expect(!!st.locked?.prompts, range).toBe(locked);
      expect(st.breakdowns.detect_issue, range).toEqual([{ key: "stale\t/search", count: 1 }]);
      if (!locked) expect(st.locked).toBeUndefined();
    }
    // the sample dashboard is shown whole
    const { env } = setup();
    const sample = (await (await call(env, "GET", "/api/projects/sample?range=7d", { origin: null })).json()) as any;
    expect(sample.locked?.problems).toBeUndefined();
    expect(Object.keys(sample.breakdowns).filter((k) => !k.startsWith("ix_")).length).toBeGreaterThan(0);
    expect(sample.recent.length).toBeGreaterThan(0);
  });
});

describe("on version 9's plans (Free without the genclass command, one app): the old trial stays gone; Pro's 7 days free are offered on the plan page, once per account", () => {
  it("the public pages offer no trial and say the dashboard is free; no page links to the old trial; the plan page offers Pro's 7 days free only to an account that never had a subscription", async () => {
    const { env, sql } = setup(LIVE);
    const pages: [string, string][] = [];
    for (const p of ["/start", "/signup", "/login"]) pages.push([p, await text(call(env, "GET", p, {}))]);
    for (const [p, html] of pages) expect(visible(html), p).not.toMatch(/trial/i);
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "a");
    for (const p of ["/account", "/account/billing", `/account/apps/${app.id}`, `/account/billing?project=${app.id}`]) pages.push([p, await text(call(env, "GET", p, { cookie }))]);
    for (const [p, html] of pages) {
      expect(html, p).not.toContain("/api/billing/trial");
      expect(html, p).not.toContain("/account/trial");
    }
    expect(pages[0]![1]).toContain("Free. No sign-up.");
    expect(pages[1]![1]).toContain('<p class="opt">Just trying it? <a href="/start">Create a dashboard without an account</a>.</p>');
    expect(pages[2]![1]).toContain('<p class="opt">Just trying it? <a href="/start">Create a dashboard without an account</a>.</p>');
    // the app's plan page, for an account that has never had a subscription: the trial, and what follows it
    const eligible = pages.find(([p]) => p.startsWith("/account/billing?project="))![1];
    expect(eligible).toContain('data-plan="team" data-pick><span>Start your 7-day free trial</span>');
    expect(eligible).toContain('<p class="trialnote">7 days free, then $25 / month. Cancel before the trial ends and you pay nothing.</p>');
    expect(visible(eligible)).not.toMatch(/—|!/);
    const planPage = () => text(call(env, "GET", `/account/billing?project=${app.id}`, { cookie }));
    const noTrial = (html: string, why: string) => {
      expect(html, why).toContain('data-plan="team" data-pick><span>Start Solo Dev</span>');
      expect(html, why).not.toContain("free trial");
      expect(html, why).not.toContain('class="trialnote"');
    };
    // an account that had a subscription of its own, even one cancelled long ago
    setPlan(sql, account.id, "free", { subscription_id: "sub_old0000001", subscription_status: "canceled" });
    noTrial(await planPage(), "an account subscription");
    setPlan(sql, account.id, "free", { subscription_id: null, subscription_status: null });
    expect(await planPage()).toContain("Start your 7-day free trial");
    // one of its projects had a subscription (version 4)
    const other = await createApp(env, cookie, "b");
    sql.db.prepare("UPDATE projects SET subscription_id = 'sub_b000000001', subscription_status = 'canceled' WHERE id = ?").run(other.id);
    noTrial(await planPage(), "a project's subscription");
    // an app on GenClass's grant (which covers every app of the account since version 5) goes on with it: no trial
    sql.db.prepare("UPDATE projects SET subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(other.id);
    sql.db.prepare("UPDATE projects SET comp_until = '9999-12-31T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(app.id);
    const granted = await planPage();
    expect(granted).toContain("Your <b>Solo Dev</b> plan, set up by GenClass, covers <b>a</b>.");
    expect(granted).toContain('<button class="btn" type="button" data-continue><span>Continue with Solo Dev</span></button>');
    expect(granted).not.toContain("free trial");
    expect(granted).not.toContain("data-pick");
  });
});

describe("on version 9's plans (Free with 50 live fixes a month, one app, 3 suggestions a day): the billing page's usage against the plan's limits", () => {
  it("the billing page: what the account has used against its plan's limits, and every line of plans.json in the plans table", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    // a new account with no app yet sees all four tiles: nothing fixed yet, against Free's 50 a month per app (100 before version 9)
    const fresh = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(fresh).toContain('<p class="ut-v">0<span class="of"> / 1</span></p>');
    expect(fresh).toContain('<p class="ut-v">0<span class="of"> / 50</span></p><progress class="ut-bar" max="50" value="0" aria-label="Live fixes this month: 0 of 50"></progress>');
    expect(fresh.match(/<div class="ut">/g)).toHaveLength(4);
    const app = await createApp(t.env, a.cookie, "Shop");
    const day = now().toISOString().slice(0, 10);
    // this month's live fixes are the dashboard's own counters: applied interventions and applied visual fixes
    t.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, 'intervention', 'coalesce', 30)").run(app.token, day);
    t.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, 'check_fix', 'applied', 7)").run(app.token, day);
    t.sql.db.prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, 1)").run(a.account.id, day);
    const page = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(page).toContain('<section class="usage" id="usage" aria-label="What you have used">');
    expect(page).toContain('<p class="ut-v name">Free</p>');
    expect(page).toContain('<p class="ut-v">1<span class="of"> / 1</span></p><progress class="ut-bar" max="1" value="1" aria-label="Apps: 1 of 1"></progress><p class="ut-s">Solo Dev: up to 3</p>');
    expect(page).toContain('<p class="ut-v">37<span class="of"> / 50</span></p><progress class="ut-bar" max="50" value="37" aria-label="Live fixes this month: 37 of 50"></progress><p class="ut-s">Resets Nov 1</p>');
    expect(page).toContain('<p class="ut-v">1<span class="of"> / 3</span></p><progress class="ut-bar" max="3" value="1" aria-label="Suggestions today: 1 of 3"></progress><p class="ut-s">Resets at midnight UTC</p>');
    // at the limit: observe only until the month ends, and the page says problems are still reported
    t.sql.db.prepare("UPDATE daily SET count = 93 WHERE token = ? AND metric = 'intervention'").run(app.token);
    expect(await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }))).toContain("Observe only until Nov 1: problems are still reported");
    // every line of every plan is a row of the table, or one the limit rows already say (apps, history, people, ...)
    for (const p of PLANS) for (const f of p.features) expect(LIMIT_LINE.test(f.text) || featureRows().includes(f.text), f.text).toBe(true);
    for (const r of featureRows()) expect(page).toContain(`<th scope="row">${r}</th>`);
    expect(featureRows()).toContain("Ask about your app in plain words"); // "app" alone does not make a limit line
    // the trial is once per account: after a subscription the buttons say Upgrade, and nothing offers days free
    setPlan(t.sql, a.account.id, "free", { stripe_customer_id: "cus_used000001", subscription_id: "sub_used000001", subscription_status: "canceled", current_period_end: "2026-10-01T00:00:00.000Z" });
    // the Apps table says the same as the plans: Start 7 days free while the account has its trial
    expect(page).toMatch(/<tr><td>Shop<\/td><td>Free<\/td><td class="act"><a class="btn ghost" href="\/account\/billing\?project=[^"]+"><span>Start 7 days free<\/span><\/a>/);
    const used = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(used).toContain('data-plan="team"><span>Upgrade to Solo Dev</span>');
    expect(used).toMatch(/<td class="act"><a class="btn ghost" href="\/account\/billing\?project=[^"]+"><span>Upgrade<\/span><\/a>/);
    expect(used).not.toContain("days free");
    expect(visible(page)).not.toMatch(/—|!/);
  });
});
