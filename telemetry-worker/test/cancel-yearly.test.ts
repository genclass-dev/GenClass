import { beforeEach, describe, expect, it } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { resetStripeCache } from "../src/stripe.js";
import { call, createApp, fakeStripe, GENCLASS_PORTAL, invoice, resetClock, setPlan, setup, signedIn, subscription, T0, WEBHOOK_SECRET } from "./account-helpers.js";

// Cancelling a yearly plan (the owner, 2026-12-29): one that is paid for runs to the end of its year and does not
// renew, and can be resumed until then (src/billing.ts cancelPlan, src/stripe.ts runsOut). A trial, an overdue
// payment and a renewal just refunded end at once, as a monthly plan does (test/cancel.test.ts). On the plans on sale.
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL, NOTIFY_WEBHOOK: "https://hooks.example.com/notify" };
const CUS = "cus_ada0000001";
const SUB = "sub_ada0000001";
const END = Math.floor(T0.getTime() / 1000) + 300 * 86_400;
const UNTIL = new Date(END * 1000).toISOString();

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
});

/** An account on Solo Dev, billed yearly unless `lookup` says otherwise, 65 days into its year. */
async function paying(status = "active", over: Record<string, unknown> = {}, lookup = "genclass_team_yearly") {
  const t = setup(LIVE);
  const a = await signedIn(t.env);
  const s = fakeStripe();
  s.genclassCustomer(CUS, a.account.id);
  const sub: Record<string, any> = subscription(SUB, a.account.id, CUS, lookup, status, { discounts: [], ...over });
  sub.items.data[0].current_period_end = END;
  s.subs.set(SUB, sub);
  setPlan(t.sql, a.account.id, "team", { stripe_customer_id: CUS, subscription_id: SUB, subscription_status: status, stripe_mode: "live", current_period_end: UNTIL });
  t.sql.db.prepare("UPDATE accounts SET billing_interval = ?").run(lookup.endsWith("yearly") ? "yearly" : "monthly");
  const row = () => t.sql.rows("SELECT plan, subscription_status, cancel_at_period_end, billing_interval FROM accounts")[0];
  const writes = () => s.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.url.pathname}`);
  const get = () => call(t.env, "GET", "/api/billing/cancel", { cookie: a.cookie, fetch: s.fetch });
  const post = (path: string, f = s.fetch) => call(t.env, "POST", path, { body: {}, cookie: a.cookie, fetch: f });
  const page = async () => (await call(t.env, "GET", "/account/billing", { cookie: a.cookie })).text();
  const notices = () => s.other.filter((o) => o.url === LIVE.NOTIFY_WEBHOOK).map((o) => JSON.parse(o.body) as { event: string; text: string });
  /** Its last invoice, a renewal paid `days` ago. */
  const renewed = (days: number) => {
    const start = Math.floor(T0.getTime() / 1000 - days * 86_400);
    const inv: Record<string, any> = { ...invoice("in_renewal0001", CUS, SUB, [["price_team_y001", 25_000]]), billing_reason: "subscription_cycle" };
    for (const l of inv.lines.data) l.period = { start, end: start + 365 * 86_400 };
    s.invoices.set(inv.id, inv);
    sub.items.data[0].current_period_start = start;
  };
  return { ...t, ...a, s, sub, row, writes, get, post, page, notices, renewed };
}

describe("cancelling a yearly plan that is paid for: it runs to the end of its year (src/billing.ts cancelPlan)", () => {
  it("the popups name the day it goes on to; the cancel sets it to end then, keeps the plan, refunds nothing and tells the owner", async () => {
    const t = await paying();
    expect(await (await t.get()).json()).toEqual({ ok: true, plan: "Solo Dev", trial: false, ends: UNTIL, until: UNTIL, refund: null, discount: false, offer: null });
    expect(t.writes()).toEqual([]);
    expect(await (await t.post("/api/billing/cancel")).json()).toEqual({ ok: true, ended: false, ends: UNTIL, refunded: null });
    expect(t.writes()).toEqual([`POST /v1/subscriptions/${SUB}`]);
    expect(Object.fromEntries(t.s.calls.find((c) => c.method === "POST")!.form!)).toEqual({ cancel_at_period_end: "true" });
    expect(t.sub.status).toBe("active");
    expect(t.row()).toEqual({ plan: "team", subscription_status: "active", cancel_at_period_end: 1, billing_interval: "yearly" });
    expect(t.notices().map((n) => n.event)).toEqual(["plan_cancelled"]);
    expect(t.notices()[0]!.text).toContain(`Solo Dev cancelled (yearly: it runs to ${UNTIL.slice(0, 10)} and does not renew; not refunded`);
    // a second press (a tab left open) changes nothing and tells nobody again
    expect(await (await t.post("/api/billing/cancel")).json()).toEqual({ ok: true, ended: false, ends: UNTIL, refunded: null });
    expect(t.writes()).toHaveLength(1);
    expect(t.notices()).toHaveLength(1);
  });

  it("the page then says until when it is kept and offers Resume plan, which undoes it", async () => {
    const t = await paying();
    const before = await t.page();
    expect(before).toContain("If you cancel, you keep it until then.");
    expect(before).not.toContain("If you cancel, it ends that day.");
    await t.post("/api/billing/cancel");
    const after = await t.page();
    expect(after).toContain("It is cancelled and will not renew; you can resume it below before then.");
    expect(after).toContain('<button class="btn" type="button" id="resumeplan"><span>Resume plan</span></button>');
    expect(after).not.toContain('id="cancelplan"');
    expect((await t.get()).status).toBe(409);
    expect((await t.post("/api/billing/resume")).status).toBe(200);
    expect(t.row()).toMatchObject({ plan: "team", cancel_at_period_end: 0 });
  });

  it("Stripe's flexible billing mode answers with a date (cancel_at) instead of the flag: read the same", async () => {
    const t = await paying("active", { cancel_at: END });
    expect(await (await t.post("/api/billing/cancel")).json()).toEqual({ ok: true, ended: false, ends: UNTIL, refunded: null });
    expect(t.writes()).toEqual([]);
    expect((await t.post("/api/billing/resume")).status).toBe(200);
    expect(t.sub.cancel_at).toBe(null);
  });

  it("within 3 days of a renewal that payment goes back to the card, and the plan ends at once", async () => {
    const t = await paying();
    t.renewed(2);
    expect(await (await t.get()).json()).toMatchObject({ until: null, refund: "250.00 USD" });
    expect(await (await t.post("/api/billing/cancel")).json()).toEqual({ ok: true, ended: true, ends: null, refunded: "250.00 USD" });
    expect(t.writes()).toEqual(["POST /v1/refunds", `DELETE /v1/subscriptions/${SUB}`]);
    expect(t.row()).toMatchObject({ plan: "free", subscription_status: "canceled" });
  });

  it("a refund Stripe refuses: nobody loses the year they paid for, and the owner is told why nothing went back", async () => {
    const t = await paying();
    t.renewed(1);
    const real = t.s.fetch;
    const f: typeof real = (input, init) => (String(input).endsWith("/v1/refunds") && init?.method === "POST" ? Promise.resolve(new Response(JSON.stringify({ error: { message: "refused" } }), { status: 400 })) : real(input, init));
    expect(await (await t.post("/api/billing/cancel", f)).json()).toEqual({ ok: true, ended: false, ends: UNTIL, refunded: null });
    expect(t.sub.status).toBe("active");
    expect(t.row()).toMatchObject({ plan: "team", cancel_at_period_end: 1 });
    expect(t.notices()[0]!.text).toContain("not refunded: Stripe refused the refund (");
  });

  it("nothing paid for the year yet (a trial, an overdue payment): it ends at once; a monthly plan still ends that day", async () => {
    for (const [status, over, lookup] of [["trialing", { trial_end: END }, "genclass_team_yearly"], ["past_due", {}, "genclass_team_yearly"], ["active", {}, "genclass_team_monthly"]] as const) {
      const t = await paying(status, over, lookup);
      expect(await (await t.get()).json(), status).toMatchObject({ until: null });
      expect(await (await t.post("/api/billing/cancel")).json(), status).toEqual({ ok: true, ended: true, ends: null, refunded: null });
      expect(t.writes(), status).toEqual([`DELETE /v1/subscriptions/${SUB}`]);
      expect(t.row(), status).toMatchObject({ plan: "free", subscription_status: "canceled" });
    }
  });

  it("the plan, its apps and its limits stay until that day", async () => {
    const t = await paying();
    const shop = await createApp(t.env, t.cookie, "Shop");
    await t.post("/api/billing/cancel");
    const b: any = await (await call(t.env, "GET", "/api/billing", { cookie: t.cookie })).json();
    expect(b).toMatchObject({ access: "paid" });
    const app: any = await (await call(t.env, "GET", `/api/billing?project=${shop.id}`, { cookie: t.cookie })).json();
    expect(JSON.stringify(app)).not.toContain('"locked":"');
  });
});
