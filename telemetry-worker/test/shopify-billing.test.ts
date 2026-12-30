// GenClass for Shopify: the store's plan, charged through Shopify Billing (src/shopify/billing.ts). Shopify is a fake
// (test/shopify-helpers.ts): appSubscriptionCreate, appSubscriptionCancel and the subscriptions answer from here.
import { beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { handle } from "../src/collector.js";
import { ownerOf, forgetOwner } from "../src/paid.js";
import { longRetention, pays, projectAccess } from "../src/plans.js";
import { CUSTOM, linkRanges, planLines, STORE_PLANS, storePlanFor, testShop } from "../src/shopify/billing.js";
import { call, ORIGIN, now, resetClock, setup, signedIn } from "./account-helpers.js";
import { activeSub, APP, api, fakeShopify, open, SECRET, SHOP, tokenFor, type FakeShopify } from "./shopify-helpers.js";

// these tests sell the plans (SHOPIFY_PLANS = "on"); the app's default, free with no price, is tested at the end
const setup2 = (over: Record<string, unknown> = {}) => setup({ ...APP, SHOPIFY_PLANS: "on", ...over } as never);

async function store(over: Record<string, unknown> = {}) {
  const w = setup2(over);
  const sh = fakeShopify();
  const page = await (await open(w.env, sh)).text();
  const secret = /"secret":"([A-Za-z0-9]{32})"/.exec(page)![1]!;
  const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
  return { w, sh, secret, token };
}

function hook(env: any, sh: FakeShopify, topic: string, body: unknown) {
  const raw = JSON.stringify(body);
  const hmac = createHmac("sha256", SECRET).update(raw).digest("base64");
  return handle(
    new Request(`${ORIGIN}/shopify/webhooks`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-shopify-hmac-sha256": hmac, "x-shopify-topic": topic, "x-shopify-shop-domain": SHOP } }),
    env,
    { now, fetch: sh.fetch },
  );
}

const planRow = (w: ReturnType<typeof setup2>, token: string) => w.sql.rows("SELECT plan, subscription_id, subscription_status, stripe_mode FROM projects WHERE token = ?", token)[0]!;

describe("GenClass for Shopify: how long a store's data is kept (src/plans.ts longRetention)", () => {
  it("past 90 days only for a store whose dashboard shows the year: Scale, Custom, and a pilot of one of them; not Grow", async () => {
    const { w, token } = await store();
    const kept = () => {
      const l = longRetention(now(), "live")!;
      return w.sql.db.prepare(`SELECT 1 AS x FROM projects WHERE token = ? AND token IN (${l.tokens})`).all(token, ...(l.params as string[])).length > 0;
    };
    const year = async () => linkRanges(await projectAccess(w.sql.api, { account_id: null, token }, w.env, now()), true).includes("1y");
    const until = new Date(now().getTime() + 30 * 86_400_000).toISOString();
    const seen: Record<string, boolean> = {};
    for (const p of [...STORE_PLANS, CUSTOM]) {
      w.sql.db.prepare("UPDATE projects SET plan = ?, subscription_id = 'gid://shopify/AppSubscription/1', subscription_status = 'active', current_period_end = ?, stripe_mode = 'shopify', comp_until = NULL, comp_plan = NULL WHERE token = ?").run(p.plan.id, until, token);
      forgetOwner(token);
      seen[p.id] = kept();
      expect(kept(), p.id).toBe(await year());
      w.sql.db.prepare("UPDATE projects SET plan = NULL, subscription_id = NULL, subscription_status = NULL, current_period_end = NULL, stripe_mode = NULL, comp_until = ?, comp_plan = ? WHERE token = ?").run(until, p.plan.id, token);
      forgetOwner(token);
      seen[`${p.id} pilot`] = kept();
      expect(kept(), `${p.id} pilot`).toBe(await year());
    }
    // a pilot of "free" names no plan to grant, so it is GenClass's own grant (plans.ts grantPlan)
    expect(seen).toEqual({ free: false, "free pilot": true, grow: false, "grow pilot": false, scale: true, "scale pilot": true, custom: true, "custom pilot": true });
  });
});

describe("GenClass for Shopify (src/shopify/billing.ts): the plans", () => {
  it("sells Free, Grow and Scale with GenClass's own limits, in words that are true of the store's dashboard", () => {
    expect(STORE_PLANS.map((p) => [p.id, p.plan.id, p.monthly, p.yearly, p.trialDays])).toEqual([
      ["free", "free", 0, null, 0],
      ["grow", "team", 2500, 25000, 7],
      ["scale", "business", 7900, 79000, 7],
    ]);
    // Free's private link shows 30 days; a paid store shows its plan's ranges
    expect(planLines(STORE_PLANS[0]!)).toEqual(["5,000 recordings a month", "30 days of history", "40 Cluks answers a day"]);
    expect(planLines(STORE_PLANS[1]!)).toEqual(["20,000 recordings a month", "90 days of history", "100 Cluks answers a day"]);
    expect(planLines(STORE_PLANS[2]!)).toEqual(["Unlimited recordings a month", "A year of history", "250 Cluks answers a day"]);
    expect(storePlanFor(STORE_PLANS[2]!.plan).id).toBe("scale");
    expect(testShop("a.myshopify.com, acme-gear.myshopify.com", SHOP)).toBe(true);
    expect(testShop("*", SHOP)).toBe(true);
    expect(testShop(undefined, SHOP)).toBe(false);
  });
});

describe("GenClass for Shopify (src/shopify/billing.ts): choosing a plan", () => {
  beforeEach(() => resetClock());

  it("shows the Plan page on Free, in the app's menu and on Home", async () => {
    const { w, sh } = await store();
    const home = await (await open(w.env, sh)).text();
    expect(home).toContain('<s-link href="/shopify/plan?');
    expect(home).toContain("See plans");
    const r = await open(w.env, sh, "/shopify/plan");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Your store is on Free");
    expect(html).toContain("Paid plans start with a 7-day free trial.");
    for (const n of ["Free", "Grow", "Scale"]) expect(html).toContain(`data-name="${n}"`);
    expect(html).toContain('data-m="$25" data-y="$250"');
    expect(html).toContain('data-m="$79" data-y="$790"');
    // a store that pays nothing yet sees the year's price first (the owner, 2026-12-29)
    expect(html).toContain('data-m="$25" data-y="$250">$250</span>');
    expect(html).toContain("Shopify bills paid plans on your Shopify invoice");
    expect(html).not.toContain("/account/billing");
  });

  it("asks Shopify for the charge, then gives the store the plan once Shopify says it is active", async () => {
    const { w, sh, token } = await store();
    const r = await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "grow", interval: "monthly" });
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(j.url).toMatch(/^https:\/\/admin\.shopify\.com\/store\/acme-gear\/charges\//);
    expect(j.test).toBe(false);
    expect(sh.billing.created[0]).toMatchObject({
      name: "GenClass Grow",
      returnUrl: "https://admin.shopify.com/store/acme-gear/apps/genclass/shopify/plan",
      trialDays: 7,
      test: false,
      lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: "25.00", currencyCode: "USD" }, interval: "EVERY_30_DAYS" } } }],
    });
    // nothing changes before the owner approves
    expect(planRow(w, token).plan).toBeNull();
    // approved: Shopify sends them back to the Plan page, which reads the plan
    sh.billing.active = [activeSub("GenClass Grow", { trialDays: 7 })];
    const back = await call(w.env, "GET", `/shopify/plan?embedded=1&shop=${SHOP}&charge_id=101&id_token=${encodeURIComponent(await tokenFor())}`, { fetch: sh.fetch, origin: null });
    const html = await back.text();
    expect(html).toContain("Your store is on Grow, $25 a month");
    expect(html).toContain("Free trial until");
    expect(html).toContain('"returned":true');
    expect(planRow(w, token)).toEqual({ plan: "team", subscription_id: "gid://shopify/AppSubscription/101", subscription_status: "trialing", stripe_mode: "shopify" });
    // the store's app has Solo Dev's limits everywhere: its access, its recordings, its dashboard's ranges
    const access = await projectAccess(w.env.DB as never, { token, account_id: null }, w.env as never, now());
    expect(access).toMatchObject({ source: "paid" });
    expect(access.plan.id).toBe("team");
    forgetOwner(token);
    expect((await ownerOf(w.env.DB as never, token, now().getTime()))!.plan.id).toBe("team");
    expect(linkRanges(access, true)).toContain("90d");
    expect(linkRanges(access, false)).not.toContain("90d");
    const home = await (await open(w.env, sh)).text();
    expect(home).toContain("Change plan");
  });

  it("bills by the year, switches plans, and cancels to Free at once", async () => {
    const { w, sh, token } = await store();
    sh.billing.active = [activeSub("GenClass Grow")];
    expect(((await (await api(w.env, sh, "GET", "/shopify/api/plan")).json()) as any)).toMatchObject({ plan: "grow", interval: "monthly", price: "$25 a month", synced: true });
    // the same plan by the year is a new charge; choosing what the store has changes nothing
    expect(((await (await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "grow", interval: "monthly" })).json()) as any).url).toBeNull();
    const y = (await (await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "scale", interval: "yearly" })).json()) as any;
    expect(y.url).toBeTruthy();
    expect(sh.billing.created.at(-1)).toMatchObject({ name: "GenClass Scale", lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: "790.00" }, interval: "ANNUAL" } } }] });
    // Free cancels the subscription now
    const f = (await (await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "free" })).json()) as any;
    expect(f).toMatchObject({ ok: true, url: null, plan: "free" });
    expect(sh.billing.cancelled).toEqual(["gid://shopify/AppSubscription/101"]);
    expect(planRow(w, token).plan).toBeNull();
    expect((await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "gold" })).status).toBe(400);
  });

  it("makes test charges on development stores and the stores SHOPIFY_TEST_SHOPS names", async () => {
    const a = await store({ SHOPIFY_TEST_SHOPS: SHOP });
    expect(((await (await api(a.w.env, a.sh, "POST", "/shopify/api/plan", { plan: "grow" })).json()) as any).test).toBe(true);
    expect(a.sh.billing.created[0]!.test).toBe(true);
    const b = await store();
    b.sh.billing.dev = true;
    await api(b.w.env, b.sh, "POST", "/shopify/api/plan", { plan: "grow" });
    expect(b.sh.billing.created[0]!.test).toBe(true);
    // a test subscription shows as one
    b.sh.billing.active = [activeSub("GenClass Grow", { test: true })];
    expect(await (await open(b.w.env, b.sh, "/shopify/plan")).text()).toContain("Test charge: nothing is billed");
    // and the app's row says so: it has the plan, and is not one somebody pays for (src/plans.ts pays)
    for (const [over, status, paid] of [[{ test: true }, "test", false], [{ test: true, trialDays: 7 }, "test_trialing", false], [{ trialDays: 7 }, "trialing", true], [{}, "active", true]] as const) {
      b.sh.billing.active = [activeSub("GenClass Grow", over)];
      await api(b.w.env, b.sh, "GET", "/shopify/api/plan");
      expect(planRow(b.w, b.token)).toMatchObject({ plan: "team", subscription_status: status });
      forgetOwner(b.token);
      const a = await projectAccess(b.w.env.DB!, b.w.sql.rows("SELECT * FROM projects WHERE token = ?", b.token)[0] as never, b.w.env, now());
      expect([a.plan.id, a.source, pays(a)], status).toEqual(["team", "paid", paid]);
    }
  });

  it("gives one free trial per store: days already used count", async () => {
    const { w, sh } = await store();
    sh.billing.all = [{ status: "CANCELLED", createdAt: new Date(now().getTime() - 3 * 86_400_000).toISOString() }, { status: "DECLINED", createdAt: new Date(now().getTime() - 20 * 86_400_000).toISOString() }];
    await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "grow" });
    expect(sh.billing.created[0]!.trialDays).toBe(4);
    sh.billing.all = [{ status: "CANCELLED", createdAt: new Date(now().getTime() - 30 * 86_400_000).toISOString() }];
    await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "scale" });
    expect(sh.billing.created[1]!.trialDays).toBeNull();
    const html = await (await open(w.env, sh, "/shopify/plan")).text();
    expect(html).toContain('"trial":0');
    expect(html).not.toContain("Paid plans start with");
    expect(html).toContain("Choose a paid plan for more recordings");
  });

  it("says what Shopify said when it refuses the charge", async () => {
    const { w, sh, token } = await store();
    sh.billing.refuse = "Apps without a public distribution cannot use the Billing API";
    const r = await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "grow" });
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).error).toBe("Shopify said: Apps without a public distribution cannot use the Billing API");
    expect(planRow(w, token).plan).toBeNull();
  });

  it("never writes over an app's own Stripe plan", async () => {
    const { w, sh, token } = await store();
    const a = await signedIn(w.env);
    w.sql.db.prepare("UPDATE projects SET account_id = ?, id = COALESCE(id, 'bbbbbbbbbbbbbbbb'), plan = 'team', subscription_id = 'sub_stripe1', stripe_mode = 'live' WHERE token = ?").run(a.account.id, token);
    sh.billing.active = [activeSub("GenClass Scale")];
    await api(w.env, sh, "GET", "/shopify/api/plan");
    expect(planRow(w, token)).toMatchObject({ plan: "team", subscription_id: "sub_stripe1", stripe_mode: "live" });
    sh.billing.active = [];
    await api(w.env, sh, "GET", "/shopify/api/plan");
    expect(planRow(w, token)).toMatchObject({ plan: "team", stripe_mode: "live" });
  });
});

describe("GenClass for Shopify (src/shopify/billing.ts): Shopify's webhooks", () => {
  beforeEach(() => resetClock());

  it("follows app_subscriptions/update, and uninstalling ends the plan", async () => {
    const { w, sh, token } = await store();
    sh.billing.active = [activeSub("GenClass Scale", { id: "gid://shopify/AppSubscription/7", currentPeriodEnd: "2027-01-20T00:00:00Z" })];
    expect((await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { admin_graphql_api_id: "gid://shopify/AppSubscription/7", status: "ACTIVE" } })).status).toBe(200);
    expect(planRow(w, token)).toMatchObject({ plan: "business", subscription_id: "gid://shopify/AppSubscription/7", subscription_status: "active" });
    // cancelled in Shopify
    sh.billing.active = [];
    await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { admin_graphql_api_id: "gid://shopify/AppSubscription/7", status: "CANCELLED" } });
    expect(planRow(w, token).plan).toBeNull();
    // active again, then the app is removed
    sh.billing.active = [activeSub("GenClass Grow")];
    await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { status: "ACTIVE" } });
    expect(planRow(w, token).plan).toBe("team");
    await hook(w.env, sh, "app/uninstalled", { myshopify_domain: SHOP });
    expect(planRow(w, token)).toMatchObject({ plan: null, stripe_mode: null });
  });

  it("goes by the webhook's own status when the store's Admin API cannot be reached", async () => {
    const { w, sh, token } = await store();
    sh.billing.active = [activeSub("GenClass Grow", { id: "gid://shopify/AppSubscription/9" })];
    await api(w.env, sh, "GET", "/shopify/api/plan");
    expect(planRow(w, token).plan).toBe("team");
    w.sql.db.prepare("UPDATE shopify_shops SET access = NULL").run();
    // another subscription's end changes nothing; this one's does
    await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { admin_graphql_api_id: "gid://shopify/AppSubscription/8", status: "CANCELLED" } });
    expect(planRow(w, token).plan).toBe("team");
    await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { admin_graphql_api_id: "gid://shopify/AppSubscription/9", status: "PENDING" } });
    expect(planRow(w, token).plan).toBe("team");
    await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { admin_graphql_api_id: "gid://shopify/AppSubscription/9", status: "FROZEN" } });
    expect(planRow(w, token).plan).toBeNull();
  });
});

describe("GenClass for Shopify (src/shopify/billing.ts): free, with no price (SHOPIFY_PLANS unset)", () => {
  beforeEach(() => resetClock());

  it("has no Plan page, plan card or price, and no plan to choose", async () => {
    const { w, sh } = await store({ SHOPIFY_PLANS: undefined });
    const home = await (await open(w.env, sh)).text();
    expect(home).not.toContain("/shopify/plan");
    expect(home).not.toContain(`heading="Your plan"`);
    expect(home).not.toContain("See plans");
    const r = await open(w.env, sh, "/shopify/plan");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).not.toContain("Your store is on");
    expect(html).not.toMatch(/\$\d/);
    for (const n of ["Grow", "Scale"]) expect(html).not.toContain(n);
    expect((await api(w.env, sh, "GET", "/shopify/api/plan")).status).toBe(404);
    expect((await api(w.env, sh, "POST", "/shopify/api/plan", { plan: "grow" })).status).toBe(404);
    expect(sh.billing.created).toEqual([]);
  });

  it("keeps a plan Shopify already bills: its webhook still gives the store the plan", async () => {
    const { w, sh, token } = await store({ SHOPIFY_PLANS: undefined });
    sh.billing.active = [activeSub("GenClass Grow", { id: "gid://shopify/AppSubscription/9" })];
    await hook(w.env, sh, "app_subscriptions/update", { app_subscription: { admin_graphql_api_id: "gid://shopify/AppSubscription/9", status: "ACTIVE" } });
    expect(planRow(w, token).plan).toBe("team");
  });
});

describe("GenClass for Shopify (src/shopify/billing.ts): a pilot and the store's own offer", () => {
  beforeEach(() => resetClock());
  const later = (days: number) => new Date(now().getTime() + days * 86_400_000).toISOString();
  const free = (w: any, token: string) => projectAccess(w.env.DB, { token }, w.env, now());

  it("a pilot (GenClass's grant on the store's app) gives everything until its date, with no charge", async () => {
    const { w, sh, token } = await store({ SHOPIFY_PLANS: undefined });
    w.sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'enterprise' WHERE token = ?").run(later(30), token);
    forgetOwner(token);
    const a = await free(w, token);
    expect(a).toMatchObject({ source: "comp" });
    expect(a.plan.id).toBe("enterprise");
    expect((await ownerOf(w.env.DB, token, now().getTime()))!.plan.id).toBe("enterprise");
    expect(linkRanges(a, true)).toContain("1y");
    const home = await (await open(w.env, sh)).text();
    expect(home).toContain(`heading="Your plan"`);
    expect(home).toContain("<b class=\"gc-ink\">Pilot</b>: Unlimited recordings a month, a year of history, 250 Cluks answers a day, free until");
    expect(home).not.toContain('id="offer-accept"');
    expect(sh.billing.created).toEqual([]);
    // over: Free again
    w.sql.db.prepare("UPDATE projects SET comp_until = ? WHERE token = ?").run(new Date(now().getTime() - 1000).toISOString(), token);
    forgetOwner(token);
    expect((await free(w, token)).plan.id).toBe("free");
  });

  it("never gives a grant to an app with no account that is not a store's", async () => {
    const { w, token } = await store({ SHOPIFY_PLANS: undefined });
    w.sql.db.prepare("DELETE FROM shopify_shops WHERE token = ?").run(token);
    w.sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'enterprise' WHERE token = ?").run(later(30), token);
    forgetOwner(token);
    expect((await free(w, token)).plan.id).toBe("free");
    expect((await ownerOf(w.env.DB, token, now().getTime()))!.plan.id).toBe("free");
  });

  it("shows the store its own offer, charges it through Shopify on Accept, and Cancel plan ends it", async () => {
    const { w, sh, token } = await store({ SHOPIFY_PLANS: undefined });
    // no offer yet: nothing to accept
    expect((await api(w.env, sh, "POST", "/shopify/api/offer", { action: "accept" })).status).toBe(404);
    w.sql.db.prepare("UPDATE shopify_shops SET offer_cents = 100000, offer_days = 30, offer_at = ? WHERE token = ?").run(now().toISOString(), token);
    const home = await (await open(w.env, sh)).text();
    expect(home).toContain("<b class=\"gc-ink\">Your offer</b>: Unlimited recordings a month, a year of history, 250 Cluks answers a day, for $1,000 a month, the first 30 days free.");
    expect(home).toContain('id="offer-accept"');
    expect(home).not.toContain("Grow");
    const r = (await (await api(w.env, sh, "POST", "/shopify/api/offer", { action: "accept" })).json()) as any;
    expect(r.url).toMatch(/^https:\/\/admin\.shopify\.com\//);
    expect(sh.billing.created[0]).toMatchObject({
      name: "GenClass Custom",
      trialDays: 30,
      returnUrl: "https://admin.shopify.com/store/acme-gear/apps/genclass/shopify",
      lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: "1000.00", currencyCode: "USD" }, interval: "EVERY_30_DAYS" } } }],
    });
    // approved in Shopify: back on Home, the store has the Custom plan (Enterprise's limits)
    sh.billing.active = [activeSub("GenClass Custom", { id: "gid://shopify/AppSubscription/55", trialDays: 30, currentPeriodEnd: later(30) })];
    const back = await (await call(w.env, "GET", `/shopify?embedded=1&shop=${SHOP}&charge_id=55&id_token=${encodeURIComponent(await tokenFor())}`, { fetch: sh.fetch, origin: null })).text();
    expect(planRow(w, token)).toMatchObject({ plan: "enterprise", subscription_id: "gid://shopify/AppSubscription/55", stripe_mode: "shopify" });
    expect(back).toContain("<b class=\"gc-ink\">Custom</b>");
    expect(back).toContain("$1,000 a month, billed by Shopify on your Shopify invoice, after your free days.");
    expect(back).toContain('id="offer-cancel"');
    expect(back).toContain('data-returned="1"');
    expect(storePlanFor(planRow(w, token).plan === "enterprise" ? CUSTOM.plan : STORE_PLANS[0]!.plan).id).toBe("custom");
    // accepting again changes nothing
    expect(((await (await api(w.env, sh, "POST", "/shopify/api/offer", { action: "accept" })).json()) as any).url).toBeNull();
    expect(sh.billing.created).toHaveLength(1);
    // Cancel plan: Shopify cancels it, the store is on Free again, the offer stays to accept later
    sh.billing.active = [activeSub("GenClass Custom", { id: "gid://shopify/AppSubscription/55" })];
    const c = await api(w.env, sh, "POST", "/shopify/api/offer", { action: "cancel" });
    expect(c.status).toBe(200);
    expect(sh.billing.cancelled).toEqual(["gid://shopify/AppSubscription/55"]);
    expect(planRow(w, token).plan).toBeNull();
    expect(await (await open(w.env, sh)).text()).toContain('id="offer-accept"');
    expect((await api(w.env, sh, "POST", "/shopify/api/offer", { action: "gold" })).status).toBe(400);
  });

  it("after a pilot, the offer reads as what comes next", async () => {
    const { w, sh, token } = await store({ SHOPIFY_PLANS: undefined });
    w.sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'enterprise' WHERE token = ?").run(later(30), token);
    w.sql.db.prepare("UPDATE shopify_shops SET offer_cents = 150000, offer_days = 0 WHERE token = ?").run(token);
    const home = await (await open(w.env, sh)).text();
    expect(home).toContain("<b class=\"gc-ink\">Pilot</b>");
    expect(home).toContain("<b class=\"gc-ink\">After the pilot</b>: Unlimited recordings a month, a year of history, 250 Cluks answers a day, for $1,500 a month.");
  });
});
