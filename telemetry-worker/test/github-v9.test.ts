// The GitHub App's gate on private repositories on plans.json version 9's plans (test/fixtures/plans-v9.json), where
// Free had no `github_private`: a private repository of an installation whose managing account is on such a plan is
// not read, and it is reviewed once a plan that includes them applies (src/github/entitlement.ts repoEntitled).
// Version 10 (2026-12-04) gives every plan private repositories, Free too (test/github.test.ts), but the code still
// reads the entitlement from any plan file that leaves it out.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { planById } from "../src/plans.js";
import { now, resetClock, setPlan, signedIn } from "./account-helpers.js";
import { deliver, fakeGithub, githubSetup, installationCreated, OWNER, pullRequest, REPO, result, SHA1, SHA2 } from "./github-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

beforeEach(() => {
  resetClock();
});

describe("github app: private repositories, on plans.json version 9's plans (Free without github_private)", () => {
  const PRIVATE = { ...REPO, id: 7002, name: "vault", full_name: "acme/vault", private: true };
  const openPr = (env: Parameters<typeof deliver>[0], gh: ReturnType<typeof fakeGithub>) => pullRequest(env, gh, "opened", 3, SHA1, { head: { sha: SHA1, ref: "f", repo: { id: PRIVATE.id } }, base: { ref: "main", repo: { id: PRIVATE.id } } }, PRIVATE);

  it("runs on the version 9 file: Free leaves private repositories out", () => {
    expect(planById("free").entitlements.github_private).toBe(false);
  });

  it("reviewed when the server is open, when the managing account's plan includes them, or with a paid Marketplace plan", async () => {
    const open = githubSetup({ GITHUB_APP_PRIVATE_REPOS: "open" });
    const g1 = fakeGithub();
    g1.repos.set(PRIVATE.full_name, PRIVATE.id);
    expect(await result(await openPr(open.env, g1))).toBe("no race files");

    const plan = githubSetup();
    const g2 = fakeGithub();
    g2.repos.set(PRIVATE.full_name, PRIVATE.id);
    await deliver(plan.env, "installation", installationCreated(), { fetch: g2.fetch });
    const me = await signedIn(plan.env);
    plan.sql.db.prepare("UPDATE github_installations SET owner = ?").run(me.account.id);
    expect(await result(await openPr(plan.env, g2))).toBe("private repository without a plan");
    // GenClass's own grant gives Enterprise, whose entitlements include private repositories
    setPlan(plan.sql, me.account.id, "free", { comp_until: new Date(now().getTime() + 86_400_000).toISOString() });
    expect(await result(await pullRequest(plan.env, g2, "synchronize", 3, SHA2, { head: { sha: SHA2, ref: "f", repo: { id: PRIVATE.id } } }, PRIVATE))).toBe("no race files");

    const market = githubSetup();
    const g3 = fakeGithub();
    g3.repos.set(PRIVATE.full_name, PRIVATE.id);
    const purchase = (action: string, cents: number) => ({ action, effective_date: "2026-10-13T00:00:00Z", marketplace_purchase: { account: { id: OWNER.id, login: OWNER.login, type: "Organization" }, plan: { id: 31, name: cents ? "Team" : "Open source", monthly_price_in_cents: cents }, unit_count: 1, on_free_trial: false, free_trial_ends_on: null } });
    expect(await result(await deliver(market.env, "marketplace_purchase", purchase("purchased", 0), { fetch: g3.fetch, path: "/api/github/marketplace" }))).toBe("purchased");
    expect(await result(await openPr(market.env, g3))).toBe("private repository without a plan");
    expect(await result(await deliver(market.env, "marketplace_purchase", purchase("changed", 2900), { fetch: g3.fetch, path: "/api/github/marketplace" }))).toBe("changed");
    expect(market.sql.rows("SELECT account_id, plan_name, monthly_cents FROM github_marketplace")).toEqual([{ account_id: OWNER.id, plan_name: "Team", monthly_cents: 2900 }]);
    expect(await result(await pullRequest(market.env, g3, "synchronize", 3, SHA2, { head: { sha: SHA2, ref: "f", repo: { id: PRIVATE.id } } }, PRIVATE))).toBe("no race files");
    expect(await result(await deliver(market.env, "marketplace_purchase", { ...purchase("pending_change", 0) }, { fetch: g3.fetch, path: "/api/github/marketplace" }))).toBe("pending change");
    expect(JSON.parse(String(market.sql.rows("SELECT pending FROM github_marketplace")[0]!.pending))).toMatchObject({ plan_id: 31 });
    expect(await result(await deliver(market.env, "marketplace_purchase", purchase("cancelled", 2900), { fetch: g3.fetch, path: "/api/github/marketplace" }))).toBe("cancelled");
    expect(market.sql.rows("SELECT * FROM github_marketplace")).toEqual([]);
  });
});
