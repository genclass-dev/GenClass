// The GitHub App's pages and the link between a repository and a GenClass app where a plan leaves private repositories
// out: plans.json version 9's plans (test/fixtures/plans-v9.json), where Free had no `github_private`. Version 10
// (2026-12-04) gives every plan private repositories, Free too (test/github-link.test.ts), but the code still reads
// the entitlement from any plan file that leaves it out: the pages then say private repositories come with a paid
// plan (src/github/pages.ts FREE_PRIVATE), a connected account on such a plan is told its private repositories need
// one, and connecting never takes an installation from an account whose plan includes them for one whose plan does
// not (src/github/http.ts manageInstallation).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { planById } from "../src/plans.js";
import { call, cliToken, createApp, now, resetClock, setPlan, signedIn } from "./account-helpers.js";
import { APP_ID, fakeGithub, githubSetup, INSTALLATION, OWNER, REPO } from "./github-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

beforeEach(() => {
  resetClock();
});

// (the helpers below are test/github-link.test.ts's own, copied: importing that file would run its tests here too)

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

describe("github app on plans.json version 9's plans (Free without github_private): its pages", () => {
  it("runs on the version 9 file: Free leaves private repositories out, a paid plan has them", () => {
    expect(planById("free").entitlements.github_private).toBe(false);
    expect(planById("team").entitlements.github_private).toBe(true);
  });

  it("/github and /github/setup say private repositories come with a paid plan, and an open server still says it reviews them", async () => {
    const { env } = githubSetup();
    const landing = await (await call(env, "GET", "/github", { origin: null })).text();
    expect(landing).toContain("<b>Public repositories:</b> free");
    expect(landing).toContain('<b>Private repositories:</b> with a paid plan (<a href="/account/billing">the plans</a>). Without one, a private repository is not read at all.');
    expect(landing).not.toContain("Free included");
    const setupPage = await (await call(env, "GET", `/github/setup?installation_id=${INSTALLATION}&setup_action=install`, { origin: null })).text();
    expect(setupPage).toContain("<b>What it costs:</b> public repositories are free, for every account and organization. Private repositories come with a paid plan.");
    const open = githubSetup({ GITHUB_APP_PRIVATE_REPOS: "open" });
    expect(await (await call(open.env, "GET", "/github", { origin: null })).text()).toContain("included while the app is in beta.");
    expect(await (await call(open.env, "GET", "/github/setup", { origin: null })).text()).toContain("This server reviews private repositories too.");
  });
});

describe("github app on plans.json version 9's plans (Free without github_private): who manages an installation (src/github/http.ts header, src/github/entitlement.ts)", () => {
  it("connecting never takes an installation from an account whose plan includes private repositories for one whose plan does not", async () => {
    const s = githubSetup();
    const paying = await connected("ada@example.com", s, ownAccount());
    withPrivatePlan(s.sql, paying.me.account.id);
    const free = await connected("ada.second@example.com", s, ownAccount());
    expect(managerOf(s.sql)).toBe(paying.me.account.id);
    // with such a plan of its own it takes over, as between two accounts without one
    withPrivatePlan(s.sql, free.me.account.id);
    await connect(s.env, free.me, ownAccount());
    expect(managerOf(s.sql)).toBe(free.me.account.id);
    // an account the operator set for it by hand is kept the same way
    const company = await signedIn(s.env, "billing@example.com");
    withPrivatePlan(s.sql, company.account.id);
    s.sql.db.prepare("UPDATE github_installations SET owner = ? WHERE id = ?").run(company.account.id, INSTALLATION);
    await connected("ada.third@example.com", s, ownAccount());
    expect(managerOf(s.sql)).toBe(company.account.id);
  });
});

describe("github app on plans.json version 9's plans (Free without github_private): linking a repository to a GenClass app", () => {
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
    expect(html).toContain("not reviewed: private repositories need a plan");
    expect(html).not.toContain("other/secret");
    const api = (await (await call(env, "GET", "/api/account/github", { cookie: me.cookie, origin: null })).json()) as any;
    expect(api.repos.map((x: any) => [x.name, x.push, x.project])).toEqual([
      ["acme/docs", false, null],
      ["acme/shop", true, null],
    ]);
    expect(api.privatePlan).toBe(false);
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
});
