// Plans and what they allow: limits (apps, dashboard history), entitlements (dashboard, forwarding, export, analytics,
// custom_model), what an account may use now (a paid plan, GenClass's own grant, or Free), the dashboard ranges a plan
// shows, and the plan-aware retention sweep.
//
// - The plans live in billing/plans.json at the repo root (genclass.dev's pricing page reads the same file). Change a
//   price, a limit or an entitlement there, not here. Every check below reads the plan's entitlements and limits, so
//   nothing here names a plan but Free and the grant's (plans.json grant_plan).
// - Since plans.json version 3 (2026-11-11) there are three plans. Free is what finds, shows and fixes the problems: the
//   dashboard's problems for one person, 3 apps and the last 7 days shown. Team (US$15 a month per seat, sold on Stripe
//   Checkout) adds visitor analytics, forwarding, export, 90 days shown, private repositories for the GitHub App and
//   members (src/team.ts). Enterprise (by agreement) adds the custom model a person trains (custom_model) and a year.
//   Individual, US$29 a month, ended on 2026-10-22: a stored "individual" reads as Free, while its Stripe prices stay
//   GenClass's (ownedPrice, plans.json retired_plans). Every plan includes the dashboard; the locked paths
//   (hasDashboard false) are kept for a plan file that leaves it out, and the tests run them on a fixture
//   (test/fixtures/plans-two-paid.json). Pro and Business have a 7-day trial on an account's first subscription (trial_days; 3 days until 2026-11-24).
// - Seats. A per_seat plan is paid per person: the subscription's quantity (accounts.seats, written by src/stripe.ts)
//   is how many people the account holds, its owner included. A plan that is not per_seat holds limits.seats people
//   (Free: 1; null: no limit), or the quantity its subscription pays for when that is more (a Pro subscription bought
//   per developer under plans.json version 5), and a plan GenClass grants has no seat count, so no limit. seatsOf says it.
// - PLAN_GATES = "open" (a self-hosted collector, wrangler.selfhost.toml): every account has the grant plan, so
//   nothing is locked on a server that sells nothing (planGatesOpen, source "open").
// - A plan comes from accounts.plan, which src/stripe.ts derives from the Stripe subscription. Entitlements follow the
//   plan whatever the server's configuration, except that a plan bought in Stripe's test mode counts only while the
//   key is a test key (inMode): a test purchase never carries over to live. A live plan always counts.
// - Private prices: the Worker secret PLANS_PRIVATE (usePrivatePlans; never in this repository) may give a plan other
//   prices for some countries. Checkout sells the price of the country Cloudflare reports for the request (countryOf,
//   priceFor) and the screens show it (priceText); without the secret every buyer gets plans.json's price. Every lookup
//   key of a plan, plans.json's or the secret's, gives the plan (planByLookupKey), and a subscription keeps its price.
// - A plan with a null monthly price (Enterprise) is not sold on the site: it is agreed by email, and an account gets
//   it from GenClass's own grant (accounts.comp_until, set by hand to the end of the agreement), which gives the plan
//   accounts.comp_plan names (plans.json grant_plan when it is empty or unknown). When an account has both a paid plan
//   and a grant, the plan listed later in plans.json applies (accessOf).
// - A price names a plan only when it is provably GenClass's: a lookup key starting with genclass_ AND a product whose
//   metadata genclass_plan names a paid plan (planForPrice). GenClass now has a Stripe account of its own; this rule
//   is kept from when it shared a Stripe account with another business, as a defence in depth.
// - A plan whose payment is overdue ends here, whatever the Stripe account's retry settings: past_due keeps the plan
//   for PAST_DUE_GRACE_DAYS (14) after GenClass first saw it past due, then it is Free (the webhook, and the daily
//   sweep below); unpaid is Free at once.
// - The Free plan's app limit (3; the caller's abuse cap still applies) applies to every account without a plan or
//   grant, whatever the Stripe key: no more apps are created past it, and the apps an account already has stay. Ingest
//   collects for every app whatever its plan, visitor analytics included: a plan decides what is shown (stripAnalytics
//   in src/dashboard.ts), never what is counted, so an upgrade shows what was counted before it. With a test key only the
//   accounts in STRIPE_TEST_ACCOUNTS can buy (canBuy).
// - limits.history_days is what the dashboard shows (viewRanges), not what is kept. Retention never deletes data newer
//   than the plan allows, and never shortens what existing projects had: daily
//   counters, recent rows and stored batches are kept RETENTION_DAYS (90) for every project, and longer for the apps
//   of accounts on a plan with more history or a grant (and for GRACE_DAYS after a paid plan ends, so a lapsed card
//   does not cost a year of data at once).
// - An offer link (2026-12-01, the owner) is the plan page with ?offer=<code>: plans.json `offers` lists each by the
//   SHA-256 of its code (the code itself is never in this repository), with the plan it is for and the days free its
//   first Checkout starts with instead of the plan's trial_days (offerFor). It changes the length only: the account
//   still needs a trial (one per account, src/billing.ts trialFor), and the card is still taken up front.

import PLANS_JSON from "../../billing/plans.json";
import type { Env } from "./collector.js";
import { retention, RETENTION_DAYS, sha256Hex, type D1Like, type Range } from "./dashboard.js";
import { exportSweep, type BucketOps } from "./export.js";

const DAY = 86_400_000;
export const GRACE_DAYS = 30;

export type PlanId = "free" | "team" | "business" | "enterprise";
/**
 * `github_private`: genclass-dev[bot] reviews the account's private repositories (src/github/entitlement.ts); public
 * ones are free for everyone. `problems` (2026-11-12): the problem lists, the pages they happen on and the activity,
 * on the dashboard and in the genclass command (Free showed the totals only until version 9); `ask`: genclass ask.
 * `prompts` (2026-11-30, the owner: "free doesn't get problem fixes with prompts, they just get the problem"): how to
 * fix each problem, the "Fix:" advice and the prompt for a coding agent, on the dashboard, in the email and in the
 * genclass command. A plan file without `problems`, `ask` or `prompts` gives them (hasProblems, hasAsk, hasPrompts).
 */
export type Entitlement = "dashboard" | "forwarding" | "export" | "analytics" | "custom_model" | "github_private" | "problems" | "ask" | "prompts" | "live_watch" | "cli";

export interface Plan {
  id: PlanId;
  name: string;
  summary: string;
  /** US cents; monthly null: not sold on the site, agreed by email (byAgreement). */
  price_usd_cents: { monthly: number | null; yearly: number | null };
  stripe_lookup_keys: { monthly: string | null; yearly: string | null };
  /** The Stripe product tax code scripts/stripe-setup.mjs sets on the plan's product (null for Free). */
  stripe_tax_code: string | null;
  /** Sold through Stripe Managed Payments (src/stripe.ts managedPayments): none today. */
  managed_payments: boolean;
  /** Sold per person: the monthly price is for one seat, and the subscription's quantity is the seats (seatsOf). */
  per_seat?: boolean;
  /** Sold per project (version 4): one subscription of quantity 1 for each app, its metadata naming the app. */
  per_project?: boolean;
  /** Days free at Checkout before the first payment (Pro: 7), once per account; left out: no trial (Business since version 8). */
  trial_days?: number;
  /**
   * `seats`: the people a plan that is not per_seat holds, the owner included (null or left out: no limit). `apps`
   * on Free: how many of an account's projects it covers (a later one is locked until it has a plan).
   * `live_fixes_per_month`: what the runtime may fix on visitors' screens a month for one project (interventions and
   * visual fixes); past it the runtime is told to observe only until the month ends (null or left out: no limit).
   * `min_seats` on a per_seat plan: the fewest seats one Checkout sells (Business: 5, version 8; left out: 1).
   * `problems_per_month`: how many of the problems a project finds in a UTC month (detections, measured check
   * findings and the errors its Sentry SDK sent) its lists show; past it the rest of the month's are counted in the totals only (src/usage.ts
   * limitProblems; null or left out: no limit).
   * `recordings_per_month`: Live Watch recordings one project keeps a UTC month (src/watch.ts; Free 5,000 since version 10, 5 before; null: no
   * limit; left out: none).
   */
  limits: { apps: number | null; history_days: number; seats?: number | null; min_seats?: number; live_fixes_per_month?: number | null; problems_per_month?: number | null; recordings_per_month?: number | null };
  /**
   * `genclass suggest` (src/suggest.ts): `per_day`, model runs an account has a day; `shown`, how many items of the
   * plan it is shown (null: all). Left out: 3 and 3.
   */
  suggestions?: { per_day: number; shown: number | null };
  /** A key a plan leaves out counts as false (entitled). */
  entitlements: Partial<Record<Entitlement, boolean>> & Record<Exclude<Entitlement, "github_private" | "problems" | "ask" | "prompts" | "live_watch" | "cli">, boolean>;
  features: { text: string; available: boolean }[];
}

/** A price: a plan's own (plans.json), or one the private secret gives it for some countries. */
export interface PlanPrice {
  price_usd_cents: { monthly: number | null; yearly: number | null };
  stripe_lookup_keys: { monthly: string | null; yearly: string | null };
}

/** A plan's price for some countries (PLANS_PRIVATE): ISO 3166-1 alpha-2 codes, as Cloudflare reports them. */
export interface CountryPrice extends PlanPrice {
  countries: string[];
}

export interface PlansFile {
  version: number;
  currency: string;
  contact: string;
  /** The plan GenClass's own grant (accounts.comp_until) gives. */
  grant_plan: PlanId;
  /** Plan ids GenClass sold before: their Stripe prices stay GenClass's (ownedPrice) but give no plan. */
  retired_plans?: string[];
  footer: string;
  plans: Plan[];
  /** Offer links (offerFor), by the lowercase SHA-256 hex of the link's code. */
  offers?: Record<string, Offer>;
}

/** An offer link's terms (plans.json offers): a plan's trial of `trial_days` days (1 to 90), until `until` (null: no end). */
export interface Offer {
  plan: PlanId;
  trial_days: number;
  until?: string | null;
  /** What the offer is and who asked for it; never shown. */
  note?: string;
}

export const PLANS_FILE = PLANS_JSON as unknown as PlansFile;
export const PLANS: Plan[] = PLANS_FILE.plans;
export const FREE: Plan = PLANS.find((p) => p.id === "free")!;
/** The plan GenClass's own grant gives (plans.json grant_plan: Enterprise). */
export const GRANT_PLAN: Plan = PLANS.find((p) => p.id === PLANS_FILE.grant_plan) ?? FREE;
/** The plans sold on Stripe Checkout: a monthly price above 0. */
export const PAID_PLANS: Plan[] = PLANS.filter((p) => (p.price_usd_cents.monthly ?? 0) > 0);
/** A plan agreed by email, not sold on the site (a null monthly price: Enterprise). */
export const byAgreement = (plan: Plan): boolean => plan.price_usd_cents.monthly === null;

export function planById(id: unknown): Plan {
  return PLANS.find((p) => p.id === id) ?? FREE;
}

/** Plan ids GenClass sold before (plans.json retired_plans; Individual until 2026-10-22). */
export const RETIRED_PLAN_IDS: readonly string[] = Array.isArray(PLANS_FILE.retired_plans) ? PLANS_FILE.retired_plans : [];

/** Every GenClass lookup key starts with this: plans.json's, and those of prices scripts/stripe-setup.mjs retired. */
export const LOOKUP_PREFIX = "genclass_";

// ------------------------------------------------------------------------------------- private prices (PLANS_PRIVATE)

let privateRaw: string | undefined;
let privatePrices = new Map<string, CountryPrice[]>();

const cents = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
const key = (v: unknown): string | null => (typeof v === "string" && v.startsWith("genclass_") && v.length <= 200 ? v : null);

/**
 * Reads the Worker secret PLANS_PRIVATE (JSON: { "plans": { "<plan id>": { "country_prices": [{ "countries": ["XX"],
 * "price_usd_cents": { "monthly": 1234 }, "stripe_lookup_keys": { "monthly": "genclass_..." } }] } } }), once per value.
 * A price with no country, no positive monthly cents or no genclass_ lookup key is left out, and anything that does not
 * parse gives no private prices: every buyer then gets plans.json's price. Other keys in the secret (stripe_product,
 * names) are for scripts/stripe-setup.mjs and are ignored here. Called by handle() for every request.
 */
export function usePrivatePlans(raw: string | undefined): void {
  if (raw === privateRaw) return;
  privateRaw = raw;
  const next = new Map<string, CountryPrice[]>();
  try {
    const plans = raw ? (JSON.parse(raw) as { plans?: Record<string, { country_prices?: unknown }> }).plans : undefined;
    for (const [id, p] of Object.entries(plans && typeof plans === "object" ? plans : {})) {
      if (!PLANS.some((x) => x.id === id) || !Array.isArray(p?.country_prices)) continue;
      const list: CountryPrice[] = [];
      for (const x of p.country_prices as Record<string, any>[]) {
        const countries = Array.isArray(x?.countries) ? x.countries.filter((c: unknown): c is string => typeof c === "string" && /^[A-Z][A-Z0-9]$/.test(c)) : [];
        const monthly = cents(x?.price_usd_cents?.monthly);
        const lookup = key(x?.stripe_lookup_keys?.monthly);
        if (!countries.length || monthly === null || !lookup) continue;
        list.push({ countries, price_usd_cents: { monthly, yearly: null }, stripe_lookup_keys: { monthly: lookup, yearly: null } });
      }
      if (list.length) next.set(id, list);
    }
  } catch {
    next.clear();
  }
  privatePrices = next;
}

/** Every price a plan has: its own (plans.json), then those PLANS_PRIVATE gives it. */
export const planPrices = (plan: Plan): PlanPrice[] => [plan, ...(privatePrices.get(plan.id) ?? [])];

/** The plan a lookup_key sells (monthly or yearly, plans.json's or PLANS_PRIVATE's), or null for any other key. */
export function planByLookupKey(key: unknown): Plan | null {
  if (typeof key !== "string" || !key) return null;
  return PLANS.find((p) => planPrices(p).some((x) => x.stripe_lookup_keys.monthly === key || x.stripe_lookup_keys.yearly === key)) ?? null;
}

/**
 * The visitor's country as Cloudflare reports it on the request (request.cf.country, ISO 3166-1 alpha-2, upper case),
 * or null when there is none (a test, a local run). Tor's "T1" and an unknown "XX" are countries with no price of their own.
 */
export function countryOf(req: Request | null | undefined): string | null {
  const cf = (req as { cf?: { country?: unknown } } | null | undefined)?.cf;
  const c = typeof cf?.country === "string" ? cf.country.toUpperCase() : "";
  return /^[A-Z][A-Z0-9]$/.test(c) ? c : null;
}

/**
 * What a plan costs in this country: the private price that lists it (PLANS_PRIVATE), else the plan's own (also when
 * the country is not known). Checkout sells its lookup key; the screens show its price.
 */
export function priceFor(plan: Plan, country: string | null | undefined): PlanPrice {
  const c = (country ?? "").toUpperCase();
  return (c && privatePrices.get(plan.id)?.find((x) => x.countries.includes(c))) || plan;
}

/** The paid plan named by a Stripe product's (or price's) metadata.genclass_plan (scripts/stripe-setup.mjs sets it). */
export function planByMetadata(meta: unknown): Plan | null {
  const id = meta && typeof meta === "object" ? (meta as Record<string, unknown>).genclass_plan : null;
  return PAID_PLANS.find((p) => p.id === id) ?? null;
}

/**
 * The plan a Stripe price sells, or null when the price is not provably GenClass's. Both must hold (a rule from when
 * the Stripe account was shared, kept as a defence): the price's lookup_key starts with genclass_, and its product
 * (expanded) carries metadata genclass_plan naming a paid plan; the plan is the product's. A price the setup script replaced keeps its
 * product and gets a genclass_..._retired_<id> lookup key, so its subscribers keep their plan. A lookup key from
 * plans.json that names another plan than the product does is refused as inconsistent.
 */
export function planForPrice(price: unknown): Plan | null {
  if (!price || typeof price !== "object") return null;
  const p = price as Record<string, unknown>;
  if (typeof p.lookup_key !== "string" || !p.lookup_key.startsWith(LOOKUP_PREFIX)) return null;
  const product = p.product && typeof p.product === "object" ? (p.product as Record<string, unknown>) : null;
  const plan = planByMetadata(product?.metadata);
  if (!plan) return null;
  const named = planByLookupKey(p.lookup_key);
  return named && named.id !== plan.id ? null : plan;
}

/**
 * The Stripe price is provably GenClass's, whether or not it gives a plan now: planForPrice's rule, with a product whose
 * genclass_plan names a plan sold now or one GenClass sold before (RETIRED_PLAN_IDS). Ownership only: a subscription to a
 * retired plan is cancelled with its account, opens the Billing Portal and reaches the owner, but counts as Free.
 */
export function ownedPrice(price: unknown): boolean {
  if (planForPrice(price)) return true;
  if (!price || typeof price !== "object") return false;
  const p = price as Record<string, unknown>;
  if (typeof p.lookup_key !== "string" || !p.lookup_key.startsWith(LOOKUP_PREFIX) || planByLookupKey(p.lookup_key)) return false;
  const product = p.product && typeof p.product === "object" ? (p.product as Record<string, unknown>) : null;
  const meta = product?.metadata && typeof product.metadata === "object" ? (product.metadata as Record<string, unknown>) : null;
  return typeof meta?.genclass_plan === "string" && RETIRED_PLAN_IDS.includes(meta.genclass_plan);
}

export const entitled = (plan: Plan, e: Entitlement): boolean => plan.entitlements[e] === true;

export type StripeMode = "test" | "live";

/** The mode of STRIPE_SECRET_KEY (sk_ or rk_, live_ or test_), or null when it is unset or not a Stripe key. */
export function stripeMode(env: Env): StripeMode | null {
  const k = (env.STRIPE_SECRET_KEY ?? "").trim();
  return /^[sr]k_live_/.test(k) ? "live" : /^[sr]k_test_/.test(k) ? "test" : null;
}

/** Paid plans are on sale to everyone (a live key). */
export const billingLive = (env: Env): boolean => stripeMode(env) === "live";

/**
 * This account can buy a plan: any account with a live key; with a test key only the accounts listed in
 * STRIPE_TEST_ACCOUNTS (emails or account ids), so a test pass on the production worker sells nothing to anyone else.
 */
export function canBuy(env: Env, account: { id: string; email: string | null }): boolean {
  const mode = stripeMode(env);
  if (mode === "live") return true;
  if (mode !== "test") return false;
  const list = (env.STRIPE_TEST_ACCOUNTS ?? "").split(/[\s,]+/).filter(Boolean);
  const email = account.email?.toLowerCase();
  return list.some((x) => x === account.id || (!!email && x.toLowerCase() === email));
}

/** US cents as dollars: "$50", "$12.50", "$3,950". */
export const dollars = (cents: number): string => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/**
 * "$29 / month", "$79 / seat / month" (a per_seat plan), "$0", or "By agreement" for a plan agreed by email, for
 * the visitor's country (priceFor); with no country (an email, a message read later), the plan's own price.
 */
export function priceText(plan: Plan, country?: string | null): string {
  const c = priceFor(plan, country).price_usd_cents.monthly;
  if (c === null) return "By agreement";
  if (!c) return "$0";
  return `${dollars(c)}${plan.per_project === true ? " / project" : plan.per_seat === true ? " / seat" : ""} / month`;
}

/** How a plan is billed: each month (every paid plan) or once a year (a plan with a yearly price: Business, version 8). */
export type Interval = "monthly" | "yearly";

/**
 * The interval a Checkout request names ("yearly"), when `plan` sells it; anything else is monthly. A request that names
 * none is monthly on purpose: it comes from a page that showed the monthly price, so it never buys a year unasked.
 */
export const intervalOf = (plan: Plan, v: unknown): Interval => (v === "yearly" && hasYearly(plan) ? "yearly" : "monthly");

/** `plan` has a yearly price on Stripe (its own price and lookup key; country prices are monthly only). */
export const hasYearly = (plan: Plan): boolean => (plan.price_usd_cents.yearly ?? 0) > 0 && !!plan.stripe_lookup_keys.yearly;

/**
 * A plan's yearly price in US cents for the visitor's country, or null when it is not offered there: the plan has none,
 * or a private monthly price (priceFor) makes twelve months cost no more than the year.
 */
export function yearlyCents(plan: Plan, country?: string | null): number | null {
  if (!hasYearly(plan)) return null;
  const y = plan.price_usd_cents.yearly!;
  return y < 12 * (priceFor(plan, country).price_usd_cents.monthly ?? 0) ? y : null;
}

/** What a screen that sells `plan` opens on: yearly wherever it is offered (the owner, 2026-12-29), unless `v` says monthly. */
export const shownInterval = (plan: Plan, v: unknown, country?: string | null): Interval => (v !== "monthly" && yearlyCents(plan, country) !== null ? "yearly" : "monthly");

/** `v` names an interval this plan sells here, so a link that carries it may open Checkout without asking again. */
export const namesInterval = (plan: Plan, v: unknown, country?: string | null): boolean => yearlyCents(plan, country) === null || v === "monthly" || v === "yearly";

/** "$790 / seat / year": a plan's yearly price, or null when it has none. */
export function yearlyText(plan: Plan): string | null {
  if (!hasYearly(plan)) return null;
  return `${dollars(plan.price_usd_cents.yearly!)}${plan.per_project === true ? " / project" : plan.per_seat === true ? " / seat" : ""} / year`;
}

/** What a plan on offer costs, both ways it is sold: "$250 / year or $25 / month"; the monthly price alone without a yearly one. */
export const offerText = (plan: Plan, country?: string | null): string => (yearlyCents(plan, country) === null ? "" : `${yearlyText(plan)} or `) + priceText(plan, country);

/** What a subscription costs as it is billed (accounts.billing_interval): "$250 / year", else the monthly price. */
export const billedText = (plan: Plan, interval: string | null | undefined, country?: string | null): string => (interval === "yearly" ? yearlyText(plan) : null) ?? priceText(plan, country);

/**
 * A plan's feature lines for a pitch (an app's plan page, a new account's trial screen): the available ones, without
 * "Everything in ..." and the trial's own line (the button and the note under it say that).
 */
export function pitchLines(plan: Plan): string[] {
  return plan.features.filter((f) => f.available && !/^Everything in /i.test(f.text) && !/days free/i.test(f.text)).map((f) => f.text);
}

/**
 * A plan as its links name it (`?plan=pro`): its name in lower case, so a link says what every screen says. A link
 * with the plan's id (`?plan=team`, the links sent before 2026-11-13) still works (planFromParam).
 */
export const planParam = (plan: Plan): string => plan.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/**
 * The checkout page on genclass.dev for a plan (src/billing.ts checkoutStart): ?plan= as links name it, and as given,
 * the seats, yearly billing, an offer link's code, the app's plan page it was started from and the page check to go
 * back to. The page itself checks each of them again.
 */
export function checkoutPath(plan: Plan, o: { seats?: number | null; yearly?: boolean; offer?: string | null; project?: string | null; next?: string | null } = {}): string {
  const q = new URLSearchParams({ plan: planParam(plan) });
  if (o.seats) q.set("seats", String(o.seats));
  if (o.yearly) q.set("interval", "yearly");
  if (o.offer) q.set("offer", o.offer);
  if (o.project) q.set("project", o.project);
  if (o.next) q.set("next", o.next);
  return `/account/billing/start?${q}`;
}
/**
 * The names plans had before, as links name them (planParam): Pro is Solo Dev and Business is Startup since 2026-11-29
 * (the owner), so `?plan=pro` and `?plan=business` in links already sent still reach the same plan.
 */
const FORMER_PARAMS: Readonly<Record<string, PlanId>> = { pro: "team", business: "business" };
/** The plan sold under a link's `plan` (its planParam, its id, or a name it had before), or null. */
export const planFromParam = (v: string | null): Plan | null =>
  v ? (PAID_PLANS.find((p) => planParam(p) === v.toLowerCase() || p.id === v) ?? PAID_PLANS.find((p) => p.id === FORMER_PARAMS[v.toLowerCase()]) ?? null) : null;

/** What an offer link's code may look like (a URL-safe word); anything else is no offer. */
const OFFER_CODE_RE = /^[A-Za-z0-9_-]{8,64}$/;
/**
 * The offer a link's code (?offer=, or a checkout's `offer`) gives `plan` at `now`, or null: an unknown code, one for
 * another plan, one past its `until`, or terms out of range all read as no offer, and the plan's own trial applies.
 */
export async function offerFor(code: unknown, plan: Plan | null | undefined, now: Date): Promise<Offer | null> {
  if (!plan || typeof code !== "string" || !OFFER_CODE_RE.test(code) || !PLANS_FILE.offers) return null;
  const key = await sha256Hex(code);
  const o = Object.prototype.hasOwnProperty.call(PLANS_FILE.offers, key) ? PLANS_FILE.offers[key] : undefined;
  if (!o || o.plan !== plan.id || !Number.isInteger(o.trial_days) || o.trial_days < 1 || o.trial_days > 90) return null;
  if (o.until && !(now.getTime() < Date.parse(o.until))) return null;
  return o;
}

/** The most seats one Checkout sells and one account holds on a per_seat plan; a larger team is agreed by email. */
export const MAX_SEATS = 200;

/** A seat count as asked for (Checkout) or as Stripe reports it (a subscription item's quantity): 1 to MAX_SEATS. */
export function cleanSeats(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_SEATS ? v : null;
}

/** The fewest seats one Checkout of a per_seat plan sells: its limits.min_seats (Business: 5), else 1. */
export function minSeats(plan: Plan): number {
  const m = plan.limits.min_seats;
  return plan.per_seat === true && typeof m === "number" && Number.isInteger(m) && m >= 1 && m <= MAX_SEATS ? m : 1;
}

/** A seat count a buyer may buy of `plan`: a whole number from minSeats(plan) to MAX_SEATS, else null. */
export function seatsToBuy(plan: Plan, v: unknown): number | null {
  const n = cleanSeats(v);
  return n !== null && n >= minSeats(plan) ? n : null;
}

/** PLAN_GATES = "open": this server gives every account the grant plan (a self-hosted collector). */
export const planGatesOpen = (env: Pick<Env, "PLAN_GATES">): boolean => /^open$/i.test((env.PLAN_GATES ?? "").trim());

// --------------------------------------------------------------------------------------------- an account's plan

/** Subscription statuses that keep a paid plan (past_due: for PAST_DUE_GRACE_DAYS, while Stripe retries the card). */
export const LIVE_STATUSES = new Set(["active", "trialing", "past_due"]);

/** How long a past_due subscription keeps its plan, counted from when GenClass first saw it past due. */
export const PAST_DUE_GRACE_DAYS = 14;

/** A past_due subscription seen past due since `since` (ISO) has used up its grace at `now`. */
export const pastDueLapsed = (since: string | null | undefined, now: Date): boolean => {
  const t = since ? Date.parse(since) : NaN;
  return Number.isFinite(t) && now.getTime() - t > PAST_DUE_GRACE_DAYS * DAY;
};

export interface Billing {
  plan: string;
  stripe_customer_id: string | null;
  subscription_id: string | null;
  subscription_status: string | null;
  current_period_end: string | null;
  cancel_at_period_end: number;
  /** The Stripe mode the ids belong to ('test' or 'live'), null when there are none. */
  stripe_mode: string | null;
  /** How the subscription is billed (migration 0052), null without one or when it was last written before that. */
  billing_interval: string | null;
}

const NO_BILLING: Billing = { plan: "free", stripe_customer_id: null, subscription_id: null, subscription_status: null, current_period_end: null, cancel_at_period_end: 0, stripe_mode: null, billing_interval: null };

/** The SQL test for "this account's plan counts under the current key" (`?` binds the key's mode, or ''). */
export const MODE_OK_SQL = "(a.stripe_mode IS NULL OR a.stripe_mode <> 'test' OR ? = 'test')";

/** A plan recorded in this Stripe mode counts under a key of `mode`: test-mode records only under a test key. */
export const modeCounts = (recorded: string | null | undefined, mode: StripeMode | null): boolean => recorded !== "test" || mode === "test";

/**
 * The billing as the current Stripe key sees it: ids and a plan bought in test mode count as none unless the key is a
 * test key (a test purchase after the key went live). Live records always count, so changing or removing the key
 * never downgrades someone Stripe still charges.
 */
export function inMode(b: Billing, env: Env): Billing {
  return modeCounts(b.stripe_mode, stripeMode(env)) ? b : NO_BILLING;
}

/** The account's billing row; with `env`, as the current Stripe key sees it (inMode). Without, as stored. */
export async function accountBilling(db: D1Like, accountId: string, env?: Env): Promise<Billing> {
  const row = await db
    .prepare("SELECT plan, stripe_customer_id, subscription_id, subscription_status, current_period_end, cancel_at_period_end, stripe_mode, billing_interval FROM accounts WHERE id = ?")
    .bind(accountId)
    .first<Billing>();
  if (!row) return NO_BILLING;
  return env ? inMode(row, env) : row;
}

// --------------------------------------------------------------------------------------------- access: plan, grant

/** Why an account has a plan's entitlements now: a subscription, GenClass's own grant (comp_until), or PLAN_GATES open. */
export type AccessSource = "paid" | "comp" | "open";

export interface Access {
  /** The plan whose entitlements apply now: the paid plan or the grant's (accessOf), else Free. */
  plan: Plan;
  /** Why; null on Free. */
  source: AccessSource | null;
  /** How many people the account holds now, its owner included (seatsOf); null: no limit. */
  seats: number | null;
  /**
   * An app past the ones its account's plan covers (coverage): on Free past Free's one app, on Pro past its 3 (or the
   * apps a subscription from before version 5 kept). No dashboard until the account's plan covers it.
   */
  locked?: "free_projects" | "pro_apps";
  /** How many apps the account's plan covers (coverage); null: no limit. */
  apps?: number | null;
  /**
   * An AppSumo lifetime grant (comp_until LIFETIME_UNTIL, src/appsumo.ts): the plan for life with that plan's own
   * limits (apps, seats), never a subscription, a trial or a renewal. Every other grant is GenClass's by hand.
   */
  lifetime?: boolean;
  /** A grant with its plan's own limits that ends (an event code, src/event-codes.ts); set with source "comp". */
  capped?: boolean;
  /** When a capped grant ends (ISO). */
  until?: string;
  /**
   * The plan is a Shopify store's test charge (src/shopify/billing.ts): everything the plan has, and no money moves.
   * Only what a plan's price pays for asks (pays).
   */
  test?: boolean;
}

/**
 * Somebody pays for this plan, or GenClass gave it by hand or for life: not Free, not a Shopify store's test charge, and
 * not an event code's days (capped), which hundreds of people can have on one weekend. It decides the part of the day's
 * model calls an account draws on (src/model-budget.ts), so an event never uses up what is kept for customers.
 */
export const pays = (a: Access): boolean => a.source !== null && a.test !== true && a.capped !== true;

/**
 * The end date of an AppSumo lifetime grant (src/appsumo.ts): a grant with exactly this comp_until is the plan for
 * life, with the plan's own limits (accessOf, coverage). GenClass's hand grants end on an agreed date, never this one.
 */
export const LIFETIME_UNTIL = "2126-01-01T00:00:00.000Z";
/** This account row holds an AppSumo lifetime grant. */
export const isLifetime = (row: { comp_until?: string | null } | null | undefined): boolean => row?.comp_until === LIFETIME_UNTIL;

/**
 * This account row's grant has its plan's own limits (apps, seats, recordings): an AppSumo lifetime grant, or one from
 * an event code (src/event-codes.ts), whose comp_own_limits is its comp_until. A grant given by hand has none.
 */
export const ownLimits = (row: { comp_until?: string | null; comp_own_limits?: string | null } | null | undefined): boolean =>
  isLifetime(row) || (!!row?.comp_until && row.comp_own_limits === row.comp_until);

/** The columns accountAccess reads (accounts, migrations 0004, 0006, 0014 and 0051). */
export interface AccessRow {
  plan: string | null;
  stripe_mode: string | null;
  comp_until: string | null;
  /** The plan GenClass's grant gives (migration 0014); empty or unknown: plans.json grant_plan. */
  comp_plan?: string | null;
  /** The paid seats of a per_seat plan: the subscription's quantity (migration 0014, src/stripe.ts). */
  seats?: number | null;
  /** The comp_until of a grant with its plan's own limits (migration 0051; ownLimits). */
  comp_own_limits?: string | null;
}

export const ACCESS_COLUMNS = "plan, stripe_mode, comp_until, comp_plan, seats, comp_own_limits";
export const NO_ACCESS: Access = { plan: FREE, source: null, seats: FREE.limits.seats ?? null };
/**
 * What an app past the apps its account's plan covers gets (accessIn's lock): plans.json version 9's Free, kept here
 * so version 10, which gives Free every feature, gives a locked app nothing new. No dashboard (hasDashboard checks
 * the lock), no problem lists, fix prompts, command, ask, analytics, forwarding, export, private repositories or Live
 * Watch, 7 days, 50 live fixes and 5 recordings a month. Its id and name stay Free's, so pages and emails name Free.
 */
export const LOCKED_PLAN: Plan = {
  ...FREE,
  limits: { ...FREE.limits, history_days: 7, live_fixes_per_month: 50, recordings_per_month: 5 },
  suggestions: { per_day: 3, shown: 1 },
  entitlements: { dashboard: true, forwarding: false, export: false, analytics: false, custom_model: false, github_private: false, problems: false, ask: false, prompts: false, live_watch: false, cli: false },
};
/** What every account has on a server with PLAN_GATES open. */
export const OPEN_ACCESS: Access = { plan: GRANT_PLAN, source: "open", seats: null };

/**
 * How many people an account on `plan` holds, its owner included (null: no limit). A paid per_seat plan: the seats
 * paid for, or no limit when they are not known: a subscription bought per project under version 4 (the whole team
 * included, so it never had a seat count) and an account row whose seats were not written (a rollback, a webhook
 * still to come); the webhook writes them for every subscription bought per seat. Any other plan, and every grant:
 * the plan's own limits.seats. A grant has no seat limit, whatever its plan (version 7, 2026-11-24, keeps what grants
 * of the per_seat Pro held before Pro became one developer). A paid plan with a seat limit holds more when its
 * subscription pays for more (accounts.seats): one bought per seat before its plan became flat (Pro, version 7) keeps
 * the seats it pays for.
 */
export function seatsOf(plan: Plan, source: AccessSource | null, paidSeats: number | null | undefined): number | null {
  if (source === "comp") return null;
  if (plan.per_seat === true) return source === "paid" ? cleanSeats(paidSeats) : null;
  const limit = plan.limits.seats ?? null;
  const paid = source === "paid" ? cleanSeats(paidSeats) : null;
  return limit !== null && paid !== null && paid > limit ? paid : limit;
}

/** The plan a grant gives: the one accounts.comp_plan names when it is a plan above Free, else plans.json grant_plan. */
export function grantPlan(compPlan: string | null | undefined): Plan {
  const p = compPlan ? PLANS.find((x) => x.id === compPlan) : undefined;
  return p && p.id !== "free" ? p : GRANT_PLAN;
}

const future = (iso: string | null | undefined, now: Date): boolean => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && t > now.getTime();
};

/** Where a plan is listed in plans.json: the later, the more it includes. */
const rank = (plan: Plan): number => PLANS.indexOf(plan);

/**
 * What an account may use at `now`: its paid plan (as the current Stripe key sees it, modeCounts) or GenClass's own
 * grant while comp_until is in the future (grantPlan), whichever is listed later in plans.json (the paid plan when
 * they are the same); otherwise Free. A null row (no account) is Free. With `open` (planGatesOpen), every account and
 * every app without one has the grant plan.
 */
export function accessOf(row: AccessRow | null | undefined, mode: StripeMode | null, now: Date, open = false): Access {
  if (open) return OPEN_ACCESS;
  if (!row) return NO_ACCESS;
  const paid = modeCounts(row.stripe_mode, mode) ? planById(row.plan) : FREE;
  const comp = future(row.comp_until, now);
  const grant = grantPlan(row.comp_plan);
  // an AppSumo lifetime grant has its plan's own limits, like a subscription to it (isLifetime)
  const life = comp && isLifetime(row);
  const own = comp && ownLimits(row);
  // a paid plan wins a grant of the same plan (Manage billing, the subscription's state), with the grant's room: no
  // seat limit (the grant never had one); coverage gives it every app too
  if (paid.id !== "free" && (!comp || rank(paid) >= rank(grant))) return { plan: paid, source: "paid", seats: comp && !own && rank(grant) === rank(paid) ? null : seatsOf(paid, "paid", row.seats) };
  if (life) return { plan: grant, source: "comp", seats: grant.limits.seats ?? null, lifetime: true };
  if (own) return { plan: grant, source: "comp", seats: grant.limits.seats ?? null, capped: true, until: row.comp_until! };
  if (comp) return { plan: grant, source: "comp", seats: seatsOf(grant, "comp", null) };
  return NO_ACCESS;
}

/**
 * The better of two accesses: the plan listed later in plans.json, a paid one before a grant of the same plan, and of
 * two of the same plan and source the one with more seats (no limit first).
 */
export function better(a: Access, b: Access): Access {
  if (rank(b.plan) !== rank(a.plan)) return rank(b.plan) > rank(a.plan) ? b : a;
  if (a.source !== b.source) return a.source === "paid" || b.source !== "paid" ? a : b;
  return a.seats === null || (b.seats !== null && a.seats >= b.seats) ? a : b;
}

/**
 * GenClass gave the account `plan` or one that includes more (a grant by hand or an event code's; a server with its
 * plans open): nothing of `plan` is left to sell to it, so no page offers it and no checkout opens for it. A plan listed
 * after the grant's is still for sale.
 */
export const givenPlan = (a: Access, plan: Plan): boolean => (a.source === "comp" || a.source === "open") && rank(a.plan) >= rank(plan);

/** The columns a project's own plan is read from (migration 0016). */
export const PROJECT_PLAN_COLUMNS = "id, token, created, plan, stripe_mode, subscription_status, comp_until, comp_plan";
export interface ProjectPlanRow {
  id: string | null;
  token: string;
  created: string;
  plan: string | null;
  stripe_mode: string | null;
  /** Read only to know a store's test charge (isTestCharge); left out where that does not matter. */
  subscription_status?: string | null;
  comp_until: string | null;
  comp_plan: string | null;
}

/**
 * What projects.subscription_status says of a store's plan on a test charge, and of one in its free days
 * (src/shopify/billing.ts writePlan): neither is a status Stripe has, so nothing that asks whether a subscription
 * bills takes it for one.
 */
export const TEST_CHARGE = "test";
export const TEST_CHARGE_TRIAL = "test_trialing";
const isTestCharge = (r: ProjectPlanRow): boolean => r.stripe_mode === "shopify" && (r.subscription_status === TEST_CHARGE || r.subscription_status === TEST_CHARGE_TRIAL);

/**
 * What an account gives every one of its apps: a subscription of the whole account from before plans were per
 * project, and GenClass's grant of a plan that is not sold per project (Enterprise, agreed by email). A grant of a
 * plan sold per project (Team) covers only the apps it was copied to (migration 0016: the owner's choice, "every
 * project they have").
 */
export function accountWide(row: AccessRow | null | undefined, mode: StripeMode | null, now: Date): Access {
  if (!row) return NO_ACCESS;
  return accessOf(grantPlan(row.comp_plan).per_project === true ? { ...row, comp_until: null } : row, mode, now);
}

/**
 * What an app with no account has of its own: a store's Shopify plan (stripe_mode 'shopify', src/shopify/billing.ts)
 * and, for a Shopify store's app only, GenClass's grant (comp_until, comp_plan: a pilot set by hand on
 * genclass.dev/admin). Any other app with no account has neither: Free.
 */
export function storeOwnRow(row: ProjectPlanRow, store: boolean): ProjectPlanRow {
  const shopify = row.stripe_mode === "shopify";
  return { ...row, plan: shopify ? row.plan : null, stripe_mode: shopify ? row.stripe_mode : null, comp_until: store ? row.comp_until : null, comp_plan: store ? row.comp_plan : null };
}

/**
 * A project's own access: its paid plan (as the current Stripe key sees it) or its grant (accessOf), else Free. A
 * subscription bought per project (version 4) included the whole team: no seat limit (seatsOf).
 */
export const projectOwnAccess = (r: ProjectPlanRow, mode: StripeMode | null, now: Date): Access => {
  const a = accessOf({ plan: r.plan, stripe_mode: r.stripe_mode, comp_until: r.comp_until, comp_plan: r.comp_plan, seats: null }, mode, now);
  // version 7 made Pro one developer (limits.seats 1): an app's own subscription still holds the whole team
  return a.source === "paid" ? { ...a, seats: null, ...(isTestCharge(r) ? { test: true } : {}) } : a;
};

/**
 * What an account may use for itself (suggestions a day, its team, export keys) at `now`: the best of its own paid
 * plan or grant (accessOf; from before plans were per project) and every one of its projects' (projectOwnAccess).
 */
export async function accountAccess(db: D1Like, accountId: string, env: Env, now: Date): Promise<Access> {
  if (planGatesOpen(env)) return OPEN_ACCESS;
  const mode = stripeMode(env);
  const row = await db.prepare(`SELECT ${ACCESS_COLUMNS} FROM accounts WHERE id = ?`).bind(accountId).first<AccessRow>();
  let best = accessOf(row, mode, now);
  let paying = pays(best);
  const r = await db.prepare(`SELECT ${PROJECT_PLAN_COLUMNS} FROM projects WHERE account_id = ?`).bind(accountId).all<ProjectPlanRow>();
  for (const p of r.results ?? []) {
    const a = projectOwnAccess(p, mode, now);
    paying ||= pays(a);
    best = better(best, a);
  }
  // a store's test charge can be the better plan of an account that pays for another one
  return best.test && paying ? { ...best, test: false } : best;
}

/** The account's plan for its entitlements at `now`: the paid plan or the grant's, else Free. */
export async function accountPlan(db: D1Like, accountId: string, env: Env, now: Date): Promise<Plan> {
  return (await accountAccess(db, accountId, env, now)).plan;
}

/** This access opens dashboards (every plan in billing/plans.json today), unless the project waits for a plan. */
export const hasDashboard = (a: Access): boolean => entitled(a.plan, "dashboard") && !a.locked;
/** A plan sold by quantity: seats (per_seat). */
export const byQuantity = (plan: Plan): boolean => plan.per_seat === true;

/** This access shows visitor analytics (Team and Enterprise); without it the stats are served with them left out. */
export const hasAnalytics = (a: Access): boolean => entitled(a.plan, "analytics");
/** Live Watch (src/watch.ts): watching visitors' screens live; recordings come with every plan, up to its limit. */
export const hasLiveWatch = (a: Access | { plan: Plan }): boolean => entitled(a.plan, "live_watch");
/** The recordings a plan keeps a month for one project: 0 when it records none, null for no limit. */
export const recordingsLimit = (plan: Plan): number | null => (plan.limits.recordings_per_month === undefined ? 0 : plan.limits.recordings_per_month);
/** The problem lists, pages, activity and fix prompts (not only the totals); a plan file without the key gives them. */
export const hasProblems = (a: Access): boolean => a.plan.entitlements.problems !== false;
/** genclass ask; a plan file without the key gives it. */
export const hasAsk = (a: Access): boolean => a.plan.entitlements.ask !== false;
/** How to fix each problem (the "Fix:" advice and the coding agent's prompt); a plan file without the key gives it. */
export const hasPrompts = (a: Access): boolean => a.plan.entitlements.prompts !== false;
/**
 * The genclass command's routes (src/cli.ts cliVia; plans.json version 10, 2026-12-04: every plan, Free too). A plan
 * file without the key keeps the rule of version 5 to 9: the command needs a paid plan, its trial or a grant.
 */
export const hasCli = (a: Access): boolean => a.plan.entitlements.cli === true;
/** What a stats answer says when the problems are left out: the plan that shows them, its trial, and where to start it. */
export const problemsLock = (upgradeUrl: string, country?: string | null, e: "problems" | "prompts" = "problems"): { plan: string | null; upgrade_url: string; trial_days: number | null; price: string | null } => {
  const p = firstPaidWith(e);
  return { plan: p?.name ?? null, upgrade_url: upgradeUrl, trial_days: p?.trial_days ?? null, price: p ? offerText(p, country) : null };
};
/** The first plan on sale with an entitlement a plan file can leave out (problems, ask, prompts): for "comes with Pro". */
export const firstPaidWith = (e: "problems" | "ask" | "prompts"): Plan | null => PAID_PLANS.find((p) => p.entitlements[e] !== false) ?? null;

/** What an account's plan covers: its access, how many of its apps (null: all) and its apps, oldest first. */
export interface Coverage {
  access: Access;
  /** How many of the apps that do not pay for themselves the plan covers, oldest first (null: all). */
  cap: number | null;
  rows: ProjectPlanRow[];
  /**
   * The tokens of the apps with a subscription of their own (bought per project under version 4): always covered, and
   * not counted in the cap.
   */
  ownPaid?: Set<string>;
}

/**
 * The account's plan and how many apps it covers (billing/plans.json version 5): the best of its own subscription or
 * grant and every app's (a subscription bought per project under version 4, a grant copied to an app). A paid plan
 * covers limits.apps of the apps that do not pay for themselves (Pro: 3), oldest first, or as many as the account had
 * when version 5 came while that same subscription lasts (accounts.apps_kept, migration 0021: what was bought before
 * 13 November 2026 keeps covering the apps it covered). An app with a subscription of its own is always covered and
 * not counted. A grant covers every app, a paid plan under a grant of the same plan too; Free covers its limits.apps.
 * An AppSumo lifetime grant and an event code's (ownLimits) cover their plan's limits.apps, like a subscription to it.
 */
export async function coverage(db: D1Like, accountId: string, mode: StripeMode | null, now: Date): Promise<Coverage> {
  const acct = await db.prepare(`SELECT ${ACCESS_COLUMNS}, apps_kept FROM accounts WHERE id = ?`).bind(accountId).first<AccessRow & { apps_kept: number | null }>();
  const rows = (await db.prepare(`SELECT ${PROJECT_PLAN_COLUMNS} FROM projects WHERE account_id = ? ORDER BY created, rowid`).bind(accountId).all<ProjectPlanRow>()).results ?? [];
  const own = accessOf(acct, mode, now);
  let best = own;
  let paying = pays(own);
  // the best plan a grant gives here (the account's or one copied to an app), which covers every app
  let granted: Plan | null = acct && future(acct.comp_until, now) && !ownLimits(acct) ? grantPlan(acct.comp_plan) : null;
  const ownPaid = new Set<string>();
  for (const r of rows) {
    const a = projectOwnAccess(r, mode, now);
    if (a.source === "paid") ownPaid.add(r.token);
    if (a.source === "comp" && (!granted || rank(a.plan) > rank(granted))) granted = a.plan;
    paying ||= pays(a);
    best = better(best, a);
  }
  if (best.test && paying) best = { ...best, test: false };
  const limit = best.plan.limits.apps ?? null;
  const kept = own.source === "paid" ? Math.max(0, Math.floor(Number(acct?.apps_kept) || 0)) : 0;
  const cap =
    (best.source === "comp" && !best.lifetime && !best.capped) || best.source === "open" || (granted && rank(granted) >= rank(best.plan))
      ? null
      : best.source === "paid" || best.lifetime || best.capped
        ? limit === null ? null : Math.max(limit, kept)
        : (FREE.limits.apps ?? null);
  return { access: { ...best, apps: cap }, cap, rows, ownPaid };
}

/**
 * One app's access under its account's coverage: the plan when the app pays for itself or is among the first `cap`
 * of the others, else locked.
 */
export function accessIn(cov: Coverage, project: { token?: string; id?: string | null }): Access {
  const i = cov.rows.findIndex((r) => (project.token ? r.token === project.token : r.id === project.id));
  if (i < 0 || cov.cap === null) return cov.access;
  // an app still paying for itself (a version 4 subscription) is never locked, and the others are counted without it
  if (cov.ownPaid?.has(cov.rows[i]!.token)) return cov.access;
  let before = 0;
  for (let j = 0; j < i; j++) if (!cov.ownPaid?.has(cov.rows[j]!.token)) before++;
  if (before < cov.cap) return cov.access;
  return { ...NO_ACCESS, plan: LOCKED_PLAN, apps: cov.cap, locked: cov.access.source === null ? "free_projects" : "pro_apps", ...(cov.access.lifetime ? { lifetime: true } : {}) };
}

/**
 * Every app of an account with its access (projectAccess's rule, in one pass): its own plan or grant, its account's
 * subscription from before plans were per project, and the lock on a project past the ones Free covers. In the
 * order the apps were created.
 */
export async function accountProjectsAccess(db: D1Like, accountId: string, env: Env, now: Date): Promise<{ row: ProjectPlanRow; access: Access }[]> {
  if (planGatesOpen(env)) {
    const rows = (await db.prepare(`SELECT ${PROJECT_PLAN_COLUMNS} FROM projects WHERE account_id = ? AND id IS NOT NULL ORDER BY created, rowid`).bind(accountId).all<ProjectPlanRow>()).results ?? [];
    return rows.map((row) => ({ row, access: OPEN_ACCESS }));
  }
  const cov = await coverage(db, accountId, stripeMode(env), now);
  return cov.rows.filter((row) => row.id).map((row) => ({ row, access: accessIn(cov, row) }));
}

/**
 * The access behind an app: its account's plan when the plan covers it (coverage); for an app with no account, the
 * plan it pays for itself (only a store's Shopify plan does, src/shopify/billing.ts), else Free's.
 */
export async function projectAccess(db: D1Like, project: { account_id?: string | null; token?: string; id?: string | null }, env: Env, now: Date): Promise<Access> {
  if (planGatesOpen(env)) return OPEN_ACCESS;
  // an app without an account: Free, or what a store's app has of its own (storeOwnRow)
  if (!project.account_id) {
    if (!project.token) return NO_ACCESS;
    const row = await db
      .prepare(`SELECT ${PROJECT_PLAN_COLUMNS}, (SELECT COUNT(*) FROM shopify_shops s WHERE s.token = projects.token) AS shop FROM projects WHERE token = ?`)
      .bind(project.token)
      .first<ProjectPlanRow & { shop: number }>();
    const own = row ? storeOwnRow(row, !!row.shop) : null;
    return own && (own.plan || own.comp_until) ? projectOwnAccess(own, stripeMode(env), now) : NO_ACCESS;
  }
  return accessIn(await coverage(db, project.account_id, stripeMode(env), now), project);
}

/**
 * How many apps the account's plan covers now (coverage's cap): null for a grant, an open server and a plan with no
 * limit; Pro's 3, or the apps a subscription from before version 5 kept; Free's one.
 */
export async function appsCovered(db: D1Like, accountId: string, env: Env, now: Date): Promise<number | null> {
  if (planGatesOpen(env)) return null;
  return (await coverage(db, accountId, stripeMode(env), now)).cap;
}

/** The first plan in plans.json that includes `e` (the plan an upgrade message names), or null. */
/** The first plan on sale that has `e`, for "comes with ..." text: never Free, which since version 10 has nearly all of them. */
export const firstPlanWith = (e: Entitlement): Plan | null => PAID_PLANS.find((p) => entitled(p, e)) ?? PLANS.find((p) => p.id !== FREE.id && entitled(p, e)) ?? null;

// --------------------------------------------------------------------------------------------- apps

export interface AppLimit {
  plan: Plan;
  /** The most apps this account may hold under its plan, or null when the plan sets no limit. */
  max: number | null;
}

/**
 * The app limit of the plan whose entitlements apply now (null: none; the caller's abuse cap still applies). Free's
 * limit applies to every account without a plan or grant, whatever the Stripe key.
 */
export async function appLimit(db: D1Like, env: Env, accountId: string, now: Date): Promise<AppLimit> {
  const plan = await accountPlan(db, accountId, env, now);
  return { plan, max: plan.limits.apps };
}

/** The 409 for an account at its plan's app limit: says the limit and where to go, for the page and the CLI. */
export function appLimitBody(lim: AppLimit, origin: string): { ok: false; error: string; upgrade_url: string } {
  const url = `${origin}/account/billing`;
  return {
    ok: false,
    error: `the ${lim.plan.name} plan holds ${lim.max} app${lim.max === 1 ? "" : "s"}; see the plans at ${url}`,
    upgrade_url: url,
  };
}

// --------------------------------------------------------------------------------------------- dashboard history

/** Dashboard ranges an owned app can show, shortest first, with the days each one reaches back. */
export const ACCOUNT_RANGES: Range[] = ["24h", "7d", "30d", "90d", "180d", "1y"];
export const RANGE_DAYS: Record<Range, number> = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "180d": 180, "1y": 365 };
/** The ranges this plan's dashboard shows (by its history_days: Free 90 days, Solo Dev 180, Startup and Enterprise a year). */
export function viewRanges(plan: Plan): Range[] {
  const out = ACCOUNT_RANGES.filter((r) => RANGE_DAYS[r] <= plan.limits.history_days);
  return out.length ? out : ["24h"];
}

/** The range to serve for a request: the one asked for when the plan shows it, else the longest it shows up to 7 days. */
export function pickRange(asked: string | null, allowed: Range[]): Range {
  if (asked && (allowed as string[]).includes(asked)) return asked as Range;
  const days = asked && asked in RANGE_DAYS ? RANGE_DAYS[asked as Range] : 7;
  const fit = allowed.filter((r) => RANGE_DAYS[r] <= days);
  return fit.length ? fit[fit.length - 1]! : allowed[0]!;
}

/** How long this plan keeps an app's data, in days (never less than what every project had before plans). */
export const keepDays = (plan: Plan): number => Math.max(RETENTION_DAYS, plan.limits.history_days);

// --------------------------------------------------------------------------------------------- retention

/**
 * The apps kept longer than RETENTION_DAYS: those of accounts on a plan with more history, of accounts whose paid
 * period ended less than GRACE_DAYS ago, and of accounts in GenClass's own grant (the grant plan's history; no grace
 * after it). An app of an account can have such a plan of its own too (projects.plan, projects.comp_until): it is every
 * app's of that account (coverage shows the best plan to all of them). With no account only a store's app has one
 * (storeOwnRow: its Shopify plan, its pilot), and only a plan with a year of history counts: the store's dashboard has
 * no other range past 90 days (src/shopify/billing.ts linkRanges), so Grow keeps RETENTION_DAYS. A store's plan that
 * ended has no grace: clearPlan (src/shopify/billing.ts) leaves nothing on the row to read it from. Any other app with
 * no account is on Free, whatever an earlier account left on its row.
 * `days` is the longest such plan's history. With `mode` (the current key's, null without one), a plan bought in test
 * mode counts only under a test key; it is the last parameter.
 */
export function longRetention(now: Date, mode?: StripeMode | null): { tokens: string; params: unknown[]; days: number } | undefined {
  const long = PLANS.filter((p) => p.limits.history_days > RETENTION_DAYS);
  if (!long.length) return undefined;
  const grace = new Date(now.getTime() - GRACE_DAYS * DAY).toISOString();
  const iso = now.toISOString();
  const granted = GRANT_PLAN.limits.history_days > RETENTION_DAYS;
  const marks = (list: Plan[]): string => list.map(() => "?").join(", ");
  const ids = (list: Plan[]): string[] => list.map((p) => p.id);
  // the same test on an account's row (a) and on an app's own (q)
  const kept = (t: "a" | "q"): string =>
    (granted ? `${t}.comp_until > ? OR ` : "") +
    `((${t}.plan IN (${marks(long)}) OR (${t}.subscription_id IS NOT NULL AND ${t}.current_period_end > ?))` +
    (mode !== undefined ? ` AND ${MODE_OK_SQL.replace(/\ba\./g, `${t}.`)}` : "") +
    ")";
  const params = [...(granted ? [iso] : []), ...ids(long), grace, ...(mode !== undefined ? [mode ?? ""] : [])];
  // a store's app with no account; a pilot whose plan is not named gets GRANT_PLAN (grantPlan)
  const year = long.filter((p) => viewRanges(p).includes("1y"));
  const short = PLANS.filter((p) => p.id !== FREE.id && !year.includes(p));
  const pilot = `p.comp_until > ? AND COALESCE(p.comp_plan, '') NOT IN (${marks(short)}) AND EXISTS (SELECT 1 FROM shopify_shops s WHERE s.token = p.token)`;
  return {
    tokens:
      `SELECT p.token FROM projects p WHERE p.account_id IS NULL AND (${granted ? `(${pilot}) OR ` : ""}(p.stripe_mode = 'shopify' AND p.plan IN (${marks(year)})))` +
      ` UNION SELECT p.token FROM projects p JOIN accounts a ON a.id = p.account_id WHERE ${kept("a")}` +
      ` UNION SELECT p.token FROM projects p WHERE p.account_id IN (SELECT q.account_id FROM projects q WHERE q.account_id IS NOT NULL AND (${kept("q")}))`,
    params: [...(granted ? [iso, ...ids(short)] : []), ...ids(year), ...params, ...params],
    days: Math.max(...long.map((p) => p.limits.history_days)),
  };
}

/**
 * Plans whose payment is overdue end, whatever the Stripe account's retry settings (the owner sets them to cancel the
 * subscription once every retry failed; this is the backstop): an unpaid subscription, or one past_due for more than
 * PAST_DUE_GRACE_DAYS, leaves its account on Free. The webhook does the same when an event arrives; this catches the
 * accounts no event arrives for.
 */
export async function endOverduePlans(db: D1Like, now: Date): Promise<void> {
  await db
    .prepare("UPDATE accounts SET plan = 'free' WHERE plan <> 'free' AND (subscription_status = 'unpaid' OR (subscription_status = 'past_due' AND past_due_since < ?))")
    .bind(new Date(now.getTime() - PAST_DUE_GRACE_DAYS * DAY).toISOString())
    .run();
}

/**
 * The daily sweep (index.ts): dashboard rows by plan, stored-batch index and export copies by plan, forwarding dedupe
 * rows older than 2 hours, handled Stripe event ids older than 30 days, then overdue plans end (endOverduePlans; an
 * ended plan's data keeps its GRACE_DAYS either way). A failing step does not stop the ones after it, so the
 * past-due backstop always runs; the retention step's error is thrown at the end.
 */
export async function planRetention(db: D1Like, now: Date, bucket?: BucketOps, mode?: StripeMode | null): Promise<void> {
  const long = longRetention(now, mode);
  let failed: unknown = null;
  await retention(db, now, long).catch((e: unknown) => {
    failed = e;
  });
  // one after the other (each D1 batch is a transaction); a failure in one does not stop the next
  await exportSweep(db, bucket, now, long).catch(() => undefined);
  await db
    .batch([
      db.prepare("DELETE FROM forward_log WHERE hour < ?").bind(new Date(now.getTime() - 2 * 3_600_000).toISOString().slice(0, 13)),
      db.prepare("DELETE FROM billing_events WHERE received < ?").bind(new Date(now.getTime() - 30 * DAY).toISOString()),
    ])
    .catch(() => undefined);
  await endOverduePlans(db, now).catch(() => undefined);
  if (failed) throw failed;
}
