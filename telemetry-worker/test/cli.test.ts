// The `genclass` command's routes (src/cli.ts, src/suggest.ts): the account's overview, what the GitHub App is doing
// on one repository, and the suggestions plan (the model, the plan's numbers, what is never stored). The plans are
// billing/plans.json's (version 10 since 2026-12-04: Free has 30 runs a day, every item shown, visitor analytics and
// fix prompts); a plan that shows part of the answer or cuts the dashboard runs on version 9's plans in
// test/cli-v9.test.ts.
import { beforeEach, describe, expect, it } from "vitest";
import { appKey, askModel, byWeight, DEFAULT_MODEL, designsFromAnswer, ideasFromAnswer, liveDesigns, MAX_DESIGNS, MAX_IDEAS, MODEL_URL, MODELS_URL, planFromAnswer, readDigest, resetStandIns, siteAddress, standIn, suggestionLimits } from "../src/suggest.js";
import { FREE, PLANS } from "../src/plans.js";
import { CLI_DASHBOARD_FROM } from "../src/cli.js";
import { evidenceOf } from "../src/evidence.js";
import { advance, asking, call, cliToken, createApp, detection, now, resetClock, sendBatch, setNow, setPlan, setup, signedIn } from "./account-helpers.js";
import { APP_ID, fakeGithub, githubSetup, INSTALLATION, OWNER, REPO } from "./github-helpers.js";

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

describe("genclass command: GET /api/cli/overview (src/cli.ts)", () => {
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
    // Free is shown every item of the suggestions since plans.json version 10 (one from 2026-11-12 until then), with
    // plans.json's runs a day
    expect(j.suggestions).toEqual({ per_day: FREE.suggestions!.per_day, shown: null, used_today: 0, model: false });
    expect(FREE.suggestions!.per_day).toBe(30);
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
      price: "$250 / year or $25 / month",
      summary: teamPlan.summary,
      features: teamPlan.features.filter((f) => f.available && !/^Everything in /.test(f.text)).map((f) => f.text).slice(0, 12),
      // Pro is the account's (plans.json version 5), bought on the plan page of its first app on Free
      checkout_url: `https://genclass.dev/account/billing?project=${app.id}&from=cli`,
      // an account that has never had a subscription starts with Pro's 7 days free (src/billing.ts trialFor)
      trial_days: 7,
      // Pro is flat for the account since version 7, not sold by units of apps
      apps_per_unit: null,
      // Free's limits in numbers: since version 10, 3 apps, 90 days, every item shown and no live-fix cap (plans.json's)
      free: { name: "Free", apps: FREE.limits.apps, history_days: FREE.limits.history_days, suggestions_shown: null, live_fixes: null },
    });
    expect([FREE.limits.apps, FREE.limits.history_days, FREE.limits.live_fixes_per_month]).toEqual([3, 90, null]);
    // each app says its plan, whether its plan was chosen, and its plan page: since version 10 an app Free covers has
    // what Pro had, so it counts as chosen and the command never stops on its plan page (src/cli.ts withPlans; the
    // column's own path is test/cli-v9.test.ts)
    expect(offered.projects[0]).toMatchObject({ plan: { id: "free", name: "Free", source: null }, needs_plan: false, plan_chosen: true, plan_url: `https://genclass.dev/account/billing?project=${app.id}` });
    sql.db.prepare("UPDATE projects SET plan_chosen = '2026-11-12T00:00:00.000Z' WHERE id = ?").run(app.id);
    expect(((await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).projects[0].plan_chosen).toBe(true);
    // the app on a subscription of its own (version 4: it gives the account Pro): nothing left to offer
    sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = 'sub_x', subscription_status = 'active' WHERE id = ?").run(app.id);
    expect(((await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).offer).toBeNull();
    // its subscription ends: the app is on Free again and offered Pro, without a second trial (one per account)
    sql.db.prepare("UPDATE projects SET plan = NULL, stripe_mode = NULL, subscription_status = 'canceled' WHERE id = ?").run(app.id);
    expect(((await (await call(selling, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).offer).toMatchObject({ plan: { name: "Solo Dev" }, trial_days: null });
    sql.db.prepare("UPDATE projects SET plan = NULL, stripe_mode = NULL, subscription_id = NULL, subscription_status = NULL WHERE id = ?").run(app.id);
    // Solo Dev's own lines since version 10: more apps and history (visitor analytics are Free's now)
    expect(offered.offer.features).toContain("Up to 10 apps");
    expect(offered.offer.features).not.toContain("Visitor analytics");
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
    // Solo Dev's runs a day: plans.json's, 60 since version 10
    expect(team.suggestions).toEqual({ per_day: teamPlan.suggestions!.per_day, shown: null, used_today: 0, model: true });
    expect(teamPlan.suggestions!.per_day).toBe(60);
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

  it("a server without the GitHub App says so, and every plan in plans.json has its numbers", async () => {
    const { env } = setup();
    const me = await cliUser(env);
    const j = (await (await call(env, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any;
    expect(j.github).toEqual({ app: false, install_url: null, connect_url: null });
    // plans.json version 10: every plan one tier up, each shown every item
    expect(PLANS.map((p) => [p.id, suggestionLimits(p)])).toEqual([
      ["free", { per_day: 30, shown: null }],
      ["team", { per_day: 60, shown: null }],
      ["business", { per_day: 100, shown: null }],
      ["enterprise", { per_day: 100, shown: null }],
    ]);
    // a plan that leaves the numbers out gets 3 runs a day and 3 items (Free's numbers before 2026-11-12)
    expect(suggestionLimits({ ...PLANS[0]!, suggestions: undefined })).toEqual({ per_day: 3, shown: 3 });
  });
});

describe("genclass command: GET /api/cli/github (src/cli.ts, src/github/http.ts repoStatusForAccount)", () => {
  const cookieOf = (r: Response, name: string) => r.headers.getSetCookie().find((x) => x.startsWith(`${name}=`))!.split(";")[0]!;
  /** GitHub's view of the person, then Connect GitHub in the browser session. */
  async function connect(env: Parameters<typeof call>[0], cookie: string, repos: Record<string, unknown>[]) {
    const gh = fakeGithub();
    gh.user.installations = [{ id: INSTALLATION, app_id: Number(APP_ID), account: OWNER, repository_selection: "selected", suspended_at: null }];
    gh.user.repositories.set(INSTALLATION, repos);
    const start = await call(env, "GET", "/github/connect", { cookie, origin: null });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const back = await call(env, "GET", `/github/callback?code=good-code&state=${encodeURIComponent(state)}`, { cookie: `${cookie}; ${cookieOf(start, "gc_oauth_ghapp")}`, origin: null, fetch: gh.fetch });
    expect(back.status).toBe(302);
    return gh;
  }
  const can = { admin: false, push: true, pull: true };
  const REPOS = [
    { id: REPO.id, full_name: REPO.full_name, private: false, default_branch: "main", permissions: can },
    { id: 7002, full_name: "acme/vault", private: true, default_branch: "main", permissions: can },
  ];
  const URLS = { connect_url: "https://genclass.dev/github/connect", install_url: "https://genclass.dev/github/install" };
  const UNKNOWN = { known: false, installed: null, evidence: false, prs: 0, last: null, private: false, needs_plan: false, paused: false, ...URLS };

  it("says nothing about a repository until GitHub has told this account it can reach it", async () => {
    const { env, sql } = githubSetup();
    const me = await cliUser(env);
    const get = async (repo: string, bearer = me.bearer) => call(env, "GET", `/api/cli/github?repo=${encodeURIComponent(repo)}`, { bearer, origin: null });
    expect((await call(env, "GET", "/api/cli/github?repo=acme/shop", { origin: null })).status).toBe(401);
    for (const bad of ["", "acme", "acme/shop/x", "acme/..", "https://github.com/acme/shop", "a b/c"]) expect((await get(bad)).status, bad).toBe(400);
    // the app has done things on the repository, and this account has no answer from GitHub: nothing of it is said
    const iso = now().toISOString();
    sql.db.prepare("INSERT INTO github_repo_facts (repo_id, installation_id, evidence, updated) VALUES (?, ?, ?, ?)").run(REPO.id, INSTALLATION, iso, iso);
    for (const [n, reviews] of [[1, 2], [2, 1], [3, 0]]) sql.db.prepare("INSERT INTO github_prs (repo_id, number, installation_id, reviews, updated) VALUES (?, ?, ?, ?, ?)").run(REPO.id, n!, INSTALLATION, reviews!, iso);
    expect(await (await get("acme/shop")).json()).toEqual({ repo: "acme/shop", ...UNKNOWN });

    // after Connect: what the app is doing there, whatever the case of the name typed
    await connect(env, me.cookie, REPOS);
    expect(await (await get("Acme/Shop")).json()).toEqual({ repo: "acme/shop", known: true, installed: true, evidence: true, prs: 2, last: iso, private: false, needs_plan: false, paused: false, ...URLS });
    // a private repository on an installation without a plan is not reviewed
    expect(await (await get("acme/vault")).json()).toMatchObject({ known: true, installed: true, evidence: false, private: true, needs_plan: true });
    // GitHub's answer does not list it: the app is not on it
    expect(await (await get("acme/other")).json()).toEqual({ repo: "acme/other", ...UNKNOWN, known: true, installed: false });
    // paused on the account page
    expect((await call(env, "POST", `/api/account/github/repos/${REPO.id}`, { cookie: me.cookie, body: { paused: true } })).status).toBe(200);
    expect(await (await get("acme/shop")).json()).toMatchObject({ paused: true });
    // another account has no answer of its own, and learns nothing
    const eve = await cliUser(env, "eve@example.com");
    expect(await (await get("acme/shop", eve.bearer)).json()).toEqual({ repo: "acme/shop", ...UNKNOWN });
    // the answer runs out after 30 minutes
    advance(31 * 60_000);
    expect(await (await get("acme/shop")).json()).toEqual({ repo: "acme/shop", ...UNKNOWN });
  });

  it("an answer cut at 300 repositories does not say a repository it leaves out has no app; a server without the app knows nothing", async () => {
    const { env, sql } = githubSetup();
    const me = await cliUser(env);
    await connect(env, me.cookie, REPOS);
    const row = sql.rows("SELECT id, data FROM challenges WHERE kind = 'ghapp:grant'")[0]!;
    sql.db.prepare("UPDATE challenges SET data = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(String(row.data)), more: true }), row.id as string);
    expect(await (await call(env, "GET", "/api/cli/github?repo=acme/other", { bearer: me.bearer, origin: null })).json()).toMatchObject({ known: false, installed: null });
    expect(await (await call(env, "GET", "/api/cli/github?repo=acme/shop", { bearer: me.bearer, origin: null })).json()).toMatchObject({ known: true, installed: true });
    const bare = setup();
    const you = await cliUser(bare.env);
    expect(await (await call(bare.env, "GET", "/api/cli/github?repo=acme/shop", { bearer: you.bearer, origin: null })).json()).toMatchObject({ known: false, installed: null, connect_url: null, install_url: null });
  });
});

describe("genclass command: POST /api/cli/suggest (src/suggest.ts header)", () => {
  const post = (env: Parameters<typeof call>[0], bearer: string, body: unknown, f?: (url: string, init?: RequestInit) => Promise<Response>) => call(env, "POST", "/api/cli/suggest", { bearer, body, origin: null, fetch: f as never });

  it("takes the CLI's session and a digest of failed checks, and nothing else", async () => {
    const { env } = setup();
    const me = await cliUser(env);
    expect((await call(env, "POST", "/api/cli/suggest", { body: DIGEST, origin: null })).status).toBe(401);
    // a browser session cannot spend an account's runs
    const web = await call(env, "POST", "/api/cli/suggest", { cookie: me.cookie, body: DIGEST });
    expect(web.status).toBe(403);
    expect((await call(env, "GET", "/api/cli/suggest", { bearer: me.bearer, origin: null })).status).toBe(405);
    expect((await call(env, "POST", "/api/cli/suggest", { bearer: me.bearer, body: "checks=1", headers: { "content-type": "text/plain" }, origin: null })).status).toBe(415);
    for (const [body, why] of [
      [{}, "checks must be a list"],
      [{ checks: "x" }, "checks must be a list"],
      [{ checks: [{ id: "Bad Id" }] }, "every check needs an id"],
      [{ checks: [check("a", 1), check("a", 2)] }, "listed twice"],
      [{ checks: Array.from({ length: 61 }, (_, i) => check(`c${i}`, 1)) }, "at most 60 checks"],
    ] as const) {
      const r = await post(env, me.bearer, body);
      expect(r.status, why).toBe(400);
      expect(((await r.json()) as any).error, why).toContain(why);
    }
    expect((await post(env, me.bearer, { ...DIGEST, checks: [check("big", 1, { title: "x".repeat(70_000) })] })).status).toBe(413);
  });

  it("without a model the plan is the checks by weight; since plans.json version 10 Free is shown all of it (one item before: test/cli-v9.test.ts)", async () => {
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
      items: ["text-without-js", "test-keys-live", "description", "canonical", "llms-txt"].map((id) => ({ id, why: null, step: null, prompt: null })),
      locked: 0,
      locked_ids: [],
      ideas: [],
      designs: [],
      ideas_locked: 0,
      designs_locked: 0,
      cached_at: null,
      // nothing left out, so no plan page to start; the paid plan the command names is still said
      upgrade_url: null,
      upgrade_plan: { name: "Solo Dev", price: "$250 / year or $25 / month", trial_days: 7 },
      remaining_today: FREE.suggestions!.per_day,
      limited: false,
    });
    // no model was asked, no run was counted and nothing was kept
    expect(model.calls).toEqual([]);
    expect(sql.rows("SELECT * FROM suggest_usage")).toEqual([]);
    expect(sql.rows("SELECT * FROM suggest_results")).toEqual([]);
    // nothing failed and nothing to go on (no site, no about): an empty plan, and still no model
    expect(await (await post({ ...env, OPENAI_API_KEY: KEY }, me.bearer, { ...DIGEST, app: { name: "polar-parts" }, checks: [] }, model.fetch)).json()).toMatchObject({ source: "checks", total: 0, items: [], locked: 0 });
    expect(model.calls).toEqual([]);
  });

  it("with a model: it orders and explains, only the ids that were sent come back, cleaned, and the key goes nowhere but the model", async () => {
    const s = setup({ OPENAI_API_KEY: ` ${KEY}\n` });
    const me = await cliUser(s.env);
    setPlan(s.sql, me.account.id, "free", { comp_until: FUTURE(), comp_plan: "team" });
    // the model reorders, repeats one id, invents another, and writes control characters and an escape sequence
    const model = fakeModel(
      answer([
        { id: "test-keys-live", why: "Nobody can pay:\u001b[31m the site uses a test key.\n\nSecond line." },
        { id: "invented-finding", why: "not a check" },
        { id: "text-without-js" },
        { id: "test-keys-live", why: "again" },
        { id: "description", prompt: "p".repeat(2000) },
      ]),
    );
    const r = await post(s.env, me.bearer, { ...DIGEST, extra: "dropped", app: { ...DIGEST.app, secret: "dropped-too" }, checks: DIGEST.checks.map((c) => ({ ...c, source: "x".repeat(50) })) }, model.fetch);
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(j.source).toBe("model");
    expect(j.items.map((i: any) => i.id)).toEqual(["test-keys-live", "text-without-js", "description", "canonical", "llms-txt"]);
    expect(j.items[0]).toEqual({ id: "test-keys-live", why: "Nobody can pay: [31m the site uses a test key. Second line.", step: "step test-keys-live", prompt: "prompt test-keys-live" });
    expect(j.items[2].prompt).toHaveLength(900);
    // what the model left out follows in weight order, with no text
    expect(j.items.slice(3)).toEqual([{ id: "canonical", why: null, step: null, prompt: null }, { id: "llms-txt", why: null, step: null, prompt: null }]);
    expect(JSON.stringify(j)).not.toMatch(/invented-finding|\u001b/);
    // one of Solo Dev's runs a day (plans.json's: 60 since version 10)
    expect([j.total, j.locked, j.remaining_today, j.limited]).toEqual([5, 0, PLANS.find((p) => p.id === "team")!.suggestions!.per_day - 1, false]);
    // one request, to the model's API, with the key (trimmed) and the default model
    expect(model.calls).toHaveLength(1);
    const sent = model.calls[0]!;
    expect(sent.url).toBe(MODEL_URL);
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent.body.model).toBe(DEFAULT_MODEL);
    expect(sent.body.response_format.json_schema.strict).toBe(true);
    // the model got the digest and nothing the digest does not hold
    const user = JSON.parse(sent.body.messages[1].content);
    // the digest's app has what its site says it is about since 2026-11-12 (none was sent here)
    expect(user).toEqual({ app: { ...DIGEST.app, about: null }, passed: 17, not_checked: 2, failed: DIGEST.checks });
    expect(JSON.stringify(sent.body)).not.toMatch(/dropped|xxxxxxxxxx/);
    // the answer asks for the checks, the model's ideas and the website designs
    expect(sent.body.response_format.json_schema.schema.required).toEqual(["items", "ideas", "designs"]);
    // the key is in no answer and no table, and nothing of the digest is stored
    expect(JSON.stringify(j)).not.toContain(KEY);
    const tables = s.sql.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => String(t.name));
    const dump = JSON.stringify(tables.map((t) => s.sql.rows(`SELECT * FROM "${t}"`)));
    expect(dump).not.toMatch(/sk-test-model|polar-parts|polarparts|evidence for/);
    // the answer is kept, one row for the account and the app (suggest_results, migration 0019), under a hash of the
    // site: the model's text as it was sent back, and nothing else; no other table holds any of it
    const kept = s.sql.rows("SELECT account_id, app_key, created, body FROM suggest_results");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ account_id: me.account.id, app_key: await appKey(readDigest(DIGEST) as any), created: now().toISOString() });
    expect(String(kept[0]!.app_key)).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(String(kept[0]!.body))).toEqual({ source: "model", items: j.items, ideas: [], designs: [] });
    const rest = JSON.stringify(tables.filter((t) => t !== "suggest_results").map((t) => s.sql.rows(`SELECT * FROM "${t}"`)));
    expect(rest).not.toMatch(/Nobody can pay|text-without-js/);
    expect(s.sql.rows("SELECT account_id, day, runs FROM suggest_usage WHERE account_id NOT LIKE 'server:%'")).toEqual([{ account_id: me.account.id, day: now().toISOString().slice(0, 10), runs: 1 }]);
    // another model, when the server names one
    const other = fakeModel(answer(DIGEST.checks.map((c) => ({ id: c.id }))));
    await post({ ...s.env, SUGGEST_MODEL: "gpt-5.1" }, me.bearer, DIGEST, other.fetch);
    expect(other.calls[0]!.body.model).toBe("gpt-5.1");
    await post({ ...s.env, SUGGEST_MODEL: "not a model name!" }, me.bearer, DIGEST, other.fetch);
    expect(other.calls[1]!.body.model).toBe(DEFAULT_MODEL);
    // a plan that shows everything asks the model each time; the next answer replaces the kept one
    expect(s.sql.rows("SELECT COUNT(*) AS n FROM suggest_results")).toEqual([{ n: 1 }]);
    expect(JSON.parse(String(s.sql.rows("SELECT body FROM suggest_results")[0]!.body)).items[0].why).toBe("why canonical");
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
      // Free is shown the model's ideas since plans.json version 10 (every item; version 9's one item: test/cli-v9.test.ts)
      expect([j.source, j.total, j.items, j.locked, j.ideas, j.ideas_locked, j.upgrade_url], app.name).toEqual(["model", 0, [], 0, [{ title: "Add a pricing page", why: "w", step: "s", prompt: "p" }], 0, null]);
    }
    expect(model.calls).toHaveLength(2);
    // what the site says it is about goes to the model cut to 300 characters
    const sent = JSON.parse(model.calls[0]!.body.messages[1].content);
    expect(sent.app.about).toBe(about.slice(0, 300));
    expect(sent.failed).toEqual([]);
  });

  it("deleting the account deletes its kept answers and its counts, and no one else's", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    const eve = await cliUser(s.env, "eve@example.com");
    const model = fakeModel(answer(DIGEST.checks.map((c) => ({ id: c.id }))));
    for (const u of [me, eve]) expect((await post(s.env, u.bearer, DIGEST, model.fetch)).status).toBe(200);
    expect(s.sql.rows("SELECT COUNT(*) AS n FROM suggest_results")).toEqual([{ n: 2 }]);
    expect((await call(s.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: me.cookie })).status).toBe(204);
    expect(s.sql.rows("SELECT account_id FROM suggest_results")).toEqual([{ account_id: eve.account.id }]);
    expect(s.sql.rows("SELECT account_id FROM suggest_usage WHERE account_id NOT LIKE 'server:%'")).toEqual([{ account_id: eve.account.id }]);
  });

  it("a model that fails, is slow, or answers something else gives the checks' own order, never an error", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    setPlan(s.sql, me.account.id, "free", { comp_until: FUTURE(), comp_plan: "team" });
    const weights = ["text-without-js", "test-keys-live", "description", "canonical", "llms-txt"];
    const cases: [string, (url: string, init?: RequestInit) => Promise<Response>][] = [
      ["HTTP 500", fakeModel("", 500).fetch],
      ["HTTP 401", fakeModel("", 401).fetch],
      ["not JSON", fakeModel("Sure! Here is your plan").fetch],
      ["JSON of another shape", fakeModel(JSON.stringify({ plan: [] })).fetch],
      ["fewer than half of the checks", fakeModel(answer([{ id: "canonical" }, { id: "nope" }])).fetch],
      ["a thrown request", async () => Promise.reject(new Error("network down"))],
      ["a timeout", async () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }))],
    ];
    for (const [name, f] of cases) {
      const r = await post(s.env, me.bearer, DIGEST, f);
      expect(r.status, name).toBe(200);
      const j = (await r.json()) as any;
      expect(j.source, name).toBe("checks");
      expect(j.items.map((i: any) => i.id), name).toEqual(weights);
    }
  });

  it("on a database without the table of migration 0015 there is no count, so no model, and still an answer", async () => {
    const s = setup({ OPENAI_API_KEY: KEY });
    const me = await cliUser(s.env);
    s.sql.db.exec("DROP TABLE suggest_usage");
    const model = fakeModel(answer(DIGEST.checks.map((c) => ({ id: c.id }))));
    const j = (await (await post(s.env, me.bearer, DIGEST, model.fetch)).json()) as any;
    expect([j.source, j.limited, j.total]).toEqual(["checks", false, 5]);
    expect(model.calls).toEqual([]);
    expect(((await (await call(s.env, "GET", "/api/cli/overview", { bearer: me.bearer, origin: null })).json()) as any).suggestions.used_today).toBe(0);
  });
});

describe("genclass command: GET /api/cli/app (src/cli.ts)", () => {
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
    // Free sees every problem (plans.json version 9, the owner, 2026-11-29): the lists, pages and latest events, as the
    // browser's dashboard shows them; since version 10 (2026-12-04) with how to fix them and the visitor analytics too,
    // so nothing is left out (a plan without them: test/cli-v9.test.ts)
    expect(FREE.entitlements).toMatchObject({ problems: true, prompts: true, analytics: true });
    expect(j.plan).toEqual({ id: "free", name: "Free", source: null });
    expect(j.totals.detections).toBe(1);
    expect(j.breakdowns.detect_issue).toEqual([{ key: "duplicate\t/checkout", count: 1 }]);
    expect(j.recent.length).toBeGreaterThan(0);
    expect(j.typeSeries.some((b: any) => b.counts.duplicate === 1)).toBe(true);
    expect(j.locked).toBeUndefined();
    // nothing a page typed, and no session of the account
    expect(JSON.stringify(j)).not.toContain("SECRET PAGE TEXT");
    expect(JSON.stringify(j)).not.toContain(me.bearer);
    // the app on Solo Dev: the same request answers in full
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

describe("genclass command: GET /api/cli/app and the app's recordings", () => {
  it("says how many problems only recordings show, as the dashboard counts them; leaves it out when they cannot be read", async () => {
    const { env, sql } = setup();
    setNow(new Date(Date.parse(CLI_DASHBOARD_FROM) + 3_600_000));
    const me = await cliUser(env);
    const app = await createApp(env, me.cookie, "Shop");
    await sendBatch(env, app.token, [{ t: "session", host: "shop.example", route: "/" }]);
    const ask = async (range = "7d") => (await (await call(env, "GET", `/api/cli/app?id=${app.id}&range=${range}`, { bearer: me.bearer, origin: null })).json()) as any;
    expect((await ask()).recorded).toBe(0);
    const put = async (rec: string, hoursAgo: number, errors: [string, string][]) => {
      const at = new Date(now().getTime() - hoursAgo * 3_600_000).toISOString();
      const story = { v: 2, chunks: 1, ms: 20_000, pages: [{ i: 0, t: 0, ms: 20_000, route: errors[0]![0] }], steps: [], clicks: [], problems: errors.map(([r, s], i) => ({ t: 12_000 + i, p: 0, r, k: "error", s, n: 1 })) };
      await env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, ?, '2026-11', ?, ?, 'desktop', 20000, 1, 1)").bind(app.token, rec, at, at).run();
      await env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").bind(app.token, rec, at, at, JSON.stringify(story)).run();
    };
    await put("00000000000000aa", 1, [["/checkout", "TypeError: x"]]);
    await put("00000000000000bb", 72, [["/cart", "TypeError: y"]]);
    // one Cluks looked at and called cosmetic is nothing to fix
    await put("00000000000000cc", 1, [["/about", "TypeError: z"]]);
    const checked = [{ key: "js-error|/about|TypeError: z", verdict: "cosmetic", seen: "Nothing changed.", cost: "", fix: "", visits: 1, of: 3, left: 0, again: 0, recs: [] }];
    await env.DB!.prepare("INSERT INTO cluks_insights (token, made, visits, result) VALUES (?, ?, 3, ?)").bind(app.token, now().toISOString(), JSON.stringify({ v: 3, visits: 3, headline: "", intro: "", suggestions: [], checked })).run();
    const page = (await (await call(env, "GET", `/api/account/projects/${app.id}/cluks/problems?range=7d`, { cookie: me.cookie })).json()) as any;
    expect(page.problems.map((x: any) => [x.kind, x.page, x.impact === "cosmetic"]).sort()).toEqual([["js-error", "/about", true], ["js-error", "/cart", false], ["js-error", "/checkout", false]]);
    const j = await ask();
    expect(j.recorded).toBe(2);
    expect((await ask("24h")).recorded).toBe(1);
    // rage clicks among them are said, so that the command does not count them twice
    expect(j).not.toHaveProperty("recorded_rage");
    const at = now().toISOString();
    const raged = { v: 2, chunks: 1, ms: 20_000, pages: [{ i: 0, t: 0, ms: 20_000, route: "/pricing" }], steps: [], clicks: [{ t: 5_000, p: 0, x: 1, y: 1, w: 1400, k: "k:Buy", g: "button", l: "Buy", r: 1 }], problems: [] };
    await env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, '00000000000000dd', '2026-11', ?, ?, 'desktop', 20000, 1, 5)").bind(app.token, at, at).run();
    await env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, '00000000000000dd', ?, ?, ?)").bind(app.token, at, at, JSON.stringify(raged)).run();
    // listed only once Cluks saw them do nothing, as on the dashboard
    expect(await ask()).not.toHaveProperty("recorded_rage");
    const seen = evidenceOf([{ rec: "00000000000000dd", story: JSON.stringify(raged), last_at: at } as never], now())[0]!;
    const real = { key: seen.key, verdict: "real", seen: "They pressed Buy and nothing happened.", cost: "", fix: "", visits: 1, of: 4, left: 0, again: 0, recs: seen.recs };
    await env.DB!.prepare("UPDATE cluks_insights SET result = ? WHERE token = ?").bind(JSON.stringify({ v: 3, visits: 4, headline: "", intro: "", suggestions: [], checked: [...checked, real] }), app.token).run();
    expect(await ask()).toMatchObject({ recorded: 3, recorded_rage: true });
    // the count and nothing of the recordings themselves
    expect(JSON.stringify(j)).not.toMatch(/TypeError|00000000000000/);
    sql.db.exec("DROP TABLE watch_stories");
    const without = await ask();
    expect(without).not.toHaveProperty("recorded");
    expect(without.name).toBe("Shop");
  });
});

describe("genclass command: the digest and the model's answer (src/suggest.ts)", () => {
  it("readDigest keeps the fields it knows, cut and cleaned, and drops the rest", () => {
    const d = readDigest({
      app: { name: " Polar\u0007 Parts ", framework: 7, site: "https://x.example", payments: "stripe", hosting: null, about: ` Parts for\nsnow machines. ${"a".repeat(400)}`, more: "x" },
      checks: [{ id: "title", area: "launch", title: "t".repeat(300), weight: 99, evidence: ["a".repeat(500), 5, "b\nc", "d", "e"], extra: 1 }, { id: "x", weight: "nope" }],
      passed: 3.5,
      unknown: 9999,
    }) as any;
    // what the site says it is about (its title and description): one line of at most 300 characters
    expect(d.app).toEqual({ name: "Polar Parts", framework: null, site: "https://x.example", payments: "stripe", hosting: null, about: `Parts for snow machines. ${"a".repeat(400)}`.slice(0, 300) });
    expect((readDigest({ checks: [] }) as any).app.about).toBeNull();
    expect(d.checks[0]).toEqual({ id: "title", area: "launch", title: "t".repeat(100), weight: 5, evidence: ["a".repeat(160), "b c"] });
    expect(d.checks[1]).toEqual({ id: "x", area: "other", title: "x", weight: 1, evidence: [] });
    expect([d.passed, d.unknown]).toEqual([0, 500]);
    expect(byWeight(d.checks).map((c: any) => c.id)).toEqual(["title", "x"]);
  });

  it("a key without the configured model: the newest one it has of the same family and tier is asked instead, once found", async () => {
    const list = [
      { id: "gpt-6.1-terra", created: 50 }, { id: "gpt-6.1-sol", created: 49 }, { id: "gpt-6-sol", created: 40 }, { id: "gpt-5.6-sol", created: 30 },
      { id: "gpt-image-2.6-flare", created: 60 }, { id: "ft:gpt-6-sol:acme:x", created: 70 }, { id: "o3", created: 10 },
    ];
    // pure: same family, same tier word, newest; nothing is guessed for a name with no tier or no sibling
    expect(standIn("gpt-6.2-sol", list)).toBe("gpt-6.1-sol");
    expect(standIn("gpt-6.2-terra", list)).toBe("gpt-6.1-terra");
    expect(standIn("gpt-6.2-nova", list)).toBeNull();
    expect(standIn("gpt-6.2", list)).toBeNull();
    expect(standIn("o5-sol", list)).toBeNull();
    expect(standIn("gpt-6.1-sol", [{ id: "gpt-6.1-sol", created: 1 }])).toBeNull();

    const digest = readDigest(DIGEST) as any;
    const calls: { url: string; model?: string; auth: string | null }[] = [];
    const logs: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    const fetch = async (url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers as HeadersInit).get("authorization");
      if (url === MODELS_URL) {
        calls.push({ url, auth });
        return new Response(JSON.stringify({ data: list }), { status: 200 });
      }
      const model = JSON.parse(String(init?.body)).model as string;
      calls.push({ url, model, auth });
      if (model === DEFAULT_MODEL) return new Response(JSON.stringify({ error: { code: "model_not_found", message: `The model \`${model}\` does not exist or you do not have access to it. key sk-proj-abc123` } }), { status: 404 });
      return new Response(JSON.stringify({ choices: [{ message: { content: answer(DIGEST.checks.map((c) => ({ id: c.id }))) } }] }), { status: 200 });
    };
    try {
      const plan = await askModel({ OPENAI_API_KEY: KEY }, fetch, digest, asking());
      expect(plan?.items.map((p) => p.id)).toEqual(DIGEST.checks.map((c) => c.id));
      expect(calls.map((c) => c.model ?? "list")).toEqual([DEFAULT_MODEL, "list", "gpt-6.1-sol"]);
      expect(calls.every((c) => c.auth === `Bearer ${KEY}`)).toBe(true);
      // the next request asks the stand-in straight away: one call
      calls.length = 0;
      expect(await askModel({ OPENAI_API_KEY: KEY }, fetch, digest, asking())).not.toBeNull();
      expect(calls.map((c) => c.model)).toEqual(["gpt-6.1-sol"]);
      // the log says what happened and names models, never the key, a quoted part of one or a fine-tuned id
      const said = logs.join("\n");
      expect(said).toContain("model_not_found");
      expect(said).toContain("asking gpt-6.1-sol in place of gpt-6.2-sol");
      expect(said).toContain("gpt-6.1-terra, gpt-6.1-sol");
      expect(said).not.toContain(KEY);
      expect(said).not.toContain("sk-proj-abc123");
      expect(said).not.toContain("ft:");
      // a key with no sibling at all: no second question, the checks' own order
      resetStandIns();
      calls.length = 0;
      const none = async (url: string, init?: RequestInit) => (url === MODELS_URL ? new Response(JSON.stringify({ data: [{ id: "o3", created: 1 }] }), { status: 200 }) : fetch(url, { ...init, body: JSON.stringify({ model: DEFAULT_MODEL }) }));
      expect(await askModel({ OPENAI_API_KEY: KEY }, none, digest, asking())).toBeNull();
    } finally {
      console.log = log;
    }
  });

  it("planFromAnswer and askModel never let an id through that was not sent", async () => {
    const digest = readDigest(DIGEST) as any;
    expect(planFromAnswer(null, digest)).toBeNull();
    expect(planFromAnswer("x".repeat(200_001), digest)).toBeNull();
    const plan = planFromAnswer(answer([{ id: "llms-txt" }, { id: "__proto__" }, { id: "canonical" }, { id: "description" }]), digest)!;
    expect(plan.map((p) => p.id)).toEqual(["llms-txt", "canonical", "description", "text-without-js", "test-keys-live"]);
    // no key: no request at all
    const model = fakeModel(answer([]));
    expect(await askModel({}, model.fetch, digest, asking())).toBeNull();
    expect(model.calls).toEqual([]);
    // nothing failed: the model is still asked, for its ideas and the designs (the route asks only when the app has a
    // site or says what it is about), and the answer has no items
    expect(await askModel({ OPENAI_API_KEY: KEY }, model.fetch, { ...digest, checks: [] }, asking())).toEqual({ source: "model", items: [], ideas: [], designs: [] });
    expect(model.calls).toHaveLength(1);
    // the ideas and designs never let an id into the checks: an answer whose items fail is no answer at all
    const bad = fakeModel(JSON.stringify({ items: [{ id: "invented" }], ideas: [{ title: "An idea" }], designs: [] }));
    expect(await askModel({ OPENAI_API_KEY: KEY }, bad.fetch, digest, asking())).toBeNull();
  });

  it("the model's ideas: titled, cleaned and cut, at most 20; never measured, kept apart from the checks", () => {
    expect(MAX_IDEAS).toBe(20);
    const raw = [
      { title: " Add a\u0007 pricing page ", why: "w".repeat(600), step: "s".repeat(400), prompt: "p".repeat(1000) },
      { title: "", why: "no title" },
      { why: "no title either" },
      "not an object",
      null,
      ...Array.from({ length: 30 }, (_, i) => ({ title: `Idea ${i}` })),
    ];
    const ideas = ideasFromAnswer(JSON.stringify({ items: [], ideas: raw }));
    expect(ideas).toHaveLength(20);
    expect(ideas[0]).toEqual({ title: "Add a pricing page", why: "w".repeat(500), step: "s".repeat(300), prompt: "p".repeat(900) });
    expect(ideas[1]).toEqual({ title: "Idea 0", why: null, step: null, prompt: null });
    for (const bad of [null, 5, "not json", JSON.stringify({ ideas: "x" }), JSON.stringify(null), "x".repeat(400_001)]) expect(ideasFromAnswer(bad), String(bad).slice(0, 20)).toEqual([]);
  });

  it("the website designs: a real https site that answers, a full prompt, at most 4 and no site twice; anything else is dropped", async () => {
    expect(MAX_DESIGNS).toBe(4);
    // the site a design names: https, a public host name; the address as sent back without a trailing slash
    expect(siteAddress("https://Linear.app/")).toBe("https://linear.app");
    expect(siteAddress("https://www.stripe.com/payments")).toBe("https://www.stripe.com/payments");
    for (const bad of ["http://linear.app", "https://localhost", "https://127.0.0.1", "https://[::1]/", "https://intranet", "https://shop.local", "https://x.internal", "https://a.test", "https://example.com.example", "https://u:p@linear.app", "https://linear.app:8443", "ftp://linear.app", "linear.app", "", 5, null, `https://${"a".repeat(200)}.com`]) {
      expect(siteAddress(bad), String(bad)).toBeNull();
    }
    const long = "A complete prompt for a coding agent that redesigns the site with a wide grid and calm colours.";
    expect(long.length).toBeGreaterThanOrEqual(80);
    const designs = designsFromAnswer(
      JSON.stringify({
        designs: [
          { title: "Calm and wide", inspired_by: "https://linear.app/", why: "w", prompt: `  ${long}\u0007  and more  ` },
          { title: "Short prompt", inspired_by: "https://vercel.com", why: "w", prompt: "too short" },
          { title: "Not https", inspired_by: "http://vercel.com", why: "w", prompt: long },
          { title: "Same site again", inspired_by: "https://linear.app", why: "w", prompt: long },
          { title: "", inspired_by: "https://notion.so", why: "w", prompt: long },
          ...["https://a.example.org", "https://b.example.org", "https://c.example.org", "https://d.example.org"].map((site) => ({ title: site, inspired_by: site, why: null, prompt: long })),
        ],
      }),
    );
    expect(designs.map((d) => d.inspired_by)).toEqual(["https://linear.app", "https://a.example.org", "https://b.example.org", "https://c.example.org"]);
    expect(designs[0]).toEqual({ title: "Calm and wide", inspired_by: "https://linear.app", why: "w", prompt: `${long} and more` });
    expect(designs[1]!.why).toBeNull();
    // the server checks that each site answers: kept unless 404, 410, a server error or no answer (403 still exists)
    const answers: Record<string, number | "throw"> = { "https://linear.app": 200, "https://a.example.org": 403, "https://b.example.org": 404, "https://c.example.org": "throw" };
    const asked: { url: string; method?: string; redirect?: string }[] = [];
    const f = async (url: string, init?: RequestInit) => {
      asked.push({ url, method: init?.method, redirect: init?.redirect });
      const a = answers[url];
      if (a === "throw") throw new Error("no such host");
      return new Response("", { status: a ?? 500 });
    };
    expect((await liveDesigns(f, designs)).map((d) => d.inspired_by)).toEqual(["https://linear.app", "https://a.example.org"]);
    expect(asked).toEqual(designs.map((d) => ({ url: d.inspired_by, method: "GET", redirect: "follow" })));
    for (const status of [410, 500, 503]) {
      answers["https://linear.app"] = status;
      expect((await liveDesigns(f, designs.slice(0, 1))).length, String(status)).toBe(0);
    }
    // through askModel: a design whose site is gone is not in the answer
    const digest = readDigest(DIGEST) as any;
    answers["https://linear.app"] = 200;
    const both = async (url: string, init?: RequestInit) =>
      url === MODEL_URL
        ? new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: DIGEST.checks.map((c) => ({ id: c.id, why: "w", step: "s", prompt: "p" })), ideas: [], designs: [{ title: "Calm", inspired_by: "https://linear.app", why: "w", prompt: long }, { title: "Gone", inspired_by: "https://b.example.org", why: "w", prompt: long }] }) } }] }), { status: 200 })
        : f(url, init);
    const got = await askModel({ OPENAI_API_KEY: KEY }, both, digest, asking());
    expect(got!.designs.map((d) => d.title)).toEqual(["Calm"]);
  });
});
