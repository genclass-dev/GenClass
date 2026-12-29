// The GitHub App's pages and the link between a repository and a GenClass app: the public page, the page after
// installing, "Connect GitHub" (GitHub says who is asking and what they can reach) and the account's settings.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { RETRY_WAIT_MS, RETRY_WITHIN_MS } from "../src/github/http.js";
import { workflowLink, workflowLinkData } from "../src/github/workflow-file.js";
import { handle } from "../src/collector.js";
import { advance, call, cliToken, createApp, now, refusingLimiter, resetClock, setPlan, signedIn } from "./account-helpers.js";
import { APP_ID, CLIENT_ID, deliver, fakeGithub, githubSetup, INSTALLATION, installationCreated, OWNER, pullRequest, REPO, result, SHA1, SHA2, signature, WEBHOOK_SECRET } from "./github-helpers.js";

beforeEach(() => {
  resetClock();
});

const cookieOf = (r: Response, name: string): string | null => {
  const c = r.headers.getSetCookie().find((x) => x.startsWith(`${name}=`));
  return c ? c.split(";")[0]! : null;
};

/** GitHub's view of the person: one installation of this app (two repositories, one they can push to) and another app's. */
function person(gh: ReturnType<typeof fakeGithub>) {
  gh.user.installations = [
    { id: INSTALLATION, app_id: Number(APP_ID), account: OWNER, repository_selection: "selected", suspended_at: null },
    { id: 5555, app_id: 999, account: { id: 9, login: "other", type: "User" }, repository_selection: "all" },
  ];
  gh.user.repositories.set(INSTALLATION, [
    { id: REPO.id, full_name: REPO.full_name, private: false, permissions: { admin: false, push: true, pull: true } },
    { id: 7003, full_name: "acme/docs", private: true, permissions: { admin: false, push: false, pull: true } },
  ]);
  gh.user.repositories.set(5555, [{ id: 1, full_name: "other/secret", private: true, permissions: { admin: true, push: true, pull: true } }]);
}

/** Connect GitHub for a session that is signed in: the start, then GitHub's answer through the callback. */
async function connect(env: Parameters<typeof call>[0], me: { cookie: string }, gh: ReturnType<typeof fakeGithub>) {
  const start = await call(env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const oauth = cookieOf(start, "gc_oauth_ghapp")!;
  const back = await call(env, "GET", `/github/callback?code=good-code&state=${encodeURIComponent(state)}`, { cookie: `${me.cookie}; ${oauth}`, origin: null, fetch: gh.fetch });
  return { back, state, oauth };
}

/** Signed in, with GitHub connected: the session cookie, the account, and the fake GitHub. */
async function connected(email = "ada@example.com", s = githubSetup(), prepared?: ReturnType<typeof fakeGithub>) {
  const gh = prepared ?? fakeGithub();
  if (!prepared) person(gh);
  const me = await signedIn(s.env, email);
  return { ...s, gh, me, ...(await connect(s.env, me, gh)) };
}

/** GitHub's view of the person when the installation is on their own GitHub account (id 77, "ada"). */
function ownAccount(): ReturnType<typeof fakeGithub> {
  const gh = fakeGithub();
  person(gh);
  gh.user.installations[0].account = { id: 77, login: "ada", type: "User" };
  return gh;
}

/** A plan that includes private repositories: GenClass's own grant gives Enterprise. */
const withPrivatePlan = (sql: ReturnType<typeof githubSetup>["sql"], accountId: string): void => setPlan(sql, accountId, "free", { comp_until: new Date(now().getTime() + 86_400_000).toISOString() });

const managerOf = (sql: ReturnType<typeof githubSetup>["sql"]): unknown => sql.rows("SELECT owner FROM github_installations WHERE id = ?", INSTALLATION)[0]!.owner;

/** The same database, counting the statements run on it. */
function counting(db: D1Like) {
  let n = 0;
  const wrap = (s: D1Stmt): D1Stmt => ({
    bind: (...v: unknown[]) => wrap(s.bind(...v)),
    first: <T>() => (n++, s.first<T>()),
    all: <T>() => (n++, s.all<T>()),
    run: () => (n++, s.run()),
  });
  // a batch runs each of its statements through all(), which counts it
  const api: D1Like = { prepare: (sql) => wrap(db.prepare(sql)), batch: (stmts) => db.batch(stmts) };
  return { api, count: () => n };
}

describe("github app: its pages", () => {
  it("/github is public and may be indexed; it says what the app reads, writes and keeps, and where to install it", async () => {
    const { env } = githubSetup();
    const r = await call(env, "GET", "/github", { origin: null });
    expect(r.status).toBe(200);
    expect(r.headers.get("x-robots-tag")).toBe("index, follow");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await r.text();
    expect(html).toContain('<meta name="robots" content="index, follow">');
    // a search result and a link preview say what the page is, under its own address
    const desc = /<meta name="description" content="([^"]+)">/.exec(html)?.[1] ?? "";
    expect(desc).toContain("genclass-dev[bot] GitHub App comments on pull requests");
    expect(desc.length).toBeLessThanOrEqual(160);
    expect(html).toContain('<link rel="canonical" href="https://genclass.dev/github">');
    expect(html).toContain('<meta property="og:title" content="GenClass for GitHub: Catch Timing Bugs in Pull Requests">');
    expect(html).toContain('<meta property="og:image" content="https://genclass.dev/og-dark.jpg?v=3">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    // the worker's other pages stay out of search: no description, no canonical
    const login = await (await call(env, "GET", "/login", { origin: null })).text();
    expect(login).not.toContain('rel="canonical"');
    expect(html).toContain('href="/github/install"');
    expect(html).toContain("genclass-dev[bot] is GenClass's GitHub App.");
    expect(html).toContain("It reads the race files your workflow uploads, never your source code.");
    expect(html).toContain("Not asked for:</b> repository contents");
    expect(html).toContain("<b>Public repositories:</b> free");
    // plans.json version 10: every plan includes private repositories, Free too (a paid plan under version 9: test/github-link-v9.test.ts)
    expect(html).toContain('<b>Private repositories:</b> with any genclass.dev account, Free included (<a href="/account/github">connect it</a>). Without one, a private repository is not read at all.');
    expect(html).toContain("name: genclass-races");
    // nothing else on this worker became indexable
    expect((await call(env, "GET", "/login", { origin: null })).headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const install = await call(env, "GET", "/github/install", { origin: null });
    expect(install.status).toBe(302);
    expect(install.headers.get("location")).toBe("https://github.com/apps/genclass-dev/installations/new");
    expect((await call(env, "POST", "/github", { body: {} })).status).toBe(405);
  });

  it("/github is listed at one address: the same page through another host says noindex", async () => {
    const { env } = githubSetup();
    for (const host of ["genclass-telemetry.example.workers.dev", "www.genclass.dev"]) {
      const r = await handle(new Request(`https://${host}/github`), env, { now });
      expect(r.status, host).toBe(200);
      expect(r.headers.get("x-robots-tag"), host).toBe("noindex, nofollow");
      const html = await r.text();
      expect(html, host).toContain('<meta name="robots" content="noindex, nofollow">');
      expect(html, host).not.toContain('rel="canonical"');
      expect(html, host).toContain("genclass-dev[bot] is GenClass's GitHub App.");
    }
    // a server that runs under another address (AUTH_ORIGIN) lists its own page there
    const own = githubSetup({ AUTH_ORIGIN: "https://races.example.com" });
    const mine = await handle(new Request("https://races.example.com/github"), own.env, { now });
    expect(mine.headers.get("x-robots-tag")).toBe("index, follow");
    expect(await mine.text()).toContain('<link rel="canonical" href="https://races.example.com/github">');
    expect((await handle(new Request("https://genclass.dev/github"), own.env, { now })).headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("an app under another name is shown under that name, and an open server says private repositories are included", async () => {
    const { env } = githubSetup({ GITHUB_APP_SLUG: "acme-genclass", GITHUB_APP_PRIVATE_REPOS: "open" });
    const html = await (await call(env, "GET", "/github", { origin: null })).text();
    expect(html).toContain("acme-genclass[bot] is GenClass's GitHub App.");
    expect(html).toContain("@acme-genclass replay 1");
    expect(html).toContain("included while the app is in beta.");
    expect((await call(env, "GET", "/github/install", { origin: null })).headers.get("location")).toBe("https://github.com/apps/acme-genclass/installations/new");
  });

  it("/github/setup is the same page whatever its address claims: it shows nothing about any installation", async () => {
    const { env, sql } = githubSetup();
    const plain = await (await call(env, "GET", "/github/setup", { origin: null })).text();
    const claimed = await call(env, "GET", `/github/setup?installation_id=${INSTALLATION}&setup_action=install&state=x`, { origin: null });
    expect(claimed.status).toBe(200);
    expect(claimed.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const strip = (h: string) => h.replace(/nonce="[^"]+"/g, "");
    expect(strip(await claimed.text())).toBe(strip(plain));
    expect(plain).toContain("genclass-dev[bot] is installed");
    expect(plain).toContain("npm i -D @genclass/playwright @genclass/runtime");
    expect(plain).not.toContain(String(INSTALLATION));
    expect(sql.rows("SELECT * FROM github_installations")).toEqual([]);
  });

  it("/github/setup is short: one button to continue with GitHub, five lines on what the app does and cannot do, the one step left", async () => {
    const { env, sql } = githubSetup();
    const html = await (await call(env, "GET", `/github/setup?installation_id=${INSTALLATION}&setup_action=install`, { origin: null })).text();
    // the one button: GitHub says who this is, which signs them in and shows their repositories
    expect(html).toContain('<a class="btn green xl" href="/github/connect">Continue with GitHub</a>');
    expect(html).toContain("This signs you in to GenClass with your GitHub account, free, and makes an account if you have none.");
    expect(html).toContain("Your GitHub token is used for that question and not kept.");
    expect(html).toContain('<a href="/login?next=%2Faccount%2Fgithub">sign in to it</a>');
    expect(html).toContain("Reviews need no account.");
    // what installing did, and did not do
    expect(html).toContain("<b>What installing changed:</b> nothing. Nothing is written when the app is installed, and the GenClass runtime is not added to your app or your repositories");
    expect(html).toContain("<b>What it reads:</b> the race files your workflow uploads, never your source code.");
    expect(html).toContain("<b>What it costs:</b> public repositories are free, for every account and organization. Private repositories are free too, once the installation is connected to a genclass.dev account.");
    expect(html).toContain("Uninstalling the app deletes what was kept for it at once.");
    expect(html.match(/<ul class="facts">/g)!.length).toBeGreaterThanOrEqual(1);
    // the button and the five lines come before the step, and everything else is folded away
    const at = (t: string) => html.indexOf(t);
    expect(at("Continue with GitHub")).toBeLessThan(at("In short"));
    expect(at("In short")).toBeLessThan(at("The one step left, with no change to your tests"));
    expect(at("The one step left, with no change to your tests")).toBeLessThan(at('<details class="gh-more mt-l" data-dev>'));
    expect(at('<details class="gh-more mt-l" data-dev>')).toBeLessThan(at("Or in your own e2e job"));
    // opening the page asks nobody anything and keeps nothing
    expect(sql.rows("SELECT * FROM challenges")).toEqual([]);
    // a server that reviews every repository says so; one that cannot ask GitHub who someone is has no button
    const open = await (await call(githubSetup({ GITHUB_APP_PRIVATE_REPOS: "open" }).env, "GET", "/github/setup", { origin: null })).text();
    expect(open).toContain("This server reviews private repositories too.");
    const bare = await (await call(githubSetup({ GITHUB_APP_CLIENT_ID: undefined }).env, "GET", "/github/setup", { origin: null })).text();
    expect(bare).not.toContain("/github/connect");
    expect(bare).not.toContain("Continue with GitHub");
    expect(bare).toContain("Reviews need no account.");
  });

  it("the account page links to GitHub only on a server that runs the app", async () => {
    const on = githubSetup();
    const me = await signedIn(on.env);
    expect(await (await call(on.env, "GET", "/account", { cookie: me.cookie, origin: null })).text()).toContain('href="/account/github" id="ghapp"');
    const off = githubSetup({ GITHUB_APP_ID: undefined });
    const you = await signedIn(off.env);
    expect(await (await call(off.env, "GET", "/account", { cookie: you.cookie, origin: null })).text()).not.toContain("/account/github");
  });
});

describe("github app: Connect GitHub", () => {
  it("signed in it sends the browser to GitHub with a state kept on the server for the session; signed out, with one kept for the browser alone", async () => {
    const { env, sql } = githubSetup();
    // signed out ("Continue with GitHub" after installing): the same page at GitHub, and a row that names no account
    const out = await call(env, "GET", "/github/connect", { origin: null });
    expect(out.status).toBe(302);
    const there = new URL(out.headers.get("location")!);
    expect(`${there.origin}${there.pathname}`).toBe("https://github.com/login/oauth/authorize");
    expect(there.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(there.searchParams.get("redirect_uri")).toBe("https://genclass.dev/github/callback");
    expect(there.searchParams.has("scope")).toBe(false);
    expect(out.headers.getSetCookie().find((c) => c.startsWith("gc_oauth_ghapp="))).toMatch(/^gc_oauth_ghapp=[A-Za-z0-9]{22}; Path=\/github; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    expect(sql.rows("SELECT challenge, account_id, data FROM challenges WHERE kind = 'oauth:ghapp'")).toEqual([{ challenge: there.searchParams.get("state"), account_id: null, data: '{"signin":true}' }]);
    expect(sql.rows("SELECT * FROM accounts")).toEqual([]);
    sql.db.prepare("DELETE FROM challenges").run();
    const me = await signedIn(env);
    const r = await call(env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    expect(r.status).toBe(302);
    const to = new URL(r.headers.get("location")!);
    expect(`${to.origin}${to.pathname}`).toBe("https://github.com/login/oauth/authorize");
    expect(to.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(to.searchParams.get("redirect_uri")).toBe("https://genclass.dev/github/callback");
    // no scope is asked for: the app's own permissions are all it has
    expect(to.searchParams.has("scope")).toBe(false);
    const state = to.searchParams.get("state")!;
    expect(state.length).toBeGreaterThanOrEqual(40);
    const set = r.headers.getSetCookie().find((c) => c.startsWith("gc_oauth_ghapp="))!;
    expect(set).toMatch(/^gc_oauth_ghapp=[A-Za-z0-9]{22}; Path=\/github; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    const rows = sql.rows("SELECT kind, challenge, account_id FROM challenges WHERE kind = 'oauth:ghapp'");
    expect(rows).toEqual([{ kind: "oauth:ghapp", challenge: state, account_id: me.account.id }]);
    // the cookie names the row; it does not carry the state
    expect(set).not.toContain(state);
  });

  it("a server without the app's client id says so instead of starting", async () => {
    const { env } = githubSetup({ GITHUB_APP_CLIENT_ID: undefined });
    const me = await signedIn(env);
    const r = await call(env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    expect(r.status).toBe(404);
    expect(await r.text()).toContain("Connecting GitHub is not set up");
  });

  it("GitHub's answer is kept for 30 minutes, the token is not kept at all, and only this app's installations count", async () => {
    const { env, sql, gh, me, back } = await connected();
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/account/github?connected=1");
    expect(cookieOf(back, "gc_oauth_ghapp")).toBe("gc_oauth_ghapp=");
    // the code was exchanged once, then GitHub was asked who this is, which installations, which repositories
    expect(gh.calls.map((c) => c.path)).toEqual(["/login/oauth/access_token", "/user", "/user/installations", `/user/installations/${INSTALLATION}/repositories`]);
    const grant = sql.rows("SELECT account_id, data, expires FROM challenges WHERE kind = 'ghapp:grant'");
    expect(grant).toHaveLength(1);
    expect(grant[0]!.account_id).toBe(me.account.id);
    expect(grant[0]!.expires).toBe(new Date(now().getTime() + 30 * 60_000).toISOString());
    expect(JSON.parse(String(grant[0]!.data))).toEqual({
      github: { id: 77, login: "ada" },
      repos: [
        { id: REPO.id, name: "acme/shop", private: false, installation: INSTALLATION, push: true },
        { id: 7003, name: "acme/docs", private: true, installation: INSTALLATION, push: false },
      ],
      more: false,
      expires: grant[0]!.expires,
    });
    // nothing in the database holds the token
    const dump = JSON.stringify([sql.rows("SELECT * FROM challenges"), sql.rows("SELECT * FROM github_installations"), sql.rows("SELECT * FROM accounts"), sql.rows("SELECT * FROM auth_sessions")]);
    expect(dump).not.toContain("ghu_usertoken");
    // the installation is recorded (its webhook may never have arrived). It is on an organization, so connecting gives
    // it no manager: that this person can push to one of its repositories says nothing about the organization
    expect(sql.rows("SELECT id, account_login, owner FROM github_installations")).toEqual([{ id: INSTALLATION, account_login: "acme", owner: null }]);
    expect(sql.rows("SELECT * FROM challenges WHERE kind = 'oauth:ghapp'")).toEqual([]);
  });

  it("a person whose login has an underscore (an Enterprise Managed User) can connect; a login that is no login still cannot", async () => {
    const s = githubSetup();
    const gh = fakeGithub();
    person(gh);
    gh.user.login = "mona-cat_octo";
    const { env, sql, me, back } = await connected("mona@example.com", s, gh);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/account/github?connected=1");
    const grant = JSON.parse(String(sql.rows("SELECT data FROM challenges WHERE kind = 'ghapp:grant'")[0]!.data));
    expect(grant.github).toEqual({ id: 77, login: "mona-cat_octo" });
    expect(grant.repos.map((r: { name: string }) => r.name)).toEqual(["acme/shop", "acme/docs"]);
    // the account page says who is connected, and the repository can be linked as for anyone else
    const page = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(page).toContain("Connected as <b>mona-cat_octo</b>");
    const app = await createApp(env, me.cookie, "Shop");
    expect((await call(env, "POST", `/api/account/github/repos/${REPO.id}`, { cookie: me.cookie, body: { project_id: app.id } })).status).toBe(200);
    // what cannot be a login is refused as before, and nothing is kept
    for (const login of ["a/b", "x y", "", "<b>", "a".repeat(40), "dependabot[bot]"]) {
      const bad = githubSetup();
      const g2 = fakeGithub();
      person(g2);
      g2.user.login = login;
      const r = await connected("eve@example.com", bad, g2);
      expect(r.back.status, JSON.stringify(login)).toBe(502);
      expect(bad.sql.rows("SELECT * FROM challenges WHERE kind = 'ghapp:grant'"), JSON.stringify(login)).toEqual([]);
    }
  });

  it("the callback does nothing without the state this browser was given, in another session, or twice", async () => {
    const s = githubSetup();
    const gh = fakeGithub();
    person(gh);
    const me = await signedIn(s.env);
    const start = await call(s.env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauth = cookieOf(start, "gc_oauth_ghapp")!;
    const back = (q: string, cookie: string) => call(s.env, "GET", `/github/callback?${q}`, { cookie, origin: null, fetch: gh.fetch });
    // a visit GitHub started on its own (an install): no state of ours, nothing is exchanged, and the row waiting for
    // this browser's own start is left alone
    const fromGithub = await back(`code=good-code&installation_id=${INSTALLATION}&setup_action=install`, `${me.cookie}; ${oauth}`);
    expect(fromGithub.status).toBe(302);
    expect(fromGithub.headers.get("location")).toBe("/github/setup");
    expect(gh.calls).toEqual([]);
    expect(s.sql.rows("SELECT COUNT(*) AS n FROM challenges WHERE kind = 'oauth:ghapp'")[0]!.n).toBe(1);
    // starting again replaces the row: one start per account at a time
    const restart = await call(s.env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    expect(s.sql.rows("SELECT COUNT(*) AS n FROM challenges WHERE kind = 'oauth:ghapp'")[0]!.n).toBe(1);
    expect((await back(`code=good-code&state=${encodeURIComponent(state)}`, `${me.cookie}; ${oauth}`)).status).toBe(400);
    const state0 = new URL(restart.headers.get("location")!).searchParams.get("state")!;
    const oauth0 = cookieOf(restart, "gc_oauth_ghapp")!;
    // the wrong state uses the row up: the right one no longer works either
    expect((await back("code=good-code&state=wrong", `${me.cookie}; ${oauth0}`)).status).toBe(400);
    expect((await back(`code=good-code&state=${encodeURIComponent(state0)}`, `${me.cookie}; ${oauth0}`)).status).toBe(400);
    expect(gh.calls).toEqual([]);

    // a state started in one session cannot be finished in another
    const again = await call(s.env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    const state2 = new URL(again.headers.get("location")!).searchParams.get("state")!;
    const oauth2 = cookieOf(again, "gc_oauth_ghapp")!;
    const other = await signedIn(s.env, "eve@example.com");
    const stolen = await back(`code=good-code&state=${encodeURIComponent(state2)}`, `${other.cookie}; ${oauth2}`);
    expect(stolen.status).toBe(403);
    expect(await stolen.text()).toContain("Your session changed while you were away.");
    expect(gh.calls).toEqual([]);
    expect(s.sql.rows("SELECT * FROM challenges WHERE kind = 'ghapp:grant'")).toEqual([]);

    // GitHub refusing (the person pressed Cancel), and a code GitHub does not accept
    const third = await call(s.env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    const st3 = new URL(third.headers.get("location")!).searchParams.get("state")!;
    expect((await back(`error=access_denied&state=${encodeURIComponent(st3)}`, `${me.cookie}; ${cookieOf(third, "gc_oauth_ghapp")!}`)).status).toBe(400);
    const fourth = await call(s.env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    const st4 = new URL(fourth.headers.get("location")!).searchParams.get("state")!;
    const refused = await back(`code=bad-code&state=${encodeURIComponent(st4)}`, `${me.cookie}; ${cookieOf(fourth, "gc_oauth_ghapp")!}`);
    // GitHub's own word for it (bad_verification_code): the person is told the link was used or has expired
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("this link was already used or has expired");
    expect(s.sql.rows("SELECT * FROM challenges WHERE kind = 'ghapp:grant'")).toEqual([]);
  });

});

/**
 * "Continue with GitHub" in a browser that is not signed in (or that holds `cookie`): the start, then GitHub's answer
 * through the callback. `query`: what the start's address carries; `headers`: sent with both requests.
 */
async function continueWithGithub(env: Parameters<typeof call>[0], gh: ReturnType<typeof fakeGithub>, o: { cookie?: string; code?: string; query?: string; headers?: Record<string, string> } = {}) {
  const start = await call(env, "GET", `/github/connect${o.query ? `?${o.query}` : ""}`, { origin: null, headers: o.headers });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const oauth = cookieOf(start, "gc_oauth_ghapp")!;
  const back = await call(env, "GET", `/github/callback?code=${o.code ?? "good-code"}&state=${encodeURIComponent(state)}`, { cookie: o.cookie ? `${o.cookie}; ${oauth}` : oauth, origin: null, fetch: gh.fetch, headers: o.headers });
  return { start, state, oauth, back, session: cookieOf(back, "__Host-gc_session") };
}

describe("github app: Continue with GitHub, from a browser that is not signed in (src/github/http.ts header)", () => {
  it("one round trip: GitHub says who this is, a free account is made and signed in, and GitHub's answer is kept for it", async () => {
    const { env, sql } = githubSetup();
    const gh = fakeGithub();
    person(gh);
    const { back, session } = await continueWithGithub(env, gh);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/account/github?connected=1");
    expect(session).toMatch(/^__Host-gc_session=.{20,}/);
    expect(cookieOf(back, "gc_oauth_ghapp")).toBe("gc_oauth_ghapp=");
    // the code was exchanged once; then the same questions Connect GitHub asks
    expect(gh.calls.map((c) => c.path)).toEqual(["/login/oauth/access_token", "/user", "/user/installations", `/user/installations/${INSTALLATION}/repositories`]);
    const accounts = sql.rows("SELECT id, email, github_id, github_login FROM accounts");
    expect(accounts).toEqual([{ id: expect.any(String), email: null, github_id: "77", github_login: "ada" }]);
    const grant = sql.rows("SELECT account_id, data, expires FROM challenges WHERE kind = 'ghapp:grant'");
    expect(grant).toHaveLength(1);
    expect(grant[0]!.account_id).toBe(accounts[0]!.id);
    expect(grant[0]!.expires).toBe(new Date(now().getTime() + 30 * 60_000).toISOString());
    expect(JSON.parse(String(grant[0]!.data)).github).toEqual({ id: 77, login: "ada" });
    // nothing in the database holds the token, and the start's row is used up
    const dump = JSON.stringify([sql.rows("SELECT * FROM challenges"), sql.rows("SELECT * FROM github_installations"), sql.rows("SELECT * FROM accounts"), sql.rows("SELECT * FROM auth_sessions")]);
    expect(dump).not.toContain("ghu_usertoken");
    expect(sql.rows("SELECT * FROM challenges WHERE kind = 'oauth:ghapp'")).toEqual([]);
    // an organization's installation is recorded and still has no manager
    expect(sql.rows("SELECT id, account_login, owner FROM github_installations")).toEqual([{ id: INSTALLATION, account_login: "acme", owner: null }]);

    // where they land: signed in, connected, what the app does in short, and each repository with what the app is doing there
    const page = await call(env, "GET", "/account/github?connected=1", { cookie: session!, origin: null });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("GitHub is connected. Each repository the app is on is listed below, with what the app is doing there.");
    expect(html).toContain("Connected as <b>ada</b>.");
    expect(html).toContain("What genclass-dev[bot] does, in short");
    expect(html).toContain("<b>What installing changed:</b> nothing.");
    expect(html).toContain("<b>Waiting for race files</b>");
    // on the free plan, with nothing asked for
    const api = (await (await call(env, "GET", "/api/account/github", { cookie: session!, origin: null })).json()) as any;
    expect(api.plan).toBe("Free");
    expect(api.who).toBe("@ada");
    expect(api.repos.map((x: any) => [x.name, x.evidence, x.prs, x.last])).toEqual([
      ["acme/docs", false, 0, null],
      ["acme/shop", false, 0, null],
    ]);
    // the five lines are for the visit right after connecting
    expect(await (await call(env, "GET", "/account/github", { cookie: session!, origin: null })).text()).not.toContain("does, in short");
  });

  it("the account it makes keeps where the person came from (src/source.ts): the start's ?src= and ?from=, nothing for an account that exists or under Sec-GPC: 1", async () => {
    const { env, sql } = githubSetup();
    const CAME = "src=Launch-HN&from=news.ycombinator.com";
    const source = () => sql.rows("SELECT github_login, source, source_host FROM accounts ORDER BY created, rowid");
    // the start keeps them in its own single-use row, and none of it goes to GitHub
    const start = await call(env, "GET", `/github/connect?${CAME}`, { origin: null });
    expect(start.headers.get("location")).not.toMatch(/launch-hn|ycombinator/);
    expect(sql.rows("SELECT data FROM challenges WHERE kind = 'oauth:ghapp'")).toEqual([{ data: '{"signin":true,"src":"launch-hn","from":"news.ycombinator.com"}' }]);
    const gh = fakeGithub();
    person(gh);
    const made = await continueWithGithub(env, gh, { query: CAME });
    expect(made.back.headers.get("location")).toBe("/account/github?connected=1");
    expect(source()).toEqual([{ github_login: "ada", source: "launch-hn", source_host: "news.ycombinator.com" }]);
    // the same person again from another link: signed in to that account, which keeps what it had
    const again = await continueWithGithub(env, gh, { query: "src=second&from=second.example" });
    expect(again.back.headers.get("location")).toBe("/account/github?connected=1");
    expect(source()).toEqual([{ github_login: "ada", source: "launch-hn", source_host: "news.ycombinator.com" }]);
    // another person: invalid values are dropped, each on its own; then one with Global Privacy Control; then one with nothing
    for (const [id, login, o] of [
      [78, "bob", { query: `src=${encodeURIComponent("bad tag")}&from=lobste.rs` }],
      [79, "cy", { query: CAME, headers: { "sec-gpc": "1" } }],
      [80, "di", {}],
    ] as [number, string, { query?: string; headers?: Record<string, string> }][]) {
      const other = fakeGithub();
      person(other);
      other.user.id = id;
      other.user.login = login;
      expect((await continueWithGithub(env, other, o)).back.status, login).toBe(302);
    }
    expect(source().slice(1)).toEqual([
      { github_login: "bob", source: null, source_host: "lobste.rs" },
      { github_login: "cy", source: null, source_host: null },
      { github_login: "di", source: null, source_host: null },
    ]);
    // a start with nothing, or under Global Privacy Control, stores the row it always stored
    await call(env, "GET", "/github/connect", { origin: null });
    await call(env, "GET", `/github/connect?${CAME}`, { origin: null, headers: { "sec-gpc": "1" } });
    expect(sql.rows("SELECT data FROM challenges WHERE kind = 'oauth:ghapp'").slice(-2)).toEqual([{ data: '{"signin":true}' }, { data: '{"signin":true}' }]);
    // a session's Connect GitHub keeps none: its account exists
    const me = await signedIn(env, "eve@example.com");
    await call(env, "GET", `/github/connect?${CAME}`, { cookie: me.cookie, origin: null });
    expect(String(sql.rows("SELECT data FROM challenges WHERE kind = 'oauth:ghapp' AND account_id = ?", me.account.id)[0]!.data)).not.toMatch(/launch-hn|ycombinator/);
  });

  it("an installation on the person's own GitHub account is theirs to manage from that click", async () => {
    const { env, sql } = githubSetup();
    const { back, session } = await continueWithGithub(env, ownAccount());
    expect(back.headers.get("location")).toBe("/account/github?connected=1");
    const account = sql.rows("SELECT id FROM accounts")[0]!.id;
    expect(managerOf(sql)).toBe(account);
    expect(await (await call(env, "GET", "/account/github", { cookie: session!, origin: null })).text()).toContain("<b>ada</b> (personal account, selected repositories), managed by this account");
  });

  it("someone whose account has that GitHub identity is signed in to it: no second account", async () => {
    const { env, sql } = githubSetup();
    const me = await signedIn(env, "ada@example.com");
    sql.db.prepare("UPDATE accounts SET github_id = '77', github_login = 'old-name' WHERE id = ?").run(me.account.id);
    const gh = fakeGithub();
    person(gh);
    const { back, session } = await continueWithGithub(env, gh);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/account/github?connected=1");
    expect(sql.rows("SELECT id, github_login FROM accounts")).toEqual([{ id: me.account.id, github_login: "ada" }]);
    expect(sql.rows("SELECT account_id FROM challenges WHERE kind = 'ghapp:grant'")).toEqual([{ account_id: me.account.id }]);
    // a new session of that account
    expect(session).not.toBe(me.cookie);
    expect(((await (await call(env, "GET", "/api/account/github", { cookie: session!, origin: null })).json()) as any).who).toBe("ada@example.com");
  });

  it("an account with a passkey still needs it: the passkey step and no session, with the answer kept for the account", async () => {
    const { env, sql } = githubSetup();
    const me = await signedIn(env, "ada@example.com");
    sql.db.prepare("UPDATE accounts SET github_id = '77' WHERE id = ?").run(me.account.id);
    sql.db.prepare("INSERT INTO credentials (id, account_id, public_key, alg, sign_count, created) VALUES ('cred-1', ?, 'pk', -7, 0, ?)").run(me.account.id, now().toISOString());
    const gh = fakeGithub();
    person(gh);
    const sessions = sql.rows("SELECT COUNT(*) AS n FROM auth_sessions")[0]!.n;
    const { back, session } = await continueWithGithub(env, gh);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/login/passkey");
    expect(session).toBeNull();
    expect(sql.rows("SELECT COUNT(*) AS n FROM auth_sessions")[0]!.n).toBe(sessions);
    expect(cookieOf(back, "__Host-gc_mfa")).toMatch(/^__Host-gc_mfa=[A-Za-z0-9]{22}$/);
    expect(cookieOf(back, "gc_oauth_ghapp")).toBe("gc_oauth_ghapp=");
    // after the passkey the person goes where the flow was going
    const step = sql.rows("SELECT account_id, data FROM challenges WHERE kind = 'mfa'");
    expect(step).toHaveLength(1);
    expect(step[0]!.account_id).toBe(me.account.id);
    expect(JSON.parse(String(step[0]!.data))).toEqual({ next: "/account/github?connected=1", via: "github" });
    expect(sql.rows("SELECT account_id FROM challenges WHERE kind = 'ghapp:grant'")).toEqual([{ account_id: me.account.id }]);
  });

  it("the callback does nothing with a state this browser was not given, without its cookie, twice, or when GitHub refuses", async () => {
    const s = githubSetup();
    const gh = fakeGithub();
    person(gh);
    const back = (q: string, cookie?: string) => call(s.env, "GET", `/github/callback?${q}`, { cookie, origin: null, fetch: gh.fetch });
    const begin = async () => {
      const start = await call(s.env, "GET", "/github/connect", { origin: null });
      return { state: encodeURIComponent(new URL(start.headers.get("location")!).searchParams.get("state")!), oauth: cookieOf(start, "gc_oauth_ghapp")! };
    };
    const first = await begin();
    // another browser: the state without the cookie that names its row
    expect((await back(`code=good-code&state=${first.state}`)).status).toBe(400);
    // a wrong state uses the row up, so the right one no longer works either; "Try again" starts over
    const wrong = await back("code=good-code&state=wrong", first.oauth);
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain('href="/github/connect"');
    expect((await back(`code=good-code&state=${first.state}`, first.oauth)).status).toBe(400);
    // the person pressed Cancel at GitHub
    const second = await begin();
    expect((await back(`error=access_denied&state=${second.state}`, second.oauth)).status).toBe(400);
    expect(gh.calls).toEqual([]);
    // a code GitHub does not accept
    const third = await begin();
    expect((await back(`code=bad-code&state=${third.state}`, third.oauth)).status).toBe(400);
    // a person GitHub does not name properly gets no account
    const fourth = await begin();
    gh.user.login = "dependabot[bot]";
    expect((await back(`code=good-code&state=${fourth.state}`, fourth.oauth)).status).toBe(502);
    expect(s.sql.rows("SELECT * FROM accounts")).toEqual([]);
    expect(s.sql.rows("SELECT * FROM auth_sessions")).toEqual([]);
    expect(s.sql.rows("SELECT * FROM challenges WHERE kind IN ('ghapp:grant', 'oauth:ghapp', 'mfa')")).toEqual([]);
  });

  it("a browser that signed in while GitHub was asked keeps the answer for the account it is signed in to", async () => {
    const { env, sql } = githubSetup();
    const gh = fakeGithub();
    person(gh);
    const start = await call(env, "GET", "/github/connect", { origin: null });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauth = cookieOf(start, "gc_oauth_ghapp")!;
    const me = await signedIn(env, "grace@example.com");
    const back = await call(env, "GET", `/github/callback?code=good-code&state=${encodeURIComponent(state)}`, { cookie: `${me.cookie}; ${oauth}`, origin: null, fetch: gh.fetch });
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/account/github?connected=1");
    expect(cookieOf(back, "__Host-gc_session")).toBeNull();
    expect(sql.rows("SELECT id, github_id FROM accounts")).toEqual([{ id: me.account.id, github_id: null }]);
    expect(sql.rows("SELECT account_id FROM challenges WHERE kind = 'ghapp:grant'")).toEqual([{ account_id: me.account.id }]);
  });

  it("these starts are rate limited like every sign-in start that stores a row (AUTH_LIMIT); a signed-in start is one row per account", async () => {
    const base = githubSetup();
    const me = await signedIn(base.env);
    const env = { ...base.env, AUTH_LIMIT: refusingLimiter };
    const out = await call(env, "GET", "/github/connect", { origin: null });
    expect(out.status).toBe(429);
    expect(out.headers.get("retry-after")).toBe("60");
    expect(out.headers.getSetCookie()).toEqual([]);
    expect(base.sql.rows("SELECT * FROM challenges WHERE kind = 'oauth:ghapp'")).toEqual([]);
    for (let i = 0; i < 3; i++) expect((await call(env, "GET", "/github/connect", { cookie: me.cookie, origin: null })).status).toBe(302);
    expect(base.sql.rows("SELECT account_id FROM challenges WHERE kind = 'oauth:ghapp'")).toEqual([{ account_id: me.account.id }]);
  });
});

describe("github app: what the account page says the app is doing on each repository (src/github/pages.ts header)", () => {
  /** person(), with each repository's default branch as GitHub lists it: one more they can push to, and one whose branch is no branch name. */
  function withBranches(gh: ReturnType<typeof fakeGithub>) {
    person(gh);
    const can = { admin: false, push: true, pull: true };
    gh.user.repositories.set(INSTALLATION, [
      { id: REPO.id, full_name: REPO.full_name, private: false, default_branch: "main", permissions: can },
      { id: 7003, full_name: "acme/docs", private: true, default_branch: "trunk", permissions: { admin: false, push: false, pull: true } },
      { id: 7004, full_name: "acme/api", private: false, default_branch: "release/2.x", permissions: can },
      { id: 7005, full_name: "acme/odd", private: false, default_branch: "no branch", permissions: can },
    ]);
  }
  const WEB = "https://github.com";
  const dataOf = (html: string) => /<script type="application\/json" id="gh-wf-data">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? null;

  it("waiting: a button that opens GitHub's new-file editor on the default branch; reviewing: how many pull requests; the same in the API", async () => {
    const s = githubSetup({ GITHUB_APP_WORKFLOW_LINK: "on" });
    const gh = fakeGithub();
    withBranches(gh);
    const { env, sql, me } = await connected("ada@example.com", s, gh);
    // the app read race files for acme/api and wrote on two of its pull requests (a third has a row and nothing written)
    const iso = now().toISOString();
    sql.db.prepare("INSERT INTO github_repo_facts (repo_id, installation_id, evidence, updated) VALUES (7004, ?, ?, ?)").run(INSTALLATION, iso, iso);
    for (const [number, reviews] of [[1, 3], [2, 1], [3, 0]]) sql.db.prepare("INSERT INTO github_prs (repo_id, number, installation_id, reviews, updated) VALUES (7004, ?, ?, ?, ?)").run(number!, INSTALLATION, reviews!, iso);
    const view = async () => ((await (await call(env, "GET", "/api/account/github", { cookie: me.cookie, origin: null })).json()) as any).repos.map((x: any) => [x.name, x.branch, x.evidence, x.prs, x.last]);
    expect(await view()).toEqual([
      ["acme/api", "release/2.x", true, 2, iso],
      ["acme/docs", "trunk", false, 0, null],
      ["acme/odd", null, false, 0, null],
      ["acme/shop", "main", false, 0, null],
    ]);
    const html = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(html).toContain("<th>What the app is doing</th>");
    expect(html).toContain(`<b>Reviewing</b><br>2 pull requests so far, the latest on ${iso.slice(0, 10)}`);
    // waiting, and theirs to commit to, on a branch GitHub named: the button
    expect(html).toContain('data-wf-repo="acme/shop" data-wf-branch="main" aria-label="Add the workflow file to acme/shop"');
    // no button where the app already reads race files, where they cannot push (a private repository without a plan
    // is not reviewed at all), or where GitHub's default branch is not a name the link takes
    for (const name of ["acme/api", "acme/docs", "acme/odd"]) expect(html, name).not.toContain(`data-wf-repo="${name}"`);
    expect(html).toContain("<b>Not reviewed</b>");
    expect(html.match(/<b>Waiting for race files<\/b>/g)).toHaveLength(2);
    // the file's text is on the page once, as data; the button's script builds the address from it
    const raw = dataOf(html)!;
    expect(raw).not.toMatch(/[<>&]/);
    expect(JSON.parse(raw)).toEqual(workflowLinkData(WEB));
    const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    const own = scripts.find((t) => t.includes("function gcWorkflowLink"))!;
    const mine = own.slice(own.indexOf("function gcWorkflowLink"));
    expect(mine).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function/);
    const opened: unknown[][] = [];
    const err = { textContent: "before" };
    const button = (repo: string, branch: string) => {
      let click: (() => void) | undefined;
      return { getAttribute: (n: string) => (n === "data-wf-repo" ? repo : n === "data-wf-branch" ? branch : null), addEventListener: (t: string, fn: () => void) => (t === "click" ? (click = fn) : undefined), press: () => click!() };
    };
    const buttons = [button("acme/shop", "main"), button("mallory/evil?x=1", "main"), button("acme/shop", "../x")];
    const doc = { getElementById: (id: string) => (id === "gh-wf-data" ? { textContent: raw } : id === "gherr" ? err : null), querySelectorAll: (q: string) => (q === "button[data-wf-repo]" ? buttons : []) };
    new Function("document", "window", mine)(doc, { open: (...a: unknown[]) => (opened.push(a), null) });
    buttons[0]!.press();
    expect(opened).toEqual([[workflowLink(WEB, "acme/shop", "main"), "_blank", "noopener,noreferrer"]]);
    expect(err.textContent).toBe("");
    // what is no repository or no branch opens nothing and says so as text
    buttons[1]!.press();
    buttons[2]!.press();
    expect(opened).toHaveLength(1);
    expect(err.textContent).toBe("No address could be built for that repository. Copy the file from the guide instead.");

    // paused says so, and has no button either
    expect((await call(env, "POST", `/api/account/github/repos/${REPO.id}`, { cookie: me.cookie, body: { paused: true } })).status).toBe(200);
    const paused = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(paused).toContain("<b>Paused</b>");
    expect(paused).not.toContain('data-wf-repo="');
    expect(dataOf(paused)).toBeNull();
  });

  it("a server without the workflow link says what the app is doing and has no button, no data block and no builder", async () => {
    const gh = fakeGithub();
    withBranches(gh);
    const { env, me } = await connected("ada@example.com", githubSetup(), gh);
    const html = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(html.match(/<b>Waiting for race files<\/b>/g)).toHaveLength(3);
    expect(html).not.toContain("data-wf-repo");
    expect(html).not.toContain("gh-wf-data");
    expect(html).not.toContain("gcWorkflowLink");
  });
});

describe("github app: who manages an installation (src/github/http.ts header, src/github/entitlement.ts)", () => {
  const PRIVATE = { ...REPO, id: 7002, name: "vault", full_name: "acme/vault", private: true };
  const at = (sha: string) => ({ head: { sha, ref: "f", repo: { id: PRIVATE.id } }, base: { ref: "main", repo: { id: PRIVATE.id } } });

  it("being able to push to a repository, or to administer one, never makes an account the manager of its installation", async () => {
    const s = githubSetup();
    // acme is an organization: the person can push to acme/shop
    const first = await connected("ada@example.com", s);
    expect(first.back.status).toBe(302);
    expect(managerOf(s.sql)).toBeNull();
    // administering a repository is not administering the organization either
    const admin = fakeGithub();
    person(admin);
    admin.user.repositories.get(INSTALLATION)![0].permissions = { admin: true, push: true, pull: true };
    expect((await connected("bob@example.com", s, admin)).back.status).toBe(302);
    expect(managerOf(s.sql)).toBeNull();
    // nor is pushing to a repository of another person's account
    const theirs = fakeGithub();
    person(theirs);
    theirs.user.installations[0].account = { id: 78, login: "grace", type: "User" };
    expect((await connected("carol@example.com", s, theirs)).back.status).toBe(302);
    expect(s.sql.rows("SELECT owner, account_login, account_type FROM github_installations")).toEqual([{ owner: null, account_login: "grace", account_type: "User" }]);
    // GitHub was asked nothing new for any of this: who the person is, their installations, the repositories of each
    expect([...new Set(theirs.calls.map((c) => c.path))]).toEqual(["/login/oauth/access_token", "/user", "/user/installations", `/user/installations/${INSTALLATION}/repositories`]);
  });

  it("the installation on the person's own GitHub account is theirs to manage, from whichever GenClass account they connect", async () => {
    const s = githubSetup();
    const first = await connected("ada@example.com", s, ownAccount());
    expect(s.sql.rows("SELECT owner, account_login FROM github_installations")).toEqual([{ owner: first.me.account.id, account_login: "ada" }]);
    const api = (await (await call(s.env, "GET", "/api/account/github", { cookie: first.me.cookie, origin: null })).json()) as any;
    expect(api.installations).toEqual([{ id: INSTALLATION, login: "ada", type: "User", selection: "selected", suspended: false, managed: true, managedElsewhere: false }]);
    // connecting again changes nothing; the same person from another GenClass account takes it over
    await connect(s.env, first.me, ownAccount());
    expect(managerOf(s.sql)).toBe(first.me.account.id);
    const second = await connected("ada.second@example.com", s, ownAccount());
    expect(managerOf(s.sql)).toBe(second.me.account.id);
    const seen = (await (await call(s.env, "GET", "/api/account/github", { cookie: first.me.cookie, origin: null })).json()) as any;
    expect(seen.installations).toMatchObject([{ managed: false, managedElsewhere: true }]);
    expect(await (await call(s.env, "GET", "/account/github", { cookie: first.me.cookie, origin: null })).text()).toContain("managed by another GenClass account");
  });

  // (connecting never takes an installation from an account whose plan includes private repositories for one whose plan
  // does not: since plans.json version 10 every plan includes them, so that runs on version 9's plans, in
  // test/github-link-v9.test.ts)
  it("an organization's private repositories are not read under the plan of an account that can push to one of its repositories, and that account cannot keep them from the plan of the one set for the organization", async () => {
    const s = githubSetup();
    const gh = fakeGithub();
    person(gh);
    gh.repos.set(PRIVATE.full_name, PRIVATE.id);
    await deliver(s.env, "installation", installationCreated(), { fetch: gh.fetch });
    // an outside collaborator who can push to acme/shop, a public repository, connects first; their account has the plan
    const bob = await connected("bob@example.com", s, gh);
    withPrivatePlan(s.sql, bob.me.account.id);
    expect(managerOf(s.sql)).toBeNull();
    const before = gh.calls.length;
    expect(await result(await pullRequest(s.env, gh, "opened", 3, SHA1, at(SHA1), PRIVATE))).toBe("private repository without a plan");
    // nothing of the private repository was read: one neutral check says why
    expect(gh.calls.slice(before).filter((c) => c.path.startsWith("/repos/")).map((c) => `${c.method} ${c.path}`)).toEqual(["POST /repos/acme/vault/check-runs"]);
    // their page says so: the plan is theirs, the installation is not
    const page = await (await call(s.env, "GET", "/account/github", { cookie: bob.me.cookie, origin: null })).text();
    expect(page).toContain("managed by no GenClass account");
    expect(page).toContain("not reviewed: your plan counts for the installations this account manages, and it does not manage this one");
    expect(page).toContain("Being able to push to a repository does not make an account the manager of its installation.");
    const api = (await (await call(s.env, "GET", "/api/account/github", { cookie: bob.me.cookie, origin: null })).json()) as any;
    expect(api.privatePlan).toBe(true);
    expect(api.repos.map((x: any) => [x.name, x.needsPlan])).toEqual([["acme/docs", true], ["acme/shop", false]]);

    // the organization's own GenClass account has the plan and is set as the manager by the operator: its private
    // repositories are reviewed, whoever connected first
    const acme = await signedIn(s.env, "owner@acme.example");
    withPrivatePlan(s.sql, acme.account.id);
    s.sql.db.prepare("UPDATE github_installations SET owner = ? WHERE id = ?").run(acme.account.id, INSTALLATION);
    expect(await result(await pullRequest(s.env, gh, "synchronize", 3, SHA2, at(SHA2), PRIVATE))).toBe("no race files");
    // and the collaborator connecting again changes neither
    await connect(s.env, bob.me, gh);
    expect(managerOf(s.sql)).toBe(acme.account.id);
    const after = (await (await call(s.env, "GET", "/api/account/github", { cookie: bob.me.cookie, origin: null })).json()) as any;
    expect(after.installations).toMatchObject([{ managed: false, managedElsewhere: true }]);
    expect(after.repos.map((x: any) => [x.name, x.needsPlan])).toEqual([["acme/docs", false], ["acme/shop", false]]);
  });
});

describe("github app: the Marketplace listing's webhook sent as a form (src/github/http.ts header)", () => {
  const SECRET = "marketplace-secret-0123456789";
  const purchase = (name = "Team") => ({
    action: "purchased",
    effective_date: "2026-10-13T00:00:00Z",
    marketplace_purchase: { account: { id: OWNER.id, login: OWNER.login, type: "Organization" }, plan: { id: 31, name, monthly_price_in_cents: 2900 }, unit_count: 1, on_free_trial: false, free_trial_ends_on: null },
  });

  it("a purchase sent as application/x-www-form-urlencoded is stored like the JSON one, after the signature over the bytes received", async () => {
    const { env, sql } = githubSetup({ GITHUB_MARKETPLACE_WEBHOOK_SECRET: SECRET });
    const gh = fakeGithub();
    const o = { fetch: gh.fetch, path: "/api/github/marketplace", secret: SECRET, form: true };
    // the listing's first delivery
    expect((await deliver(env, "ping", { zen: "Keep it logically awesome.", hook_id: 1 }, o)).status).toBe(200);
    // no signature, one under another secret, and one that is right for the JSON inside but not for the bytes sent
    expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, header: null })).status).toBe(401);
    expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, secret: WEBHOOK_SECRET })).status).toBe(401);
    expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, header: await signature(JSON.stringify(purchase()), SECRET) })).status).toBe(401);
    // a signed form without the field GitHub puts the JSON in
    expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, form: "something=else" })).status).toBe(400);
    expect(sql.rows("SELECT * FROM github_marketplace")).toEqual([]);

    // the purchase, with a plan name that only survives a real form decoding
    const sent = await deliver(env, "marketplace_purchase", purchase("Team & Co + 1 = é"), { ...o, id: "00000000-0000-4000-8000-0000000f0002" });
    expect(sent.status).toBe(200);
    expect(await result(sent)).toBe("purchased");
    expect(sql.rows("SELECT account_id, plan_name, monthly_cents FROM github_marketplace")).toEqual([{ account_id: OWNER.id, plan_name: "Team & Co + 1 = é", monthly_cents: 2900 }]);
    // the same delivery again is not handled twice
    expect(await (await deliver(env, "marketplace_purchase", purchase("Other"), { ...o, id: "00000000-0000-4000-8000-0000000f0002" })).json()).toEqual({ ok: true, duplicate: true });
    // the app's own webhook still takes no plan event, in either form
    expect(await result(await deliver(env, "marketplace_purchase", purchase("Free"), { fetch: gh.fetch, form: true }))).toBe("ignored");
    expect(sql.rows("SELECT plan_name FROM github_marketplace")).toEqual([{ plan_name: "Team & Co + 1 = é" }]);
  });

  it("a form is exactly one `payload` field: a delivery GitHub signed as JSON for the app's webhook, sent here as a form, sets no plan", async () => {
    // no secret of its own: the listing's endpoint takes the app's, so a body GitHub signed for the app's webhook passes the signature check here
    const { env, sql } = githubSetup();
    const gh = fakeGithub();
    const hidden = `payload=${encodeURIComponent(JSON.stringify(purchase("Enterprise")))}`;
    // an issue comment whose text holds a form field: as GitHub sent it to the app's webhook, signed with the app's secret
    const comment = JSON.stringify({ action: "created", issue: { number: 1 }, comment: { id: 1, body: `nice &${hidden}& thanks`, user: { id: 5, login: "mallory", type: "User" } }, repository: REPO, installation: { id: INSTALLATION } });
    expect(new URLSearchParams(comment).get("payload")).toBe(JSON.stringify(purchase("Enterprise")));
    const o = { fetch: gh.fetch, path: "/api/github/marketplace", form: comment };
    // the signature is right for these bytes (the same bytes, the same secret), and the body is still not read as a form
    const replay = await deliver(env, "marketplace_purchase", comment, o);
    expect(replay.status).toBe(400);
    expect(sql.rows("SELECT * FROM github_marketplace")).toEqual([]);
    expect(sql.rows("SELECT * FROM github_deliveries")).toEqual([]);
    // a second field after the payload, a field before it, and the field under another name: none is the form GitHub sends
    const real = `payload=${encodeURIComponent(JSON.stringify(purchase()))}`;
    for (const body of [`${real}&x=1`, `x=1&${real}`, `${real}&${hidden}`, `Payload=${real.slice(8)}`, ` ${real}`, "payload", ""]) {
      expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, form: body })).status, body.slice(0, 20)).toBe(400);
    }
    expect(sql.rows("SELECT * FROM github_marketplace")).toEqual([]);
    // the form as GitHub sends it is taken as before
    expect(await result(await deliver(env, "marketplace_purchase", purchase(), { ...o, form: real }))).toBe("purchased");
    expect(sql.rows("SELECT plan_name FROM github_marketplace")).toEqual([{ plan_name: "Team" }]);
  });

  it("without a secret of its own the listing's form is checked against the app's, and a body over the cap is refused unread", async () => {
    const { env, sql } = githubSetup();
    const gh = fakeGithub();
    const o = { fetch: gh.fetch, path: "/api/github/marketplace", form: true };
    expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, secret: SECRET })).status).toBe(401);
    expect(await result(await deliver(env, "marketplace_purchase", purchase(), o))).toBe("purchased");
    expect(sql.rows("SELECT plan_name FROM github_marketplace")).toEqual([{ plan_name: "Team" }]);
    expect((await deliver(env, "marketplace_purchase", purchase(), { ...o, form: `payload=${"x".repeat(3 * 1024 * 1024)}` })).status).toBe(413);
  });
});

describe("github app: linking a repository to a GenClass app", () => {
  it("the page lists the repositories GitHub confirmed, with the account's apps to choose from", async () => {
    const { env, me } = await connected();
    const app = await createApp(env, me.cookie, "Shop <b>");
    const r = await call(env, "GET", "/account/github?connected=1", { cookie: me.cookie, origin: null });
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("GitHub is connected.");
    expect(html).toContain("Connected as <b>ada</b>.");
    expect(html).toContain(`<select data-repo="${REPO.id}"`);
    expect(html).toContain(`<option value="${app.id}">Shop &#60;b&#62;</option>`);
    expect(html).not.toContain("<b>Shop");
    // the repository they cannot push to has no control, and its private status shows
    expect(html).not.toContain('data-repo="7003"');
    expect(html).toContain("you need write access on GitHub to change it");
    // every plan includes private repositories since plans.json version 10, Free too: what is missing is managing the
    // installation (an account whose plan leaves them out, Free's under version 9: test/github-link-v9.test.ts)
    expect(html).toContain("not reviewed: your plan counts for the installations this account manages, and it does not manage this one");
    expect(html).not.toContain("private repositories need a plan");
    expect(html).not.toContain("other/secret");
    const api = (await (await call(env, "GET", "/api/account/github", { cookie: me.cookie, origin: null })).json()) as any;
    expect(api.repos.map((x: any) => [x.name, x.push, x.project])).toEqual([
      ["acme/docs", false, null],
      ["acme/shop", true, null],
    ]);
    expect(api.privatePlan).toBe(true);
    // an organization's installation: nobody manages it because someone can push to its repositories
    expect(api.installations).toEqual([{ id: INSTALLATION, login: "acme", type: "Organization", selection: "selected", suspended: false, managed: false, managedElsewhere: false }]);
    expect(html).toContain("<b>acme</b> (organization, selected repositories), managed by no GenClass account");
    expect(api.linked).toEqual([]);
    // signed out: to sign-in, and the API says so
    expect((await call(env, "GET", "/account/github", { origin: null })).headers.get("location")).toBe("/login?next=%2Faccount%2Fgithub");
    expect((await call(env, "GET", "/api/account/github", { origin: null })).status).toBe(401);
    // a command line session is not a browser session
    expect((await call(env, "GET", "/api/account/github", { bearer: await cliToken(env, me.cookie), origin: null })).status).toBe(401);
  });

  it("before connecting, the page explains what Connect asks GitHub and shows no repository", async () => {
    const { env } = githubSetup();
    const me = await signedIn(env);
    const html = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(html).toContain('href="/github/connect"');
    expect(html).toContain("Your GitHub token is used for that question and not kept.");
    expect(html).not.toContain("<table");
  });

  it("a link needs the browser, this server's Origin, GitHub's fresh word that the person can push, and an app of their own", async () => {
    const { env, sql, me, gh } = await connected();
    const app = await createApp(env, me.cookie, "Shop");
    const post = (id: number, body: unknown, o: Parameters<typeof call>[3] = {}) => call(env, "POST", `/api/account/github/repos/${id}`, { cookie: me.cookie, body, ...o });
    expect((await post(REPO.id, { project_id: app.id }, { cookie: undefined })).status).toBe(401);
    expect((await post(REPO.id, { project_id: app.id }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(REPO.id, { project_id: app.id }, { origin: null })).status).toBe(403);
    expect((await call(env, "POST", `/api/account/github/repos/${REPO.id}`, { cookie: me.cookie, body: "project_id=x", headers: { "content-type": "application/x-www-form-urlencoded" } })).status).toBe(415);
    expect((await post(REPO.id, { project_id: app.id }, { cookie: undefined, bearer: await cliToken(env, me.cookie) })).status).toBe(401);
    // a repository they cannot push to, one GitHub did not list, and another account's app
    expect((await post(7003, { project_id: app.id })).status).toBe(403);
    expect((await post(424242, { project_id: app.id })).status).toBe(403);
    const eve = await signedIn(env, "eve@example.com");
    const theirs = await createApp(env, eve.cookie, "Eve's");
    expect((await post(REPO.id, { project_id: theirs.id })).status).toBe(404);
    expect((await post(REPO.id, { project_id: "nope" })).status).toBe(404);
    expect(sql.rows("SELECT * FROM github_repos")).toEqual([]);

    const ok = await post(REPO.id, { project_id: app.id });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, repo: { id: REPO.id, project: app.id, paused: false } });
    expect(sql.rows("SELECT repo_id, installation_id, full_name, private, project_id, linked_by, paused FROM github_repos")).toEqual([
      { repo_id: REPO.id, installation_id: INSTALLATION, full_name: "acme/shop", private: 0, project_id: app.id, linked_by: me.account.id, paused: 0 },
    ]);
    // Eve, connected as the same GitHub person, sees that it is linked but never to what
    const eveConnected = await connected("frank@example.com", { env, sql, r2: undefined as never });
    const seen = (await (await call(env, "GET", "/api/account/github", { cookie: eveConnected.me.cookie, origin: null })).json()) as any;
    expect(seen.repos.find((x: any) => x.name === "acme/shop")).toMatchObject({ project: null, linkedElsewhere: true });
    expect(JSON.stringify(seen)).not.toContain(app.id);

    // pause, then reviews stop; resume and unlink
    expect(await (await post(REPO.id, { paused: true })).json()).toEqual({ ok: true, repo: { id: REPO.id, project: app.id, paused: true } });
    await deliver(env, "installation", installationCreated(), { fetch: gh.fetch });
    expect(await result(await pullRequest(env, gh, "opened", 12, SHA1))).toBe("paused");
    expect(await (await post(REPO.id, { paused: false, project_id: null })).json()).toEqual({ ok: true, repo: { id: REPO.id, project: null, paused: false } });
    expect(await result(await pullRequest(env, gh, "opened", 12, SHA1))).toBe("no race files");

    // GitHub's word is good for 30 minutes
    advance(31 * 60_000);
    const late = await post(REPO.id, { project_id: app.id });
    expect(late.status).toBe(403);
    expect(((await late.json()) as any).error).toContain("connect GitHub again");
  });

  it("the account that owns a linked app can take the link away after it lost write access to the repository, and nothing else", async () => {
    const s = githubSetup();
    const { env, sql, me, gh } = await connected("carol@example.com", s);
    const app = await createApp(env, me.cookie, "Shop");
    const post = (cookie: string, body: unknown, o: Parameters<typeof call>[3] = {}) => call(env, "POST", `/api/account/github/repos/${REPO.id}`, { cookie, body, ...o });
    expect((await post(me.cookie, { project_id: app.id, paused: true })).status).toBe(200);
    // her role on acme/shop is reduced to read: GitHub's next answer says so
    gh.user.repositories.get(INSTALLATION)![0].permissions = { admin: false, push: false, pull: true };
    expect((await connect(env, me, gh)).back.status).toBe(302);
    // what needs write access is refused as before, also together with the unlink: nothing is half done
    expect((await post(me.cookie, { paused: false })).status).toBe(403);
    expect((await post(me.cookie, { project_id: app.id })).status).toBe(403);
    expect((await post(me.cookie, { project_id: null, paused: false })).status).toBe(403);
    expect(sql.rows("SELECT project_id, paused FROM github_repos")).toEqual([{ project_id: app.id, paused: 1 }]);
    // the page shows the link with its one control
    const html = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(html).toContain("Linked to Shop (you need write access on GitHub to change anything but this link)");
    expect(html).toContain(`data-unlink="${REPO.id}"`);
    expect(html).not.toContain(`data-pause="${REPO.id}"`);
    expect(html).not.toContain(`data-repo="${REPO.id}"`);
    // not from another site, and not by another account: one that cannot write there either, and one that can but asks without GitHub's answer
    expect((await post(me.cookie, { project_id: null }, { origin: "https://evil.example" })).status).toBe(403);
    const eve = await connected("eve@example.com", s, gh);
    expect((await post(eve.me.cookie, { project_id: null })).status).toBe(403);
    const frank = await signedIn(env, "frank@example.com");
    expect((await post(frank.cookie, { project_id: null })).status).toBe(403);
    expect(await (await call(env, "GET", "/account/github", { cookie: eve.me.cookie, origin: null })).text()).not.toContain('data-unlink="');
    expect(sql.rows("SELECT project_id FROM github_repos")).toEqual([{ project_id: app.id }]);

    // she takes it away: the link goes, the pause someone with write access set stays
    const done = await post(me.cookie, { project_id: null });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ ok: true, repo: { id: REPO.id, project: null, paused: true } });
    expect(sql.rows("SELECT repo_id, full_name, project_id, linked_by, linked, paused FROM github_repos")).toEqual([{ repo_id: REPO.id, full_name: "acme/shop", project_id: null, linked_by: null, linked: null, paused: 1 }]);
    // there is no link of hers left to take
    expect((await post(me.cookie, { project_id: null })).status).toBe(403);
  });

  it("links to the account's apps on repositories GitHub no longer lists are shown and can be taken away; a private one is not named", async () => {
    const s = githubSetup();
    const gh = fakeGithub();
    person(gh);
    gh.user.repositories.get(INSTALLATION)![1].permissions = { admin: false, push: true, pull: true };
    const { env, sql, me } = await connected("carol@example.com", s, gh);
    const shop = await createApp(env, me.cookie, "Shop");
    const docs = await createApp(env, me.cookie, "Docs");
    const post = (id: number, body: unknown, cookie = me.cookie) => call(env, "POST", `/api/account/github/repos/${id}`, { cookie, body });
    expect((await post(REPO.id, { project_id: shop.id })).status).toBe(200);
    expect((await post(7003, { project_id: docs.id })).status).toBe(200);
    const view = async (cookie = me.cookie) => (await (await call(env, "GET", "/api/account/github", { cookie, origin: null })).json()) as any;
    // while GitHub lists them, they are in the list of repositories and nowhere else
    expect((await view()).linked).toEqual([]);

    // she is removed from the organization: GitHub lists no repository of the installation for her
    gh.user.repositories.set(INSTALLATION, []);
    await connect(env, me, gh);
    const after = await view();
    expect(after.repos).toEqual([]);
    expect(after.linked).toEqual([
      { id: 7003, name: null, private: true, project: docs.id },
      { id: REPO.id, name: "acme/shop", private: false, project: shop.id },
    ]);
    const html = await (await call(env, "GET", "/account/github", { cookie: me.cookie, origin: null })).text();
    expect(html).toContain("Linked, not in GitHub's answer");
    expect(html).toContain(`data-unlink="${REPO.id}"`);
    expect(html).toContain('data-unlink="7003"');
    expect(html).toContain("A private repository");
    expect(html).toContain("Linked to Docs");
    // a private repository's name may have changed since she could see it
    expect(html).not.toContain("acme/docs");
    expect(html).toContain('id="gherr"');
    // nobody else's page lists them
    const eve = await signedIn(env, "eve@example.com");
    expect((await view(eve.cookie)).linked).toEqual([]);
    expect((await post(7003, { project_id: null }, eve.cookie)).status).toBe(403);

    // with no answer from GitHub at all (it ran out), the links are still hers to take away
    advance(31 * 60_000);
    expect((await view()).connected).toBeNull();
    expect((await view()).linked).toHaveLength(2);
    expect((await post(REPO.id, { project_id: shop.id })).status).toBe(403);
    expect(await (await post(7003, { project_id: null })).json()).toEqual({ ok: true, repo: { id: 7003, project: null, paused: false } });
    expect(await (await post(REPO.id, { project_id: null })).json()).toEqual({ ok: true, repo: { id: REPO.id, project: null, paused: false } });
    expect(sql.rows("SELECT project_id, linked_by FROM github_repos ORDER BY repo_id")).toEqual([{ project_id: null, linked_by: null }, { project_id: null, linked_by: null }]);
    expect((await view()).linked).toEqual([]);
  });

  it("the account page asks the database a few times, however many repositories GitHub listed", async () => {
    const s = githubSetup();
    const { env, sql, me } = await connected("ada@example.com", s);
    const app = await createApp(env, me.cookie, "Shop");
    expect((await call(env, "POST", `/api/account/github/repos/${REPO.id}`, { cookie: me.cookie, body: { project_id: app.id } })).status).toBe(200);
    const view = async () => {
      const db = counting(sql.api);
      const r = await call({ ...env, DB: db.api }, "GET", "/api/account/github", { cookie: me.cookie, origin: null });
      expect(r.status).toBe(200);
      return { api: (await r.json()) as any, statements: db.count() };
    };
    const small = await view();
    expect(small.api.repos).toHaveLength(2);

    // GitHub's answer with 300 repositories of two installations (the most it keeps), one of them paused
    const row = sql.rows("SELECT id, data FROM challenges WHERE kind = 'ghapp:grant'")[0]!;
    const grant = JSON.parse(String(row.data));
    for (let i = 0; i < 298; i++) grant.repos.push({ id: 100_000 + i, name: `${i % 2 ? "acme" : "beta"}/r${String(i).padStart(3, "0")}`, private: i % 7 === 0, installation: i % 2 ? INSTALLATION : 9002, push: true });
    sql.db.prepare("UPDATE challenges SET data = ? WHERE id = ?").run(JSON.stringify(grant), row.id as string);
    sql.db.prepare("INSERT INTO github_installations (id, account_id, account_login, account_type, selection, created, updated) VALUES (9002, 502, 'beta', 'Organization', 'all', ?, ?)").run(now().toISOString(), now().toISOString());
    sql.db.prepare("INSERT INTO github_repos (repo_id, installation_id, full_name, private, paused, updated) VALUES (100297, ?, 'acme/r297', 0, 1, ?)").run(INSTALLATION, now().toISOString());
    const big = await view();
    expect(big.api.repos).toHaveLength(300);
    expect(big.api.installations.map((i: any) => i.login)).toEqual(["acme", "beta"]);
    // what is kept for a repository is still found for each one
    expect(big.api.repos.find((x: any) => x.id === REPO.id)).toMatchObject({ project: app.id, paused: false });
    expect(big.api.repos.find((x: any) => x.id === 100_297)).toMatchObject({ project: null, paused: true });
    expect(big.api.repos.filter((x: any) => x.project || x.paused)).toHaveLength(2);
    expect(big.api.repos.filter((x: any) => x.needsPlan)).toHaveLength(44);
    // what the app is doing on each of them came with the rest
    expect(big.api.repos.every((x: any) => x.evidence === false && x.prs === 0 && x.last === null)).toBe(true);
    // 298 more repositories and one more installation cost a handful of statements, not one or two each (what is
    // kept for them, and what the app has done on them: one statement each per 90 repositories)
    expect(big.statements - small.statements).toBeLessThanOrEqual(9);
    expect(big.statements).toBeLessThanOrEqual(20);
  });
});

describe("github app: the worker still bundles for Workers", () => {
  it("with the app in it, the worker's bundle imports no Node module, and the app's pages carry no bundler helper in their scripts", async () => {
    // as Wrangler bundles it (test/bundle.test.ts): esm, keepNames, and no Node platform to fall back on
    const out = await build({ entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))], bundle: true, format: "esm", platform: "neutral", keepNames: true, write: false, logLevel: "silent", metafile: true });
    const code = out.outputFiles[0]!.text;
    expect(code).not.toMatch(/from "node:/);
    expect(code).not.toMatch(/\brequire\(/);
    const inputs = Object.keys(out.metafile.inputs);
    // the reporter's summariser is bundled from its source, not copied
    expect(inputs.some((i) => i.endsWith("packages/playwright/src/summarize.ts"))).toBe(true);
    for (const f of ["zip.ts", "yaml.ts", "handlers.ts", "review.ts"]) expect(inputs.some((i) => i.endsWith(`src/github/${f}`)), f).toBe(true);
    // nothing from the reporter that touches a file system or Playwright came with it
    expect(inputs.filter((i) => i.includes("packages/playwright/")).map((i) => i.split("/").pop()).sort()).toEqual(["loads.ts", "schema.ts", "summarize.ts", "types.ts"]);
    const { env } = githubSetup();
    const me = await signedIn(env);
    for (const path of ["/github", "/github/setup", "/account/github"]) {
      const html = await (await call(env, "GET", path, { cookie: me.cookie, origin: null })).text();
      for (const m of html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)) expect(m[1], path).not.toContain("__name(");
    }
  });
});

describe("github app: Connect GitHub when GitHub falters (http.ts connectCallback: one more try, and the step is named)", () => {
  const EXCHANGE = "/login/oauth/access_token";
  type GithubFetch = ReturnType<typeof fakeGithub>["fetch"];
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const pathOf = (input: string) => new URL(input).pathname;
  const grants = (sql: ReturnType<typeof githubSetup>["sql"]) => sql.rows("SELECT * FROM challenges WHERE kind = 'ghapp:grant'").length;
  /** The callback's own log lines (they name a step and a kind of failure, never a token or a code). */
  const watch = () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    return { last: () => log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("github connect:")).at(-1), all: () => log.mock.calls.map((c) => String(c[0])).join("\n"), done: () => log.mockRestore() };
  };
  /** Connect GitHub for a signed-in session with GitHub played by `fetch`: the callback's answer and the pauses it asked for. */
  async function comeBack(env: Parameters<typeof call>[0], me: { cookie: string }, fetch: GithubFetch, code = "good-code") {
    const start = await call(env, "GET", "/github/connect", { cookie: me.cookie, origin: null });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const waits: number[] = [];
    const back = await call(env, "GET", `/github/callback?code=${code}&state=${encodeURIComponent(state)}`, {
      cookie: `${me.cookie}; ${cookieOf(start, "gc_oauth_ghapp")!}`,
      origin: null,
      fetch,
      wait: async (ms) => void waits.push(ms),
    });
    return { back, waits };
  }

  it("the code is handed in once more when the request itself gets no answer, and never after GitHub answered about the code", async () => {
    const log = watch();
    try {
      const s = githubSetup();
      const gh = fakeGithub();
      person(gh);
      const me = await signedIn(s.env);
      // the network fails once: the second try connects, with no pause (nothing was answered yet)
      let n = 0;
      const flaky: GithubFetch = async (input, init) => {
        if (pathOf(input) === EXCHANGE && ++n === 1) throw new TypeError("network");
        return gh.fetch(input, init);
      };
      const first = await comeBack(s.env, me, flaky);
      expect(first.back.status).toBe(302);
      expect(first.back.headers.get("location")).toBe("/account/github?connected=1");
      expect(n).toBe(2);
      expect(first.waits).toEqual([]);
      expect(grants(s.sql)).toBe(1);
      // GitHub's own 503, once
      n = 0;
      const down: GithubFetch = async (input, init) => (pathOf(input) === EXCHANGE && ++n === 1 ? new Response("unavailable", { status: 503 }) : gh.fetch(input, init));
      expect((await comeBack(s.env, me, down)).back.status).toBe(302);
      expect(n).toBe(2);
      // no answer twice: twice is all, and the page and the log name the step
      n = 0;
      const dead: GithubFetch = async (input, init) => {
        if (pathOf(input) !== EXCHANGE) return gh.fetch(input, init);
        n++;
        throw new DOMException("The operation timed out.", "TimeoutError");
      };
      const third = await comeBack(s.env, me, dead);
      expect(third.back.status).toBe(502);
      const html = await third.back.text();
      expect(html).toContain("GitHub was not connected");
      expect(html).toContain("GitHub did not answer when asked to confirm your sign-in. Start again in a minute.");
      expect(n).toBe(2);
      expect(log.last()).toBe("github connect: failed: code: timeout (asked twice)");
      // the first try got no answer but GitHub had taken the code: the second try's "already used" is not the person's doing
      n = 0;
      const taken: GithubFetch = async (input, init) => {
        if (pathOf(input) !== EXCHANGE) return gh.fetch(input, init);
        if (++n === 1) throw new TypeError("network");
        return json(200, { error: "bad_verification_code" });
      };
      const fourth = await comeBack(s.env, me, taken);
      expect(fourth.back.status).toBe(502);
      const said = await fourth.back.text();
      expect(said).toContain("GitHub did not answer when asked to confirm your sign-in.");
      expect(said).not.toContain("already used");
      // GitHub answered about the code (one it does not accept): asked once, and told as before
      const before = gh.calls.length;
      const fifth = await comeBack(s.env, me, gh.fetch, "bad-code");
      expect(fifth.back.status).toBe(400);
      expect(await fifth.back.text()).toContain("this link was already used or has expired");
      expect(gh.calls.slice(before).filter((c) => c.path === EXCHANGE)).toHaveLength(1);
      // nothing in a log line but the step and the kind
      expect(log.all()).not.toMatch(/good-code|bad-code|ghu_/);
    } finally {
      log.done();
    }
  });

  it("GitHub's answers about the person are asked for once more, after a pause, when it refuses a token it just issued or does not answer", async () => {
    const log = watch();
    try {
      const s = githubSetup();
      const me = await signedIn(s.env);
      // 401 to the first question, once: the second pass connects, and the code was handed in once only
      let refused = 0;
      const gh = fakeGithub({ answer: (c) => (c.path === "/user" && ++refused === 1 ? json(401, { message: "Bad credentials" }) : undefined) });
      person(gh);
      const first = await comeBack(s.env, me, gh.fetch);
      expect(first.back.status).toBe(302);
      expect(first.waits).toEqual([RETRY_WAIT_MS]);
      expect(gh.calls.filter((c) => c.path === "/user")).toHaveLength(2);
      expect(gh.calls.filter((c) => c.path === EXCHANGE)).toHaveLength(1);
      expect(grants(s.sql)).toBe(1);
      // refused both times: one pause, two passes, and the step is named
      const gh2 = fakeGithub({ answer: (c) => (c.path === "/user/installations" ? json(401, { message: "Bad credentials" }) : undefined) });
      person(gh2);
      const second = await comeBack(s.env, me, gh2.fetch);
      expect(second.back.status).toBe(502);
      expect(await second.back.text()).toContain("GitHub did not say where the app is installed. Start again in a minute.");
      expect(second.waits).toEqual([RETRY_WAIT_MS]);
      expect(gh2.calls.filter((c) => c.path === "/user/installations")).toHaveLength(2);
      expect(log.last()).toBe("github connect: failed: installations: unauthorized 401 (asked twice)");
      // GitHub's 503 on an installation's repositories: the client's own second request each pass, then the page
      const gh3 = fakeGithub({ answer: (c) => (c.path === `/user/installations/${INSTALLATION}/repositories` ? json(503, { message: "Service unavailable" }) : undefined) });
      person(gh3);
      const third = await comeBack(s.env, me, gh3.fetch);
      expect(third.back.status).toBe(502);
      expect(await third.back.text()).toContain("GitHub did not say which repositories the app is on. Start again in a minute.");
      expect(third.waits).toEqual([RETRY_WAIT_MS]);
      expect(gh3.calls.filter((c) => c.path.endsWith("/repositories"))).toHaveLength(4);
      expect(log.last()).toBe("github connect: failed: repositories: server 503 (asked twice)");
    } finally {
      log.done();
    }
  });

  it("a refusal, a rate limit or an answer that names nobody is asked for once, and nothing is asked again once the callback has taken too long", async () => {
    const log = watch();
    try {
      const s = githubSetup();
      const me = await signedIn(s.env);
      const once = async (gh: ReturnType<typeof fakeGithub>, path: string) => {
        person(gh);
        const r = await comeBack(s.env, me, gh.fetch);
        expect(r.waits, path).toEqual([]);
        expect(gh.calls.filter((c) => c.path === path), path).toHaveLength(1);
        return { status: r.back.status, html: await r.back.text() };
      };
      const forbidden = await once(fakeGithub({ answer: (c) => (c.path === "/user" ? json(403, { message: "Resource not accessible by integration" }) : undefined) }), "/user");
      expect(forbidden.status).toBe(502);
      expect(forbidden.html).toContain("GitHub did not say who you are. Start again in a minute.");
      expect(log.last()).toBe("github connect: failed: who: forbidden 403");
      const limited = await once(fakeGithub({ answer: (c) => (c.path === "/user/installations" ? json(429, { message: "API rate limit exceeded" }, { "retry-after": "60" }) : undefined) }), "/user/installations");
      expect(limited.status).toBe(502);
      expect(limited.html).toContain("GitHub is limiting requests right now. Start again in a few minutes.");
      expect(log.last()).toBe("github connect: failed: installations: rate_limited 429");
      const nobody = fakeGithub();
      nobody.user.login = "dependabot[bot]";
      const unnamed = await once(nobody, "/user");
      expect(unnamed.status).toBe(502);
      expect(unnamed.html).toContain("GitHub did not say who you are.");
      // a 401 that would be asked again, but the callback has already taken longer than RETRY_WITHIN_MS
      const slow = await once(
        fakeGithub({
          answer: (c) => {
            if (c.path !== "/user") return undefined;
            advance(RETRY_WITHIN_MS + 1);
            return json(401, { message: "Bad credentials" });
          },
        }),
        "/user",
      );
      expect(slow.status).toBe(502);
      expect(log.last()).toBe("github connect: failed: who: unauthorized 401");
      expect(grants(s.sql)).toBe(0);
    } finally {
      log.done();
    }
  });

  it("this server's own write failing is tried once more, and is not called GitHub's failure", async () => {
    const log = watch();
    try {
      const s = githubSetup();
      const gh = fakeGithub();
      person(gh);
      const me = await signedIn(s.env);
      // the same database, with the installation's row refusing to be written `fails` times, sent alone (run) or in a
      // batch (the stand-in's batch runs each statement with all(): store.ts writes the row with the day's count)
      let fails = 0;
      const refused = (text: string) => text.startsWith("INSERT INTO github_installations") && fails-- > 0;
      const lost = () => Promise.reject(new Error("D1_ERROR: Network connection lost."));
      const wrap = (text: string, st: D1Stmt): D1Stmt => ({
        bind: (...v: unknown[]) => wrap(text, st.bind(...v)),
        first: <T>() => st.first<T>(),
        all: <T>() => (refused(text) ? lost() : st.all<T>()),
        run: () => (refused(text) ? lost() : st.run()),
      });
      const db: D1Like = { prepare: (text) => wrap(text, s.sql.api.prepare(text)), batch: (stmts) => s.sql.api.batch(stmts) };
      const env = { ...s.env, DB: db };
      fails = 1;
      const first = await comeBack(env, me, gh.fetch);
      expect(first.back.status).toBe(302);
      expect(first.waits).toEqual([RETRY_WAIT_MS]);
      expect(grants(s.sql)).toBe(1);
      // the failed try wrote no count: the installation is counted once
      expect(s.sql.rows("SELECT SUM(installs) AS n FROM github_install_days")).toEqual([{ n: 1 }]);
      fails = 99;
      const second = await comeBack(env, me, gh.fetch);
      expect(second.back.status).toBe(500);
      const html = await second.back.text();
      expect(html).toContain("GitHub answered, but GenClass could not save what it said. Start again in a minute.");
      expect(html).not.toContain("GitHub did not");
      expect(second.waits).toEqual([RETRY_WAIT_MS]);
      expect(log.last()).toBe("github connect: failed: save: error (asked twice)");
    } finally {
      log.done();
    }
  });
});
