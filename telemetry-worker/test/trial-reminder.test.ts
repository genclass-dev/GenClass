// The reminder before a trial turns paid (src/stripe.ts trialReminder, src/trial-email.ts): Stripe's
// customer.subscription.trial_will_end, three days before the end, sends the account's email the day, what is charged
// then and where to cancel, once per event, and only for the account's own GenClass subscription still in its trial.
// On the real plans (billing/plans.json); Stripe is the fake of test/account-helpers.ts.
import { beforeEach, describe, expect, it } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import type { EmailMessage } from "../src/report.js";
import { mailboxHash } from "../src/report-confirm.js";
import { resetStripeCache, WEBHOOK_EVENTS } from "../src/stripe.js";
import { amountText, dayText, trialEndingEmail } from "../src/trial-email.js";
import { confirmMailbox, createApp, deliver, fakeStripe, GENCLASS_PORTAL, price, resetClock, setPlan, setup, signedIn, stripeEvent, subscription, T0, WEBHOOK_SECRET } from "./account-helpers.js";

const CUS = "cus_ada0000001";
const SUB = "sub_ada0000001";
/** The trial ends 3 days after T0 (2026-10-16 12:00 UTC). */
const END = Math.floor(T0.getTime() / 1000) + 3 * 86_400;
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL };

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
});

/** A Solo Dev trial (or `lookup`) with its price as Stripe returns it, an EMAIL binding that keeps what it is given. */
async function trialing(o: { lookup?: string; amount?: number; quantity?: number; interval?: string; over?: Record<string, unknown>; email?: Partial<{ send: (m: EmailMessage) => Promise<unknown> }> | null; confirmed?: boolean } = {}) {
  const sent: EmailMessage[] = [];
  const EMAIL = o.email === null ? undefined : { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; }, ...(o.email ?? {}) };
  const t = setup({ ...LIVE, EMAIL } as never);
  const a = await signedIn(t.env);
  if (o.confirmed !== false) confirmMailbox(t.sql, a.account.id);
  const s = fakeStripe();
  s.genclassCustomer(CUS, a.account.id);
  const lookup = o.lookup ?? "genclass_team_monthly";
  const item = { id: "si_ada0000001", quantity: o.quantity ?? 1, current_period_end: END, price: { ...price(lookup), unit_amount: o.amount ?? 2500, currency: "usd", recurring: { interval: o.interval ?? "month", interval_count: 1 } } };
  const sub: Record<string, any> = subscription(SUB, a.account.id, CUS, lookup, "trialing", { trial_end: END, discounts: [], default_payment_method: "pm_card000001", items: { data: [item] }, ...o.over });
  s.subs.set(SUB, sub);
  setPlan(t.sql, a.account.id, lookup.includes("business") ? "business" : "team", { stripe_customer_id: CUS, subscription_id: SUB, subscription_status: "trialing", stripe_mode: "live", current_period_end: new Date(END * 1000).toISOString() });
  const send = (id?: string) => deliver(t.env, stripeEvent("customer.subscription.trial_will_end", sub, id), s.fetch);
  return { ...t, ...a, s, sub, sent, send };
}

describe("customer.subscription.trial_will_end: the reminder before the trial turns paid", () => {
  it("is one of the endpoint's events (scripts/stripe-setup.mjs subscribes it)", () => {
    expect(WEBHOOK_EVENTS).toContain("customer.subscription.trial_will_end");
  });

  it("emails the account the day, the price after it and the billing page; once per event; the plan is not changed", async () => {
    const t = await trialing();
    const r = await t.send("evt_trialend00001");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ received: true, result: "applied" });
    expect(t.sent).toHaveLength(1);
    const m = t.sent[0]!;
    expect(m.to).toBe("ada@example.com");
    expect(m.from).toEqual({ email: "report@genclass.dev", name: "GenClass" });
    expect(m.replyTo).toBe("mehar@genclass.dev");
    expect(m.headers).toEqual({ "X-GenClass-Billing": "trial-ending" });
    expect(m.subject).toBe("Your GenClass trial ends on October 16, 2026");
    expect(m.text).toBe(
      "Your free trial of Solo Dev ends on October 16, 2026. Then your card is charged $25 a month.\n\n" +
        "To stop it, cancel on your billing page before October 16, 2026. Nothing is charged. https://genclass.dev/account/billing\n\n" +
        "To keep it, do nothing.",
    );
    expect(m.html).toContain('<a href="https://genclass.dev/account/billing" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px">Cancel or keep it</a>');
    expect(m.html).not.toMatch(/border-radius|—/);
    // the same event again: nothing more
    expect(await (await t.send("evt_trialend00001")).json()).toEqual({ received: true, duplicate: true });
    expect(t.sent).toHaveLength(1);
    // nothing about the plan changed, and nothing was written to Stripe
    expect(t.sql.rows("SELECT plan, subscription_status FROM accounts")[0]).toEqual({ plan: "team", subscription_status: "trialing" });
    expect(t.s.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("says what Stripe will charge: seats, a yearly price, another currency, a discount; an app's own plan links to its page", async () => {
    const seats = await trialing({ lookup: "genclass_business_monthly", amount: 7900, quantity: 5 });
    await seats.send();
    expect(seats.sent[0]!.text).toContain("Then your card is charged $395 a month for 5 seats.");
    const yearly = await trialing({ lookup: "genclass_business_yearly", amount: 79000, quantity: 5, interval: "year" });
    await yearly.send();
    expect(yearly.sent[0]!.text).toContain("Then your card is charged $3,950 a year for 5 seats.");
    const off = await trialing({ over: { discounts: ["di_promo000001"] } });
    await off.send();
    expect(off.sent[0]!.text).toContain("Then your card is charged $25 a month before your discount.");
    const app = await trialing();
    const shop = await createApp(app.env, app.cookie, "Shop");
    app.sub.metadata = { ...app.sub.metadata, genclass_project: shop.id };
    await app.send();
    expect(app.sent[0]!.text).toContain(`https://genclass.dev/account/billing?project=${shop.id}`);
    expect(amountText(3450, "cad")).toBe("CA$34.50");
    expect(dayText(new Date("2026-12-23T23:30:00Z"))).toBe("December 23, 2026");
    expect(trialEndingEmail({ plan: "Solo Dev", ends: new Date(END * 1000), charge: null, discount: false, url: "https://genclass.dev/account/billing" }).text).toContain("Then your card is charged the Solo Dev plan's price.");
  });

  it("sends nothing for a trial set to end, a subscription past its trial, another account's or another business's subscription, or with no email binding", async () => {
    const ending = await trialing({ over: { cancel_at_period_end: true } });
    // (a trial cancelled in the portal is ended at once by the subscription events; this one only gets no reminder)
    expect((await ending.send()).status).toBe(200);
    expect(ending.sent).toEqual([]);
    const paid = await trialing();
    paid.sub.status = "active";
    await paid.send();
    expect(paid.sent).toEqual([]);
    const over = await trialing({ over: { trial_end: Math.floor(T0.getTime() / 1000) - 60 } });
    await over.send();
    expect(over.sent).toEqual([]);
    const other = await trialing();
    other.sub.metadata = { genclass: "1", genclass_account: "someoneelse00000000000" };
    other.s.customers.get(CUS)!.metadata.genclass_account = "someoneelse00000000000";
    await other.send();
    expect(other.sent).toEqual([]);
    const store = await trialing({ over: { metadata: {} } });
    store.sub.id = "sub_other000001";
    store.sub.items.data[0].price = { ...price(null), unit_amount: 2500, currency: "usd", recurring: { interval: "month" } };
    await store.send();
    expect(store.sent).toEqual([]);
    const quiet = await trialing({ email: null });
    expect((await quiet.send()).status).toBe(200);
  });

  it("only to an address somebody confirmed (src/report-confirm.ts mailOf): never to a typed one nobody confirmed, nor to a mailbox that said 'This wasn't me'; one that cannot be read answers 500", async () => {
    const typed = await trialing({ confirmed: false });
    expect(await (await typed.send("evt_trialend00003")).json()).toEqual({ received: true, result: "ignored" });
    expect(typed.sent).toEqual([]);
    const blocked = await trialing();
    blocked.sql.db.prepare("INSERT INTO report_blocks (hash, created) VALUES (?, ?)").run(await mailboxHash("ada@example.com"), T0.toISOString());
    await blocked.send();
    expect(blocked.sent).toEqual([]);
    // reports stopped at an address Google vouched for: a notice about the account still goes
    const stopped = await trialing({ confirmed: false });
    stopped.sql.db.prepare("UPDATE accounts SET email_verified = 1, report_stopped = ? WHERE id = ?").run(T0.toISOString(), stopped.account.id);
    await stopped.send();
    expect(stopped.sent).toHaveLength(1);
    // the answer could not be read: Stripe's retry asks again
    const unknown = await trialing();
    const DB = unknown.env.DB as any;
    const env = { ...unknown.env, DB: { ...DB, batch: DB.batch.bind(DB), prepare: (q: string) => { if (q.includes("report_blocks")) throw new Error("D1 is down"); return DB.prepare(q); } } } as typeof unknown.env;
    expect((await deliver(env, stripeEvent("customer.subscription.trial_will_end", unknown.sub, "evt_trialend00004"), unknown.s.fetch)).status).toBe(500);
    expect(unknown.sent).toEqual([]);
    expect(unknown.sql.rows("SELECT id FROM billing_events")).toEqual([]);
  });

  it("a send that fails answers 500 and records nothing, so Stripe's retry sends it", async () => {
    let down = true;
    const t = await trialing({
      email: {
        async send(m: EmailMessage) {
          if (down) throw new Error("down");
          t.sent.push(m);
          return { messageId: "m1" };
        },
      },
    });
    expect((await t.send("evt_trialend00002")).status).toBe(500);
    expect(t.sql.rows("SELECT id FROM billing_events")).toEqual([]);
    down = false;
    expect((await t.send("evt_trialend00002")).status).toBe(200);
    expect(t.sent).toHaveLength(1);
  });
});
