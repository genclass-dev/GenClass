// The `genclass` command's routes (src/cli.ts, src/suggest.ts) on a plan that shows part of the suggestions and has
// neither visitor analytics nor fix prompts: billing/plans.json version 9 (test/fixtures/plans-v9.json), where Free
// had 3 suggestion runs a day, was shown one item, kept being shown its first answer for an app, was offered Pro with
// its own limits in numbers, and read the dashboard without analytics and fix prompts. Version 10 (2026-12-04) gives
// Free all of it; the code for a plan without it is unchanged, so its tests run here on version 9's plans. What
// version 10 shows an account is in test/cli.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appKey, keepAnswer, lastAnswer, MODEL_URL, readDigest, resetStandIns, suggestRetention } from "../src/suggest.js";
import { PLANS } from "../src/plans.js";
import { CLI_DASHBOARD_FROM } from "../src/cli.js";
import { advance, call, cliToken, createApp, detection, now, resetClock, sendBatch, setNow, setPlan, setup, signedIn } from "./account-helpers.js";
import { githubSetup } from "./github-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

beforeEach(() => {
  resetClock();
  resetStandIns();
});

const KEY = "sk-test-model-key-0123456789abcdef";
const FUTURE = () => new Date(now().getTime() + 86_400_000).toISOString();

/** A signed-in account with a CLI session: the bearer token `genclass login` would save. */
async function cliUser(env: Parameters<typeof call>[0], email = "ada@example.com") {
  const me = await signedIn(env, email);
  return { ...me, bearer: await cliToken(env, me.cookie) };
}

const check = (id: string, weight: number, over: Record<string, unknown> = {}) => ({ id, area: "search", title: `Title of ${id}`, weight, evidence: [`evidence for ${id}`], ...over });
const DIGEST = {
  app: { name: "polar-parts", framework: "Next.js 15 (App Router)", site: "https://polarparts.example", payments: "stripe", hosting: "vercel" },
  checks: [check("canonical", 2), check("text-without-js", 5), check("description", 3), check("test-keys-live", 5), check("llms-txt", 1)],
  passed: 17,
  unknown: 2,
};

/** A stand-in for the model's API: records each request and answers with `content` (a string, or what a function returns). */
function fakeModel(content: string | ((body: any) => string), status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers as HeadersInit).entries()), body });
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "nope" } }), { status });
    return new Response(JSON.stringify({ choices: [{ message: { content: typeof content === "function" ? content(body) : content } }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetch };
}
const answer = (items: { id: string; why?: string; step?: string; prompt?: string }[]) => JSON.stringify({ items: items.map((i) => ({ why: `why ${i.id}`, step: `step ${i.id}`, prompt: `prompt ${i.id}`, ...i })) });

describe("genclass command on version 9's plans (Free shown one suggestion, offered Pro with its own limits): GET /api/cli/overview (src/cli.ts)", () => {
  it("needs a signed-in account; a CLI session gets the account, its plan, its apps and what suggestions it has", async () => {
    const { env, sql } = githubSetup();
    expect((await call(env, "GET", "/api/cli/overview", { origin: null })).status).toBe(401);
    expect((await call(env, "GET", "/api/cli/overview", { bearer: "gcs_notasession0123456789", origin: null })).status).toBe(401);
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    const r = await call(env, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null });
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(j.account).toEqual({ id: me.account.id, email: "ada@example.com", github_login: null });
    expect(j.plan).toEqual({ id: "free", name: "Free", source: null });
    // Free is shown one item of the suggestions since 2026-11-12
    expect(j.suggestions).toEqual({ per_day: 3, shown: 1, used_today: 0, model: false });
    expect(j.projects.map((p: any) => [p.id, p.name, p.token, p.last_event])).toEqual([[app.id, "Shop", app.token, null]]);
    expect(j.github).toEqual({ app: true, install_url: "https://genclass.dev/github/install", connect_url: "https://genclass.dev/github/connect" });
    expect(j.billing_url).toBe("https://genclass.dev/account/billing");
    // a server that sells nothing offers nothing
    expect(j.offer).toBeNull();
    // one that sells: an account on Free is told the first paid plan in the plans file's own words, with the address
    // that opens its checkout, and Free's limits in numbers (the command's plan step)
    const selling = { ...env, STRIPE_SECRET_KEY: "sk_live_fake" };
    const offered = (await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any;
    const teamPlan = PLANS.find((p) => p.id === "team")!;
    expect(offered.offer).toEqual({
      // the plan id stays team; its name is Pro since 2026-11-12
      plan: { id: "team", name: "Solo Dev" },
      price: "$25 / month",
      summary: teamPlan.summary,
      features: teamPlan.features.filter((f) => f.available && !/^Everything in /.test(f.text)).map((f) => f.text).slice(0, 12),
      // Pro is the account's (plans.json version 5), bought on the plan page of its first app on Free
      checkout_url: `https://genclass.dev/account/billing?project=${app.id}&from=cli`,
      // an account that has never had a subscription starts with Pro's 7 days free (src/billing.ts trialFor)
      trial_days: 7,
      // Pro is flat for the account since version 7, not sold by units of apps
      apps_per_unit: null,
      // Free covers one app since version 5
      free: { name: "Free", apps: 1, history_days: 7, suggestions_shown: 1, live_fixes: 50 },
    });
    // each app says its plan, whether Free was chosen for it, and its plan page
    expect(offered.projects[0]).toMatchObject({ plan: { id: "free", name: "Free", source: null }, needs_plan: false, plan_chosen: false, plan_url: `https://genclass.dev/account/billing?project=${app.id}` });
    sql.db.prepare("UPDATE projects SET plan_chosen = '2026-11-12T00:00:00.000Z' WHERE id = ?").run(app.id);
    expect(((await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).projects[0].plan_chosen).toBe(true);
    // the app on a subscription of its own (version 4: it gives the account Pro): nothing left to offer
    sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = 'sub_x', subscription_status = 'active' WHERE id = ?").run(app.id);
    expect(((await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).offer).toBeNull();
    // its subscription ends: the app is on Free again and offered Pro, without a second trial (one per account)
    sql.db.prepare("UPDATE projects SET plan = NULL, stripe_mode = NULL, subscription_status = 'canceled' WHERE id = ?").run(app.id);
    expect(((await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).offer).toMatchObject({ plan: { name: "Solo Dev" }, trial_days: null });
    sql.db.prepare("UPDATE projects SET plan = NULL, stripe_mode = NULL, subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(app.id);
    expect(offered.offer.features).toContain("Visitor analytics");
    expect(offered.offer.features).toContain("7 days free to start");
    expect(offered.offer.features.join(" ")).not.toContain("Everything in Free");
    // a test key sells only to the accounts on its list
    expect(((await (await call({ ...env, STRIPE_SECRET_KEY: "sk_test_fake" }, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).offer).toBeNull();
    expect(((await (await call({ ...env, STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_TEST_ACCOUNTS: "ada@example.com" }, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).offer.plan.id).toBe("team");
    // the browser session reads it too; nothing else is a method of it
    expect((await call(env, "GET", "/api/cli/overview", { cookie: me.cookie, origin: null })).status).toBe(200);
    expect((await call(env, "POST", "/api/cli/overview", { bearer: me.bearer, body: {} })).status).toBe(405);
    expect((await call(env, "GET", "/api/cli/nothing", { bearer: me.bearer, origin: null })).status).toBe(404);
    // a plan with more, and a server that has a model
    setPlan(sql, me.account.id, "free", { comp_until: FUTURE(), comp_plan: "team" });
    const team = (await (await call({ ...env, OPENAI_API_KEY: KEY }, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any;
    expect(team.plan).toEqual({ id: "team", name: "Solo Dev", source: "comp" });
    expect(team.suggestions).toEqual({ per_day: 30, shown: null, used_today: 0, model: true });
    // an account with GenClass's grant is offered none, whatever the server sells: since version 5 a grant covers
    // every app of the account, the account's own or one copied onto an app (migration 0016)
    const offerNow = async () => ((await (await call({ ...selling, OPENAI_API_KEY: KEY }, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any);
    const granted = await offerNow();
    expect(granted.offer).toBeNull();
    expect(granted.projects[0]).toMatchObject({ plan: { id: "team", source: "comp" }, needs_plan: false });
    setPlan(sql, me.account.id, "free", { comp_until: null, comp_plan: null });
    expect((await offerNow()).offer.checkout_url).toBe(`https://genclass.dev/account/billing?project=${app.id}&from=cli`);
    sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'team' WHERE id = ?").run(FUTURE(), app.id);
    expect((await offerNow()).offer).toBeNull();
    expect(JSON.stringify(team)).not.toContain(KEY);
  });
});

describe("genclass command on version 9's plans (Free: 3 runs a day, one item shown, its first answer kept): POST /api/cli/suggest (src/suggest.ts header)", () => {
  const post = (env: Parameters<typeof call>[0], bearer: string, body: unknown, f?: (url: string, init?: RequestInit) => Promise<Response>) => call(env, "POST", "/api/cli/suggest", { bearer, body, origin: null, fetch: f as never });

  it("without a model the plan is the checks by weight; Free is shown the first one, a plan with more is shown all", async () => {
    const { env, sql } = setup();
    const me = await cliUser(env);
    const model = fakeModel(answer([]));
    const r = await post(env, me.bearer, DIGEST, model.fetch);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      ok: true,
      source: "checks",
      plan: { id: "free", name: "Free" },
      total: 5,
      items: [{ id: "text-without-js", why: null, step: null, prompt: null }],
      locked: 4,
      locked_ids: ["test-keys-live", "description", "canonical", "llms-txt"],
      ideas: [],
      designs: [],
      ideas_locked: 0,
      designs_locked: 0,
      cached_at: null,
      // the plan page that starts Pro from the command, and what Pro is
      upgrade_url: "https://genclass.dev/account/billing?plan=solo-dev&from=cli",
      upgrade_plan: { name: "Solo Dev", price: "$25 / month", trial_days: 7 },
      remaining_today: 3,
      limited: false,
    });
    // no model was asked, no run was counted and nothing was kept
    expect(model.calls).toEqual([]);
    expect(sql.rows("SELECT * FROM suggest_usage")).toEqual([]);
    expect(sql.rows("SELECT * FROM suggest_results")).toEqual([]);
    setPlan(sql, me.account.id, "free", { comp_until: FUTURE(), comp_plan: "team" });
    const team = (await (await post(env, me.bearer, DIGEST)).json()) as any;
    expect(team.items.map((i: any) => i.id)).toEqual(["text-without-js", "test-keys-live", "description", "canonical", "llms-txt"]);
    expect([team.locked, team.locked_ids, team.upgrade_url, team.remaining_today, team.ideas_locked, team.designs_locked]).toEqual([0, [], null, 30, 0, 0]);
    // nothing failed and nothing to go on (no site, no about): an empty plan, and still no model
    expect(await (await post({ ...env, OPENAI_API_KEY: KEY }, me.bearer, { ...DIGEST, app: { name: "polar-parts" }, checks: [] }, model.fetch)).json()).toMatchObject({ source: "checks", total: 0, items: [], locked: 0 });
    expect(model.calls).toEqual([]);
  });

  it("a plan's runs for the day are counted; when they are used up the checks' own order is the answer, and the next day starts again", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    const model = fakeModel(answer(DIGEST.checks.map((c) => ({ id: c.id }))));
    // Free keeps one answer per app (the next test): each run here is for another app, by its site
    const at = (n: number) => ({ ...DIGEST, app: { ...DIGEST.app, site: `https://shop${n}.example` } });
    for (const [n, left] of [[1, 2], [2, 1], [3, 0]] as const) {
      const j = (await (await post(s.env, me.bearer, at(n), model.fetch)).json()) as any;
      expect([j.source, j.remaining_today, j.limited, j.items.length, j.locked, j.cached_at]).toEqual(["model", left, false, 1, 4, null]);
    }
    const over = (await (await post(s.env, me.bearer, at(4), model.fetch)).json()) as any;
    expect([over.source, over.remaining_today, over.limited, over.upgrade_url, over.cached_at]).toEqual(["checks", 0, true, "https://genclass.dev/account/billing?plan=solo-dev&from=cli", null]);
    expect(over.items.map((i: any) => i.id)).toEqual(["text-without-js"]);
    expect(model.calls).toHaveLength(3);
    expect(s.sql.rows("SELECT runs FROM suggest_usage WHERE account_id NOT LIKE 'server:%'")).toEqual([{ runs: 3 }]);
    expect(((await (await call(s.env, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).suggestions.used_today).toBe(3);
    // an app that has its answer kept still gets it with no run left: the model's order, not the checks'
    const again = (await (await post(s.env, me.bearer, at(1), model.fetch)).json()) as any;
    expect([again.source, again.remaining_today, again.limited, again.items[0].id, again.cached_at]).toEqual(["model", 0, false, "canonical", now().toISOString()]);
    expect(model.calls).toHaveLength(3);
    // another account has its own
    const eve = await cliUser(s.env, "eve@example.com");
    expect(((await (await post(s.env, eve.bearer, DIGEST, model.fetch)).json()) as any).source).toBe("model");
    // the next UTC day: a new app gets a run again; an app with a kept answer is shown it, with no run
    advance(24 * 3600_000);
    expect(((await (await post(s.env, me.bearer, at(5), model.fetch)).json()) as any).source).toBe("model");
    expect(((await (await post(s.env, me.bearer, at(1), model.fetch)).json()) as any).remaining_today).toBe(2);
    expect(model.calls).toHaveLength(5);
    // the sweep drops usage rows older than three days; the kept answers stay (they go with the account)
    advance(4 * 24 * 3600_000);
    await suggestRetention(s.sql.api, now());
    expect(s.sql.rows("SELECT * FROM suggest_usage")).toEqual([]);
    expect(s.sql.rows("SELECT COUNT(*) AS n FROM suggest_results")).toEqual([{ n: 5 }]);
    await post(s.env, eve.bearer, at(6), model.fetch);
    expect(s.sql.rows("SELECT account_id FROM suggest_usage WHERE account_id NOT LIKE 'server:%'")).toEqual([{ account_id: eve.account.id }]);
  });

  it("Free is shown the answer it got first for an app again, with when it was made and no new model run; Pro sees all of it", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    const ids = ["test-keys-live", "text-without-js", "description", "canonical", "llms-txt"];
    const prompt = (site: string) => `Redesign the home page in the direction of ${site}: a wide grid, a large type scale, a calm palette, generous spacing and a short hero. `.repeat(2);
    const body = (n: number) =>
      JSON.stringify({
        items: ids.map((id) => ({ id, why: `why ${id} ${n}`, step: `step ${id}`, prompt: `prompt ${id}` })),
        ideas: [1, 2, 3].map((i) => ({ title: `Idea ${i} of run ${n}`, why: "w", step: "s", prompt: "p" })),
        designs: ["https://linear.app", "https://stripe.com"].map((site) => ({ title: `Like ${site}`, inspired_by: site, why: "w", prompt: prompt(site) })),
      });
    const calls: string[] = [];
    let run = 0;
    const f = async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url === MODEL_URL) return new Response(JSON.stringify({ choices: [{ message: { content: body(++run) } }] }), { status: 200 });
      // the design references: their sites answer
      expect(init?.method).toBe("GET");
      return new Response("<html></html>", { status: 200 });
    };
    const first = (await (await post(s.env, me.bearer, DIGEST, f)).json()) as any;
    expect(first).toMatchObject({
      source: "model",
      total: 5,
      items: [{ id: "test-keys-live", why: "why test-keys-live 1", step: "step test-keys-live", prompt: "prompt test-keys-live" }],
      locked: 4,
      locked_ids: ids.slice(1),
      ideas: [],
      designs: [],
      ideas_locked: 3,
      designs_locked: 2,
      cached_at: null,
      upgrade_url: "https://genclass.dev/account/billing?plan=solo-dev&from=cli",
      upgrade_plan: { name: "Solo Dev", price: "$25 / month", trial_days: 7 },
      remaining_today: 2,
      limited: false,
    });
    // what Free does not see is counted, never sent
    expect(JSON.stringify(first)).not.toMatch(/Idea \d|Redesign|linear\.app|stripe\.com|why text-without-js/);
    // one model request, and each design's site checked once
    expect(calls).toEqual([MODEL_URL, "https://linear.app", "https://stripe.com"]);
    const made = now().toISOString();
    // later, with other failed checks, and the same site written another way: the same answer, no new run
    advance(3_600_000);
    for (const site of ["https://polarparts.example", "https://PolarParts.example/"]) {
      const again = (await (await post(s.env, me.bearer, { ...DIGEST, app: { ...DIGEST.app, site }, checks: DIGEST.checks.slice(0, 2) }, f)).json()) as any;
      expect(again).toMatchObject({ source: "model", total: 5, items: [{ id: "test-keys-live", why: "why test-keys-live 1" }], locked: 4, ideas_locked: 3, designs_locked: 2, cached_at: made, remaining_today: 2 });
    }
    expect(calls).toHaveLength(3);
    expect(s.sql.rows("SELECT runs FROM suggest_usage WHERE account_id NOT LIKE 'server:%'")).toEqual([{ runs: 1 }]);
    // an app without a site is kept under its name; another app is another answer
    const other = (await (await post(s.env, me.bearer, { ...DIGEST, app: { ...DIGEST.app, site: null, name: "Other app" } }, f)).json()) as any;
    expect([other.cached_at, other.items[0].why]).toEqual([null, "why test-keys-live 2"]);
    expect(s.sql.rows("SELECT COUNT(*) AS n FROM suggest_results WHERE account_id = ?", me.account.id)).toEqual([{ n: 2 }]);
    // one app of the account on Pro: the whole answer, a new run each time, nothing counted or hidden
    const app = await createApp(s.env, me.cookie, "Shop");
    s.sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = 'sub_p', subscription_status = 'active' WHERE id = ?").run(app.id);
    const pro = (await (await post(s.env, me.bearer, DIGEST, f)).json()) as any;
    expect(pro).toMatchObject({ source: "model", plan: { id: "team", name: "Solo Dev" }, total: 5, locked: 0, locked_ids: [], ideas_locked: 0, designs_locked: 0, cached_at: null, upgrade_url: null, remaining_today: 27 });
    expect(pro.items.map((i: any) => i.id)).toEqual(ids);
    expect(pro.items[0].why).toBe("why test-keys-live 3");
    expect(pro.ideas).toEqual([1, 2, 3].map((i) => ({ title: `Idea ${i} of run 3`, why: "w", step: "s", prompt: "p" })));
    expect(pro.designs).toEqual(["https://linear.app", "https://stripe.com"].map((site) => ({ title: `Like ${site}`, inspired_by: site, why: "w", prompt: prompt(site).trim() })));
    // the kept answer is the newest
    const kept = await lastAnswer(s.sql.api, me.account.id, await appKey(readDigest(DIGEST) as any));
    expect(kept).toMatchObject({ created: now().toISOString(), source: "model", ideas: pro.ideas, designs: pro.designs });
  });

  it("the model is asked with no failed checks when the app has a site or says what it is about; never with neither", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    const model = fakeModel(JSON.stringify({ items: [], ideas: [{ title: "Add a pricing page", why: "w", step: "s", prompt: "p" }], designs: [] }));
    const none = (await (await post(s.env, me.bearer, { app: { name: "bare" }, checks: [] }, model.fetch)).json()) as any;
    expect([none.source, none.total, none.ideas_locked]).toEqual(["checks", 0, 0]);
    expect(model.calls).toEqual([]);
    const about = "Polar Parts sells spare parts for snow machines. " + "x".repeat(400);
    for (const app of [{ name: "with-about", about }, { name: "with-site", site: "https://withsite.example" }]) {
      const j = (await (await post(s.env, me.bearer, { app, checks: [], passed: 20 }, model.fetch)).json()) as any;
      expect([j.source, j.total, j.items, j.locked, j.ideas, j.ideas_locked, j.upgrade_url], app.name).toEqual(["model", 0, [], 0, [], 1, "https://genclass.dev/account/billing?plan=solo-dev&from=cli"]);
    }
    expect(model.calls).toHaveLength(2);
    // what the site says it is about goes to the model cut to 300 characters
    const sent = JSON.parse(model.calls[0]!.body.messages[1].content);
    expect(sent.app.about).toBe(about.slice(0, 300));
    expect(sent.failed).toEqual([]);
  });

  it("on a database without the table of migration 0019 nothing is kept: the answer comes all the same, from the model each time", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    s.sql.db.exec("DROP TABLE suggest_results");
    const model = fakeModel(answer(DIGEST.checks.map((c) => ({ id: c.id }))));
    for (const n of [1, 2]) {
      const j = (await (await post(s.env, me.bearer, DIGEST, model.fetch)).json()) as any;
      expect([j.source, j.cached_at, j.items.length, j.remaining_today], String(n)).toEqual(["model", null, 1, 3 - n]);
    }
    expect(model.calls).toHaveLength(2);
    // and a kept answer that cannot be read is no answer: the model is asked again
    const t = setup({ OPENAI_API_KEY: KEY });
    const you = await cliUser(t.env);
    t.sql.db.prepare("INSERT INTO suggest_results (account_id, app_key, created, body) VALUES (?, ?, ?, ?)").run(you.account.id, await appKey(readDigest(DIGEST) as any), now().toISOString(), "{not json");
    expect(await lastAnswer(t.sql.api, you.account.id, await appKey(readDigest(DIGEST) as any))).toBeNull();
    expect(((await (await post(t.env, you.bearer, DIGEST, model.fetch)).json()) as any).cached_at).toBeNull();
    expect(model.calls).toHaveLength(3);
    // keepAnswer on a database without the table changes nothing and throws nothing
    await expect(keepAnswer(s.sql.api, me.account.id, "k", { source: "model", items: [], ideas: [], designs: [] }, now())).resolves.toBeUndefined();
  });
});

describe("genclass command on version 9's plans (Free without visitor analytics or fix prompts): GET /api/cli/app (src/cli.ts)", () => {
  it("a CLI session reads its own app's dashboard, cut by the plan like the browser's; one approved before the approval page said so signs in again", async () => {
    const { env, sql } = setup();
    setNow(new Date(Date.parse(CLI_DASHBOARD_FROM) + 3_600_000));
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    await sendBatch(env, app.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("duplicate", "/checkout")]);
    const path = `/api/cli/app?id=${app.id}&range=7d`;
    expect((await call(env, "GET", path, { origin: null })).status).toBe(401);
    expect((await call(env, "POST", path, { bearer: me.bearer, origin: null })).status).toBe(405);
    const r = await call(env, "GET", path, { bearer: me.bearer, origin: null });
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect([j.name, j.token, j.range]).toEqual(["Shop", app.token, "7d"]);
    expect(j.dashboard_url).toBe(`https://genclass.dev/account/apps/${app.id}`);
    // Free sees every problem since plans.json version 9 (the owner, 2026-11-29): the lists, pages and latest events,
    // as the browser's dashboard shows them
    expect(j.totals.detections).toBe(1);
    expect(j.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 1 }]);
    expect(j.recent.length).toBeGreaterThan(0);
    expect(j.locked.problems).toBeUndefined();
    // ...without how to fix them (the owner, 2026-11-30): the command is told which plan has the fix prompts
    expect(j.locked.prompts).toMatchObject({ plan: "Solo Dev", trial_days: 7 });
    // nothing a page typed, and no session of the account
    expect(JSON.stringify(j)).not.toContain("SECRET PAGE TEXT");
    expect(JSON.stringify(j)).not.toContain(me.bearer);
    // the Free plan has no visitor analytics: left out here as on the dashboard, with the plan that shows them
    expect(j.locked.analytics).toEqual({ plan: "Solo Dev", upgrade_url: "https://genclass.dev/account/billing" });
    expect(j.visits).toEqual({ sessions: 0, pages: 0, bounces: 0, entry: [], exit: [] });
    // the app on Pro: the same request answers in full
    sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = 'sub_p', subscription_status = 'active' WHERE id = ?").run(app.id);
    const full = (await (await call(env, "GET", path, { bearer: me.bearer, origin: null })).json()) as any;
    expect(full.locked).toBeUndefined();
    expect(full.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 1 }]);
    expect(full.recent.length).toBeGreaterThan(0);
    expect(full.recent.length).toBeLessThanOrEqual(50);
    expect(full.typeSeries.some((b: any) => b.counts.duplicate === 1)).toBe(true);
    expect(full.plan).toEqual({ id: "team", name: "Solo Dev", source: "paid" });
    sql.db.prepare("UPDATE projects SET plan = NULL, stripe_mode = NULL, subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(app.id);
    // a range the plan does not show is answered with one it does
    expect(((await (await call(env, "GET", `/api/cli/app?id=${app.id}&range=1y`, { bearer: me.bearer, origin: null })).json()) as any).range).not.toBe("1y");
    // the browser session of the account reads the same
    expect((await call(env, "GET", path, { cookie: me.cookie, origin: null })).status).toBe(200);
    // another account's command line gets nothing, and an id that is no app's is the same answer
    const other = await cliUser(env, "bob@example.com");
    expect((await call(env, "GET", path, { bearer: other.bearer, origin: null })).status).toBe(404);
    expect((await call(env, "GET", "/api/cli/app?id=nope", { bearer: me.bearer, origin: null })).status).toBe(404);
    // a session approved while the page still said "It cannot read your apps' stats" is told to sign in again
    sql.db.exec(`UPDATE auth_sessions SET created = '${new Date(Date.parse(CLI_DASHBOARD_FROM) - 1000).toISOString()}' WHERE kind = 'cli'`);
    const old = await call(env, "GET", path, { bearer: me.bearer, origin: null });
    expect(old.status).toBe(403);
    expect(await old.json()).toMatchObject({ ok: false, reauth: true });
    // and the route the dashboard page reads is still the browser's only
    expect((await call(env, "GET", `/api/account/projects/${app.id}/stats`, { bearer: me.bearer, origin: null })).status).toBe(403);
  });
});
