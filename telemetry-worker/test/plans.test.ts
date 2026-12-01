import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PLANS_JSON from "../../billing/plans.json";
import SEATS_JSON from "./fixtures/plans-v3-seats.json";
import { featureRows, LIMIT_LINE } from "../src/billing-pages.js";
import { resetTokenCache, sha256Hex } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { accessOf, accountProjectsAccess, PLANS_FILE, byAgreement, cleanSeats, firstPaidWith, minSeats, seatsToBuy, yearlyText, firstPlanWith, FREE, GRANT_PLAN, hasAsk, hasProblems, ownedPrice, PAID_PLANS, PLANS, planByLookupKey, planForPrice, priceText, problemsLock, RETIRED_PLAN_IDS, seatsOf, viewRanges, type Plan } from "../src/plans.js";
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

// The real plans (billing/plans.json, version 8, 2026-11-29), with no fixture: Free, Pro (id team; named Team until
// 2026-11-12), Business and Enterprise. Free finds and fixes the problems and shows their totals (one app, 7 days shown,
// one suggestion); Pro and Business are sold on Stripe Checkout for the account (Pro flat, US$25 a month for one
// developer and up to 3 apps, 7 days free once per account; Business per seat since version 8, US$79 a seat a month or
// US$790 a seat a year, 5 to 200 seats, up to 10 apps, no trial), and
// add the problem lists, genclass ask, every suggestion, visitor analytics, forwarding, export and 90 days (Business
// 180; test/project-plans.test.ts); Enterprise is agreed by email and given by GenClass's own grant, with the classifier
// a person trains. A Pro subscription bought per developer under version 5 keeps the seats it pays for; per-seat plans
// are tested on test/fixtures/plans-v3-seats.json (team tests). The old trial (/account/trial, 2026-10) stays gone.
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
  it("has Free, Pro (id team), Business and Enterprise with the owner's prices, limits and entitlements (version 8, 2026-11-29: Pro flat, one developer and 3 apps; Business per seat, 5 to 200 seats, monthly or yearly, no trial)", () => {
    expect(PLANS.map((p) => p.id)).toEqual(["free", "team", "business", "enterprise"]);
    // the first paid plan keeps its id (Stripe's lookup key, the rows in D1) and is called Pro since 2026-11-12
    expect(PLANS.map((p) => p.name)).toEqual(["Free", "Solo Dev", "Startup", "Enterprise"]);
    const [free, team, business, enterprise] = PLANS;
    expect(free!.price_usd_cents).toEqual({ monthly: 0, yearly: null });
    // US$25 a month for Pro, flat for the account (version 7; Pro was US$50 a developer); Business US$79 a seat a month
    // or US$790 a seat a year (version 8, the owner's "seat pricing that goes to 4 figures": 13 seats pass US$1,000)
    expect(team!.price_usd_cents).toEqual({ monthly: 2500, yearly: null });
    expect(business!.price_usd_cents).toEqual({ monthly: 7900, yearly: 79000 });
    expect(13 * business!.price_usd_cents.monthly!).toBeGreaterThanOrEqual(100000);
    expect((PLANS_JSON as any).yearly_saving_percent).toBe(17);
    // nothing in the file but the plans' own prices
    for (const p of PLANS) expect(Object.keys(p), p.id).not.toContain("country_prices");
    expect(enterprise!.price_usd_cents).toEqual({ monthly: null, yearly: null });
    expect(PLANS.map((p) => p.stripe_lookup_keys)).toEqual([
      { monthly: null, yearly: null },
      { monthly: "genclass_team_monthly", yearly: null },
      { monthly: "genclass_business_monthly", yearly: "genclass_business_yearly" },
      { monthly: null, yearly: null },
    ]);
    // Free: one person and one app (version 5); since version 9 its lists show up to 5,000 problems a month (the
    // owner, 2026-11-30) and it fixes 50 live; genclass ask comes with a paid plan, and one suggestion is shown
    expect(free!.limits).toEqual({ apps: 1, history_days: 7, seats: 1, live_fixes_per_month: 50, problems_per_month: 5000, recordings_per_month: 5 });
    // Free gets the problem, never how to fix it: the fix advice and prompts are a paid plan's (the owner, 2026-11-30)
    expect(free!.entitlements).toEqual({ dashboard: true, forwarding: false, export: false, analytics: false, custom_model: false, github_private: false, problems: true, ask: false, prompts: false, live_watch: false });
    // Live Watch (beta, 2026-11-29): recordings on every plan within its monthly limit, watching live on a paid one
    expect(PLANS.map((p) => p.limits.recordings_per_month)).toEqual([5, 5000, 20000, null]);
    expect(free!.suggestions).toEqual({ per_day: 3, shown: 1 });
    expect(free!.summary).toMatch(/^One app\b/);
    // the owner's words for Free's list (2026-11-13): one app, a limited dashboard, the open-source basics, first
    expect(free!.features.slice(0, 2).map((x) => x.text)).toEqual(["One app", "Up to 5,000 problems a month, last 7 days"]);
    expect(free!.features.map((x) => x.text)).toEqual(expect.arrayContaining(["Open-source runtime, every mode", "On-device model", "Coding-agent loop on your machine (@genclass/mcp)", "Self-host the collector"]));
    // Business is sold per seat (version 8); every other plan is flat for the account; none per project
    expect(PLANS.map((p) => p.per_seat)).toEqual([false, false, true, false]);
    expect(PLANS.map((p) => minSeats(p))).toEqual([1, 1, 5, 1]);
    expect(PLANS.map((p) => p.per_project === true)).toEqual([false, false, false, false]);
    expect(PLANS.map((p) => p.apps_per_unit)).toEqual([undefined, undefined, undefined, undefined]);
    // Pro: one developer and up to 3 apps, with everything it had but the team; Business: 5 to 200 seats, 10 apps
    expect(team!.summary).toBe("Everything for one developer and up to 3 apps.");
    expect(team!.features.map((x) => x.text)).toEqual(expect.arrayContaining(["Up to 3 apps", "The genclass command in your terminal"]));
    expect(business!.summary).toBe("For a team with apps in production.");
    expect(business!.features.map((x) => x.text)).toEqual(expect.arrayContaining(["Up to 10 apps", "5 to 200 seats", "180 days of history"]));
    expect(enterprise!.features.map((x) => x.text)).toContain("Any number of apps");
    // no plan speaks of a price per developer any more
    for (const p of PLANS) expect(p.features.map((x) => x.text).join("\n"), p.id).not.toMatch(/per developer/i);
    expect(team!.limits).toEqual({ apps: 3, history_days: 90, seats: 1, live_fixes_per_month: null, recordings_per_month: 5000 });
    expect(team!.entitlements).toEqual({ dashboard: true, forwarding: true, export: true, analytics: true, custom_model: false, github_private: true, problems: true, ask: true, prompts: true, live_watch: true });
    expect(team!.suggestions).toEqual({ per_day: 30, shown: null });
    expect(team!.features[0]).toEqual({ text: "Everything in Free", available: true });
    expect(business!.limits).toEqual({ apps: 10, history_days: 180, seats: null, min_seats: 5, live_fixes_per_month: null, recordings_per_month: 20000 });
    expect(business!.entitlements).toEqual(team!.entitlements);
    expect(business!.suggestions).toEqual({ per_day: 60, shown: null });
    expect(business!.features[0]).toEqual({ text: "Everything in Solo Dev", available: true });
    // Pro starts with 7 days free (once per account: src/billing.ts trialFor); Business (since version 8), Free and
    // Enterprise have none
    expect(PLANS.map((p) => p.trial_days)).toEqual([undefined, 7, undefined, undefined]);
    expect(team!.features.map((x) => x.text)).toContain("7 days free to start");
    expect(business!.features.map((x) => x.text).join("\n")).not.toMatch(/days free/);
    expect(enterprise!.limits).toEqual({ apps: null, history_days: 365, seats: null, live_fixes_per_month: null, recordings_per_month: null });
    expect(enterprise!.entitlements).toEqual({ dashboard: true, forwarding: true, export: true, analytics: true, custom_model: true, github_private: true, problems: true, ask: true, prompts: true, live_watch: true });
    expect(enterprise!.features[0]).toEqual({ text: "Everything in Startup", available: true });
    // the classifier a person from GenClass trains is in Enterprise only, in the entitlements and in the feature lines
    expect(PLANS.filter((p) => p.features.some((x) => /Your own classifier/.test(x.text))).map((p) => p.id)).toEqual(["enterprise"]);
    // every feature line is available: nothing is listed as coming next
    for (const p of PLANS) expect(p.features.filter((x) => !x.available), p.id).toEqual([]);
    // short lines (the owner, 2026-11-11: less text): a plan says each thing in a few words, and itself in one line
    for (const p of PLANS) {
      expect(p.summary.length, p.id).toBeLessThanOrEqual(70);
      for (const x of p.features) expect(x.text.length, x.text).toBeLessThanOrEqual(60);
    }
    expect(PLANS.map((p) => p.managed_payments)).toEqual([false, false, false, false]);
    expect(PLANS.map((p) => p.stripe_tax_code)).toEqual([null, "txcd_10103001", "txcd_10103001", null]);
    // Pro and Business are sold on the site; Enterprise is agreed by email and is what GenClass's grant gives
    expect(PAID_PLANS.map((p) => p.id)).toEqual(["team", "business"]);
    expect(PLANS.filter(byAgreement).map((p) => p.id)).toEqual(["enterprise"]);
    expect(GRANT_PLAN.id).toBe("enterprise");
    expect(FREE.id).toBe("free");
    expect(priceText(free!)).toBe("$0");
    expect(priceText(team!)).toBe("$25 / month");
    expect(priceText(business!)).toBe("$79 / seat / month");
    expect(yearlyText(business!)).toBe("$790 / seat / year");
    expect(yearlyText(team!)).toBeNull();
    expect(priceText(enterprise!)).toBe("By agreement");
    expect(planByLookupKey("genclass_team_monthly")?.id).toBe("team");
    expect(planByLookupKey("genclass_business_monthly")?.id).toBe("business");
    expect(planByLookupKey("genclass_business_yearly")?.id).toBe("business");
    // Individual (until 2026-10-22) and the plans before it name no plan any more
    for (const k of ["genclass_individual_monthly", "genclass_pro_monthly"]) expect(planByLookupKey(k), k).toBeNull();
    expect(viewRanges(free!)).toEqual(["24h", "7d"]);
    expect(viewRanges(team!)).toEqual(["24h", "7d", "30d", "90d"]);
    // Business keeps 180 days: every range up to 90 days, not the year
    expect(viewRanges(business!)).toEqual(["24h", "7d", "30d", "90d"]);
    expect(viewRanges(enterprise!)).toEqual(["24h", "7d", "30d", "90d", "1y"]);
    expect((PLANS_JSON as any).version).toBe(9);
    expect((PLANS_JSON as any).footer).toBe("Questions about a plan, Enterprise, your own classifier, self-hosting or invoices? Contact sales.");
    expect((PLANS_JSON as any).grant_plan).toBe("enterprise");
    expect(PLANS_JSON).not.toHaveProperty("trial_days");
  });

  it("feature text follows the voice rules: no em-dashes, no exclamation marks; Pro's trial is said as days free", () => {
    const text = JSON.stringify(PLANS_JSON);
    expect(text).not.toMatch(/—|!/);
    expect(JSON.stringify((PLANS_JSON as any).plans)).not.toMatch(/\btrial\b/i);
    // only the lines of the plan with a trial (Pro; Business has none since version 8) speak of days free
    expect(PLANS.filter((p) => p.features.some((x) => /days free/.test(x.text))).map((p) => p.id)).toEqual(["team"]);
  });

  it("problems and ask: Free has the problems since version 9 but not ask; Pro, Business and Enterprise both; a plan file without the keys gives them", () => {
    const of = (plan: Plan) => ({ plan, source: null, seats: null });
    expect(PLANS.map((p) => [p.id, hasProblems(of(p)), hasAsk(of(p))])).toEqual([["free", true, false], ["team", true, true], ["business", true, true], ["enterprise", true, true]]);
    // the plan an upgrade names: the first one on sale with it
    expect(firstPaidWith("problems")?.id).toBe("team");
    expect(firstPaidWith("ask")?.id).toBe("team");
    expect(problemsLock("https://genclass.dev/account/billing?project=p1")).toEqual({ plan: "Solo Dev", upgrade_url: "https://genclass.dev/account/billing?project=p1", trial_days: 7, price: "$25 / month" });
    // the per-seat plans of version 3 (test/fixtures/plans-v3-seats.json) say nothing of them: every plan gives them
    const v3 = (SEATS_JSON as any).plans as Plan[];
    expect(v3.every((p) => !("problems" in p.entitlements) && !("ask" in p.entitlements))).toBe(true);
    for (const p of v3) expect([p.id, hasProblems(of(p)), hasAsk(of(p))]).toEqual([p.id, true, true]);
    // an explicit true is the same as no key; only false takes them away
    expect(hasProblems(of({ ...FREE, entitlements: { ...FREE.entitlements, problems: true } }))).toBe(true);
    // analytics still names the first plan that has it (Pro), on sale or not
    expect(firstPlanWith("analytics")?.name).toBe("Solo Dev");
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
    expect(page).toContain('<div class="prolock hidden" id="prolock" data-v="overview problems pages activity visitors health loop">');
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
    for (const body of [{ plan: "business", seats: 4 }, { plan: "business", seats: 201 }, { plan: "business", seats: 1 }, { plan: "business", interval: "weekly" }, { plan: "team", interval: "yearly" }]) {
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

  it("the account's subscription: the webhook writes the account; Pro covers the first 3 apps and one developer (more when bought per developer before version 7), Business 10 apps and the seats paid for", async () => {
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
    // Pro holds one developer
    expect(await billing()).toMatchObject({ plan: "team", access: "paid", seats: 1 });
    expect(((await (await call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=90d`, { cookie: a.cookie })).json()) as any).range).toBe("90d");
    // the 4 developers a version-5 subscription pays for stay in, renewal after renewal
    expect(await apply(sub("active", 4))).toEqual({ plan: "team", seats: 4 });
    expect(await billing()).toMatchObject({ plan: "team", access: "paid", seats: 4 });
    // up to 3 apps, oldest first, however many seats; a 4th is past Pro's
    for (const n of ["Blog", "Docs", "Extra"]) await createApp(t.env, a.cookie, n);
    const plans = async () => (await accountProjectsAccess(t.sql.api, a.account.id, t.env, new Date())).map((x) => [x.access.locked ?? x.access.plan.id, x.access.apps]);
    expect(await plans()).toEqual([["team", 3], ["team", 3], ["team", 3], ["pro_apps", 3]]);
    // Business: up to 10 apps, the seats paid for (per seat since version 8), monthly or yearly alike
    expect(subscriptionState(sub("active", 12, "genclass_business_monthly"))).toMatchObject({ plan: "business", priced: "business", seats: 12 });
    expect(subscriptionState(sub("active", 12, "genclass_business_yearly"))).toMatchObject({ plan: "business", priced: "business", seats: 12 });
    expect(await apply(sub("active", 12, "genclass_business_yearly"))).toEqual({ plan: "business", seats: 12 });
    expect(await billing()).toMatchObject({ plan: "business", access: "paid", seats: 12 });
    expect(await apply(sub("active", 5, "genclass_business_monthly"))).toEqual({ plan: "business", seats: 5 });
    expect(await billing()).toMatchObject({ plan: "business", access: "paid", seats: 5 });
    expect(await plans()).toEqual([["business", 10], ["business", 10], ["business", 10], ["business", 10]]);
    expect(((await (await call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=1y`, { cookie: a.cookie })).json()) as any).range).toBe("90d");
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
      expect(page).toContain('<tr><th scope="row">Apps</th><td class="cur">1</td><td>3</td><td>10</td><td>Any number</td></tr>');
      expect(page).toContain('<tr><th scope="row">People</th><td class="cur">Just you</td><td>Just you</td><td>5 to 200 seats</td><td>Your whole team</td></tr>');
      expect(page).toContain('<tr><th scope="row">History kept</th><td class="cur">7 days</td><td>90 days</td><td>180 days</td><td>1 year</td></tr>');
      expect(page.match(/<th scope="row">Your own classifier/g)).toHaveLength(1);
      // nothing is priced per developer; only Business asks how many seats (5 at least) and how it is billed
      expect(visible(page)).not.toMatch(/per developer|\/ developer|a developer/);
      expect(page).not.toContain('id="seats-team"');
      expect(page).not.toContain('data-interval="team"');
      if (live) {
        expect(page).toContain('<input id="seats-business" type="number" inputmode="numeric" min="5" max="200" step="1" value="5" data-seats="business" data-min="5">');
        // Monthly or Yearly, the seats with - and +, the total, then the button, one under the other (the owner, 2026-11-29)
        expect(page).toContain('<div class="seatbuy"><div class="seatbox" data-seatbox="business" data-m="7900" data-y="79000"><div class="seg" role="group" aria-label="Billed" data-interval="business" data-value="monthly"><button type="button" data-set="monthly" aria-pressed="true">Monthly</button><button type="button" data-set="yearly" aria-pressed="false">Yearly <em>&minus;17%</em></button></div>');
        expect(page).toContain('<button type="button" data-step="-1" aria-label="One seat fewer">-</button>');
        expect(page).toContain('<p class="seattotal" aria-live="polite">$395 a month</p></div><button class="btn ghost" type="button" data-plan="business"><span>Upgrade to Startup</span></button></div>');
      }
      // bought for the account here (no project to choose first)
      if (live) {
        // a new account still has its trial: the buttons say so, and the line under each says what follows
        expect(page).toContain('data-plan="team" aria-label="Start Solo Dev with 7 days free"><span>Start 7 days free</span>');
        expect(page).toContain('data-plan="business"><span>Upgrade to Startup</span>');
        expect(page).not.toContain("Start Startup with 7 days free");
        expect(page).toContain("Then $25 a month. Cancel any time before and you pay nothing.");
        expect(page).toContain("US dollars, billed monthly (Startup also yearly)");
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

  it("the pricing page's link: Business's seats and yearly billing fill the picker, survive the sign-in, and anything out of range is dropped", async () => {
    const t = setup(LIVE);
    // signed out: the sign-in comes back with the plan, the seats and the billing asked for (and nothing it would refuse)
    const out = (q: string) => call(t.env, "GET", `/account/billing?${q}`).then((r) => decodeURIComponent(r.headers.get("location") ?? ""));
    expect(await out("plan=business&seats=13&interval=yearly&start=1")).toBe("/login?next=/account/billing?plan=startup&seats=13&interval=yearly&start=1");
    expect(await out("plan=business&seats=3&interval=weekly")).toBe("/login?next=/account/billing?plan=startup");
    expect(await out("plan=pro&seats=13&interval=yearly")).toBe("/login?next=/account/billing?plan=solo-dev");
    const a = await signedIn(t.env);
    const page = await text(call(t.env, "GET", "/account/billing?plan=business&seats=13&interval=yearly", { cookie: a.cookie }));
    expect(page).toContain('<input id="seats-business" type="number" inputmode="numeric" min="5" max="200" step="1" value="13" data-seats="business" data-min="5">');
    expect(page).toContain('data-interval="business" data-value="yearly"><button type="button" data-set="monthly" aria-pressed="false">Monthly</button><button type="button" data-set="yearly" aria-pressed="true">');
    // 13 seats, yearly: US$10,270 a year
    expect(page).toContain('<p class="seattotal" aria-live="polite">$10,270 a year</p>');
    // too few seats: the picker starts at Business's 5, monthly
    const few = await text(call(t.env, "GET", "/account/billing?plan=business&seats=2", { cookie: a.cookie }));
    expect(few).toContain('value="5" data-seats="business"');
    expect(few).toContain('data-interval="business" data-value="monthly"');
    expect(few).toContain('<p class="seattotal" aria-live="polite">$395 a month</p>');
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
    // no custom_requests row: the classifier is free and asked for by email, not bought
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
