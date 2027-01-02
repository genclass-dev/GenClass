// GenClass for Shopify: the store's plan, charged through Shopify Billing (App Store requirement 1.2: an App Store app
// charges merchants only through Shopify). The Billing API, not Shopify's hosted plan page: the plans live here and
// the app's own Plan page sells them.
//
// - Prices are in US dollars. Shopify bills the merchant on their Shopify invoice, in their store's currency, and pays
//   GenClass (no revenue share on the first US$1M of lifetime app revenue, 15% after, and a 2.9% processing fee).
// - A store plan is a GenClass plan (billing/plans.json) under a name a store owner reads: Grow gives the store's app
//   Solo Dev's limits, Scale Startup's. The store's GenClass app keeps it in the columns a Stripe-paid app has
//   (projects.plan, subscription_*, migration 0016) with stripe_mode 'shopify', so recordings, history and Cluks's
//   answers follow it everywhere (plans.ts projectAccess, paid.ts ownerOf). Never over an app's own Stripe plan.
// - Shopify is the record: every read of the plan asks currentAppInstallation.activeSubscriptions and writes what it
//   says; the app_subscriptions/update webhook does the same at once; uninstalling ends it (Shopify cancels it).
// - Test charges (no money moves) on development stores and on the stores SHOPIFY_TEST_SHOPS names. The store has the
//   whole plan; its row says so (subscription_status TEST_CHARGE), and it asks the model from the free stores' share of
//   the server's day (src/model-budget.ts), because a development store costs nothing to make.
// - One free trial per store: days used on an earlier subscription count against a later one (allSubscriptions).
// Every call to Shopify is a value on failure (null or an error string), never a throw.
import { CLUKS_PER_DAY } from "../cluks.js";
import { RANGES, type D1Like, type Range } from "../dashboard.js";
import { FREE, PLANS, RANGE_DAYS, recordingsLimit, TEST_CHARGE, TEST_CHARGE_TRIAL, viewRanges, type Access, type Plan } from "../plans.js";
import { forgetOwner } from "../paid.js";
import type { Gql } from "./admin.js";

export type StorePlanId = "free" | "grow" | "scale" | "custom";
export type Interval = "monthly" | "yearly";

export interface StorePlan {
  id: StorePlanId;
  /** What the store owner reads, on the Plan page and (as "GenClass <name>") on their Shopify invoice. */
  name: string;
  /** The GenClass plan whose limits and features the store's app gets. */
  plan: Plan;
  /** US cents a 30-day month; 0 for Free. */
  monthly: number;
  /** US cents a year, or null when not sold by the year. */
  yearly: number | null;
  trialDays: number;
  /** Cluks's answers a day for the store. */
  cluksPerDay: number;
}

const planOf = (id: string): Plan => PLANS.find((p) => p.id === id) ?? FREE;

/** The plans a store can be on, cheapest first. */
export const STORE_PLANS: readonly StorePlan[] = [
  { id: "free", name: "Free", plan: FREE, monthly: 0, yearly: null, trialDays: 0, cluksPerDay: CLUKS_PER_DAY },
  { id: "grow", name: "Grow", plan: planOf("team"), monthly: 2500, yearly: 25000, trialDays: 7, cluksPerDay: 100 },
  { id: "scale", name: "Scale", plan: planOf("business"), monthly: 7900, yearly: 79000, trialDays: 7, cluksPerDay: 250 },
];
export const STORE_FREE = STORE_PLANS[0]!;
/**
 * A store's own plan at the price GenClass agreed with it (shopify_shops.offer_cents, set on genclass.dev/admin,
 * migration 0044): everything GenClass has (the Enterprise plan's limits), never listed with the plans above. The
 * store sees the offer only in its own app and accepts it on Shopify's approval page; Shopify bills it every 30 days.
 */
export const CUSTOM: StorePlan = { id: "custom", name: "Custom", plan: planOf("enterprise"), monthly: 0, yearly: null, trialDays: 0, cluksPerDay: 250 };
/** The Custom plan at one store's price, with its free days. */
export const customPlan = (cents: number, days: number): StorePlan => ({ ...CUSTOM, monthly: cents, trialDays: days });
/** Plans ranked for "the best of what is active": Custom above the sold plans. */
const storeRank = (p: StorePlan): number => (p.id === "custom" ? STORE_PLANS.length : STORE_PLANS.indexOf(p));
/** Whether the app sells its plans (SHOPIFY_PLANS = "on"); off, it is free and shows no price. */
export const plansOn = (env: { SHOPIFY_PLANS?: string }): boolean => env.SHOPIFY_PLANS === "on";

export const storePlanById = (id: unknown): StorePlan | null => STORE_PLANS.find((p) => p.id === id) ?? null;
/** The store plan that gives a GenClass plan's limits: Free's for Free, Scale's for Startup, Custom's for Enterprise. */
export function storePlanFor(plan: Plan): StorePlan {
  const exact = STORE_PLANS.find((p) => p.plan.id === plan.id);
  if (exact) return exact;
  if (plan.id === CUSTOM.plan.id) return CUSTOM;
  return PLANS.indexOf(plan) > PLANS.indexOf(STORE_PLANS[2]!.plan) ? STORE_PLANS[2]! : STORE_FREE;
}
/** The subscription's name in Shopify (the merchant's invoice line). */
export const chargeName = (p: StorePlan): string => `GenClass ${p.name}`;
const byChargeName = (name: unknown): StorePlan | null =>
  typeof name !== "string" ? null : name.trim() === chargeName(CUSTOM) ? CUSTOM : (STORE_PLANS.find((p) => p.id !== "free" && chargeName(p) === name.trim()) ?? null);

/**
 * The ranges the store's dashboard shows through its private link: 30 days at most (every private link's rule,
 * dashboard.ts RANGES), unless the app has a plan of its own with no account behind it, which only a store has (its
 * Shopify plan, or GenClass's grant for a pilot, plans.ts projectAccess): then its plan's own ranges, but the 180 days,
 * which the plans in the Shopify App Store do not name (Grow: 90 days).
 */
export function linkRanges(a: Access, accountless: boolean): Range[] {
  const own = viewRanges(a.plan).filter((x) => x !== "180d");
  return (a.source === "paid" || a.source === "comp") && accountless ? own : own.filter((x) => RANGES.includes(x));
}

/** The longest history the store's dashboard shows on this plan, in days (linkRanges for a store that pays for it). */
export const historyDays = (p: StorePlan): number => Math.max(...linkRanges({ plan: p.plan, source: p.id === "free" ? null : "paid", seats: null }, true).map((r) => RANGE_DAYS[r]));

const count = (n: number): string => n.toLocaleString("en-US");
const dollars = (cents: number): string => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** What a plan gives, in the words the Plan page and Cluks use. */
export function planLines(p: StorePlan): string[] {
  const rec = recordingsLimit(p.plan);
  const days = historyDays(p);
  return [`${rec === null ? "Unlimited" : count(rec)} recordings a month`, `${days >= 365 ? "A year" : `${days} days`} of history`, `${count(p.cluksPerDay)} Cluks answers a day`];
}

/** "$25 a month" / "$250 a year" / "Free". */
export function priceWords(p: StorePlan, interval: Interval = "monthly"): string {
  if (!p.monthly) return "Free";
  return interval === "yearly" && p.yearly ? `${dollars(p.yearly)} a year` : `${dollars(p.monthly)} a month`;
}

/** What the Plan page and the API show: the plan, and Shopify's subscription behind it when there is one. */
export interface StoreBilling {
  plan: StorePlan;
  interval: Interval | null;
  /** Shopify's subscription id (gid), or null on Free. */
  id: string | null;
  /** A test charge: no money moves (a development store, or one SHOPIFY_TEST_SHOPS names). */
  test: boolean;
  /** When the free trial ends (ISO), or null when there is none now. */
  trialEnds: string | null;
  /** When Shopify next bills (ISO), when it says. */
  renews: string | null;
}

export const FREE_BILLING: StoreBilling = { plan: STORE_FREE, interval: null, id: null, test: false, trialEnds: null, renews: null };

interface Sub {
  id?: string;
  name?: string;
  status?: string;
  test?: boolean;
  trialDays?: number;
  createdAt?: string;
  currentPeriodEnd?: string | null;
  lineItems?: { plan?: { pricingDetails?: { __typename?: string; interval?: string } } }[];
}

const SUBS_QUERY = `query GenClassPlan { currentAppInstallation { activeSubscriptions { id name status test trialDays createdAt currentPeriodEnd lineItems { plan { pricingDetails { __typename ... on AppRecurringPricing { interval } } } } } } }`;

const DAY = 86_400_000;
const iso = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/** One of Shopify's subscriptions as the store's billing, or null when it is not one of GenClass's plans. */
export function billingOf(sub: Sub, now: Date): StoreBilling | null {
  const plan = byChargeName(sub.name);
  if (!plan || sub.status !== "ACTIVE" || typeof sub.id !== "string") return null;
  const interval = sub.lineItems?.some((l) => l.plan?.pricingDetails?.interval === "ANNUAL") ? "yearly" : "monthly";
  const created = iso(sub.createdAt);
  const days = Number.isInteger(sub.trialDays) ? sub.trialDays! : 0;
  const end = created && days > 0 ? new Date(Date.parse(created) + days * DAY) : null;
  return { plan, interval, id: sub.id, test: sub.test === true, trialEnds: end && end > now ? end.toISOString() : null, renews: iso(sub.currentPeriodEnd) };
}

/**
 * The store's plan as Shopify has it now, written to its GenClass app; null when Shopify did not answer (nothing
 * changes then). An app with a Stripe plan of its own keeps it.
 */
export async function syncStorePlan(db: D1Like, gql: Gql, token: string, now: Date): Promise<StoreBilling | null> {
  const d = await gql<{ currentAppInstallation?: { activeSubscriptions?: Sub[] } | null }>(SUBS_QUERY);
  if (!d || !d.currentAppInstallation) return null;
  const subs = d.currentAppInstallation.activeSubscriptions ?? [];
  // the best of GenClass's plans among what is active (a replaced plan can be active for a moment beside the new one)
  let b: StoreBilling | null = null;
  for (const s of subs) {
    const x = billingOf(s, now);
    if (x && (!b || storeRank(x.plan) > storeRank(b.plan))) b = x;
  }
  if (b) await writePlan(db, token, b);
  else await clearPlan(db, token);
  return b ?? FREE_BILLING;
}

async function writePlan(db: D1Like, token: string, b: StoreBilling): Promise<void> {
  await db
    .prepare(
      "UPDATE projects SET plan = ?, subscription_id = ?, subscription_status = ?, current_period_end = ?, cancel_at_period_end = 0, stripe_mode = 'shopify' " +
        "WHERE token = ? AND (subscription_id IS NULL OR stripe_mode = 'shopify')",
    )
    .bind(b.plan.plan.id, b.id, b.test ? (b.trialEnds ? TEST_CHARGE_TRIAL : TEST_CHARGE) : b.trialEnds ? "trialing" : "active", b.renews, token)
    .run();
  forgetOwner(token);
}

/**
 * The store's Shopify plan ends (cancelled, declined, frozen, uninstalled): its app is on Free again. With `id`, only
 * when that is the subscription the app has.
 */
export async function clearPlan(db: D1Like, token: string, id?: string): Promise<void> {
  const sql = "UPDATE projects SET plan = NULL, subscription_id = NULL, subscription_status = NULL, current_period_end = NULL, cancel_at_period_end = NULL, stripe_mode = NULL WHERE token = ? AND stripe_mode = 'shopify'";
  await (id ? db.prepare(`${sql} AND subscription_id = ?`).bind(token, id) : db.prepare(sql).bind(token)).run();
  forgetOwner(token);
}

/** The store's plan from its app's row alone (no call to Shopify): Free unless a Shopify plan is written there. */
export async function storedPlan(db: D1Like, token: string): Promise<StorePlan> {
  const r = await db.prepare("SELECT plan, stripe_mode FROM projects WHERE token = ?").bind(token).first<{ plan: string | null; stripe_mode: string | null }>();
  return r?.stripe_mode === "shopify" && r.plan ? storePlanFor(planOf(r.plan)) : STORE_FREE;
}

/** A store's offer (migration 0044): its price every 30 days and its free days; null for none, or before 0044. */
export async function readOffer(db: D1Like, shop: string): Promise<{ cents: number; days: number } | null> {
  const r = await db
    .prepare("SELECT offer_cents, offer_days FROM shopify_shops WHERE shop = ?")
    .bind(shop)
    .first<{ offer_cents: number | null; offer_days: number | null }>()
    .catch(() => null);
  const cents = Number(r?.offer_cents);
  return Number.isInteger(cents) && cents >= 100 ? { cents, days: Math.max(0, Math.min(90, Math.trunc(Number(r?.offer_days) || 0))) } : null;
}

/** What a store has besides Free, for its Home and Cluks: a pilot, its offer, its Custom plan. */
export interface StoreDeal {
  /** GenClass's pilot (projects.comp_until, set on genclass.dev/admin): everything, free until then (ISO); null for none. */
  pilotUntil: string | null;
  /** The store's own offer, not yet accepted. */
  offer: { cents: number; days: number } | null;
  /** The store's Custom plan as Shopify last said it: trialing, and when Shopify bills next. */
  custom: { trialing: boolean; renews: string | null } | null;
}

/** The store's deal from its rows alone (no call to Shopify). A store in a GenClass account has its account's plan instead. */
export async function storeDeal(db: D1Like, shop: string, token: string, now: Date): Promise<StoreDeal> {
  const p = await db
    .prepare("SELECT plan, stripe_mode, subscription_status, current_period_end, comp_until FROM projects WHERE token = ? AND account_id IS NULL")
    .bind(token)
    .first<{ plan: string | null; stripe_mode: string | null; subscription_status: string | null; current_period_end: string | null; comp_until: string | null }>()
    .catch(() => null);
  const pilot = p?.comp_until && Date.parse(p.comp_until) > now.getTime() ? new Date(Date.parse(p.comp_until)).toISOString() : null;
  const custom = p?.stripe_mode === "shopify" && p.plan === CUSTOM.plan.id ? { trialing: p.subscription_status === "trialing" || p.subscription_status === TEST_CHARGE_TRIAL, renews: p.current_period_end ?? null } : null;
  return { pilotUntil: p ? pilot : null, offer: p ? await readOffer(db, shop) : null, custom };
}

/** "January 19, 2027". */
export const dayWords = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** An offer in words: "$1000 a month, the first 30 days free". */
export const offerWords = (o: { cents: number; days: number }): string => `${dollars(o.cents)} a month${o.days ? `, the first ${o.days} days free` : ""}`;

/** Whether charges to this store are test charges: SHOPIFY_TEST_SHOPS names it ("*" names every store). */
export function testShop(list: string | undefined, shop: string): boolean {
  const names = (list ?? "").split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return names.includes("*") || names.includes(shop.toLowerCase());
}

/** The trial days a new subscription gets: the plan's, less the days of trial or plan this store has already had. */
export async function trialLeft(gql: Gql, p: StorePlan, now: Date): Promise<number> {
  if (!p.trialDays) return 0;
  const d = await gql<{ currentAppInstallation?: { allSubscriptions?: { nodes?: Sub[] } } }>(
    `query GenClassTrials { currentAppInstallation { allSubscriptions(first: 25, reverse: true) { nodes { status createdAt } } } }`,
  );
  const had = (d?.currentAppInstallation?.allSubscriptions?.nodes ?? []).filter((n) => n.status === "ACTIVE" || n.status === "CANCELLED" || n.status === "FROZEN");
  const first = had.map((n) => Date.parse(n.createdAt ?? "")).filter(Number.isFinite).sort((a, b) => a - b)[0];
  if (first === undefined) return p.trialDays;
  return Math.max(0, p.trialDays - Math.floor((now.getTime() - first) / DAY));
}

/** Whether Shopify says this is a development store (whose charges must be test charges). */
export async function devStore(gql: Gql): Promise<boolean> {
  const d = await gql<{ shop?: { plan?: { partnerDevelopment?: boolean } } }>(`query GenClassStorePlan { shop { plan { partnerDevelopment } } }`);
  return d?.shop?.plan?.partnerDevelopment === true;
}

/**
 * Ask Shopify for a subscription to `p`: the page the store owner approves it on (confirmationUrl), or what went
 * wrong. Nothing is charged until they approve, and the plan is written only once Shopify says it is active.
 */
export async function startPlan(gql: Gql, o: { plan: StorePlan; interval: Interval; returnUrl: string; test: boolean; trialDays: number }): Promise<{ url: string } | { error: string }> {
  const cents = o.interval === "yearly" && o.plan.yearly ? o.plan.yearly : o.plan.monthly;
  if (!cents) return { error: "Free needs no charge" };
  const errors: string[] = [];
  const d = await gql<{ appSubscriptionCreate?: { confirmationUrl?: string | null; userErrors?: { message?: string }[] } }>(
    `mutation GenClassSubscribe($name: String!, $returnUrl: URL!, $trialDays: Int, $test: Boolean, $lineItems: [AppSubscriptionLineItemInput!]!) { appSubscriptionCreate(name: $name, returnUrl: $returnUrl, trialDays: $trialDays, test: $test, lineItems: $lineItems) { confirmationUrl appSubscription { id } userErrors { field message } } }`,
    {
      name: chargeName(o.plan),
      returnUrl: o.returnUrl,
      trialDays: o.trialDays > 0 ? o.trialDays : null,
      test: o.test,
      lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: (cents / 100).toFixed(2), currencyCode: "USD" }, interval: o.interval === "yearly" ? "ANNUAL" : "EVERY_30_DAYS" } } }],
    },
    errors,
  );
  const r = d?.appSubscriptionCreate;
  const msg = (r?.userErrors ?? []).map((e) => e.message).filter(Boolean).join("; ") || errors.join("; ");
  const url = r?.confirmationUrl;
  if (typeof url === "string" && /^https:\/\/[a-z0-9.-]+\.(shopify\.com|myshopify\.com)\//i.test(url) && !msg) return { url };
  return { error: msg ? `Shopify said: ${msg.slice(0, 300)}` : "Shopify did not answer. Try again in a moment." };
}

/** End the store's subscription now (back to Free); an error string when Shopify refused. */
export async function cancelPlan(gql: Gql, id: string): Promise<string | null> {
  const errors: string[] = [];
  const d = await gql<{ appSubscriptionCancel?: { userErrors?: { message?: string }[] } }>(
    `mutation GenClassCancel($id: ID!) { appSubscriptionCancel(id: $id) { appSubscription { id status } userErrors { field message } } }`,
    { id },
    errors,
  );
  const msg = (d?.appSubscriptionCancel?.userErrors ?? []).map((e) => e.message).filter(Boolean).join("; ") || errors.join("; ");
  if (d?.appSubscriptionCancel && !msg) return null;
  return msg ? `Shopify said: ${msg.slice(0, 300)}` : "Shopify did not answer. Try again in a moment.";
}

/** The plans as the Plan page and the API give them. */
export function planList(): { id: StorePlanId; name: string; monthly: string; yearly: string | null; trial_days: number; lines: string[] }[] {
  return STORE_PLANS.map((p) => ({ id: p.id, name: p.name, monthly: priceWords(p, "monthly"), yearly: p.yearly ? priceWords(p, "yearly") : null, trial_days: p.trialDays, lines: planLines(p) }));
}

/** The store's billing as the API answers it. */
export function billingJson(b: StoreBilling): Record<string, unknown> {
  return { plan: b.plan.id, name: b.plan.name, interval: b.interval, price: b.plan.monthly ? priceWords(b.plan, b.interval ?? "monthly") : null, test: b.test, trial_ends: b.trialEnds, renews: b.renews, lines: planLines(b.plan) };
}
