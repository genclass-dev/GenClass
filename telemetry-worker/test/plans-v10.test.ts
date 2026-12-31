// billing/plans.json version 10 (the owner, 2026-12-04: "keep pro limits on everything for the Free as well, and get
// loads of users", then "Make the Solo Dev limits to be the startup limits, and make the startup be the enterprise"):
// every plan moves up one tier with its price, seats and trial unchanged; Free has what Solo Dev had, the genclass
// command included (entitlement `cli`), and an app past its plan's apps stays locked with version 9's Free and no
// entitlement (src/plans.ts LOCKED_PLAN).
import { beforeEach, describe, expect, it } from "vitest";
import V9 from "./fixtures/plans-v9.json";
import { resetTokenCache } from "../src/dashboard.js";
import { ownerOf, resetOwnerCache } from "../src/paid.js";
import { FREE, LOCKED_PLAN, PAID_PLANS, planById, PLANS, PLANS_FILE } from "../src/plans.js";
import { resetStripeCache } from "../src/stripe.js";
import { resetUsageCache } from "../src/usage.js";
import { call, cliToken, createApp, GENCLASS_PORTAL, now, resetClock, setNow, setPlan, setup, signedIn, WEBHOOK_SECRET } from "./account-helpers.js";
import { CLI_DASHBOARD_FROM } from "../src/cli.js";

const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL };
const json = async (r: Promise<Response> | Response) => (await (await r).json()) as any;
const text = async (r: Promise<Response> | Response) => (await r).text();
type V9Plan = (typeof V9)["plans"][number];
const v9 = (id: string): V9Plan => V9.plans.find((p) => p.id === id)!;

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
  resetUsageCache();
});

describe("plans.json version 10: every plan one tier up", () => {
  it("Free has version 9's Solo Dev, Solo Dev has Startup's, Startup has Enterprise's; prices, seats and trials stay", () => {
    expect(PLANS_FILE.version).toBe(11);
    const [free, solo, startup, ent] = ["free", "team", "business", "enterprise"].map((id) => planById(id));
    const { recordings_per_month: rec, ...v9solo } = v9("team").limits as Record<string, unknown>;
    expect(free.limits).toEqual({ ...v9solo, recordings_per_month: rec });
    expect(free.suggestions).toEqual(v9("team").suggestions);
    // every entitlement Solo Dev had, and the command
    expect(free.entitlements).toEqual({ ...v9("team").entitlements, cli: true });
    expect(solo.limits).toMatchObject({ apps: v9("business").limits.apps, history_days: v9("business").limits.history_days, recordings_per_month: v9("business").limits.recordings_per_month, seats: 1 });
    expect(solo.suggestions).toEqual(v9("business").suggestions);
    expect(startup.limits).toMatchObject({ apps: v9("enterprise").limits.apps, history_days: v9("enterprise").limits.history_days, recordings_per_month: v9("enterprise").limits.recordings_per_month, min_seats: 5 });
    expect(startup.suggestions).toEqual(v9("enterprise").suggestions);
    expect(startup.entitlements.custom_model).toBe(true);
    expect(ent.limits).toEqual(v9("enterprise").limits);
    for (const p of PLANS) {
      const before = v9(p.id);
      // version 11 added Solo Dev's yearly price and changed no other
      expect(p.price_usd_cents, p.id).toEqual(p.id === "team" ? { ...before.price_usd_cents, yearly: 25000 } : before.price_usd_cents);
      expect(p.per_seat ?? false, p.id).toBe(before.per_seat ?? false);
      expect(p.trial_days ?? null, p.id).toBe((before as { trial_days?: number }).trial_days ?? null);
      expect(p.entitlements.cli, p.id).toBe(true);
    }
    // Free has no live-fix and no problems limit any more
    expect(FREE.limits.live_fixes_per_month ?? null).toBeNull();
    expect(FREE.limits.problems_per_month ?? null).toBeNull();
    // a locked app keeps version 9's Free and no entitlement but the (locked) dashboard
    expect(LOCKED_PLAN.id).toBe("free");
    expect(LOCKED_PLAN.limits).toMatchObject({ history_days: 7, live_fixes_per_month: 50, recordings_per_month: 5 });
    expect(Object.entries(LOCKED_PLAN.entitlements).filter(([, v]) => v).map(([k]) => k)).toEqual(["dashboard"]);
    expect(PAID_PLANS.map((p) => p.id)).toEqual(["team", "business"]);
  });
});

describe("Free on version 10: what Solo Dev had, from the website and the terminal", () => {
  it("the genclass command works on Free: the overview says so and no route answers 402", async () => {
    const t = setup(LIVE);
    setNow(new Date(Date.parse(CLI_DASHBOARD_FROM) + 3_600_000));
    const me = await signedIn(t.env);
    const bearer = await cliToken(t.env, me.cookie);
    const app = await createApp(t.env, me.cookie, "Shop");
    const ov = await json(call(t.env, "GET", "/api/cli/overview", { bearer, origin: null }));
    expect(ov.cli).toEqual({ paid: true, via: "plan" });
    expect(ov.projects.find((p: any) => p.id === app.id)).toMatchObject({ plan: { id: "free" }, needs_plan: false, plan_chosen: true });
    const r = await call(t.env, "GET", `/api/cli/app?id=${app.id}&range=7d`, { bearer, origin: null });
    expect(r.status).toBe(200);
    const s = (await r.json()) as any;
    // nothing is locked on Free: problems, fix prompts and visitor analytics all there
    expect(s.locked).toBeUndefined();
    expect(s.range).toBe("7d");
    // and the account's own stats say the same for the browser
    expect((await json(call(t.env, "GET", `/api/account/projects/${app.id}/stats?range=90d`, { cookie: me.cookie }))).range).toBe("90d");
  });

  it("the page check gives a signed-in Free account the full report (/api/billing/pro)", async () => {
    const t = setup(LIVE);
    const me = await signedIn(t.env);
    expect(await json(call(t.env, "GET", "/api/billing/pro", { cookie: me.cookie, origin: null }))).toEqual({ ok: true, pro: true, via: "plan", trial_days: null });
  });

  it("a new app on Free goes straight to its setup, its plan page says Free covers it, and Get started counts its three steps, none of them a plan", async () => {
    const t = setup(LIVE);
    const me = await signedIn(t.env);
    const r = await call(t.env, "POST", "/start", { cookie: me.cookie, form: {} });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toMatch(/^\/account\/apps\/[0-9a-f]{16}#connect$/);
    const id = r.headers.get("location")!.split("/")[3]!.split("#")[0]!;
    const page = await text(call(t.env, "GET", `/account/billing?project=${id}`, { cookie: me.cookie }));
    expect(page).toContain('<h3>Free <span class="tag">Your plan</span></h3>');
    expect(page).toContain("<span>Continue with Free</span>");
    expect(page).not.toContain("What's stopping you from paying?");
    expect(page).not.toContain('id="free">Skip</a>');
    expect((await call(t.env, "POST", `/api/billing/projects/${id}/continue`, { cookie: me.cookie, body: {} })).status).toBe(200);
    const g = await json(call(t.env, "GET", "/api/account/glance", { cookie: me.cookie }));
    expect(g.steps.map((s: any) => s.key)).toEqual(["app", "runtime", "dashboard"]);
    expect(g.setup.find((s: any) => s.key === "plan")).toMatchObject({ title: "Free", state: "done", detail: "every feature, up to 3 apps", link: null });
    expect(g.action.primary).toBe(false);
  });

  it("a 4th app on Free is locked and gets nothing new: version 9's Free with no entitlement", async () => {
    const t = setup(LIVE);
    const me = await signedIn(t.env);
    const apps = [];
    for (const n of ["A", "B", "C", "D"]) apps.push(await createApp(t.env, me.cookie, n));
    const st = (i: number) => call(t.env, "GET", `/api/account/projects/${apps[i]!.id}/stats?range=7d`, { cookie: me.cookie });
    expect((await st(2)).status).toBe(200);
    const locked = await st(3);
    expect(locked.status).toBe(402);
    // ingest's owner for the locked app: no export, no forwarding, 50 live fixes
    const owner = await ownerOf(t.env.DB!, apps[3]!.token, now().getTime(), "live");
    expect(owner?.plan.entitlements.export).toBe(false);
    expect(owner?.plan.entitlements.forwarding).toBe(false);
    expect(owner?.plan.limits.live_fixes_per_month).toBe(50);
    const covered = await ownerOf(t.env.DB!, apps[0]!.token, now().getTime(), "live");
    expect(covered?.plan.entitlements.export).toBe(true);
    expect(covered?.plan.limits.live_fixes_per_month ?? null).toBeNull();
  });

  it("the website's new-app form reads the new app's own account: a paying account's new app and a 4th Free app still open their plan page", async () => {
    const t = setup(LIVE);
    const free = await signedIn(t.env);
    const post = (cookie: string) => call(t.env, "POST", "/start", { cookie, form: {} }).then((r) => r.headers.get("location") ?? "");
    for (let i = 0; i < 3; i++) expect(await post(free.cookie)).toMatch(/^\/account\/apps\/[0-9a-f]{16}#connect$/);
    expect(await post(free.cookie)).toMatch(/^\/account\/billing\?project=[0-9a-f]{16}&new=1$/);
    const paid = await signedIn(t.env, "paid@example.com");
    setPlan(t.sql, paid.account.id, "team", { stripe_mode: "live", subscription_id: "sub_v10000001", subscription_status: "active", current_period_end: "2027-01-13T12:00:00.000Z" });
    expect(await post(paid.cookie)).toMatch(/^\/account\/billing\?project=[0-9a-f]{16}&new=1$/);
  });

  it("a locked app's export and forwarding answer with its lock, never a list of plans that names Free", async () => {
    const t = setup(LIVE);
    // a sign-in approved after every approval text the command's routes check (cli.ts CLI_*_FROM)
    setNow(new Date("2026-12-04T12:00:00.000Z"));
    const me = await signedIn(t.env);
    const bearer = await cliToken(t.env, me.cookie);
    const apps = [];
    for (const n of ["A", "B", "C", "D"]) apps.push(await createApp(t.env, me.cookie, n));
    const ev = await call(t.env, "GET", `/api/cli/events?id=${apps[3]!.id}`, { bearer, origin: null });
    const j = (await ev.json()) as any;
    expect(ev.status, JSON.stringify(j)).toBe(402);
    expect(j).toMatchObject({ locked: true, needs_plan: true });
    expect(j.error).not.toContain("Free");
    const fw = await call(t.env, "GET", `/api/cli/connections?id=${apps[3]!.id}`, { bearer, origin: null });
    expect(fw.status).toBe(402);
    // a covered app exports
    expect((await call(t.env, "GET", `/api/cli/events?id=${apps[0]!.id}`, { bearer, origin: null })).status).toBe(200);
  });
});
