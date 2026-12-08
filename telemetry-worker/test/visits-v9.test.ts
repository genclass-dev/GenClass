// Funnels (docs/runtime/ANALYTICS.md section 3.1, test/visits.test.ts) on a plan without visitor analytics: on
// billing/plans.json version 9 (test/fixtures/plans-v9.json) Free has no entitlement analytics, so its funnels cannot be
// saved, from the private link or in account mode. Since version 10 every plan has visitor analytics.
import { describe, expect, it, vi } from "vitest";
import { call, createApp, setup as acctSetup, signedIn } from "./account-helpers.js";
import { createProject } from "../src/dashboard.js";
import { handle } from "../src/collector.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

const NOW = new Date("2026-10-25T12:00:00Z");

describe("on version 9's plans (Free without visitor analytics): funnels (stored per app, counted from the visits' routes)", () => {
  it("on a plan without visitor analytics (Free) funnels cannot be saved: a 403 that names the plan and the plans page", async () => {
    const { env, sql } = acctSetup();
    const p = await createProject(sql.api, "Shop", NOW);
    const body = JSON.stringify({ funnels: [{ name: "Signup", steps: ["/", "/signup"] }] });
    const link = await handle(new Request(`https://genclass.dev/api/projects/${p.secret}/funnels`, { method: "PUT", body, headers: { "content-type": "application/json" } }), env, { now: () => NOW });
    expect(link.status).toBe(403);
    expect(await link.json()).toEqual({
      ok: false,
      // the paid plan's display name is Pro since 2026-11-12 (its id stays team)
      error: "funnels are part of visitor analytics, which comes with the Solo Dev plan; see the plans at https://genclass.dev/account/billing",
      upgrade_url: "https://genclass.dev/account/billing",
    });
    const { cookie } = await signedIn(env);
    const appRow = await createApp(env, cookie);
    const acct = await call(env, "PUT", `/api/account/projects/${appRow.id}/funnels`, { body: JSON.parse(body), cookie });
    expect(acct.status).toBe(403);
    expect(((await acct.json()) as { upgrade_url: string }).upgrade_url).toBe("https://genclass.dev/account/billing");
    expect(sql.rows("SELECT funnels FROM projects WHERE funnels IS NOT NULL")).toEqual([]);
  });
});
