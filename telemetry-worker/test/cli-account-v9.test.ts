// The `genclass` command's newer routes (src/cli.ts, below CLI_ACCOUNT_FROM; src/ask.ts) on a plan without them: the
// gates of billing/plans.json version 9 (test/fixtures/plans-v9.json), where Free had neither the genclass command
// (entitlement `cli`, a 402 needs_pro where Pro is sold), forwarding, the export, visitor analytics' funnels nor asking.
// Version 10 (2026-12-04) gives Free all of them; the code that gates a plan without them is unchanged, so its tests
// run here on version 9's plans. What version 10 shows an account is in test/cli-account.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLI_ACCOUNT_FROM } from "../src/cli.js";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { resetStandIns } from "../src/suggest.js";
import { call, cliToken, createApp, detection, resetClock, sendBatch, setNow, setPlan, setup, signedIn, type Fetch } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

beforeEach(() => {
  resetClock();
  resetStandIns();
  resetTokenCache();
  resetOwnerCache();
  // every terminal here is approved after the approval page began to list these routes
  setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
});

const KEY = "sk-test-model-key-0123456789abcdef";
const SEAL = Buffer.from(new Uint8Array(32).map((_, i) => i * 7 + 1)).toString("base64");
const SLACK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
type E = Parameters<typeof call>[0];

/** A signed-in account with a CLI session: the bearer token `genclass login` would save. */
async function cliUser(env: E, email = "ada@example.com") {
  const me = await signedIn(env, email);
  return { ...me, bearer: await cliToken(env, me.cookie) };
}
/**
 * A paid Team (named Pro since 2026-11-12) account as the webhook leaves it: no seat count for one bought under
 * plans.json version 7 (one developer), `seats` for one bought per developer under version 5 (it keeps them).
 */
const team = (sql: ReturnType<typeof setup>["sql"], accountId: string, seats: number | null = null) =>
  setPlan(sql, accountId, "team", { stripe_mode: "live", seats, subscription_id: "sub_t000000001", subscription_status: "active", current_period_end: "2026-12-13T12:00:00.000Z" });
/** One app paid for on its own as the version-4 webhook left it (plans per project); since version 5 it gives the account Pro. */
const pro = (sql: ReturnType<typeof setup>["sql"], projectId: string) =>
  sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = ?, subscription_status = 'active' WHERE id = ?").run(`sub_${projectId.slice(0, 10)}`, projectId);
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", INTEGRATIONS_KEY: SEAL };
/** A server that sells nothing (no Stripe key): the genclass command is not locked there, so Free meets its plan's own rules. */
const NOT_SOLD = { INTEGRATIONS_KEY: SEAL };
/** The 402 a Free CLI session gets where Pro is on sale (src/cli.ts cliPaid, the owner's call of 2026-11-13). */
const NEEDS_PRO = { ok: false, needs_pro: true, paid: false, plan: "Solo Dev", checkout_url: "https://genclass.dev/account/billing?plan=solo-dev&start=1" };
const get = (env: E, path: string, bearer: string) => call(env, "GET", path, { bearer, origin: null });
const send = (env: E, method: string, path: string, bearer: string, body?: unknown, fetch?: Fetch) => call(env, method, path, { bearer, origin: null, body, fetch });
const json = async (r: Promise<Response> | Response) => (await (await r).json()) as any;

/** A stand-in for the model's API: records each request and answers with `content`. */
function fakeModel(content: string, status = 200) {
  const calls: { url: string; body: any; auth: string | null }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")), auth: new Headers(init?.headers as HeadersInit).get("authorization") });
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "nope" } }), { status });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }) as unknown as Fetch;
  return { calls, fetch };
}

describe("genclass command on version 9's plans (Free without the command): GET /api/cli/account and POST /api/cli/team/invite", () => {
  it("Free: the plan, its limits and what is used, one seat, no invite, and the plan it can start", async () => {
    const { env } = setup({ STRIPE_SECRET_KEY: "sk_live_fake" });
    const me = await cliUser(env);
    await createApp(env, me.cookie, "Shop");
    const j = await json(get(env, "/api/cli/account", me.bearer));
    expect(j.plan).toMatchObject({ id: "free", name: "Free", price: null });
    expect(j.access).toBeNull();
    // Free is shown one item of genclass suggest's answer since 2026-11-12, and covers one app since plans.json version 5
    expect(j.limits).toEqual({ apps: 1, history_days: 7, seats: 1, suggestions_per_day: 3, suggestions_shown: 1 });
    expect(j.used).toEqual({ apps: 1, suggestions_today: 0, seats: 1 });
    expect(j.includes).toEqual({ analytics: false, forwarding: false, export: false, private_repositories: false });
    expect(j.team).toEqual({ seats: 1, used: 1, members: [], invites: [], memberships: [] });
    // the plan id stays team; its name is Pro, and an account that never had a subscription starts with 7 days free
    expect(j.offer.plan).toEqual({ id: "team", name: "Solo Dev" });
    expect(j.offer.trial_days).toBe(7);
    expect(j.billing_url).toBe("https://genclass.dev/account/billing");
    // nothing of how the account signs in or pays
    expect(JSON.stringify(j)).not.toMatch(/stripe|customer|password|passkey/i);
    // the genclass command is Pro's where Pro is sold: the account says so, and every other route answers 402
    expect(j.cli).toEqual({ paid: false, plan: "Solo Dev", price: "$25 / month", trial_days: 7, checkout_url: "https://genclass.dev/account/billing?plan=solo-dev&start=1" });
    const no = await send(env, "POST", "/api/cli/team/invite", me.bearer, {});
    expect(no.status).toBe(402);
    expect(await no.json()).toMatchObject(NEEDS_PRO);
    // where nothing is sold the command is open, and Free's team has no seat to invite to
    const free = setup(NOT_SOLD);
    const you = await cliUser(free.env);
    const none = await send(free.env, "POST", "/api/cli/team/invite", you.bearer, {});
    expect(none.status).toBe(403);
    expect(await none.json()).toMatchObject({ ok: false, upgrade_url: "https://genclass.dev/account/billing" });
  });
});

describe("genclass command on version 9's plans (Free without forwarding): /api/cli/connections (src/billing.ts integrationsFor)", () => {
  it("Free sees that forwarding is not in its plan and cannot set a destination up", async () => {
    // where Pro is sold, a Free terminal does not reach the route at all (the genclass command is Pro's)
    const selling = setup(LIVE);
    const ada = await cliUser(selling.env);
    const shop = await createApp(selling.env, ada.cookie, "Shop");
    const locked = await get(selling.env, `/api/cli/connections?id=${shop.id}`, ada.bearer);
    expect(locked.status).toBe(402);
    expect(await locked.json()).toMatchObject(NEEDS_PRO);
    // where nothing is sold: the plan's own rule, the browser's
    const { env } = setup(NOT_SOLD);
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    expect(await json(get(env, `/api/cli/connections?id=${app.id}`, me.bearer))).toEqual({
      forwarding: false,
      integrations: [],
      kinds: ["sentry", "posthog", "datadog", "slack", "discord", "webhook"],
      private_link: false,
      upgrade_url: "https://genclass.dev/account/billing",
      plan: "Solo Dev",
    });
    const r = await send(env, "PUT", `/api/cli/connections/slack?id=${app.id}`, me.bearer, { url: SLACK });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ upgrade_url: "https://genclass.dev/account/billing" });
  });
});

describe("genclass command on version 9's plans (Free without the export): GET /api/cli/events (src/billing.ts exportFor)", () => {
  it("Free is told which plan has it; Team gets the stored events as lines, with a cursor like the browser's export", async () => {
    const { env, sql } = setup(LIVE);
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    await sendBatch(env, app.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("stale", "/search")]);
    // a Free terminal where Pro is sold: the command is Pro's
    const no = await get(env, `/api/cli/events?id=${app.id}`, me.bearer);
    expect(no.status).toBe(402);
    expect(await no.json()).toMatchObject(NEEDS_PRO);
    // where nothing is sold, Free is told which plan has the export
    const free = setup(NOT_SOLD);
    const you = await cliUser(free.env);
    const yours = await createApp(free.env, you.cookie, "Shop");
    const none = await get(free.env, `/api/cli/events?id=${yours.id}`, you.bearer);
    expect(none.status).toBe(403);
    expect(await none.json()).toMatchObject({ upgrade_url: "https://genclass.dev/account/billing" });
    // batches are kept for the export from the moment the app's plan has it
    team(sql, me.account.id);
    resetOwnerCache();
    await sendBatch(env, app.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("stale", "/search")], { sid: "dddddddddddd" });
    const r = await get(env, `/api/cli/events?id=${app.id}&format=jsonl`, me.bearer);
    expect(r.status).toBe(200);
    const lines = (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event.t)).toEqual(["session", "decision", "detect"]);
    expect(lines[2].event.diagnosis).toBe("stale");
    // the batches as the collector stored them, each line with its session and when it was received
    expect(lines[0]).toMatchObject({ sid: "dddddddddddd", runtime: "0.3.0", token: app.token });
    expect((await get(env, `/api/cli/events?id=${app.id}&format=csv`, me.bearer)).headers.get("content-type")).toContain("text/csv");
    expect((await get(env, `/api/cli/events?id=${app.id}&format=xml`, me.bearer)).status).toBe(400);
    const other = await cliUser(env, "bob@example.com");
    team(sql, other.account.id);
    expect((await get(env, `/api/cli/events?id=${app.id}`, other.bearer)).status).toBe(404);
  });
});

describe("genclass command on version 9's plans (Free without visitor analytics): PUT /api/cli/funnels", () => {
  it("funnels are saved whole on a plan with visitor analytics and show in the app's numbers", async () => {
    const { env, sql } = setup(LIVE);
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    const body = { funnels: [{ name: "Checkout", steps: ["/cart", "/checkout", "/thanks"] }] };
    // a Free terminal where Pro is sold: the command is Pro's
    const no = await send(env, "PUT", `/api/cli/funnels?id=${app.id}`, me.bearer, body);
    expect(no.status).toBe(402);
    expect(await no.json()).toMatchObject(NEEDS_PRO);
    // where nothing is sold, Free is told funnels need visitor analytics' plan
    const free = setup(NOT_SOLD);
    const you = await cliUser(free.env);
    const yours = await createApp(free.env, you.cookie, "Shop");
    const none = await send(free.env, "PUT", `/api/cli/funnels?id=${yours.id}`, you.bearer, body);
    expect(none.status).toBe(403);
    expect(await none.json()).toMatchObject({ upgrade_url: "https://genclass.dev/account/billing" });
    team(sql, me.account.id);
    expect(await json(send(env, "PUT", `/api/cli/funnels?id=${app.id}`, me.bearer, body))).toEqual({ ok: true, funnels: body.funnels });
    expect((await json(get(env, `/api/cli/app?id=${app.id}`, me.bearer))).funnels).toEqual([{ name: "Checkout", steps: ["/cart", "/checkout", "/thanks"], counts: [0, 0, 0] }]);
    expect((await send(env, "PUT", `/api/cli/funnels?id=${app.id}`, me.bearer, { funnels: [{ steps: ["/"] }] })).status).toBe(400);
  });
});

describe("genclass command on version 9's plans (Free without ask): POST /api/cli/ask (src/ask.ts)", () => {
  it("Free: asking comes with Pro; a 403 names the plan, its trial, its price and the app's plan page, and no model run is used", async () => {
    const { env, sql } = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    const model = fakeModel("An answer.");
    const r = await send(env, "POST", "/api/cli/ask", me.bearer, { id: app.id, question: "How is my app?" }, model.fetch);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({
      ok: false,
      error: "asking about your app comes with Solo Dev",
      locked: true,
      needs_plan: true,
      plan: "Solo Dev",
      upgrade_url: `https://genclass.dev/account/billing?project=${app.id}`,
      trial_days: 7,
      price: "$25 / month",
    });
    expect(model.calls).toEqual([]);
    expect(sql.rows("SELECT * FROM suggest_usage")).toEqual([]);
    // a question that is not one is still a 400, and someone else's app still a 404, before the plan is looked at
    expect((await send(env, "POST", "/api/cli/ask", me.bearer, { id: app.id, question: 7 }, model.fetch)).status).toBe(400);
    const other = await cliUser(env, "bob@example.com");
    expect((await send(env, "POST", "/api/cli/ask", other.bearer, { id: app.id, question: "How is their app?" }, model.fetch)).status).toBe(404);
    // the app on Pro (a version-4 subscription of its own gives the account Pro, which covers 3 more apps): the model
    // answers for it and for the account's next app; a 5th app is past Pro's 3 and stays locked
    const blog = await createApp(env, me.cookie, "Blog");
    await createApp(env, me.cookie, "Docs");
    await createApp(env, me.cookie, "Fourth");
    const extra = await createApp(env, me.cookie, "Extra");
    pro(sql, app.id);
    expect(await json(send(env, "POST", "/api/cli/ask", me.bearer, { id: app.id, question: "How is my app?" }, model.fetch))).toMatchObject({ ok: true, answer: "An answer." });
    expect(await json(send(env, "POST", "/api/cli/ask", me.bearer, { id: blog.id, question: "How is my app?" }, model.fetch))).toMatchObject({ ok: true, answer: "An answer." });
    const past = await send(env, "POST", "/api/cli/ask", me.bearer, { id: extra.id, question: "How is my app?" }, model.fetch);
    expect(past.status).toBe(402);
    expect(await past.json()).toMatchObject({ ok: false, locked: true });
    expect(model.calls).toHaveLength(2);
    // GenClass's grant of Enterprise covers every app of the account
    sql.db.prepare("UPDATE accounts SET comp_until = '9999-12-31T00:00:00.000Z' WHERE id = ?").run(me.account.id);
    expect((await send(env, "POST", "/api/cli/ask", me.bearer, { id: extra.id, question: "How is my app?" }, model.fetch)).status).toBe(200);
  });
});

describe("on version 9's plans (a Free without the entitlement cli) the genclass command is Pro's, its setup is not (src/cli.ts cliPaid, PRO_ROUTE_RE; the owner's calls of 2026-11-13, 'make the entire CLI paid', and 2026-11-24, setup first and the trial after)", () => {
  const CHECKOUT = "https://genclass.dev/account/billing?plan=solo-dev&start=1";
  /** What every gated route answers a Free CLI session where Pro is on sale. */
  const LOCKED = {
    ok: false,
    error: `the genclass command comes with Solo Dev, 7 days free: ${CHECKOUT}`,
    needs_pro: true,
    paid: false,
    plan: "Solo Dev",
    price: "$25 / month",
    trial_days: 7,
    checkout_url: CHECKOUT,
  };
  /** A Free account with an app and a CLI session, on a server with these keys. */
  const freeUser = async (over: Record<string, unknown> = LIVE) => {
    const t = setup(over);
    const me = await cliUser(t.env);
    const app = await createApp(t.env, me.cookie, "Shop");
    return { ...t, me, app, appStatus: async (bearer = me.bearer) => (await get(t.env, `/api/cli/app?id=${app.id}`, bearer)).status };
  };

  it("a Free CLI session gets 402 needs_pro on /api/cli/app, with the plan, its price, the trial and where Pro starts", async () => {
    const { env, me, app } = await freeUser();
    const r = await get(env, `/api/cli/app?id=${app.id}`, me.bearer);
    expect(r.status).toBe(402);
    expect(await r.json()).toEqual(LOCKED);
  });

  it("every route but the overview, the account and the GitHub App's state is gated, whatever the method; those two say what the command needs", async () => {
    const { env, sql: db, me, app } = await freeUser();
    const at = `id=${app.id}`;
    const routes: [string, string, unknown?][] = [
      ["POST", "/api/cli/suggest", {}],
      ["GET", `/api/cli/app?${at}`],
      ["POST", "/api/cli/team/invite", {}],
      ["GET", `/api/cli/connections?${at}`],
      ["PUT", `/api/cli/connections/slack?${at}`, { url: SLACK }],
      ["POST", `/api/cli/connections/slack/test?${at}`, {}],
      ["GET", `/api/cli/events?${at}`],
      ["PUT", `/api/cli/funnels?${at}`, { funnels: [] }],
      ["POST", `/api/cli/link?${at}`, {}],
      ["POST", "/api/cli/ask", { id: app.id, question: "How is my app?" }],
      // a wrong method is still the command's
      ["DELETE", `/api/cli/app?${at}`],
    ];
    for (const [method, path, body] of routes) {
      const r = await send(env, method, path, me.bearer, body);
      expect([method, path, r.status]).toEqual([method, path, 402]);
      expect(await r.json()).toMatchObject({ needs_pro: true, paid: false });
    }
    // nothing was made or changed behind them
    expect(db.rows("SELECT (SELECT COUNT(*) FROM team_invites) AS invites, (SELECT COUNT(*) FROM integrations) AS integrations, (SELECT COUNT(*) FROM suggest_usage) AS runs")).toEqual([{ invites: 0, integrations: 0, runs: 0 }]);
    // the overview and the account answer, with what the command needs and where Pro starts
    const { checkout_url, plan, price, trial_days } = LOCKED;
    for (const path of ["/api/cli/overview", "/api/cli/account"]) {
      const r = await get(env, path, me.bearer);
      expect([path, r.status]).toEqual([path, 200]);
      expect((await r.json() as any).cli).toEqual({ paid: false, plan, price, trial_days, checkout_url });
    }
    // a signed-out terminal is still told to sign in
    expect((await call(env, "GET", `/api/cli/app?${at}`, { origin: null })).status).toBe(401);
  });

  it("the setup needs no Pro: the GitHub App's state answers a Free CLI session, and the app is made in the account", async () => {
    const { env, me } = await freeUser();
    // the GitHub App step waits on this route: what GitHub said for the account (nothing yet), not a 402
    const r = await get(env, "/api/cli/github?repo=ada/shop", me.bearer);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ known: false });
    // its own checks stand: a name that is not owner/name, and a wrong method
    expect((await get(env, "/api/cli/github?repo=nope", me.bearer)).status).toBe(400);
    expect((await send(env, "POST", "/api/cli/github?repo=ada/shop", me.bearer, {})).status).toBe(405);
    // the runtime step puts the app in the account with the same session (init --in-account, connect)
    const made = await send(env, "POST", "/api/account/projects", me.bearer, { name: "Blog" });
    expect(made.status).toBe(201);
    // signed out it is still the sign-in first
    expect((await call(env, "GET", "/api/cli/github?repo=ada/shop", { origin: null })).status).toBe(401);
  });

  it("the trial is offered once: an account that had a subscription is told the price with no days free", async () => {
    const { env, sql: db, me } = await freeUser();
    setPlan(db, me.account.id, "free", { subscription_id: "sub_old0000001", subscription_status: "canceled" });
    const r = await get(env, "/api/cli/overview", me.bearer);
    expect((await r.json() as any).cli).toEqual({ paid: false, plan: "Solo Dev", price: "$25 / month", trial_days: null, checkout_url: CHECKOUT });
    const no = await send(env, "POST", "/api/cli/suggest", me.bearer, {});
    expect(await no.json()).toMatchObject({ error: `the genclass command comes with Solo Dev: ${CHECKOUT}`, trial_days: null });
  });

  it("the same account's browser session is never gated: the website keeps Free", async () => {
    const { env, me, app } = await freeUser();
    const r = await call(env, "GET", `/api/cli/app?id=${app.id}`, { cookie: me.cookie, origin: null });
    expect(r.status).not.toBe(402);
    expect(r.status).toBe(200);
    expect((await call(env, "GET", "/api/cli/overview", { cookie: me.cookie, origin: null })).status).toBe(200);
    expect((await json(call(env, "GET", "/api/cli/overview", { cookie: me.cookie, origin: null }))).cli).toEqual({ paid: true, via: "open" });
  });

  it("Pro (active or in its trial), a version-4 project subscription and GenClass's grant open the command", async () => {
    const { env, sql: db, me, app, appStatus } = await freeUser();
    expect(await appStatus()).toBe(402);
    team(db, me.account.id);
    expect(await appStatus()).toBe(200);
    expect((await json(get(env, "/api/cli/overview", me.bearer))).cli).toEqual({ paid: true, via: "plan" });
    expect((await json(get(env, "/api/cli/account", me.bearer))).cli).toEqual({ paid: true, via: "plan" });
    setPlan(db, me.account.id, "team", { subscription_status: "trialing" });
    expect(await appStatus()).toBe(200);
    // a version-4 subscription of one app
    setPlan(db, me.account.id, "free", { stripe_mode: null, seats: null, subscription_id: null, subscription_status: null });
    expect(await appStatus()).toBe(402);
    pro(db, app.id);
    expect(await appStatus()).toBe(200);
    db.db.prepare("UPDATE projects SET plan = NULL, subscription_status = 'canceled' WHERE id = ?").run(app.id);
    expect(await appStatus()).toBe(402);
    // GenClass's grant, the account's or one copied onto an app
    setPlan(db, me.account.id, "free", { comp_until: "9999-12-31T00:00:00.000Z" });
    expect(await appStatus()).toBe(200);
    setPlan(db, me.account.id, "free", { comp_until: null });
    db.db.prepare("UPDATE projects SET comp_until = '9999-12-31T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(app.id);
    expect(await appStatus()).toBe(200);
    // a grant that has ended does not
    db.db.prepare("UPDATE projects SET comp_until = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(app.id);
    expect(await appStatus()).toBe(402);
  });

  it("an active member of a paying owner's team is not gated; one past the owner's seats is", async () => {
    const t = setup(LIVE);
    const owner = await cliUser(t.env, "ada@example.com");
    // Pro bought per developer under plans.json version 5, for 2 (since version 7 Pro is one developer)
    team(t.sql, owner.account.id, 2);
    const shop = await createApp(t.env, owner.cookie, "Shop");
    const bob = await cliUser(t.env, "bob@example.com");
    const mine = await createApp(t.env, bob.cookie, "Mine");
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(402);
    const inv = (await json(call(t.env, "POST", "/api/team/invites", { body: {}, cookie: owner.cookie }))) as { url: string };
    expect((await call(t.env, "POST", "/api/team/join", { body: { code: inv.url.split("/").pop() }, cookie: bob.cookie })).status).toBe(200);
    // bob's own account is still Free, and the command works for him: his own app and the owner's
    expect((await json(get(t.env, "/api/cli/account", bob.bearer))).plan).toMatchObject({ id: "free" });
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(200);
    expect((await get(t.env, `/api/cli/app?id=${shop.id}`, bob.bearer)).status).toBe(200);
    expect((await json(get(t.env, "/api/cli/overview", bob.bearer))).cli).toEqual({ paid: true, via: "team" });
    // and he works under the team's plan: its name, its suggestions, no offer of a second Pro (cli.ts workingAccess)
    const seen = await json(get(t.env, "/api/cli/overview", bob.bearer));
    // the plan the member works under: the team's, paid (`source`), through the team (`via`)
    expect(seen.plan).toEqual({ id: "team", name: "Solo Dev", source: "paid", via: "team" });
    expect(seen.suggestions).toMatchObject({ per_day: 30, shown: null });
    expect(seen.offer).toBeNull();
    const acct = await json(get(t.env, "/api/cli/account", bob.bearer));
    // the team's plan as the member's screens show it: whose team, its apps, its history, what it includes
    expect(acct.team_plan).toEqual({ id: "team", name: "Solo Dev", source: "paid", owner: "ada@example.com", apps: 3, used_apps: 1, history_days: 90, includes: { analytics: true, forwarding: true, export: true, private_repositories: true } });
    expect(acct.limits).toMatchObject({ suggestions_per_day: 30, suggestions_shown: null });
    expect(acct.offer).toBeNull();
    // the owner down to one seat: bob is past it, and so gated again; Pro of version 7 is one developer too
    team(t.sql, owner.account.id, 1);
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(402);
    team(t.sql, owner.account.id);
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(402);
    // Business holds the whole team: bob is in again
    setPlan(t.sql, owner.account.id, "business", {});
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(200);
    // the owner on Free: nothing to share
    team(t.sql, owner.account.id, 2);
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(200);
    setPlan(t.sql, owner.account.id, "free", { stripe_mode: null, subscription_status: "canceled" });
    expect((await get(t.env, `/api/cli/app?id=${mine.id}`, bob.bearer)).status).toBe(402);
  });

  it("nothing is gated where nothing is sold to the account: no Stripe key, a test key it is not listed for, PLAN_GATES open", async () => {
    const none = await freeUser({ INTEGRATIONS_KEY: SEAL });
    expect(await none.appStatus()).toBe(200);
    expect((await json(get(none.env, "/api/cli/overview", none.me.bearer))).cli).toEqual({ paid: true, via: "open" });
    const test = await freeUser({ STRIPE_SECRET_KEY: "sk_test_fake" });
    expect(await test.appStatus()).toBe(200);
    // the test key sells to the accounts on its list: there the command is Pro's
    const listed = await freeUser({ STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_TEST_ACCOUNTS: "ada@example.com" });
    expect(await listed.appStatus()).toBe(402);
    const open = await freeUser({ ...LIVE, PLAN_GATES: "open" });
    expect(await open.appStatus()).toBe(200);
    expect((await json(get(open.env, "/api/cli/account", open.me.bearer))).cli).toEqual({ paid: true, via: "open" });
  });
});
