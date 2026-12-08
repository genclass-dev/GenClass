// Private prices (PLANS_PRIVATE, test/private-prices.test.ts) where the genclass command is a paid plan's: on
// billing/plans.json version 9 (test/fixtures/plans-v9.json) Free has no entitlement cli, so the command's answer about
// itself (src/cli.ts cliJson) names Solo Dev and its price, which is the visitor's. Since version 10 every plan has the
// command. The values here are made up ("ZZ" is no country).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLI_ACCOUNT_FROM } from "../src/cli.js";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { usePrivatePlans } from "../src/plans.js";
import { resetStripeCache } from "../src/stripe.js";
import { call, cliToken, GENCLASS_PORTAL, resetClock, setNow, setup, signedIn, WEBHOOK_SECRET } from "./account-helpers.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

const PRIVATE = JSON.stringify({
  plans: {
    team: {
      stripe_product: "genclass_team_alt",
      country_prices: [{ countries: ["ZZ"], name: "Zedland", price_usd_cents: { monthly: 2000, yearly: null }, stripe_lookup_keys: { monthly: "genclass_team_zz_monthly", yearly: null } }],
    },
  },
});
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL, PLANS_PRIVATE: PRIVATE };

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
});
afterEach(() => usePrivatePlans(undefined));

describe("private prices (PLANS_PRIVATE) on version 9's plans (a Free without the genclass command)", () => {
  it("the genclass command shows the visitor's price, and nothing about other prices", async () => {
    setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
    const t = setup(LIVE);
    const me = await signedIn(t.env, "grace@example.com");
    const token = await cliToken(t.env, me.cookie);
    for (const [country, want] of [["ZZ", "$20 / month"], ["FR", "$25 / month"]] as const) {
      const res = await call(t.env, "GET", "/api/cli/account", { bearer: token, origin: null, country });
      const cli = (await res.json()) as any;
      expect(res.status, JSON.stringify(cli)).toBe(200);
      expect(cli.cli.price, country).toBe(want);
      expect(JSON.stringify(cli), country).not.toContain("Zedland");
    }
  });
});
