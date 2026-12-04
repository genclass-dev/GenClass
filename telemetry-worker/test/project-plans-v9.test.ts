// project-plans.test.ts's tests whose mechanics need plans.json version 9's plans (test/fixtures/plans-v9.json): Free
// covered one app and had no genclass command (no entitlement `cli`), Solo Dev (id team) covered 3 apps and Startup (id
// business) 10, and Free's live fixes stopped at 50 a month. Version 10 (2026-12-04) moved every plan up one tier
// (test/project-plans.test.ts, test/plans-v10.test.ts), but the code still reads all of this from any plan file that
// sets it: the lock of an app past its plan's apps (src/plans.ts coverage, accessIn, LOCKED_PLAN), the page check's Pro
// (src/billing.ts proVia), a Free app's plan page with the trial and Skip, Continue, Get started and the glance's plan
// step, the command's overview, the live-fix limit and the apps kept from before version 5. The tests are the ones
// project-plans.test.ts had before version 10, unchanged but for the locked plan page's first words (src/billing-pages.ts
// no longer says since when Free covers one app).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { ownerOf, resetOwnerCache } from "../src/paid.js";
import { accessIn, accountProjectsAccess, coverage, pitchLines, PLANS } from "../src/plans.js";
import { FREE_REASONS } from "../src/billing.js";
import { FREE_REASONS_SHOWN } from "../src/billing-pages.js";
import { resetStripeCache } from "../src/stripe.js";
import { monthOf, OBSERVE_HEADER, resetUsageCache } from "../src/usage.js";
import { esc, setupCommand } from "../src/pages.js";
import { call, cliToken, createApp, deliver, fakeStripe, GENCLASS_PORTAL, now, price, resetClock, sendBatch, setPlan, setup, signedIn, stripeEvent, subscription, WEBHOOK_SECRET } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL };
const text = async (r: Promise<Response> | Response) => (await r).text();
const json = async (r: Promise<Response> | Response) => (await (await r).json()) as any;
type Sql = ReturnType<typeof setup>["sql"];

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
  resetUsageCache();
});

/** The account's own Pro subscription with `seats` developers (more than 1 only when bought under version 5), as Stripe returns it. */
const accountSub = (id: string, accountId: string, customer: string, status = "active", seats = 1) =>
  subscription(id, accountId, customer, "genclass_team_monthly", status, { items: { data: [{ id: `si_${id.slice(4)}`, current_period_end: 1_792_000_000, quantity: seats, price: price("genclass_team_monthly") }] } });
/** The account on Pro, as the webhook leaves it (seats: only a subscription bought per developer under version 5 has them). */
const paidPro = (sql: Sql, accountId: string, seats: number | null = null) =>
  setPlan(sql, accountId, "team", { stripe_mode: "live", seats, subscription_id: "sub_acct000001", subscription_status: "active", current_period_end: "2026-11-13T12:00:00.000Z" });
/** One app paid for on its own, as the version-4 webhook left it. */
const projectPaid = (sql: Sql, projectId: string) =>
  sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = ?, subscription_status = 'active' WHERE id = ?").run(`sub_${projectId.slice(0, 10)}`, projectId);
const chosenAt = (sql: Sql, id: string) => (sql.db.prepare("SELECT plan_chosen FROM projects WHERE id = ?").get(id) as { plan_chosen: string | null }).plan_chosen;

/** An account with a Stripe customer GenClass made, and two apps. */
async function buyer() {
  const t = setup(LIVE);
  const a = await signedIn(t.env);
  const s = fakeStripe();
  t.sql.db.prepare("UPDATE accounts SET stripe_customer_id = 'cus_ada0000001', stripe_mode = 'live' WHERE id = ?").run(a.account.id);
  s.genclassCustomer("cus_ada0000001", a.account.id);
  const shop = await createApp(t.env, a.cookie, "Shop");
  const blog = await createApp(t.env, a.cookie, "Blog");
  return { ...t, ...a, s, shop, blog };
}

/** An account on `LIVE` with apps of these names, oldest first. */
async function withApps(names: string[], over: Record<string, unknown> = {}) {
  const t = setup({ ...LIVE, ...over });
  const a = await signedIn(t.env);
  const apps = [];
  for (const n of names) apps.push(await createApp(t.env, a.cookie, n));
  return { ...t, ...a, apps };
}

describe("coverage on version 9's plans (Free one app, Solo Dev 3, Startup 10): what the account's plan covers (src/plans.ts coverage, accessIn)", () => {
  const plansOf = async (t: { sql: Sql; env: any; account: { id: string } }) =>
    (await accountProjectsAccess(t.sql.api, t.account.id, t.env, now())).map((x) => x.access.locked ?? `${x.access.plan.id}${x.access.source ? `:${x.access.source}` : ""}`);

  it("Free covers the account's first app; the next waits for Pro", async () => {
    const t = await withApps(["Shop", "Blog", "Docs"]);
    expect(await plansOf(t)).toEqual(["free", "free_projects", "free_projects"]);
    const cov = await coverage(t.sql.api, t.account.id, "live", now());
    expect(cov.cap).toBe(1);
    expect(cov.access).toMatchObject({ source: null, apps: 1, plan: { id: "free" } });
    expect(cov.rows.map((r) => r.id)).toEqual(t.apps.map((a) => a.id));
    // a locked app has Free's plan and says how many the plan covers
    expect(accessIn(cov, { token: t.apps[1]!.token })).toMatchObject({ plan: { id: "free" }, source: null, locked: "free_projects", apps: 1 });
    // an app not in the list (none of the account's) gets the account's access, never a lock
    expect(accessIn(cov, { token: "gc_notthisaccountsapp0000" }).locked).toBeUndefined();
  });

  it("Pro covers the first 3 apps, oldest first, however many seats; a 4th is past it", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra", "More"]);
    // one developer (version 7), or the developers a subscription bought under version 5 pays for
    for (const [seats, holds] of [[null, 1], [1, 1], [2, 2], [5, 5]] as const) {
      paidPro(t.sql, t.account.id, seats);
      expect(await plansOf(t), String(seats)).toEqual(["team:paid", "team:paid", "team:paid", "pro_apps", "pro_apps"]);
      const cov = await coverage(t.sql.api, t.account.id, "live", now());
      expect(cov.cap).toBe(3);
      expect(cov.access).toMatchObject({ source: "paid", seats: holds, apps: 3 });
    }
    // a locked app reads as Free, with the cap and the lock
    const cov = await coverage(t.sql.api, t.account.id, "live", now());
    expect(accessIn(cov, { id: t.apps[3]!.id })).toMatchObject({ plan: { id: "free" }, source: null, locked: "pro_apps", apps: 3 });
    // an app removed: the next one takes its place
    t.sql.db.prepare("DELETE FROM projects WHERE id = ?").run(t.apps[1]!.id);
    expect(await plansOf(t)).toEqual(["team:paid", "team:paid", "team:paid", "pro_apps"]);
    // bought in test mode: counts only under a test key
    setPlan(t.sql, t.account.id, "team", { stripe_mode: "test" });
    expect(await plansOf(t)).toEqual(["free", "free_projects", "free_projects", "free_projects"]);
  });

  it("Business covers the first 10 apps, oldest first, and the whole team; an 11th is past it", async () => {
    const t = await withApps(Array.from({ length: 11 }, (_, i) => `app${i}`));
    setPlan(t.sql, t.account.id, "business", { stripe_mode: "live", subscription_id: "sub_acct000001", subscription_status: "active", current_period_end: "2026-11-13T12:00:00.000Z" });
    expect(await plansOf(t)).toEqual([...Array(10).fill("business:paid"), "pro_apps"]);
    const cov = await coverage(t.sql.api, t.account.id, "live", now());
    expect(cov.cap).toBe(10);
    expect(cov.access).toMatchObject({ source: "paid", plan: { id: "business" }, seats: null, apps: 10 });
  });

  it("a version-4 subscription of one project gives the account Pro for 3 more apps: an app that pays for itself is not counted", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra", "Fifth"]);
    projectPaid(t.sql, t.apps[1]!.id);
    // Blog pays for itself; Shop, Docs and Extra are Pro's 3 (under version 4 they were Free's 3: nothing is lost)
    expect(await plansOf(t)).toEqual(["team:paid", "team:paid", "team:paid", "team:paid", "pro_apps"]);
    expect((await coverage(t.sql.api, t.account.id, "live", now())).cap).toBe(3);
    projectPaid(t.sql, t.apps[2]!.id);
    expect((await coverage(t.sql.api, t.account.id, "live", now())).cap).toBe(3);
    expect(await plansOf(t)).toEqual(["team:paid", "team:paid", "team:paid", "team:paid", "team:paid"]);
    t.sql.db.prepare("UPDATE projects SET plan = NULL, subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(t.apps[2]!.id);
    expect(await plansOf(t)).toEqual(["team:paid", "team:paid", "team:paid", "team:paid", "pro_apps"]);
    // an app that still pays for itself is never locked, wherever it is in the list: the 5th with its own subscription
    projectPaid(t.sql, t.apps[4]!.id);
    expect(await plansOf(t)).toEqual(["team:paid", "team:paid", "team:paid", "team:paid", "team:paid"]);
    t.sql.db.prepare("UPDATE projects SET plan = NULL, subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(t.apps[4]!.id);
    // with the account's own subscription (bought under version 5) as well: still 3, Blog not counted
    paidPro(t.sql, t.account.id, 2);
    expect((await coverage(t.sql.api, t.account.id, "live", now())).cap).toBe(3);
    expect(await plansOf(t)).toEqual(["team:paid", "team:paid", "team:paid", "team:paid", "pro_apps"]);
    // a cancelled one is gone: the account is on Free again
    t.sql.db.prepare("UPDATE projects SET plan = NULL, subscription_status = 'canceled' WHERE account_id = ?").run(t.account.id);
    setPlan(t.sql, t.account.id, "free", { subscription_status: "canceled" });
    expect(await plansOf(t)).toEqual(["free", "free_projects", "free_projects", "free_projects", "free_projects"]);
  });

  it("ingest's owner (src/paid.ts ownerOf) has the account's plan for a covered app and Free's for an app past the cap", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra"]);
    const planOf = async (i: number) => {
      resetOwnerCache();
      return (await ownerOf(t.sql.api, t.apps[i]!.token, now().getTime(), "live"))!.plan.id;
    };
    // Free: the first app's plan is Free, and so is every other's
    expect([await planOf(0), await planOf(1)]).toEqual(["free", "free"]);
    paidPro(t.sql, t.account.id);
    expect([await planOf(0), await planOf(1), await planOf(2), await planOf(3)]).toEqual(["team", "team", "team", "free"]);
    const owner = await ownerOf(t.sql.api, t.apps[3]!.token, now().getTime(), "live");
    expect(owner).toMatchObject({ projectId: t.apps[3]!.id, accountId: t.account.id, name: "Extra" });
    // the grant covers it
    setPlan(t.sql, t.account.id, "team", { comp_until: "9999-12-31T00:00:00.000Z" });
    expect(await planOf(3)).toBe("enterprise");
    // an app with no account is Free's
    const anon = (await (await call(t.env, "POST", "/api/projects", { body: { name: "anon" }, origin: null })).json()) as any;
    resetOwnerCache();
    expect((await ownerOf(t.sql.api, anon.token, now().getTime(), "live"))!.plan.id).toBe("free");
  });

  it("an app past the cap does not forward its batches: only the covered apps' destinations get them", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra"], { INTEGRATIONS_KEY: Buffer.from(new Uint8Array(32).map((_, i) => i * 7 + 1)).toString("base64") });
    paidPro(t.sql, t.account.id);
    const slack = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
    // a destination set up while the 4th app was covered (on Enterprise's grant), then the grant ended
    setPlan(t.sql, t.account.id, "team", { comp_until: "9999-12-31T00:00:00.000Z" });
    for (const i of [0, 3]) expect((await call(t.env, "PUT", `/api/account/projects/${t.apps[i]!.id}/integrations/slack`, { body: { url: slack }, cookie: t.cookie })).status, String(i)).toBe(200);
    setPlan(t.sql, t.account.id, "team", { comp_until: null });
    resetOwnerCache();
    const sent: string[] = [];
    const f = (async (url: string) => (sent.push(String(url)), new Response("ok"))) as never;
    const { detection } = await import("./account-helpers.js");
    await sendBatch(t.env, t.apps[0]!.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection()], { sid: "aaaaaaaaaaaa", fetch: f });
    const covered = sent.length;
    expect(covered).toBeGreaterThan(0);
    await sendBatch(t.env, t.apps[3]!.token, [{ t: "session", host: "extra.example", route: "/" }, ...detection()], { sid: "bbbbbbbbbbbb", fetch: f });
    expect(sent.length).toBe(covered);
  });
});

describe("Pro's trial on version 9's plans, where Free had no page check Pro: a cancel during the 7 free days ends the trial and Pro at once (src/stripe.ts trialCancelled, src/billing.ts proVia)", () => {
  /** The trial's end, which is also its first period's end: 29 h 46 min after T0. */
  const END = 1_792_000_000;
  const DAY_S = 86_400;
  /** Stripe as it cancels a subscription: status canceled, ended now. */
  const ending = (s: ReturnType<typeof fakeStripe>): typeof s.fetch => async (u, init = {}) => {
    const r = await s.fetch(u, init);
    const id = /\/v1\/subscriptions\/([^/?]+)$/.exec(new URL(u).pathname)?.[1];
    if (init.method === "DELETE" && id && s.subs.has(id)) s.subs.get(id)!.ended_at = Math.floor(now().getTime() / 1000);
    return r;
  };
  /** An account whose Pro subscription is in its trial (with the card Checkout took), as the webhook wrote it. */
  async function inTrial() {
    const b = await buyer();
    const fetch = ending(b.s);
    const sub: Record<string, any> = { ...accountSub("sub_ada0000001", b.account.id, "cus_ada0000001", "trialing"), default_payment_method: "pm_card00000001", trial_start: END - 7 * DAY_S, trial_end: END };
    b.s.subs.set(sub.id, sub);
    expect((await json(deliver(b.env, stripeEvent("customer.subscription.created", sub), fetch))).result).toBe("applied");
    const row = () => b.sql.rows("SELECT plan, subscription_id, subscription_status, cancel_at_period_end FROM accounts")[0];
    const cancels = () => b.s.calls.filter((c) => c.method === "DELETE").map((c) => c.url.pathname);
    const pro = async () => json(call(b.env, "GET", "/api/billing/pro", { cookie: b.cookie, origin: null }));
    const send = async (type: string, f = fetch) => {
      const r = await deliver(b.env, stripeEvent(type, b.s.subs.get("sub_ada0000001")!), f);
      return { status: r.status, body: await r.json() as any };
    };
    expect(row()).toEqual({ plan: "team", subscription_id: "sub_ada0000001", subscription_status: "trialing", cancel_at_period_end: 0 });
    return { ...b, fetch, sub, row, cancels, pro, send };
  }

  it("cancelled in Stripe's portal (flexible billing: cancel_at at the trial's end): Stripe cancels it now, the account is on Free, and no second trial", async () => {
    const t = await inTrial();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await t.pro()).toMatchObject({ pro: true, via: "plan" });
    t.sub.cancel_at = END;
    expect(await t.send("customer.subscription.updated")).toEqual({ status: 200, body: { received: true, result: "applied" } });
    // cancelled at once (no proration, no final invoice: nothing was paid, so nothing is refunded), then read back
    expect(t.cancels()).toEqual(["/v1/subscriptions/sub_ada0000001"]);
    expect(new URLSearchParams(t.s.calls.find((c) => c.method === "DELETE")!.url.search).toString()).toBe("");
    expect(t.s.calls.slice(-2).map((c) => `${c.method} ${c.url.pathname}`)).toEqual(["DELETE /v1/subscriptions/sub_ada0000001", "GET /v1/subscriptions/sub_ada0000001"]);
    expect(t.s.calls.some((c) => c.url.pathname.startsWith("/v1/refunds"))).toBe(false);
    // Pro is gone now, not at the trial's end
    expect(t.row()).toEqual({ plan: "free", subscription_id: "sub_ada0000001", subscription_status: "canceled", cancel_at_period_end: 0 });
    expect(t.sql.rows("SELECT current_period_end FROM accounts")[0]).toEqual({ current_period_end: new Date(Math.floor(now().getTime() / 1000) * 1000).toISOString() });
    expect(await t.pro()).toEqual({ ok: true, pro: false, via: null, trial_days: null });
    expect(log.mock.calls.flat().join("\n")).toContain("subscription sub_ada0000001 was cancelled in its trial; ended it now");
    // the customer.subscription.deleted that follows writes the same, and cancels nothing again
    expect(await t.send("customer.subscription.deleted")).toEqual({ status: 200, body: { received: true, result: "applied" } });
    expect(t.cancels()).toHaveLength(1);
    expect(t.row()).toMatchObject({ plan: "free", subscription_status: "canceled" });
    // the plan page offers Pro without a trial: one trial per account
    const page = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
    expect(page).toContain("You are on the <b>Free</b> plan.");
    expect(page).not.toContain("free trial");
    const again = await call(t.env, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: t.cookie, fetch: t.s.fetch });
    expect(again.status).toBe(200);
    expect(((await again.json()) as any).trial_days).toBeNull();
    log.mockRestore();
  });
});

describe("an app past what the plan covers waits on its plan page, on version 9's plans (Free: one app, without the command; Pro: 3; Business: 10)", () => {
  it("a second app on Free is created, and its dashboard is locked with the way to its plan page; Pro opens it, and a 4th waits", async () => {
    const t = await withApps(["a", "b", "c", "d"]);
    const stats = (i: number) => call(t.env, "GET", `/api/account/projects/${t.apps[i]!.id}/stats?range=7d`, { cookie: t.cookie });
    expect((await stats(0)).status).toBe(200);
    const locked = await stats(1);
    expect(locked.status).toBe(402);
    expect(await locked.json()).toMatchObject({ locked: true, needs_plan: true, upgrade_url: `https://genclass.dev/account/billing?project=${t.apps[1]!.id}` });
    // the account on Pro: its first 3 apps open; the 4th is past them
    paidPro(t.sql, t.account.id);
    resetOwnerCache();
    expect([(await stats(1)).status, (await stats(2)).status]).toEqual([200, 200]);
    const past = await stats(3);
    expect(past.status).toBe(402);
    // past Pro's 3: the app's plan page, which says more apps are Enterprise's
    const pj = await past.json();
    expect(pj).toMatchObject({ ok: false, locked: true, needs_plan: true, upgrade_url: `https://genclass.dev/account/billing?project=${t.apps[3]!.id}` });
    expect(pj.error).toContain("your plan covers 3 apps, and this one is past them: more apps come with Startup or Enterprise");
    // the page polling for a payment reads the lock
    expect(await json(call(t.env, "GET", `/api/billing?project=${t.apps[3]!.id}`, { cookie: t.cookie }))).toEqual({ project: { id: t.apps[3]!.id, plan: "free", source: null, locked: "pro_apps" } });
    expect(await json(call(t.env, "GET", `/api/billing?project=${t.apps[0]!.id}`, { cookie: t.cookie }))).toEqual({ project: { id: t.apps[0]!.id, plan: "team", source: "paid", locked: null } });
  });

  it("the billing page lists each app with its plan and sells Pro and Business for the account", async () => {
    const t = await withApps(["Shop", "Blog"]);
    const page = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
    expect(page).toContain("$25<small> a month</small>");
    expect(page).toContain('data-plan="team" aria-label="Start Solo Dev with 7 days free"><span>Start 7 days free</span>');
    expect(page).toContain("$79<small> a seat a month</small>");
    expect(page).toContain('data-plan="business"><span>Upgrade to Startup</span>');
    expect(page).not.toContain("Choose a project");
    expect(page).toContain('id="projects"');
    expect(page).toContain("<tr><td>Shop</td><td>Free</td>");
    expect(page).toContain("<tr><td>Blog</td><td><span class=\"tag\" style=\"color:var(--warn);border-color:var(--warn)\">Needs a plan</span>");
    paidPro(t.sql, t.account.id);
    const paid = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
    expect(paid).toContain("<tr><td>Blog</td><td><b>Solo Dev</b></td>");
  });

  it("the plan page, Free and covered: Pro large with the trial, Free small with the reason popup", async () => {
    const t = await withApps(["Shop", "Blog"]);
    const one = await text(call(t.env, "GET", `/account/billing?project=${t.apps[0]!.id}&from=cli`, { cookie: t.cookie }));
    expect(one).toContain("<h1>Choose a plan for Shop</h1>");
    // a just-added app: one short line under the heading, no notice box and no "0 of 100" (the owner, 2026-11-13: less written)
    expect(one).toContain('<p class="status" id="status"><b>Shop</b> is in your account.</p>');
    expect(one).not.toContain("Choose its plan to go on");
    expect(one).not.toContain("Problems fixed live this month");
    // the card: the name, the price, the first 5 lines, the rest folded under "N more"; no summary repeating the price
    expect(one).toContain('<div class="plan pick big"><h3>Solo Dev</h3><p class="price">$25 / month</p><ul><li>Up to 3 apps</li><li>The genclass command in your terminal</li>');
    const lines = pitchLines(PLANS[1]!);
    expect(one).toContain(`<details class="pmore"><summary>${lines.length - 5} more</summary><ul>${lines.slice(5).map((l) => `<li>${l.replace(/'/g, "&#39;")}</li>`).join("")}</ul></details>`);
    expect(one).not.toContain("<li>Everything in Free</li>");
    expect(one).not.toContain("<li>7 days free to start</li>");
    expect(one).not.toContain('<p class="sum">');
    // an account that has never had a subscription starts with Pro's 7 days free (billing.ts trialFor)
    expect(one).toContain('<button class="btn" type="button" data-plan="team" data-pick><span>Start your 7-day free trial</span></button>');
    expect(one).toContain('<p class="trialnote">7 days free, then $25 / month. Cancel before the trial ends and you pay nothing.</p>');
    expect(one).not.toContain('type="button" data-continue>');
    expect(one).not.toContain('<span class="tag">Your plan</span>');
    // Free is the small way on: a very small link under the big card, and a popup that asks why before it goes on
    expect(one).toContain('<p class="free"><a href="#why" class="linkish" id="free">Skip</a></p>');
    expect(one).toContain(".linkish{background:none;border:0;padding:0;font:inherit;font-size:11px");
    expect(one).toContain('<h2 id="whyh">What\'s stopping you from paying?</h2>');
    for (const [val, words] of FREE_REASONS) expect(one).toContain(`<label><input type="radio" name="why" value="${val}"> ${words.replace(/'/g, "&#39;")}</label>`);
    expect(one).toContain('<button class="btn ghost" type="submit" id="whygo" disabled><span>Continue with Free (limited)</span></button>');
    expect(one).toContain("<span>Start Solo Dev instead</span>");
    // the Checkout is bought for the account, from this page (it comes back here)
    expect(one).toContain('gcPost("/api/billing/checkout", { plan: b.getAttribute("data-plan"), project_id: cfg.project })');
    // it never sends anyone back to a terminal: the choice is made here (Pro's card lists the command as a feature)
    expect(one).toContain("<li>The genclass command in your terminal</li>");
    expect(one.replace("<li>The genclass command in your terminal</li>", "").toLowerCase()).not.toContain("terminal");
    // ?start=1 (the genclass command) opens the trial's Checkout at once
    expect(await text(call(t.env, "GET", `/account/billing?project=${t.apps[0]!.id}&start=1`, { cookie: t.cookie }))).toContain('"go":true');
    // signed out: through the sign-in, back to the same page
    const out = await call(t.env, "GET", `/account/billing?project=${t.apps[0]!.id}&start=1&from=cli`, {});
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/account/billing?project=${t.apps[0]!.id}&start=1&from=cli`)}`);
    // the page waits for its payment with this
    expect(await json(call(t.env, "GET", `/api/billing?project=${t.apps[0]!.id}`, { cookie: t.cookie }))).toEqual({ project: { id: t.apps[0]!.id, plan: "free", source: null, locked: null } });
  });

  it("the plan page, Free and locked (an app past Free's one): the trial, and no free way on", async () => {
    const t = await withApps(["Shop", "Blog"]);
    const page = await text(call(t.env, "GET", `/account/billing?project=${t.apps[1]!.id}`, { cookie: t.cookie }));
    expect(page).toContain("<h1>Choose a plan for Blog</h1>");
    // why it is locked: Free covers one app on version 9's plans (3 before version 5)
    expect(page).toContain("Free covers one app, your oldest, and <b>Blog</b> is past it: it needs Solo Dev.");
    expect(page).toContain('data-plan="team" data-pick><span>Start your 7-day free trial</span>');
    expect(page).not.toContain("Try for free");
    expect(page).not.toContain('id="why"');
    expect(page).not.toContain('type="button" data-continue>');
  });

  it("the plan page, an app past Pro's 3: Switch to Business (10 apps), or remove an app; nothing opens on its own", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra"]);
    paidPro(t.sql, t.account.id);
    const page = await text(call(t.env, "GET", `/account/billing?project=${t.apps[3]!.id}&start=1`, { cookie: t.cookie }));
    expect(page).toContain("<h1>Choose a plan for Extra</h1>");
    expect(page).toContain("Your <b>Solo Dev</b> plan covers up to 3 apps, and <b>Extra</b> is one more. <b>Startup</b> covers up to 10 apps.");
    expect(page).toContain('<button class="btn" type="button" data-plan="business" data-pick><span>Switch to Startup</span></button>');
    expect(page).toContain("Or remove an app you no longer use, and this one takes its place.");
    expect(page).not.toContain("Email us about Enterprise");
    expect(page).not.toContain('type="button" data-addapps>');
    expect(page).not.toContain('type="button" data-continue>');
    expect(page).not.toContain("Try for free");
    // nothing is bought until the button is pressed: the page neither opens a Checkout nor polls for one
    expect(page).toContain('"go":false,"wait":false');
  });

  it("the plan page, an app past Business's 10: Email us about Enterprise, nothing to buy", async () => {
    const names = Array.from({ length: 11 }, (_, i) => `App ${i + 1}`);
    const t = await withApps(names);
    setPlan(t.sql, t.account.id, "business", { stripe_mode: "live", seats: null, subscription_id: "sub_acct000001", subscription_status: "active", current_period_end: "2026-11-13T12:00:00.000Z" });
    const page = await text(call(t.env, "GET", `/account/billing?project=${t.apps[10]!.id}&start=1`, { cookie: t.cookie }));
    expect(page).toContain("Your <b>Startup</b> plan covers up to 10 apps, and <b>App 11</b> is one more. More apps come with <b>Enterprise</b>, agreed by email.");
    expect(page).toContain(`<a class="btn" href="mailto:mehar@genclass.dev?subject=${encodeURIComponent("GenClass Enterprise: more than 10 apps")}"><span>Email us about Enterprise</span></a>`);
    expect(page).not.toContain("data-pick");
  });

  it("Try for free (limited) records the choice for that app only; an app past Free's one cannot, and it is a browser write", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra"]);
    const apps = t.apps;
    expect(chosenAt(t.sql, apps[0]!.id)).toBeNull();
    // nobody goes on with Free without saying why: a reason from the list is needed
    expect((await call(t.env, "POST", `/api/billing/projects/${apps[0]!.id}/free`, { cookie: t.cookie, body: {} })).status).toBe(400);
    expect((await call(t.env, "POST", `/api/billing/projects/${apps[0]!.id}/free`, { cookie: t.cookie, body: { reason: "because" } })).status).toBe(400);
    expect(chosenAt(t.sql, apps[0]!.id)).toBeNull();
    const told: string[] = [];
    const hook = (async (u: string | URL | Request, init?: RequestInit) => (String(u).startsWith("https://hooks.example/") ? (told.push(String(init?.body)), new Response("ok")) : new Response("no", { status: 500 }))) as never;
    const env = { ...t.env, NOTIFY_WEBHOOK: "https://hooks.example/notify" };
    const r = await call(env, "POST", `/api/billing/projects/${apps[0]!.id}/free`, { cookie: t.cookie, body: { reason: "price", note: "  too much\u0007 for a side project  " }, fetch: hook });
    expect(r.status).toBe(200);
    expect(t.sql.rows("SELECT account_id, project_id, reason, note FROM plan_feedback")).toEqual([{ account_id: t.account.id, project_id: apps[0]!.id, reason: "price", note: "too much  for a side project" }]);
    expect(told).toHaveLength(1);
    expect(JSON.parse(told[0]!)).toMatchObject({ kind: "free_chosen", reason: "price", project: apps[0]!.id, text: 'Free chosen for "Shop" (ada@example.com): It costs too much. "too much  for a side project"' });
    expect(await r.json()).toEqual({ ok: true, plan: "free" });
    expect(chosenAt(t.sql, apps[0]!.id)).toMatch(/^20\d\d-\d\d-\d\dT/);
    expect(chosenAt(t.sql, apps[1]!.id)).toBeNull();
    // the others have only the paid plan
    for (const i of [1, 3]) expect((await call(t.env, "POST", `/api/billing/projects/${apps[i]!.id}/free`, { cookie: t.cookie, body: { reason: "trying" } })).status).toBe(409);
    expect(chosenAt(t.sql, apps[3]!.id)).toBeNull();
    // another account's app, and no app at all
    const b = await signedIn(t.env, "bob@example.com");
    expect((await call(t.env, "POST", `/api/billing/projects/${apps[1]!.id}/free`, { cookie: b.cookie, body: { reason: "trying" } })).status).toBe(404);
    expect(chosenAt(t.sql, apps[1]!.id)).toBeNull();
    // signed out, and a GET
    expect((await call(t.env, "POST", `/api/billing/projects/${apps[1]!.id}/free`, { body: { reason: "trying" } })).status).toBe(401);
    expect((await call(t.env, "GET", `/api/billing/projects/${apps[1]!.id}/free`, { cookie: t.cookie })).status).toBe(405);
    expect(t.sql.rows("SELECT COUNT(*) AS n FROM plan_feedback")).toEqual([{ n: 1 }]);
    // the popup lists exactly the reasons the route takes
    expect(FREE_REASONS_SHOWN).toEqual(FREE_REASONS);
  });
});

describe("POST /api/billing/projects/<id>/continue on version 9's plans: Free, without the command, covers no app to go on with", () => {
  it("409 for an app the plan does not cover (Free, or past Pro's 3); 404 for another account's; a browser write only", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra"]);
    const go = (i: number, o: Record<string, unknown> = {}) => call(t.env, "POST", `/api/billing/projects/${t.apps[i]!.id}/continue`, { cookie: t.cookie, body: {}, ...o });
    // on Free nothing covers an app to go on with: Free is chosen with its reason (/free), or Pro is bought
    for (const i of [0, 1]) {
      const r = await go(i);
      expect(r.status, String(i)).toBe(409);
      expect((await r.json() as any).error).toBe(`${t.apps[i]!.name} needs a plan first`);
    }
    paidPro(t.sql, t.account.id);
    expect((await go(2)).status).toBe(200);
    expect((await go(3)).status).toBe(409);
    expect(chosenAt(t.sql, t.apps[3]!.id)).toBeNull();
    const bob = await signedIn(t.env, "bob@example.com");
    expect((await go(0, { cookie: bob.cookie })).status).toBe(404);
    expect((await call(t.env, "POST", "/api/billing/projects/0000000000000000/continue", { cookie: t.cookie, body: {} })).status).toBe(404);
    expect((await go(0, { cookie: undefined })).status).toBe(401);
    expect((await go(0, { origin: "https://evil.example" })).status).toBe(403);
    const { cliToken } = await import("./account-helpers.js");
    expect((await go(0, { cookie: undefined, bearer: await cliToken(t.env, t.cookie), origin: null })).status).toBe(403);
    expect((await call(t.env, "GET", `/api/billing/projects/${t.apps[0]!.id}/continue`, { cookie: t.cookie })).status).toBe(405);
    expect(chosenAt(t.sql, t.apps[0]!.id)).toBeNull();
  });
});

describe("the website on version 9's plans (Free without the command): set up first, the trial last", () => {
  it("/account/get-started: one command for the whole setup, the genclass command's steps under it, and the ways without a terminal", async () => {
    const t = await withApps([]);
    const out = await call(t.env, "GET", "/account/get-started", {});
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe("/login?next=%2Faccount%2Fget-started");
    expect((await call(t.env, "POST", "/account/get-started", { cookie: t.cookie, body: {} })).status).toBe(405);
    const rows = (html: string) => [...html.matchAll(/<li class="ob-row (\w+)" data-key="(\w+)"><span class="ob-g" aria-hidden="true">([^<]*)<\/span><span class="ob-t">([^<]+)<\/span>/g)].map((m) => [m[2], m[1], m[3], m[4]]);
    const page = async () => {
      const r = await call(t.env, "GET", "/account/get-started", { cookie: t.cookie });
      expect(r.status).toBe(200);
      return r.text();
    };
    // a new account: the command first, then the command's steps with its marks
    const fresh = await page();
    expect(fresh).toContain("<title>Get started | GenClass</title>");
    expect(fresh).toContain('<span class="gs-prog" id="gs-prog"><b>1</b> of 4 done</span>');
    expect(fresh).toContain('<button class="ob-go" type="button" id="ob-make"><span>Get my command</span></button>');
    expect(rows(fresh)).toEqual([
      ["account", "done", "✔", "Account"],
      ["runtime", "next", "●", "Runtime"],
      ["dashboard", "later", "○", "Dashboard"],
      ["workflow", "auto", "→", "Test workflow"],
      ["github", "auto", "→", "GitHub App"],
      ["agent", "auto", "→", "Coding agent"],
      ["plan", "later", "○", "Solo Dev"],
      ["suggestions", "later", "○", "Suggestions"],
    ]);
    // the trial is in Pro's row, after the setup
    expect(fresh).toContain('<span class="ob-d">$25 / month, 7 days free, after the setup</span><a class="ob-a" href="/account/billing?plan=solo-dev&#38;start=1">Start 7-day free trial</a>');
    // without a terminal: create the app here (the site script names it after a site this browser checked)
    expect(fresh).toContain('<details class="gs-other" open><summary>No terminal? Two other ways</summary>');
    expect(fresh).toMatch(/<a class="btn" id="gs-new" href="\/account\/new">.*<span>Create your app<\/span><\/a>/);
    // an app made here: by hand, its own connect command; the command still has to add GenClass to its code
    const shop = await createApp(t.env, t.cookie, "Shop");
    const made = await page();
    expect(rows(made).map((r) => r.slice(0, 2))).toContainEqual(["runtime", "next"]);
    expect(made).toContain("Shop is in your account: the command adds GenClass to its code");
    expect(made).toContain(`<code>${esc(setupCommand(shop.token))}</code>`);
    expect(made).toContain(`aria-label="Copy the command that connects Shop"`);
    expect(made).not.toContain('id="gs-new"');
    // the terminal signs in and the first page arrives: the runtime and the dashboard done, Pro next
    await cliToken(t.env, t.cookie);
    await sendBatch(t.env, shop.token, [{ t: "session", host: "shop.example", route: "/" }]);
    const live = await page();
    expect(rows(live).map((r) => r.slice(0, 2))).toEqual([["account", "done"], ["runtime", "done"], ["dashboard", "done"], ["workflow", "auto"], ["github", "auto"], ["agent", "auto"], ["plan", "next"], ["suggestions", "later"]]);
    expect(live).toContain("signed in, here and in your terminal");
    expect(live).toContain(`<a class="ob-a" href="/account/apps/${shop.id}">Open</a>`);
    // on Pro: four of four
    paidPro(t.sql, t.account.id);
    const pro = await page();
    expect(pro).toContain('<span class="gs-prog" id="gs-prog"><b>4</b> of 4 done</span>');
    expect(rows(pro).find((r) => r[0] === "plan")!.slice(1, 3)).toEqual(["done", "✔"]);
    // the script that draws the run the command reports
    expect(pro).toContain('fetch("/api/account/onboard"');
  });
});

describe("GET /api/account/glance on version 9's plans (Free without the command): the plan step is the trial", () => {
  const glance = (env: ReturnType<typeof setup>["env"], cookie: string) => json(call(env, "GET", "/api/account/glance", { cookie }));

  it("a new account on Free: no step done, Start 7-day free trial to the start URL; the app and its first event mark theirs", async () => {
    const t = await withApps([]);
    const start = "/account/billing?plan=solo-dev&start=1";
    expect(await glance(t.env, t.cookie)).toEqual({
      ok: true,
      plan: "Free",
      status: "plan",
      trial: false,
      apps: { used: 0, of: 1 },
      note: "0 of 1 app",
      action: { label: "Start 7-day free trial", href: start, primary: false },
      steps: [
        { key: "account", done: true },
        { key: "runtime", done: false },
        { key: "dashboard", done: false },
        { key: "plan", done: false },
      ],
      setup: expect.any(Array),
      first: null,
      sold: { name: "Solo Dev", price: "$25 / month", days: 7, start },
    });
    // the genclass command's setup, as this server sees it (the test workflow and the coding agent are the command's)
    const states = (g: any) => g.setup.map((x: any) => [x.key, x.state]);
    expect(states(await glance(t.env, t.cookie))).toEqual([["account", "done"], ["runtime", "next"], ["dashboard", "later"], ["workflow", "auto"], ["github", "auto"], ["agent", "auto"], ["plan", "later"], ["suggestions", "later"]]);
    // the start URL opens the account's checkout at once
    expect(await text(call(t.env, "GET", start, { cookie: t.cookie }))).toContain('"go":true');
    const shop = await createApp(t.env, t.cookie, "Shop");
    const made = await glance(t.env, t.cookie);
    // an app made on the website, with no terminal signed in yet: the command still has to add GenClass to its code
    expect(made.steps).toEqual([{ key: "account", done: true }, { key: "runtime", done: false }, { key: "dashboard", done: false }, { key: "plan", done: false }]);
    expect(made.setup.find((x: any) => x.key === "runtime")).toMatchObject({ state: "next", detail: "Shop is in your account: the command adds GenClass to its code" });
    expect(made.first).toEqual({ id: shop.id, name: "Shop", token: shop.token, live: false });
    expect([made.apps, made.note, made.action.primary]).toEqual([{ used: 1, of: 1 }, "1 of 1 app", true]);
    // after the first event: connected
    await sendBatch(t.env, shop.token, [{ t: "session", host: "shop.example", route: "/" }]);
    const live = await glance(t.env, t.cookie);
    expect(live.steps).toEqual([{ key: "account", done: true }, { key: "runtime", done: true }, { key: "dashboard", done: true }, { key: "plan", done: false }]);
    expect(states(live)).toEqual([["account", "done"], ["runtime", "done"], ["dashboard", "done"], ["workflow", "auto"], ["github", "auto"], ["agent", "auto"], ["plan", "next"], ["suggestions", "later"]]);
    expect(live.setup.find((x: any) => x.key === "plan").link).toEqual({ label: "Start 7-day free trial", href: start });
    expect(live.first.live).toBe(true);
    expect(live.action).toEqual({ label: "Start 7-day free trial", href: start, primary: true });
  });

  it("the first app is the oldest (the one Free covers), not the first by name", async () => {
    const { advance } = await import("./account-helpers.js");
    const t = await withApps(["Shop"]);
    advance(60_000);
    const blog = await createApp(t.env, t.cookie, "Blog");
    const g = await glance(t.env, t.cookie);
    expect(g.first).toMatchObject({ id: t.apps[0]!.id, name: "Shop" });
    expect([g.apps, g.note]).toEqual([{ used: 2, of: 1 }, "2 apps, 1 covered"]);
    // Blog is past Free's one app: its page opens its plan page
    expect((await call(t.env, "GET", `/account/apps/${blog.id}`, { cookie: t.cookie })).headers.get("location")).toBe(`/account/billing?project=${blog.id}`);
    expect((await call(t.env, "GET", `/account/apps/${t.apps[0]!.id}`, { cookie: t.cookie })).status).toBe(200);
  });
});

describe("the website on version 9's plans: only an app its plan does not cover (past Free's one, past Pro's 3) opens its plan page", () => {
  it("a locked app opens its plan page even once a plan was chosen for it, until the plan covers it", async () => {
    const t = await withApps(["Shop", "Blog", "Docs", "Extra"]);
    for (const app of t.apps) t.sql.db.prepare("UPDATE projects SET plan_chosen = ? WHERE id = ?").run(now().toISOString(), app.id);
    const at = async (i: number) => (await call(t.env, "GET", `/account/apps/${t.apps[i]!.id}`, { cookie: t.cookie })).status;
    // Free: the first opens, the rest wait for Pro
    expect([await at(0), await at(1)]).toEqual([200, 302]);
    // Pro: 3 open, the 4th waits for Enterprise
    paidPro(t.sql, t.account.id);
    expect([await at(0), await at(1), await at(2), await at(3)]).toEqual([200, 200, 200, 302]);
    expect((await call(t.env, "GET", `/account/apps/${t.apps[3]!.id}`, { cookie: t.cookie })).headers.get("location")).toBe(`/account/billing?project=${t.apps[3]!.id}`);
    // one of the 3 removed: the 4th takes its place
    expect((await call(t.env, "DELETE", `/api/account/projects/${t.apps[1]!.id}`, { body: { confirm: "delete" }, cookie: t.cookie })).status).toBe(204);
    expect(await at(3)).toBe(200);
  });
});

describe("problems fixed live on version 9's plans: 50 a month per project on Free, then observe only", () => {
  /** A page load in guard mode in which the runtime fixed `n` problems. */
  const fixes = (n: number) => Array.from({ length: n }, (_, i) => ({ t: "action", seq: i + 1, action: "coalesce", outcome: "applied" }));

  it("past the limit, ingest's reply tells the runtime to observe only; the batch is stored and counted the same; Pro lifts it", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    const app = await createApp(t.env, a.cookie, "Shop");
    const first = await sendBatch(t.env, app.token, [{ t: "session", host: "shop.example", route: "/" }, ...fixes(60)], { sid: "aaaaaaaaaaaa" });
    expect(first.headers.get(OBSERVE_HEADER)).toBeNull();
    expect(first.headers.get("access-control-expose-headers")).toBe(OBSERVE_HEADER);
    await sendBatch(t.env, app.token, [{ t: "session", host: "shop.example", route: "/" }, ...fixes(60)], { sid: "bbbbbbbbbbbb" });
    resetUsageCache();
    const past = await sendBatch(t.env, app.token, [{ t: "session", host: "shop.example", route: "/" }], { sid: "cccccccccccc" });
    expect(past.status).toBe(202);
    expect(past.headers.get(OBSERVE_HEADER)).toBe("live-fix-limit");
    // what the dashboard and the CLI read
    const st = await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }));
    expect(st.usage).toEqual({ used: 120, limit: 50, observe_only: true, resets: monthOf(new Date(st.generated)).resets });
    expect(st.plan_url).toBe(`https://genclass.dev/account/billing?project=${app.id}`);
    // the plan page says so, once there are fixes to count (a new app's "0 of 50" is left out)
    const planPage = await text(call(t.env, "GET", `/account/billing?project=${app.id}`, { cookie: a.cookie }));
    expect(planPage).toContain("<b>Observing only.</b> Problems fixed live this month: <b>120 of 50</b>.");
    // the account on Pro: no limit, no header
    paidPro(t.sql, a.account.id);
    resetOwnerCache();
    resetUsageCache();
    const paid = await sendBatch(t.env, app.token, [{ t: "session", host: "shop.example", route: "/" }], { sid: "dddddddddddd" });
    expect(paid.headers.get(OBSERVE_HEADER)).toBeNull();
    expect((await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie: a.cookie }))).usage).toMatchObject({ limit: null, observe_only: false });
  });

  it("the CLI's overview names each app's plan and its page, and which wait for one (Free's or Pro's)", async () => {
    const t = await withApps(["a", "b", "c", "d"]);
    const { cliToken } = await import("./account-helpers.js");
    const bearer = await cliToken(t.env, t.cookie);
    const overview = async () => (await json(call(t.env, "GET", "/api/cli/overview", { bearer, origin: null }))).projects.map((p: any) => [p.name, p.plan.id, p.plan.source, p.needs_plan]);
    expect(await overview()).toEqual([["a", "free", null, false], ["b", "free", null, true], ["c", "free", null, true], ["d", "free", null, true]]);
    const o = await json(call(t.env, "GET", "/api/cli/overview", { bearer, origin: null }));
    expect(o.projects[0].plan_url).toBe(`https://genclass.dev/account/billing?project=${o.projects[0].id}`);
    // Pro: the 4th is past its 3 apps
    paidPro(t.sql, t.account.id);
    expect(await overview()).toEqual([["a", "team", "paid", false], ["b", "team", "paid", false], ["c", "team", "paid", false], ["d", "free", null, true]]);
  });
});

describe("what was bought before version 5 keeps what it covered, on version 9's plans (Pro: 3 apps)", () => {
  const plansOf = async (t: { sql: Sql; env: any; account: { id: string } }) =>
    (await accountProjectsAccess(t.sql.api, t.account.id, t.env, now())).map((x) => x.access.locked ?? `${x.access.plan.id}:${x.access.source}`);
  const kept = (sql: Sql, id: string) => (sql.db.prepare("SELECT apps_kept FROM accounts WHERE id = ?").get(id) as { apps_kept: number | null }).apps_kept;

  it("an account subscription from before version 5 keeps covering the apps the account had (accounts.apps_kept) while it lasts", async () => {
    const b = await buyer();
    for (const n of ["Docs", "Extra", "Fifth"]) await createApp(b.env, b.cookie, n);
    // a subscription of the whole account from version 3 (or bought per app), as migration 0021 leaves it
    paidPro(b.sql, b.account.id, 1);
    b.sql.db.prepare("UPDATE accounts SET apps_kept = 5 WHERE id = ?").run(b.account.id);
    expect(await plansOf(b)).toEqual(Array(5).fill("team:paid"));
    // an app added since is past them: Pro's 3, or the 5 kept, whichever is more
    await createApp(b.env, b.cookie, "Sixth");
    expect(await plansOf(b)).toEqual([...Array(5).fill("team:paid"), "pro_apps"]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // the same subscription changes (a seat added in Manage billing): still kept
    const more = accountSub("sub_acct000001", b.account.id, "cus_ada0000001", "active", 2);
    b.s.subs.set(more.id, more);
    expect((await json(deliver(b.env, stripeEvent("customer.subscription.updated", more), b.s.fetch))).result).toBe("applied");
    expect(kept(b.sql, b.account.id)).toBe(5);
    // it ends: so do the kept apps, and a later subscription (version 5) covers 3
    const ended = accountSub("sub_acct000001", b.account.id, "cus_ada0000001", "canceled");
    b.s.subs.set(ended.id, ended);
    expect((await json(deliver(b.env, stripeEvent("customer.subscription.deleted", ended), b.s.fetch))).result).toBe("applied");
    expect(kept(b.sql, b.account.id)).toBeNull();
    paidPro(b.sql, b.account.id, 1);
    expect(await plansOf(b)).toEqual([...Array(3).fill("team:paid"), "pro_apps", "pro_apps", "pro_apps"]);
    log.mockRestore();
  });
});
