import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PLANS_JSON from "../../billing/plans.json";
import SEATS_JSON from "./fixtures/plans-v3-seats.json";
import { featureRows, LIMIT_LINE } from "../src/billing-pages.js";
import { resetTokenCache, sha256Hex } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { offerText, billedText, shownInterval, intervalOf, accessOf, accountProjectsAccess, PLANS_FILE, byAgreement, cleanSeats, firstPaidWith, minSeats, seatsToBuy, yearlyText, firstPlanWith, FREE, GRANT_PLAN, hasAsk, hasCli, hasProblems, ownedPrice, PAID_PLANS, PLANS, planByLookupKey, planForPrice, priceText, problemsLock, RETIRED_PLAN_IDS, seatsOf, viewRanges, type Plan } from "../src/plans.js";
import { isGenClassSubscription, resetStripeCache, retiredSubscription, subscriptionState } from "../src/stripe.js";
import {
  call,
  createApp,
  deliver,
  fakeStripe,
  GENCLASS_PORTAL,
  invoice,
  now,
  price,
  resetClock,
  sendBatch,
  detection,
  setPlan,
  setup,
  signedIn,
  stripeEvent,
  subscription,
  WEBHOOK_SECRET,
} from "./account-helpers.js";

// The real plans (billing/plans.json, version 10, 2026-12-04), with no fixture: Free, Solo Dev (id team; named Team until
// 2026-11-12, Pro until 2026-11-29), Startup (id business; Business until 2026-11-29) and Enterprise. Version 10 moved
// every plan up one tier: Free has what Solo Dev had in version 9 (3 apps, 90 days, every problem with its fix prompt,
// no live-fix or problems cap, the genclass command, ask, visitor analytics, forwarding, export, 30 suggestions a
// day); Solo Dev and Startup are sold on Stripe Checkout for the account (Solo Dev flat, US$25 a month for one developer
// and up to 10 apps and 180 days, 7 days free once per account; Startup per seat since version 8, US$79 a seat a month
// or US$790 a seat a year, 5 to 200 seats, any number of apps, a year, no trial, the custom model a person trains);
// Enterprise is agreed by email and given by GenClass's own grant. A Pro subscription bought per developer under
// version 5 keeps the seats it pays for; per-seat plans are tested on test/fixtures/plans-v3-seats.json (team tests).
// The gates that kept version 9's Free to less (stripped stats, 403s, the plan page's trial, the live-fix cap) are
// tested on test/fixtures/plans-v9.json (test/plans-v9.test.ts). The old trial (/account/trial, 2026-10) stays gone.
// Selling one paid plan that is not per seat (Individual, until 2026-10-22) is tested on
// test/fixtures/plans-individual.json (one-paid tests); the machinery that two paid plans or a locked dashboard reach
// on test/fixtures/plans-two-paid.json (billing, locked, dashboard, auth, export and forward tests).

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

describe("billing/plans.json: the one source of plans", () => {
  it("has Free, Solo Dev (id team), Startup (id business) and Enterprise with the owner's prices, limits and entitlements (version 10, 2026-12-04: every plan one tier up; Solo Dev flat, monthly or yearly since version 11, one developer and 10 apps; Startup per seat, 5 to 200 seats, monthly or yearly, no trial)", () => {
    expect(PLANS.map((p) => p.id)).toEqual(["free", "team", "business", "enterprise"]);
    // the first paid plan keeps its id (Stripe's lookup key, the rows in D1) and is called Solo Dev since 2026-11-29
    expect(PLANS.map((p) => p.name)).toEqual(["Free", "Solo Dev", "Startup", "Enterprise"]);
    const [free, team, business, enterprise] = PLANS;
    expect(free!.price_usd_cents).toEqual({ monthly: 0, yearly: null });
    // US$25 a month for Solo Dev, flat for the account (version 7; Pro was US$50 a developer); Startup US$79 a seat a
    // month or US$790 a seat a year (version 8, the owner's "seat pricing that goes to 4 figures": 13 seats pass
    // US$1,000); version 10 kept every price, and version 11 added Solo Dev's year, US$250 (two months free, as Startup's)
    expect(team!.price_usd_cents).toEqual({ monthly: 2500, yearly: 25000 });
    for (const p of [team!, business!]) expect(p.price_usd_cents.yearly, p.id).toBe(10 * p.price_usd_cents.monthly!);
    expect(business!.price_usd_cents).toEqual({ monthly: 7900, yearly: 79000 });
    expect(13 * business!.price_usd_cents.monthly!).toBeGreaterThanOrEqual(100000);
    expect((PLANS_JSON as any).yearly_saving_percent).toBe(17);
    // nothing in the file but the plans' own prices
    for (const p of PLANS) expect(Object.keys(p), p.id).not.toContain("country_prices");
    expect(enterprise!.price_usd_cents).toEqual({ monthly: null, yearly: null });
    expect(PLANS.map((p) => p.stripe_lookup_keys)).toEqual([
      { monthly: null, yearly: null },
      { monthly: "genclass_team_monthly", yearly: "genclass_team_yearly" },
      { monthly: "genclass_business_monthly", yearly: "genclass_business_yearly" },
      { monthly: null, yearly: null },
    ]);
    // Free since version 10 (the owner, 2026-12-04: "keep pro limits on everything for the Free as well"): version 9's
    // Solo Dev, one person and up to 3 apps, 90 days, no live-fix or problems cap, 5,000 recordings a month
    expect(free!.limits).toEqual({ apps: 3, history_days: 90, seats: 1, live_fixes_per_month: null, recordings_per_month: 5000 });
    // every entitlement but the custom model: the problems with their fix prompts, the genclass command (cli), ask,
    // visitor analytics, forwarding, export, private repositories and Live Watch
    expect(free!.entitlements).toEqual({ dashboard: true, forwarding: true, export: true, analytics: true, custom_model: false, github_private: true, problems: true, ask: true, prompts: true, live_watch: true, cli: true });
    // Live Watch (beta, 2026-11-29): recordings on every plan within its monthly limit; Startup and Enterprise none
    expect(PLANS.map((p) => p.limits.recordings_per_month)).toEqual([5000, 20000, null, null]);
    // every suggestion shown on every plan (Free saw one until version 10)
    expect(free!.suggestions).toEqual({ per_day: 30, shown: null });
    expect(free!.summary).toBe("Everything for one developer and up to 3 apps.");
    expect(free!.features.slice(0, 2).map((x) => x.text)).toEqual(["Up to 3 apps", "Every problem, with a prompt for your coding agent to fix it"]);
    // the open-source basics stay on Free's list, with what Solo Dev had in version 9
    expect(free!.features.map((x) => x.text)).toEqual(expect.arrayContaining(["Open-source runtime, every mode", "On-device model", "Coding-agent loop on your machine (@genclass/mcp)", "Self-host the collector", "The genclass command in your terminal", "Unlimited live fixes", "90 days of history"]));
    // Startup is sold per seat (version 8); every other plan is flat for the account; none per project
    expect(PLANS.map((p) => p.per_seat)).toEqual([false, false, true, false]);
    expect(PLANS.map((p) => minSeats(p))).toEqual([1, 1, 5, 1]);
    expect(PLANS.map((p) => p.per_project === true)).toEqual([false, false, false, false]);
    expect(PLANS.map((p) => p.apps_per_unit)).toEqual([undefined, undefined, undefined, undefined]);
    // Solo Dev: one developer and up to 10 apps (version 9's Startup limits); Startup: 5 to 200 seats, any number of apps
    expect(team!.summary).toBe("Everything in Free, for one developer with up to 10 apps.");
    expect(team!.features.map((x) => x.text)).toEqual(expect.arrayContaining(["Up to 10 apps", "180 days of history", "20,000 recordings a month"]));
    expect(business!.summary).toBe("For a team: any number of apps, a year and a custom model.");
    expect(business!.features.map((x) => x.text)).toEqual(expect.arrayContaining(["Any number of apps", "5 to 200 seats", "1 year of history"]));
    expect(enterprise!.features.map((x) => x.text)).toEqual(["Everything in Startup", "Self-hosting, invoices and a contract"]);
    // no plan speaks of a price per developer any more
    for (const p of PLANS) expect(p.features.map((x) => x.text).join("\n"), p.id).not.toMatch(/per developer/i);
    expect(team!.limits).toEqual({ apps: 10, history_days: 180, seats: 1, live_fixes_per_month: null, recordings_per_month: 20000 });
    // Solo Dev has what Free has; the custom model stays Startup's and Enterprise's
    expect(team!.entitlements).toEqual(free!.entitlements);
    expect(team!.suggestions).toEqual({ per_day: 60, shown: null });
    expect(team!.features[0]).toEqual({ text: "Everything in Free", available: true });
    expect(business!.limits).toEqual({ apps: null, history_days: 365, seats: null, min_seats: 5, live_fixes_per_month: null, recordings_per_month: null });
    expect(business!.entitlements).toEqual(enterprise!.entitlements);
    expect(business!.suggestions).toEqual({ per_day: 100, shown: null });
    expect(business!.features[0]).toEqual({ text: "Everything in Solo Dev", available: true });
    // Solo Dev starts with 7 days free (once per account: src/billing.ts trialFor); Startup (since version 8), Free and
    // Enterprise have none
    expect(PLANS.map((p) => p.trial_days)).toEqual([undefined, 7, undefined, undefined]);
    expect(team!.features.map((x) => x.text)).toContain("7 days free to start");
    expect(business!.features.map((x) => x.text).join("\n")).not.toMatch(/days free/);
    expect(enterprise!.limits).toEqual({ apps: null, history_days: 365, seats: null, live_fixes_per_month: null, recordings_per_month: null });
    expect(enterprise!.entitlements).toEqual({ dashboard: true, forwarding: true, export: true, analytics: true, custom_model: true, github_private: true, problems: true, ask: true, prompts: true, live_watch: true, cli: true });
    expect(enterprise!.suggestions).toEqual({ per_day: 100, shown: null });
    expect(enterprise!.features[0]).toEqual({ text: "Everything in Startup", available: true });
    // the custom model a person from GenClass trains is Startup's since version 10 (Enterprise has everything in Startup):
    // in the entitlements, and in Startup's feature lines
    expect(PLANS.filter((p) => p.entitlements.custom_model).map((p) => p.id)).toEqual(["business", "enterprise"]);
    expect(PLANS.filter((p) => p.features.some((x) => /A custom model trained by GenClass/.test(x.text))).map((p) => p.id)).toEqual(["business"]);
    // every feature line is available: nothing is listed as coming next
    for (const p of PLANS) expect(p.features.filter((x) => !x.available), p.id).toEqual([]);
    expect(PLANS.map((p) => p.managed_payments)).toEqual([false, false, false, false]);
    expect(PLANS.map((p) => p.stripe_tax_code)).toEqual([null, "txcd_10103001", "txcd_10103001", null]);
    // Solo Dev and Startup are sold on the site; Enterprise is agreed by email and is what GenClass's grant gives
    expect(PAID_PLANS.map((p) => p.id)).toEqual(["team", "business"]);
    expect(PLANS.filter(byAgreement).map((p) => p.id)).toEqual(["enterprise"]);
    expect(GRANT_PLAN.id).toBe("enterprise");
    expect(FREE.id).toBe("free");
    expect(priceText(free!)).toBe("$0");
    expect(priceText(team!)).toBe("$25 / month");
    expect(priceText(business!)).toBe("$79 / seat / month");
    expect(yearlyText(business!)).toBe("$790 / seat / year");
    expect(yearlyText(team!)).toBe("$250 / year");
    expect([offerText(team!), offerText(business!), offerText(free!), offerText(enterprise!)]).toEqual(["$250 / year or $25 / month", "$790 / seat / year or $79 / seat / month", "$0", "By agreement"]);
    // the genclass command cuts a price it is sent at 40 characters
    for (const p of PLANS) expect(offerText(p).length, p.id).toBeLessThanOrEqual(40);
    expect([billedText(team!, "yearly"), billedText(team!, "monthly"), billedText(team!, null)]).toEqual(["$250 / year", "$25 / month", "$25 / month"]);
    // every screen opens on the year; a Checkout request that names no interval buys a month
    expect([shownInterval(team!, null), shownInterval(team!, "monthly"), shownInterval(team!, "weekly"), shownInterval(enterprise!, null)]).toEqual(["yearly", "monthly", "yearly", "monthly"]);
    expect([intervalOf(team!, undefined), intervalOf(team!, "yearly"), intervalOf(enterprise!, "yearly")]).toEqual(["monthly", "yearly", "monthly"]);
    expect(priceText(enterprise!)).toBe("By agreement");
    expect(planByLookupKey("genclass_team_monthly")?.id).toBe("team");
    expect(planByLookupKey("genclass_team_yearly")?.id).toBe("team");
    expect(planByLookupKey("genclass_business_monthly")?.id).toBe("business");
    expect(planByLookupKey("genclass_business_yearly")?.id).toBe("business");
    // Individual (until 2026-10-22) and the plans before it name no plan any more
    for (const k of ["genclass_individual_monthly", "genclass_pro_monthly"]) expect(planByLookupKey(k), k).toBeNull();
    // each plan shows every range up to the history it keeps: Free 90 days, Solo Dev 180, Startup and Enterprise a year
    expect(viewRanges(free!)).toEqual(["24h", "7d", "30d", "90d"]);
    expect(viewRanges(team!)).toEqual(["24h", "7d", "30d", "90d", "180d"]);
    expect(viewRanges(business!)).toEqual(["24h", "7d", "30d", "90d", "180d", "1y"]);
    expect(viewRanges(enterprise!)).toEqual(["24h", "7d", "30d", "90d", "180d", "1y"]);
    expect((PLANS_JSON as any).version).toBe(11);
    expect((PLANS_JSON as any).footer).toBe("Questions about a plan, Enterprise, a custom model, self-hosting or invoices? Contact sales.");
    expect((PLANS_JSON as any).grant_plan).toBe("enterprise");
    expect(PLANS_JSON).not.toHaveProperty("trial_days");
  });

  it("short lines (the owner, 2026-11-11: less text): a plan says each thing in a few words, and itself in one line", () => {
    for (const p of PLANS) {
      expect(p.summary.length, p.id).toBeLessThanOrEqual(70);
      for (const x of p.features) expect(x.text.length, x.text).toBeLessThanOrEqual(60);
    }
  });

  it("feature text follows the voice rules: no em-dashes, no exclamation marks; Pro's trial is said as days free", () => {
    const text = JSON.stringify(PLANS_JSON);
    expect(text).not.toMatch(/—|!/);
    expect(JSON.stringify((PLANS_JSON as any).plans)).not.toMatch(/\btrial\b/i);
    // only the lines of the plan with a trial (Pro; Business has none since version 8) speak of days free
    expect(PLANS.filter((p) => p.features.some((x) => /days free/.test(x.text))).map((p) => p.id)).toEqual(["team"]);
  });

  it("problems, ask and the genclass command: every plan has them since version 10, Free too; a plan file without problems or ask gives them, one without cli does not", () => {
    const of = (plan: Plan) => ({ plan, source: null, seats: null });
    // Free had the problems since version 9 and ask and the command since version 10 (entitlement cli, 2026-12-04)
    expect(PLANS.map((p) => [p.id, hasProblems(of(p)), hasAsk(of(p)), hasCli(of(p))])).toEqual([["free", true, true, true], ["team", true, true, true], ["business", true, true, true], ["enterprise", true, true, true]]);
    // the plan an upgrade names: the first one on sale with it
    expect(firstPaidWith("problems")?.id).toBe("team");
    expect(firstPaidWith("ask")?.id).toBe("team");
    expect(problemsLock("https://genclass.dev/account/billing?project=p1")).toEqual({ plan: "Solo Dev", upgrade_url: "https://genclass.dev/account/billing?project=p1", trial_days: 7, price: "$250 / year or $25 / month" });
    // the per-seat plans of version 3 (test/fixtures/plans-v3-seats.json) say nothing of them: every plan gives them
    const v3 = (SEATS_JSON as any).plans as Plan[];
    expect(v3.every((p) => !("problems" in p.entitlements) && !("ask" in p.entitlements))).toBe(true);
    for (const p of v3) expect([p.id, hasProblems(of(p)), hasAsk(of(p))]).toEqual([p.id, true, true]);
    // the command is a plan's only with cli: true (src/plans.ts hasCli); a file without the key keeps it paid (src/cli.ts cliVia)
    for (const p of v3) expect([p.id, hasCli(of(p))]).toEqual([p.id, false]);
    // an explicit true is the same as no key; only false takes them away
    expect(hasProblems(of({ ...FREE, entitlements: { ...FREE.entitlements, problems: true } }))).toBe(true);
    // an upgrade message names the first plan on sale with it, never Free (which has nearly every one since version 10)
    expect(firstPlanWith("analytics")?.name).toBe("Solo Dev");
    expect(firstPlanWith("custom_model")?.name).toBe("Startup");
  });

  it("accessOf: a paid plan or GenClass's grant, whichever plans.json lists later; Free otherwise; and the seats each holds", () => {
    const at = new Date("2026-10-19T12:00:00Z");
    const later = "2026-12-31T00:00:00.000Z";
    const row = (o: Record<string, unknown> = {}) => ({ plan: "free", stripe_mode: null, comp_until: null, ...o });
    const none = { plan: FREE, source: null, seats: 1 };
    expect(accessOf(null, null, at)).toEqual(none);
    expect(accessOf(row(), "live", at)).toEqual(none);
    expect(accessOf(row({ comp_until: later }), "live", at)).toMatchObject({ source: "comp", plan: { id: "enterprise" }, seats: null });
    expect(accessOf(row({ comp_until: "2026-10-01T00:00:00.000Z" }), "live", at)).toEqual(none);
    // the plans that ended (Pro and Custom on 2026-10-19, Individual on 2026-10-22) count as Free
    expect(accessOf(row({ plan: "individual", stripe_mode: "live" }), "live", at)).toEqual(none);
    expect(accessOf(row({ plan: "individual", comp_until: later }), "live", at)).toMatchObject({ source: "comp", plan: { id: "enterprise" } });
    expect(accessOf(row({ plan: "pro" }), "live", at)).toEqual(none);
    expect(accessOf(row({ plan: "custom", stripe_mode: "live" }), "live", at)).toEqual(none);
    // Pro, paid: one developer since version 7 (limits.seats 1); a subscription bought per developer before it
    // (version 5, the webhook wrote its quantity to accounts.seats) keeps the seats it pays for
    expect(accessOf(row({ plan: "team", stripe_mode: "live" }), "live", at)).toMatchObject({ source: "paid", plan: { id: "team" }, seats: 1 });
    expect(accessOf(row({ plan: "team", stripe_mode: "live", seats: 1 }), "live", at)).toMatchObject({ source: "paid", plan: { id: "team" }, seats: 1 });
    expect(accessOf(row({ plan: "team", stripe_mode: "live", seats: 4 }), "live", at)).toMatchObject({ source: "paid", plan: { id: "team" }, seats: 4 });
    // Business, paid (per seat since version 8): the seats paid for; not written yet, no limit
    expect(accessOf(row({ plan: "business", stripe_mode: "live" }), "live", at)).toMatchObject({ source: "paid", plan: { id: "business" }, seats: null });
    expect(accessOf(row({ plan: "business", stripe_mode: "live", seats: 12 }), "live", at)).toMatchObject({ source: "paid", plan: { id: "business" }, seats: 12 });
    // bought in test mode: counts only under a test key
    expect(accessOf(row({ plan: "team", stripe_mode: "test", seats: 4 }), "live", at)).toEqual(none);
    expect(accessOf(row({ plan: "team", stripe_mode: "test", seats: 4 }), "test", at)).toMatchObject({ source: "paid", seats: 4 });
    // a grant names its plan (comp_plan); unknown, empty or free: plans.json grant_plan. A grant has no seat count
    expect(accessOf(row({ comp_until: later, comp_plan: "team" }), "live", at)).toMatchObject({ source: "comp", plan: { id: "team" }, seats: null });
    for (const comp_plan of [null, "", "free", "pro"]) expect(accessOf(row({ comp_until: later, comp_plan }), "live", at), String(comp_plan)).toMatchObject({ source: "comp", plan: { id: "enterprise" } });
    // both: the plan listed later applies (an Enterprise grant wins); a grant of the same plan keeps the paid one, with
    // the grant's room (no seat limit)
    expect(accessOf(row({ plan: "team", stripe_mode: "live", seats: 2, comp_until: later, comp_plan: "team" }), "live", at)).toMatchObject({ source: "paid", seats: null });
    expect(accessOf(row({ plan: "team", stripe_mode: "live", seats: 2, comp_until: later }), "live", at)).toMatchObject({ source: "comp", plan: { id: "enterprise" }, seats: null });
    // PLAN_GATES open (a self-hosted collector): everyone, an app without an account too, has the grant plan
    expect(accessOf(null, null, at, true)).toMatchObject({ source: "open", plan: { id: "enterprise" }, seats: null });
    expect(accessOf(row(), null, at, true)).toMatchObject({ source: "open", plan: { id: "enterprise" } });
  });

  it("seats: 1 to 200 whole seats; a paid per-seat plan holds what was paid for, any other plan its own limit (or the seats a subscription bought per seat pays for)", () => {
    for (const ok of [1, 2, 200]) expect(cleanSeats(ok)).toBe(ok);
    for (const bad of [0, -1, 201, 1.5, "3", null, undefined, NaN, Infinity]) expect(cleanSeats(bad), String(bad)).toBeNull();
    const [free, team, business, enterprise] = PLANS;
    // what a buyer may buy: Business 5 to 200 seats (version 8), a plan with no minimum 1 to 200
    for (const ok of [5, 13, 200]) expect(seatsToBuy(business!, ok)).toBe(ok);
    for (const bad of [0, 1, 4, 201, 5.5, "5", null]) expect(seatsToBuy(business!, bad), String(bad)).toBeNull();
    expect(seatsToBuy(team!, 1)).toBe(1);
    // a plan sold per seat (Team of version 3, test/fixtures/plans-v3-seats.json; Pro was one in version 5)
    const perSeat = ((SEATS_JSON as any).plans as Plan[]).find((p) => p.per_seat === true)!;
    expect(seatsOf(free!, null, null)).toBe(1);
    expect(seatsOf(free!, null, 5)).toBe(1);
    // per seat: paid, what was paid for (not known: no limit); granted, no seat count
    expect(seatsOf(perSeat, "paid", 5)).toBe(5);
    expect(seatsOf(perSeat, "paid", 0)).toBeNull();
    expect(seatsOf(perSeat, "paid", null)).toBeNull();
    expect(seatsOf(perSeat, "comp", 5)).toBeNull();
    // a flat plan holds its own limit (version 7): Pro one developer, Enterprise no limit; Business (per seat since
    // version 8) the seats paid for
    expect(seatsOf(team!, "paid", null)).toBe(1);
    expect(seatsOf(team!, "paid", 0)).toBe(1);
    expect(seatsOf(team!, "paid", 1)).toBe(1);
    expect(seatsOf(business!, "paid", null)).toBeNull();
    expect(seatsOf(business!, "paid", 5)).toBe(5);
    expect(seatsOf(business!, "comp", 5)).toBeNull();
    // a Pro subscription bought per developer before version 7 keeps the seats it pays for
    expect(seatsOf(team!, "paid", 5)).toBe(5);
    // a grant has no seat count, whatever its plan
    expect(seatsOf(team!, "comp", null)).toBeNull();
    expect(seatsOf(team!, "comp", 5)).toBeNull();
    expect(seatsOf(enterprise!, "comp", null)).toBeNull();
  });
});

describe("the dashboard is free: every app opens it, with an account or without", () => {
  it("a private link from /start (and the 0.3.0-beta.0 CLI's init) opens the dashboard and its stats", async () => {
    const { env } = setup();
    const j = (await (await call(env, "POST", "/api/projects", { body: { name: "shop-web" }, origin: null })).json()) as any;
    const path = new URL(j.dashboardUrl).pathname;
    const page = await call(env, "GET", path, { origin: null });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain("has no dashboard");
    expect(html).toContain("shop-web");
    expect((await call(env, "GET", `/api/projects/${path.split("/").pop()}?range=30d`, { origin: null })).status).toBe(200);
  });

  it("a new account on Free (version 10): its first 3 apps open their dashboards with everything in them, 90 days shown, visitor analytics, export and forwarding; a 4th app waits for a plan", async () => {
    // forwarding settings are encrypted at rest (src/forward.ts): a 32-byte key, as test/forward.test.ts sets
    const { env } = setup({ ...LIVE, INTEGRATIONS_KEY: Buffer.from(new Uint8Array(32).map((_, i) => i * 7 + 1)).toString("base64") });
    const { cookie } = await signedIn(env);
    // Free covers 3 apps since version 10 (version 9's Solo Dev), the oldest first
    expect(FREE.limits.apps).toBe(3);
    const apps = [];
    for (const n of ["a", "b", "c"]) apps.push(await createApp(env, cookie, n));
    // a fourth app is created and waits for a plan (test/project-plans.test.ts)
    const fourth = await call(env, "POST", "/api/account/projects", { body: { name: "d" }, cookie });
    expect(fourth.status).toBe(201);
    const d = ((await fourth.json()) as any).project;
    // the apps Free covers open their dashboard at once, no plan chosen first; the one past them opens its plan page
    for (const app of apps) expect((await call(env, "GET", `/account/apps/${app.id}`, { cookie })).status, app.name).toBe(200);
    expect((await call(env, "GET", `/account/apps/${d.id}`, { cookie })).headers.get("location")).toBe(`/account/billing?project=${d.id}`);
    const page = await text(call(env, "GET", `/account/apps/${apps[0]!.id}`, { cookie }));
    expect(page).not.toContain("has no dashboard");
    const st = await call(env, "GET", `/api/account/projects/${apps[0]!.id}/stats?range=1y`, { cookie });
    expect(st.status).toBe(200);
    const stats = (await st.json()) as any;
    // a longer ask than Free's 90 days gets the longest it shows
    expect(stats.range).toBe("90d");
    // nothing is left out: visitor analytics, every problem and how to fix it
    expect(stats.locked).toBeUndefined();
    // export, an export key and forwarding answer on Free
    expect((await call(env, "GET", `/api/account/projects/${apps[0]!.id}/events`, { cookie })).status).toBe(200);
    expect((await call(env, "POST", "/api/account/export-keys", { body: { label: "warehouse" }, cookie })).status).toBe(201);
    expect((await call(env, "PUT", `/api/account/projects/${apps[0]!.id}/integrations/slack`, { body: { url: "https://hooks.slack.com/services/T0/B0/x" }, cookie })).status).toBe(200);
    const forwarding = (await (await call(env, "GET", `/api/account/projects/${apps[0]!.id}/integrations`, { cookie })).json()) as any;
    expect(forwarding.forwarding).toBe(true);
    expect(forwarding.integrations.map((x: any) => x.kind)).toEqual(["slack"]);
    const account = await text(call(env, "GET", "/account", { cookie }));
    expect(account).not.toContain("has no dashboard");
  });

  it("visitor analytics are counted and shown on Free since version 10, the same answer as on Solo Dev", async () => {
    const { env, sql } = setup(LIVE);
    const { cookie, account } = await signedIn(env);
    const app = await createApp(env, cookie, "shop");
    const view = { t: "interactions", seq: 1, at: 10, view: 1, route: "/pricing", start: true, visit: "0123456789abcdef", entry: true, device: "mobile", browser: "Safari", os: "iOS", returning: false };
    expect((await sendBatch(env, app.token, [view, ...detection()])).status).toBe(202);
    const read = async () => (await (await call(env, "GET", `/api/account/projects/${app.id}/stats?range=7d`, { cookie })).json()) as any;
    const free = await read();
    expect(free.locked).toBeUndefined();
    expect(free.totals.ix_views).toBe(1);
    expect(free.visits.sessions).toBe(1);
    expect(free.series.some((r: any) => r.ix_views === 1)).toBe(true);
    expect(free.totals.detections).toBe(1);
    expect(free.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 1 }]);
    expect(free.recent.length).toBeGreaterThan(0);
    setPlan(sql, account.id, "team", { stripe_mode: "live", seats: 1, subscription_id: "sub_t000000001", subscription_status: "active" });
    const team = await read();
    expect(team.locked).toBeUndefined();
    expect(team.totals).toEqual(free.totals);
    expect(team.visits).toEqual(free.visits);
    expect(team.breakdowns).toEqual(free.breakdowns);
  });

  it("a private link shows what Free shows since version 10 (the link's 30 days, every problem with its fix, visitor analytics), as a server with PLAN_GATES open does", async () => {
    for (const [over, label] of [[{}, "free"], [{ PLAN_GATES: "open" }, "open"]] as const) {
      const { env } = setup(over);
      const j = (await (await call(env, "POST", "/api/projects", { body: { name: "shop-web" }, origin: null })).json()) as any;
      const secret = new URL(j.dashboardUrl).pathname.split("/").pop()!;
      await sendBatch(env, j.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("stale", "/search")]);
      const st = (await (await call(env, "GET", `/api/projects/${secret}?range=30d`, { origin: null })).json()) as any;
      // a private link's ranges go up to 30 days (src/collector.ts RANGES), all within Free's 90 since version 10
      expect(st.range, label).toBe("30d");
      expect(st.locked, label).toBeUndefined();
      expect(st.totals.detections, label).toBe(1);
      expect(st.breakdowns.detect_issue, label).toEqual([{ key: "stale\t/search", count: 1 }]);
    }
    // the sample dashboard is shown whole
    const { env } = setup();
    const sample = (await (await call(env, "GET", "/api/projects/sample?range=7d", { origin: null })).json()) as any;
    expect(sample.locked?.problems).toBeUndefined();
    expect(Object.keys(sample.breakdowns).filter((k) => !k.startsWith("ix_")).length).toBeGreaterThan(0);
    expect(sample.recent.length).toBeGreaterThan(0);
  });
});

describe("the old trial stays gone; Pro's 7 days free are offered on the plan page, once per account", () => {
  it("POST /api/billing/trial is 410, GET /account/trial leads to /account through sign-up, and Stripe is never called", async () => {
    const { env } = setup(LIVE);
    const s = fakeStripe();
    expect((await call(env, "GET", "/account/trial", { fetch: s.fetch })).headers.get("location")).toBe("/signup?next=%2Faccount");
    const { cookie } = await signedIn(env);
    expect((await call(env, "GET", "/account/trial", { cookie, fetch: s.fetch })).headers.get("location")).toBe("/account");
    const r = await call(env, "POST", "/api/billing/trial", { body: {}, cookie, fetch: s.fetch });
    expect(r.status).toBe(410);
    expect(((await r.json()) as any).error).toBe("a trial starts at Checkout, on an app's plan page: https://genclass.dev/account/billing");
    expect(s.calls).toEqual([]);
    expect(await (await call(env, "GET", "/api/billing", { cookie })).json()).toEqual({
      plan: "free",
      subscription_status: null,
      current_period_end: null,
      cancel_at_period_end: false,
      // Team is on sale to everyone under a live key
      on_sale: true,
      access: null,
      // Free holds one person
      seats: 1,
    });
  });

  it("the public pages offer no trial and say the dashboard is free; no page links to the old trial; an app Free covers goes on with Free (version 10), and an app past Free's 3 is offered Solo Dev's 7 days free only by an account that never had a subscription", async () => {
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
    // the plan page of an app Free covers: Free's own card and Continue with Free first, nothing to skip, and Solo Dev
    // under it with its trial, so upgrading (genclass upgrade, the Apps table) still has somewhere to go
    const covered = pages.find(([p]) => p.startsWith("/account/billing?project="))![1];
    expect(covered).toContain('<button class="btn" type="button" data-continue><span>Continue with Free</span></button>');
    expect(covered).toContain('<p class="price">US$0, no card</p>');
    expect(covered.indexOf("Continue with Free")).toBeLessThan(covered.indexOf('data-plan="team" data-pick'));
    expect(covered).toContain('<button class="btn ghost" type="button" data-yearly data-plan="team" data-pick><span>Start your 7-day free trial</span></button>');
    expect(covered).not.toContain('id="free"');
    expect(visible(covered)).not.toMatch(/—|!/);
    // an app past the 3 Free covers waits on its plan page: the trial, and what follows it, for an account that has
    // never had a subscription
    for (const n of ["b", "c"]) await createApp(env, cookie, n);
    const d = await createApp(env, cookie, "d");
    const planPage = () => text(call(env, "GET", `/account/billing?project=${d.id}`, { cookie }));
    const eligible = await planPage();
    expect(eligible).toContain('data-plan="team" data-pick><span>Start your 7-day free trial</span>');
    expect(eligible).toContain('<p class="trialnote">7 days free, then <span class="pm">$25 / month</span><span class="py">$250 / year</span>. Cancel before the trial ends and you pay nothing.</p>');
    expect(visible(eligible)).not.toMatch(/—|!/);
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
    sql.db.prepare("UPDATE projects SET subscription_id = 'sub_b000000001', subscription_status = 'canceled' WHERE id = ?").run(app.id);
    noTrial(await planPage(), "a project's subscription");
    // an app on GenClass's grant (which covers every app of the account since version 5) goes on with it: no trial
    sql.db.prepare("UPDATE projects SET subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(app.id);
    sql.db.prepare("UPDATE projects SET comp_until = '9999-12-31T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(d.id);
    const granted = await planPage();
    expect(granted).toContain("Your <b>Solo Dev</b> plan, set up by GenClass, covers <b>d</b>.");
    expect(granted).toContain('<button class="btn" type="button" data-continue><span>Continue with Solo Dev</span></button>');
    expect(granted).not.toContain("free trial");
    expect(granted).not.toContain("data-pick");
  });

  it("nothing in src/ asks Stripe for a trial but Checkout's plan trial_days, or writes the old trial's columns", () => {
    const dir = new URL("../src/", import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const code = readFileSync(new URL(f, dir), "utf8");
      // the one trial (2026-11-12, owner): Team's trial_days on a first subscription, in Checkout only (src/stripe.ts)
      const rest = f === "stripe.ts" ? code.replace("...(trialDays ? { trial_period_days: trialDays } : {})", "") : code;
      expect(rest, f).not.toMatch(/trial_period_days|trial_settings|payment_intents|trial_started_at\s*=|trial_ends_at\s*=|trial_check_failures\s*=/);
      expect(code, f).not.toMatch(/INSERT INTO accounts[^;`]*\b(trial_ends_at|trial_started_at|comp_until)\b/);
      // the one place: the Checkout Session's subscription_data, from the caller's trialDays (src/billing.ts trialFor)
      const asks = code.match(/trial_period_days/g) ?? [];
      if (f === "stripe.ts") {
        expect(asks, f).toHaveLength(1);
        expect(code).toContain("...(trialDays ? { trial_period_days: trialDays } : {})");
      } else expect(asks, f).toEqual([]);
    }
    // TRIAL_DAYS is gone from the worker's configuration: the days are plans.json's trial_days
    expect(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8")).not.toMatch(/TRIAL_DAYS/);
  });

  it("the CLI says the dashboard is free, and never offers a trial", () => {
    for (const f of ["../../packages/runtime/bin/genclass-runtime.mjs", "../../packages/runtime/bin/lib/init.mjs"]) {
      const cli = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(cli, f).not.toMatch(/trial|needs Pro|\/account\/trial/i);
      expect(cli, f).toMatch(/dashboard is free/);
    }
  });
});

describe("Pro (id team) and Business are the plans sold on the site, Pro flat and Business per seat; Enterprise by email", () => {
  it("checkout sells Pro and Business and nothing else, for the account: Pro one, with its trial; Business 5 to 200 seats, monthly or yearly, no trial; never calls Stripe for another plan", async () => {
    const { env } = setup(LIVE);
    const { cookie } = await signedIn(env);
    const s = fakeStripe();
    for (const plan of ["individual", "enterprise", "free", "pro", "custom"]) {
      const r = await call(env, "POST", "/api/billing/checkout", { body: { plan }, cookie, fetch: s.fetch });
      expect(r.status, plan).toBe(400);
      expect(((await r.json()) as any).error).toBe("choose a plan: team or business");
    }
    expect(s.calls).toEqual([]);
    const sessions = () => s.calls.filter((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions").map((c) => c.form!);
    // Pro is the account's (no project needed) and flat since version 7: one, whatever seats a page sends
    const r = await call(env, "POST", "/api/billing/checkout", { body: { plan: "team", seats: 3 }, cookie, fetch: s.fetch });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ trial_days: 7 });
    const pro = sessions()[0]!;
    expect([pro.get("line_items[0][price]"), pro.get("line_items[0][quantity]"), pro.get("metadata[genclass_plan]")]).toEqual(["price_team000001", "1", "team"]);
    expect(pro.has("line_items[0][adjustable_quantity][enabled]")).toBe(false);
    expect(pro.has("metadata[genclass_seats]")).toBe(false);
    expect(pro.has("metadata[genclass_project]")).toBe(false);
    // Business per seat (version 8), with no trial even for an account that never had a subscription: the page sends
    // none, so 5 (the least it sells), changeable on Stripe's page from 5 to 200
    const { cookie: other } = await signedIn(env, "bea@example.com");
    const b = await call(env, "POST", "/api/billing/checkout", { body: { plan: "business" }, cookie: other, fetch: s.fetch });
    expect(b.status).toBe(200);
    expect(await b.json()).toMatchObject({ trial_days: null });
    const biz = sessions()[1]!;
    expect([biz.get("line_items[0][price]"), biz.get("line_items[0][quantity]"), biz.get("metadata[genclass_plan]"), biz.get("metadata[genclass_seats]"), biz.get("metadata[genclass_price]")]).toEqual(["price_busi000001", "5", "business", "5", "genclass_business_monthly"]);
    expect([biz.get("line_items[0][adjustable_quantity][enabled]"), biz.get("line_items[0][adjustable_quantity][minimum]"), biz.get("line_items[0][adjustable_quantity][maximum]")]).toEqual(["true", "5", "200"]);
    expect(biz.has("subscription_data[trial_period_days]")).toBe(false);
    expect(biz.has("metadata[genclass_trial_days]")).toBe(false);
    expect(biz.has("metadata[genclass_project]")).toBe(false);
    // fewer than 5 seats, more than 200, or a billing Business does not sell: refused, and Stripe is not called
    const before = s.calls.length;
    for (const body of [{ plan: "business", seats: 4 }, { plan: "business", seats: 201 }, { plan: "business", seats: 1 }, { plan: "business", interval: "weekly" }, { plan: "team", interval: "weekly" }]) {
      const r = await call(env, "POST", "/api/billing/checkout", { body, cookie: other, fetch: s.fetch });
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect(s.calls.length).toBe(before);
    // 13 seats, yearly: the yearly price (four figures a month's worth: 13 x US$79 = US$1,027), still no trial
    const y = await call(env, "POST", "/api/billing/checkout", { body: { plan: "business", seats: 13, interval: "yearly" }, cookie: other, fetch: s.fetch });
    expect(y.status).toBe(200);
    const year = sessions().at(-1)!;
    expect([year.get("line_items[0][price]"), year.get("line_items[0][quantity]"), year.get("metadata[genclass_price]"), year.get("metadata[genclass_seats]")]).toEqual(["price_busi000002", "13", "genclass_business_yearly", "13"]);
    expect(year.has("subscription_data[trial_period_days]")).toBe(false);
  });

  it("the account's subscription: the webhook writes the account; Solo Dev covers the first 10 apps and one developer (more when bought per developer before version 7), Startup any number of apps and the seats paid for (version 10)", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    const s = fakeStripe();
    t.sql.db.prepare("UPDATE accounts SET stripe_customer_id = 'cus_ada0000001', stripe_mode = 'live' WHERE id = ?").run(a.account.id);
    s.genclassCustomer("cus_ada0000001", a.account.id);
    const app = await createApp(t.env, a.cookie, "Shop");
    const sub = (status = "active", quantity = 1, key = "genclass_team_monthly") =>
      subscription("sub_ada0000001", a.account.id, "cus_ada0000001", key, status, { items: { data: [{ id: "si_ada0000001", current_period_end: 1_792_000_000, quantity, price: price(key) }] } });
    // Pro is flat since version 7: a quantity of 1 is no seat count
    expect(subscriptionState(sub())).toMatchObject({ plan: "team", priced: "team", seats: null });
    // a subscription bought per developer under version 5 keeps its quantity
    expect(subscriptionState(sub("active", 4))).toMatchObject({ plan: "team", priced: "team", seats: 4 });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const apply = async (o: Record<string, unknown>) => {
      s.subs.set("sub_ada0000001", o);
      expect(await (await deliver(t.env, stripeEvent("customer.subscription.updated", o), s.fetch)).json()).toEqual({ received: true, result: "applied" });
      return t.sql.rows("SELECT plan, seats FROM accounts")[0];
    };
    const billing = async () => (await (await call(t.env, "GET", "/api/billing", { cookie: a.cookie })).json()) as any;
    expect(await apply(sub())).toEqual({ plan: "team", seats: null });
    // Solo Dev holds one developer, and shows its 180 days
    expect(await billing()).toMatchObject({ plan: "team", access: "paid", seats: 1 });
    expect(((await (await call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=1y`, { cookie: a.cookie })).json()) as any).range).toBe("180d");
    // the 4 developers a version-5 subscription pays for stay in, renewal after renewal
    expect(await apply(sub("active", 4))).toEqual({ plan: "team", seats: 4 });
    expect(await billing()).toMatchObject({ plan: "team", access: "paid", seats: 4 });
    // up to 10 apps (version 10), oldest first, however many seats; the 11th is past Solo Dev's
    const solo = PLANS.find((p) => p.id === "team")!.limits.apps!;
    expect(solo).toBe(10);
    for (let i = 1; i <= solo; i++) await createApp(t.env, a.cookie, `App ${i}`);
    const plans = async () => (await accountProjectsAccess(t.sql.api, a.account.id, t.env, new Date())).map((x) => [x.access.locked ?? x.access.plan.id, x.access.apps]);
    expect(await plans()).toEqual([...Array(solo).fill(["team", solo]), ["pro_apps", solo]]);
    // Startup: any number of apps (version 10), the seats paid for (per seat since version 8), monthly or yearly alike
    expect(subscriptionState(sub("active", 12, "genclass_business_monthly"))).toMatchObject({ plan: "business", priced: "business", seats: 12 });
    expect(subscriptionState(sub("active", 12, "genclass_business_yearly"))).toMatchObject({ plan: "business", priced: "business", seats: 12 });
    expect(await apply(sub("active", 12, "genclass_business_yearly"))).toEqual({ plan: "business", seats: 12 });
    expect(await billing()).toMatchObject({ plan: "business", access: "paid", seats: 12 });
    expect(await apply(sub("active", 5, "genclass_business_monthly"))).toEqual({ plan: "business", seats: 5 });
    expect(await billing()).toMatchObject({ plan: "business", access: "paid", seats: 5 });
    expect(await plans()).toEqual(Array(solo + 1).fill(["business", null]));
    // and a year of history (version 10): the 1y range
    expect(((await (await call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=1y`, { cookie: a.cookie })).json()) as any).range).toBe("1y");
    const after = await apply(sub("canceled", 1, "genclass_business_monthly"));
    expect(after!.plan).toBe("free");
    log.mockRestore();
  });

  it("the billing page: four plans; Pro flat with its trial; Business per seat (5 to 200, monthly or yearly, no trial); Talk to us for Enterprise", async () => {
    for (const keys of [{}, LIVE]) {
      const t = setup(keys);
      const a = await signedIn(t.env);
      await createApp(t.env, a.cookie, "Shop");
      const page = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
      const live = "STRIPE_SECRET_KEY" in keys;
      expect(page).toContain(live ? "You are on the <b>Free</b> plan.</p>" : "You are on the <b>Free</b> plan. Paid plans are not on sale yet.</p>");
      expect(page).toContain("grid-template-columns:repeat(4,minmax(0,1fr))");
      expect(page).toContain("$25<small> a month</small>");
      expect(page).toContain("$79<small> a seat a month</small>");
      // one table: the limits from plans.json as rows (Free is the account's plan, so its column is marked), then a row per feature
      // version 10: Free 3 apps and 90 days, Solo Dev 10 and 180, Startup and Enterprise any number and a year
      expect(page).toContain('<tr><th scope="row">Apps</th><td class="cur">3</td><td>10</td><td>Any number</td><td>Any number</td></tr>');
      expect(page).toContain('<tr><th scope="row">People</th><td class="cur">Just you</td><td>Just you</td><td>5 to 200 seats</td><td>Your whole team</td></tr>');
      expect(page).toContain('<tr><th scope="row">History</th><td class="cur">90 days</td><td>180 days</td><td>1 year</td><td>1 year</td></tr>');
      expect(page.match(/<th scope="row">A custom model trained by GenClass/g)).toHaveLength(1);
      // nothing is priced per developer; only Business asks how many seats (5 at least) and how it is billed
      expect(visible(page)).not.toMatch(/per developer|\/ developer|a developer/);
      expect(page).not.toContain('id="seats-team"');
      // one switch for every plan, on Yearly, and both prices of each in the page
      expect(page).toContain('<section class="blk" id="plans" data-bill="yearly">');
      expect(page).toContain('<button type="button" data-bill-set="monthly" aria-pressed="false">Monthly</button><button type="button" data-bill-set="yearly" aria-pressed="true">Yearly <em>Save 17%</em></button>');
      expect(page.match(/data-bill-set="yearly"/g)).toHaveLength(1);
      expect(page).toContain('<div class="cmp-pr"><span class="pm">$25<small> a month</small></span><span class="py">$20.83<small> a month<br>billed yearly</small></span></div>');
      expect(page).toContain('<span class="py">$65.83<small> a seat a month<br>billed yearly</small></span>');
      if (live) {
        expect(page).toContain('<input id="seats-business" type="number" inputmode="numeric" min="5" max="200" step="1" value="5" data-seats="business" data-min="5">');
        // the seats with - and +, the total, then the button, one under the other (the owner, 2026-11-29)
        expect(page).toContain('<div class="seatbuy"><div class="seatbox" data-seatbox="business" data-m="7900" data-y="79000"><div class="seatrow">');
        expect(page).toContain('<button type="button" data-step="-1" aria-label="One seat fewer">-</button>');
        expect(page).toContain('<p class="seattotal" aria-live="polite"><span class="pm">$395 a month</span><span class="py">$3,950 a year</span></p></div><button class="btn ghost" type="button" data-yearly data-plan="business"><span>Upgrade to Startup</span></button></div>');
      }
      // bought for the account here (no project to choose first)
      if (live) {
        // a new account still has its trial: the buttons say so, and the line under each says what follows
        expect(page).toContain('data-plan="team" aria-label="Start Solo Dev with 7 days free"><span>Start 7 days free</span>');
        expect(page).toContain('data-plan="business"><span>Upgrade to Startup</span>');
        expect(page).not.toContain("Start Startup with 7 days free");
        expect(page).toContain('Then <span class="pm">$25 a month</span><span class="py">$250 a year</span>. Cancel any time before and you pay nothing.');
        expect(page).toContain("Solo Dev starts with 7 days free. US dollars</span>");
      } else {
        expect(page).not.toContain("data-plan=");
      }
      expect(page).not.toContain("Choose a project");
      expect(page).toContain("<tr><td>Shop</td><td>Free</td>");
      // Free is one person: the team comes with Business, the plan with no seat limit
      expect(page).toContain("The Free plan is for one person. Your team comes with Startup: members open the dashboards of your apps with their own sign-in.");
      expect(page).toContain('<a class="btn ghost" href="https://genclass.dev/enterprise#contact"><span>Contact sales</span></a>');
      expect(page).toContain('<div class="cmp-pr words">By agreement</div>');
      expect(visible(page)).not.toMatch(/—|!/);
    }
  });

  it("an offer link (?plan=solo-dev&offer=<code>, plans.json offers by the code's SHA-256): its days free on the page, through the sign-in and at Checkout; once per account; never for another plan, an unknown code or after its end", async () => {
    const code = "test-offer-14days";
    const key = await sha256Hex(code);
    const offers = (PLANS_FILE.offers ??= {});
    offers[key] = { plan: "team", trial_days: 14, until: null };
    try {
      const { env, sql } = setup(LIVE);
      const link = `/account/billing?plan=solo-dev&offer=${code}`;
      // signed out: the sign-in keeps the offer; an unknown code is dropped there
      const out = await call(env, "GET", link, {});
      expect(out.status).toBe(302);
      expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent(link)}`);
      const junk = await call(env, "GET", "/account/billing?plan=solo-dev&offer=not-the-offer", {});
      expect(junk.headers.get("location")).toBe(`/login?next=${encodeURIComponent("/account/billing?plan=solo-dev")}`);
      // signed in: Solo Dev's button says the offer's days, and the page sends the code with that plan's checkout
      const ada = await signedIn(env);
      const page = await text(call(env, "GET", link, { cookie: ada.cookie }));
      expect(page).toContain('data-plan="team" data-pick aria-label="Start Solo Dev with 14 days free"><span>Start 14 days free</span>');
      expect(page).toContain('"offer":"test-offer-14days","offerPlan":"team"');
      expect(page).toContain('gcDropQuery(cfg.offer ? ["plan", "offer"] : []);');
      expect(page).not.toContain("Start Startup with 14 days free");
      for (const other of ["/account/billing?plan=solo-dev", "/account/billing?plan=solo-dev&offer=not-the-offer", `/account/billing?plan=startup&offer=${code}`]) {
        const html = await text(call(env, "GET", other, { cookie: ada.cookie }));
        expect(html, other).toContain("<span>Start 7 days free</span>");
        expect(html, other).not.toContain("14 days free");
        expect(html, other).not.toContain('"offer":');
      }
      const s = fakeStripe();
      const sessions = () => s.calls.filter((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions").map((c) => c.form!);
      // Checkout with the code: 14 days free on Solo Dev
      const r = await call(env, "POST", "/api/billing/checkout", { body: { plan: "team", offer: code }, cookie: ada.cookie, fetch: s.fetch });
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ trial_days: 14 });
      expect([sessions()[0]!.get("subscription_data[trial_period_days]"), sessions()[0]!.get("metadata[genclass_trial_days]")]).toEqual(["14", "14"]);
      // an unknown code: the plan's own 7 days
      const bea = await signedIn(env, "bea@example.com");
      const j = await call(env, "POST", "/api/billing/checkout", { body: { plan: "team", offer: "not-the-offer" }, cookie: bea.cookie, fetch: s.fetch });
      expect(await j.json()).toMatchObject({ trial_days: 7 });
      expect(sessions()[1]!.get("subscription_data[trial_period_days]")).toBe("7");
      // another plan: Startup has no trial, with the code or without
      const cy = await signedIn(env, "cy@example.com");
      const b = await call(env, "POST", "/api/billing/checkout", { body: { plan: "business", offer: code }, cookie: cy.cookie, fetch: s.fetch });
      expect(await b.json()).toMatchObject({ trial_days: null });
      expect(sessions()[2]!.has("subscription_data[trial_period_days]")).toBe(false);
      // once per account: an account that had a subscription gets no trial from the link either
      const dee = await signedIn(env, "dee@example.com");
      setPlan(sql, dee.account.id, "free", { subscription_id: "sub_old0000002", subscription_status: "canceled" });
      const again = await text(call(env, "GET", link, { cookie: dee.cookie }));
      expect(again).not.toContain("days free");
      const d = await call(env, "POST", "/api/billing/checkout", { body: { plan: "team", offer: code }, cookie: dee.cookie, fetch: s.fetch });
      expect(await d.json()).toMatchObject({ trial_days: null });
      expect(sessions()[3]!.has("subscription_data[trial_period_days]")).toBe(false);
      // past its end: no offer
      offers[key] = { plan: "team", trial_days: 14, until: "2000-01-01T00:00:00Z" };
      expect(await text(call(env, "GET", link, { cookie: ada.cookie }))).not.toContain("14 days free");
    } finally {
      delete offers[key];
    }
  });

  it("the billing page: what the account has used against its plan's limits (version 10: Free's 3 apps, no live-fix limit, 30 suggestions a day), and every line of plans.json in the plans table", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    // a new account with no app yet sees all four tiles: none of Free's 3 apps, nothing fixed yet and no limit on it
    const fresh = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(fresh).toContain('<p class="ut-v">0<span class="of"> / 3</span></p>');
    expect(fresh).toContain('<p class="ut-v">0</p><span class="ut-track" aria-hidden="true"></span><p class="ut-s">No limit on Free</p>');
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
    expect(page).toContain('<p class="ut-v">1<span class="of"> / 3</span></p><progress class="ut-bar" max="3" value="1" aria-label="Apps: 1 of 3"></progress><p class="ut-s">2 more on Free</p>');
    expect(page).toContain('<p class="ut-v">37</p><span class="ut-track" aria-hidden="true"></span><p class="ut-s">No limit on Free</p>');
    expect(page).toContain('<p class="ut-v">1<span class="of"> / 30</span></p><progress class="ut-bar" max="30" value="1" aria-label="Suggestions today: 1 of 30"></progress><p class="ut-s">Resets at midnight UTC</p>');
    // past the 50 version 9's Free fixed live (test/plans-v9.test.ts): no limit, never observe only
    t.sql.db.prepare("UPDATE daily SET count = 93 WHERE token = ? AND metric = 'intervention'").run(app.token);
    const many = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(many).toContain('<p class="ut-v">100</p><span class="ut-track" aria-hidden="true"></span><p class="ut-s">No limit on Free</p>');
    expect(many).not.toContain("Observe only");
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

  it("the pricing page's link: Business's seats and yearly billing fill the picker, survive the sign-in, and anything out of range is dropped", async () => {
    const t = setup(LIVE);
    // signed out: the sign-in comes back with the plan, the seats and the billing asked for (and nothing it would refuse)
    const out = (q: string) => call(t.env, "GET", `/account/billing?${q}`).then((r) => decodeURIComponent(r.headers.get("location") ?? ""));
    expect(await out("plan=business&seats=13&interval=yearly&start=1")).toBe("/login?next=/account/billing?plan=startup&seats=13&interval=yearly&start=1");
    expect(await out("plan=business&seats=3&interval=weekly")).toBe("/login?next=/account/billing?plan=startup");
    expect(await out("plan=pro&seats=13&interval=yearly")).toBe("/login?next=/account/billing?plan=solo-dev&interval=yearly");
    // monthly asked for is kept too, or the page would open on the year; and a link that starts Checkout by itself only
    // does when it says how the plan is billed: one from before the yearly price quoted the month's
    expect(await out("plan=solo-dev&interval=monthly&start=1")).toBe("/login?next=/account/billing?plan=solo-dev&interval=monthly&start=1");
    expect(await out("plan=solo-dev&start=1")).toBe("/login?next=/account/billing?plan=solo-dev");
    const a = await signedIn(t.env);
    const page = await text(call(t.env, "GET", "/account/billing?plan=business&seats=13&interval=yearly", { cookie: a.cookie }));
    expect(page).toContain('<input id="seats-business" type="number" inputmode="numeric" min="5" max="200" step="1" value="13" data-seats="business" data-min="5">');
    expect(page).toContain('id="plans" data-bill="yearly"');
    // 13 seats, yearly: US$10,270 a year
    expect(page).toContain('<p class="seattotal" aria-live="polite"><span class="pm">$1,027 a month</span><span class="py">$10,270 a year</span></p>');
    // too few seats: the picker starts at Business's 5
    const few = await text(call(t.env, "GET", "/account/billing?plan=business&seats=2&interval=monthly", { cookie: a.cookie }));
    expect(few).toContain('value="5" data-seats="business"');
    expect(few).toContain('id="plans" data-bill="monthly"');
    expect(few).toContain('<p class="seattotal" aria-live="polite"><span class="pm">$395 a month</span>');
  });

  it("a paid Pro or Business account: the status line says the price; Pro moves to Business; a server with PLAN_GATES open says it sells nothing", async () => {
    const t = setup(LIVE);
    const a = await signedIn(t.env);
    setPlan(t.sql, a.account.id, "team", { stripe_customer_id: "cus_b000000001", stripe_mode: "live", seats: null, subscription_id: "sub_b000000001", subscription_status: "active", current_period_end: "2026-11-13T12:00:00.000Z" });
    const page = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(page).toContain('You are on the <b>Solo Dev</b> plan, $25 / month. It renews on <time datetime="2026-11-13T12:00:00.000Z" data-f="date">2026-11-13</time>. If you cancel, it ends that day.');
    expect(page).toContain('<span class="tag">Your plan</span>');
    // Pro is one person; Business is the way to a team, and a switch from here
    expect(page).toContain("The Solo Dev plan is for one person. Your team comes with Startup: members open the dashboards of your apps with their own sign-in.");
    expect(page).toContain('data-plan="business"><span>Switch to Startup</span>');
    // the switch asks how many seats, 5 at least
    expect(page).toContain('id="seats-business"');
    expect(page).not.toContain("Add or remove seats");
    setPlan(t.sql, a.account.id, "business", { seats: 12 });
    const biz = await text(call(t.env, "GET", "/account/billing", { cookie: a.cookie }));
    expect(biz).toContain('You are on the <b>Startup</b> plan with <b>12 seats</b>. It renews on <time datetime="2026-11-13T12:00:00.000Z" data-f="date">2026-11-13</time>. Add or remove seats in Manage billing.');
    expect(biz).toContain('data-plan="team"><span>Switch to Solo Dev</span>');
    const open = setup({ PLAN_GATES: "open" });
    const b = await signedIn(open.env);
    const self = await text(call(open.env, "GET", "/account/billing", { cookie: b.cookie }));
    expect(self).toContain("This server gives every account everything in <b>Enterprise</b>: it sells no plans (PLAN_GATES is open).");
    expect(self).toContain('<span class="tag">This server</span>');
    expect(self).not.toContain("data-plan=");
  });

  it("an account still stored on Individual reads as Free; GenClass's grant gives Enterprise", async () => {
    const t = setup(LIVE);
    const b = await signedIn(t.env);
    setPlan(t.sql, b.account.id, "individual", { stripe_customer_id: "cus_b000000001", subscription_id: "sub_b000000001", subscription_status: "active", current_period_end: "2026-11-19T12:00:00.000Z" });
    expect(((await (await call(t.env, "GET", "/api/billing", { cookie: b.cookie })).json()) as any).plan).toBe("free");
    setPlan(t.sql, b.account.id, "free", { stripe_customer_id: null, subscription_id: null, subscription_status: null, current_period_end: null, comp_until: "9999-12-31T00:00:00.000Z" });
    const granted = await text(call(t.env, "GET", "/account/billing", { cookie: b.cookie }));
    expect(granted).toContain("You have <b>Enterprise</b>, set up by GenClass.");
    expect(granted).toContain('<span class="tag">Set up by GenClass</span>');
    // a grant that names team gives Pro (accounts.comp_plan)
    setPlan(t.sql, b.account.id, "free", { comp_plan: "team" });
    expect(await text(call(t.env, "GET", "/account/billing", { cookie: b.cookie }))).toContain("You have <b>Solo Dev</b>, set up by GenClass.");
  });
});

describe("a retired plan's subscription (Individual until 2026-10-22): GenClass's, but Free", () => {
  // an Individual subscriber from before the plan ended, with the real plans
  const subscriber = async (status = "active") => {
    const t = setup({ ...LIVE, NOTIFY_WEBHOOK: "https://hooks.example.com/notify" });
    const a = await signedIn(t.env);
    const s = fakeStripe();
    setPlan(t.sql, a.account.id, "individual", { stripe_customer_id: "cus_ada0000001", subscription_id: "sub_ada0000001", subscription_status: status, current_period_end: "2026-11-19T12:00:00.000Z", stripe_mode: "live" });
    s.genclassCustomer("cus_ada0000001", a.account.id);
    s.subs.set("sub_ada0000001", subscription("sub_ada0000001", a.account.id, "cus_ada0000001", "genclass_individual_monthly", status, { latest_invoice: "in_ada0000001" }));
    s.invoices.set("in_ada0000001", invoice("in_ada0000001", "cus_ada0000001", "sub_ada0000001", [["price_indiv00001", 2900]]));
    return { ...t, ...a, s };
  };

  it("its price is GenClass's (ownership) but names no plan; another business's price is still not GenClass's", () => {
    expect(RETIRED_PLAN_IDS).toEqual(["pro", "custom", "individual"]);
    const indiv = price("genclass_individual_monthly");
    expect(planForPrice(indiv)).toBeNull();
    expect(ownedPrice(indiv)).toBe(true);
    // both halves still needed: a genclass_ lookup key and the product's genclass_plan
    expect(ownedPrice(price("other_tires_monthly", { plan: "individual" }))).toBe(false);
    expect(ownedPrice(price("genclass_individual_monthly", { plan: null }))).toBe(false);
    expect(ownedPrice(price("genclass_x_monthly", { plan: "someone_else" }))).toBe(false);
    const sub = subscription("sub_ada0000001", "A".repeat(22), "cus_ada0000001", "genclass_individual_monthly");
    expect(isGenClassSubscription(sub)).toBe(true);
    expect(retiredSubscription(sub)).toBe(true);
    expect(subscriptionState(sub)).toMatchObject({ plan: "free", priced: null, status: "active", lookupKey: "genclass_individual_monthly" });
  });

  it("deleting the account cancels it, so a deleted account is never charged again", async () => {
    const t = await subscriber();
    expect((await call(t.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: t.cookie, fetch: t.s.fetch })).status).toBe(204);
    expect(t.s.calls.filter((c) => c.method === "DELETE").map((c) => c.url.pathname)).toEqual(["/v1/subscriptions/sub_ada0000001"]);
  });

  it("Manage billing opens the portal for it, active or cancelled; the page says it still bills", async () => {
    for (const status of ["active", "canceled"]) {
      const t = await subscriber(status);
      const r = await call(t.env, "POST", "/api/billing/portal", { body: {}, cookie: t.cookie, fetch: t.s.fetch });
      expect(r.status, status).toBe(200);
      expect(t.s.other, status).toEqual([]);
      const page = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
      expect(page).toContain('id="portal"');
      expect(page).not.toContain("within 1 business day");
      if (status === "active") expect(page).toContain("Your subscription to a plan GenClass no longer sells is still open in Stripe and can bill again: cancel it below");
      else expect(page).not.toContain("no longer sells");
    }
  });

  it("the billing page never asks to pay it: past due or unpaid says cancel; cancelled at period end says when it ends", async () => {
    // as stored before the plan ended (accounts.plan still names it): every status that can bill
    for (const status of ["past_due", "unpaid", "trialing"]) {
      const t = await subscriber(status);
      const page = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
      expect(page, status).toContain("Your subscription to a plan GenClass no longer sells is still open in Stripe and can bill again: cancel it below");
      expect(page, status).not.toMatch(/get the plan back|Update your card/);
    }
    // as the webhook stores it now (plan free): a live subscription that gives no plan can only be a retired plan's.
    // An overdue one on a Free account is not told apart from Team's own lapsed payment, now that a plan is on sale
    for (const status of ["active", "trialing"]) {
      const t = await subscriber(status);
      setPlan(t.sql, t.account.id, "free", { subscription_status: status });
      const page = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
      expect(page, status).toContain("Your subscription to a plan GenClass no longer sells is still open in Stripe and can bill again: cancel it below");
      expect(page, status).not.toMatch(/get the plan back|Update your card/);
    }
    const t = await subscriber();
    setPlan(t.sql, t.account.id, "free", { cancel_at_period_end: 1, current_period_end: "2026-11-19T12:00:00.000Z" });
    const page = await text(call(t.env, "GET", "/account/billing", { cookie: t.cookie }));
    expect(page).toContain('Your subscription to a plan GenClass no longer sells is cancelled and ends on <time datetime="2026-11-19T12:00:00.000Z" data-f="date">2026-11-19</time>, without another charge.');
    expect(page).not.toContain("can bill again");
  });

  it("one that starts billing (a Checkout opened before the plan ended) is recorded as Free, and the owner hears once per payment", async () => {
    const t = setup({ ...LIVE, NOTIFY_WEBHOOK: "https://hooks.example.com/notify" });
    const a = await signedIn(t.env);
    const s = fakeStripe();
    t.sql.db.prepare("UPDATE accounts SET stripe_customer_id = 'cus_ada0000001', stripe_mode = 'live' WHERE id = ?").run(a.account.id);
    s.genclassCustomer("cus_ada0000001", a.account.id);
    const sub = subscription("sub_ada0000001", a.account.id, "cus_ada0000001", "genclass_individual_monthly", "active", { latest_invoice: "in_ada0000001" });
    s.subs.set("sub_ada0000001", sub);
    s.invoices.set("in_ada0000001", invoice("in_ada0000001", "cus_ada0000001", "sub_ada0000001", [["price_indiv00001", 2900]]));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // one start sends created, a status change and invoice.paid: the owner hears once, for the payment
    for (const ev of [
      stripeEvent("customer.subscription.created", sub),
      stripeEvent("customer.subscription.updated", sub, undefined, { data: { object: sub, previous_attributes: { status: "incomplete" } } }),
      stripeEvent("invoice.paid", s.invoices.get("in_ada0000001")!),
    ]) {
      expect(await (await deliver(t.env, ev, s.fetch)).json(), ev.type).toEqual({ received: true, result: "applied" });
    }
    log.mockRestore();
    expect(t.sql.rows("SELECT plan, subscription_id, subscription_status FROM accounts")).toEqual([{ plan: "free", subscription_id: "sub_ada0000001", subscription_status: "active" }]);
    // no custom_requests row: the custom model is free and asked for by email, not bought
    expect(t.sql.rows("SELECT id FROM custom_requests")).toEqual([]);
    expect(s.other).toHaveLength(1);
    const notice = JSON.parse(s.other[0]!.body);
    expect(notice).toMatchObject({ event: "retired_plan_billing", account_id: a.account.id, subscription_id: "sub_ada0000001", lookup_key: "genclass_individual_monthly", mode: "live" });
    expect(notice.text).toBe(
      `GenClass account ${a.account.id}: a payment of subscription sub_ada0000001 (genclass_individual_monthly) cleared, for a plan GenClass no longer sells; the account reads as Free. Cancel and refund it in Stripe.`,
    );
    expect(((await (await call(t.env, "GET", "/api/billing", { cookie: a.cookie })).json()) as any)).toMatchObject({ plan: "free", subscription_status: "active", on_sale: true, access: null });
  });
});
