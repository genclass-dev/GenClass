import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { resetStripeCache, retentionOffer, RETENTION_COUPON, subscriptionState } from "../src/stripe.js";
import { call, createApp, deliver, fakeStripe, GENCLASS_PORTAL, price, resetClock, setPlan, setup, signedIn, stripeEvent, subscription, WEBHOOK_SECRET } from "./account-helpers.js";

// Every plan sold by the year too, and yearly the billing shown first (the owner, 2026-12-29; plans.json version 11):
// the billing page and an app's plan page open on Yearly with one switch to Monthly, Checkout buys what the page showed
// (and a month when a request names no interval, as pages from before did), a link opens Checkout by itself only when
// it says how it is billed, and an account that pays by the year is told the year's price. On the real plans.json.
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL };
const CUS = "cus_ada0000001";
const SUB = "sub_ada0000001";

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
});

const text = async (r: Promise<Response> | Response) => (await r).text();

describe("the plans open on Yearly, Monthly one press away", () => {
  it("the billing page: Yearly pressed, both prices in the page, and ?interval=monthly opens it on Monthly", async () => {
    const t = setup(LIVE);
    const { cookie } = await signedIn(t.env);
    const page = (q = "") => text(call(t.env, "GET", `/account/billing${q}`, { cookie }));
    for (const [q, shown] of [["", "yearly"], ["?interval=weekly", "yearly"], ["?plan=solo-dev", "yearly"], ["?plan=solo-dev&interval=monthly", "monthly"], ["?plan=startup&seats=7&interval=yearly", "yearly"]] as const) {
      const html = await page(q);
      expect(html, q).toContain(`id="plans" data-bill="${shown}"`);
      for (const v of ["monthly", "yearly"]) expect(html, `${q} ${v}`).toContain(`data-bill-set="${v}" aria-pressed="${v === shown}"`);
    }
    const html = await page();
    // the price not shown is hidden by the page's own CSS, so it is right before any script runs, and without one
    expect(html).toContain('[data-bill="monthly"] .py,[data-bill="yearly"] .pm{display:none}');
    // every button that buys a plan with a year's price says so; Enterprise has none to press
    expect([...html.matchAll(/<button[^>]*data-plan="(\w+)"/g)].map((m) => [m[1], m[0].includes("data-yearly")])).toEqual([["team", true], ["business", true]]);
  });

  it("an app's plan page: the same switch, and the price it goes on to", async () => {
    const t = setup(LIVE);
    const { cookie } = await signedIn(t.env);
    const app = await createApp(t.env, cookie, "Shop");
    const html = await text(call(t.env, "GET", `/account/billing?project=${app.id}`, { cookie }));
    expect(html).toContain('data-bill="yearly"');
    expect(html).toContain('data-bill-set="yearly" aria-pressed="true"');
    expect(html).toContain('<span class="pm">$25 / month</span><span class="py">$250 / year</span>');
    expect(await text(call(t.env, "GET", `/account/billing?project=${app.id}&interval=monthly`, { cookie }))).toContain('data-bill="monthly"');
    // signed out, what the link says about billing survives the sign-in
    expect(decodeURIComponent((await call(t.env, "GET", `/account/billing?project=${app.id}&interval=monthly&start=1`, {})).headers.get("location")!)).toBe(`/login?next=/account/billing?project=${app.id}&interval=monthly&start=1`);
  });

  it("a link opens Checkout by itself only when it says how the plan is billed", async () => {
    const t = setup(LIVE);
    const { cookie } = await signedIn(t.env);
    const go = async (q: string) => (await text(call(t.env, "GET", `/account/billing?plan=solo-dev&start=1${q}`, { cookie }))).includes('"go":true');
    // a link sent before the yearly price quoted US$25: it opens the plans, where the year's price shows, not a US$250 Checkout
    expect([await go(""), await go("&interval=yearly"), await go("&interval=monthly"), await go("&interval=weekly")]).toEqual([false, true, true, false]);
  });
});

describe("POST /api/billing/checkout buys what the page showed", () => {
  it("Solo Dev by the year, with its trial; by the month when asked, or when nothing is said", async () => {
    const t = setup(LIVE);
    const s = fakeStripe();
    const bought: unknown[] = [];
    for (const [i, interval] of (["yearly", "monthly", undefined] as const).entries()) {
      const { cookie } = await signedIn(t.env, `p${i}@example.com`);
      const r = await call(t.env, "POST", "/api/billing/checkout", { body: { plan: "team", ...(interval ? { interval } : {}) }, cookie, fetch: s.fetch });
      expect(r.status, String(interval)).toBe(200);
      const f = s.calls.filter((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions").at(-1)!.form!;
      bought.push([f.get("line_items[0][price]"), f.get("line_items[0][quantity]"), f.get("metadata[genclass_price]"), f.get("subscription_data[trial_period_days]")]);
    }
    expect(bought).toEqual([
      ["price_team000002", "1", "genclass_team_yearly", "7"],
      ["price_team000001", "1", "genclass_team_monthly", "7"],
      ["price_team000001", "1", "genclass_team_monthly", "7"],
    ]);
  });
});

describe("an account that pays by the year", () => {
  const sub = (account: string, key: string, status = "active", quantity = 1, over: Record<string, unknown> = {}) =>
    subscription(SUB, account, CUS, key, status, { items: { data: [{ id: "si_ada0000001", current_period_end: 1_792_000_000, quantity, price: price(key) }] }, discounts: [], ...over });

  it("the webhook keeps how it is billed, and the pages say that price", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    const s = fakeStripe();
    s.genclassCustomer(CUS, a.account.id);
    t.sql.db.prepare("UPDATE accounts SET stripe_customer_id = ?, stripe_mode = 'live' WHERE id = ?").run(CUS, a.account.id);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const apply = async (o: Record<string, unknown>) => {
      s.subs.set(SUB, o);
      expect(await (await deliver(t.env, stripeEvent("customer.subscription.updated", o), s.fetch)).json()).toMatchObject({ result: "applied" });
      return t.sql.rows("SELECT plan, billing_interval, seats FROM accounts")[0];
    };
    const page = () => text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(await apply(sub(a.account.id, "genclass_team_yearly"))).toEqual({ plan: "team", billing_interval: "yearly", seats: null });
    expect(await page()).toContain("You are on the <b>Solo Dev</b> plan, $250 / year. It renews on ");
    expect(await apply(sub(a.account.id, "genclass_team_monthly"))).toEqual({ plan: "team", billing_interval: "monthly", seats: null });
    expect(await page()).toContain("You are on the <b>Solo Dev</b> plan, $25 / month. It renews on ");
    expect(await apply(sub(a.account.id, "genclass_business_yearly", "active", 5))).toEqual({ plan: "business", billing_interval: "yearly", seats: 5 });
    log.mockRestore();
  });

  it("a subscription from before this was kept reads as monthly prices, never as a year it may not have", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    setPlan(t.sql, a.account.id, "team", { stripe_customer_id: CUS, stripe_mode: "live", subscription_id: SUB, subscription_status: "active", current_period_end: "2026-11-13T12:00:00.000Z" });
    expect(t.sql.rows("SELECT billing_interval FROM accounts")).toEqual([{ billing_interval: null }]);
    expect(await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }))).toContain("You are on the <b>Solo Dev</b> plan, $25 / month.");
  });

  it("the offer to stay (15% off for 6 months) is for monthly plans: a year's next payment comes after it has run out", async () => {
    const t = setup(LIVE);
    const s = fakeStripe();
    expect(s.coupons.has(RETENTION_COUPON)).toBe(true);
    const offer = (o: Record<string, unknown>) => retentionOffer(t.env, s.fetch, o, [o]);
    expect(await offer(sub("acct", "genclass_team_monthly"))).toMatchObject({ percent: 15, months: 6 });
    for (const status of ["active", "trialing"]) expect(await offer(sub("acct", "genclass_team_yearly", status)), status).toBeNull();
    expect(await offer(sub("acct", "genclass_business_yearly", "active", 5))).toBeNull();
  });

  it("Stripe's own interval counts too: a yearly price whose key was moved to a newer price is still a year", () => {
    const old = { ...price("genclass_team_yearly"), lookup_key: "genclass_team_yearly_retired_price_1", recurring: { interval: "year" } };
    expect(subscriptionState(sub("acct", "genclass_team_yearly", "active", 1, { items: { data: [{ id: "si_1", quantity: 1, price: old }] } }))).toMatchObject({ plan: "team", interval: "yearly" });
    expect(subscriptionState(sub("acct", "genclass_team_monthly"))).toMatchObject({ plan: "team", interval: "monthly" });
  });
});
