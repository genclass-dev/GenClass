import { beforeEach, describe, expect, it } from "vitest";
import { codesOf, isCode, LIFETIME_UNTIL, makeCode, normaliseCode } from "../src/appsumo.js";
import { accessOf, appsCovered, planById } from "../src/plans.js";
import { makeCodes } from "../scripts/appsumo-codes.mjs";
import { call, cliToken, fakeStripe, now, resetClock, setup, signedIn } from "./account-helpers.js";

// AppSumo codes (src/appsumo.ts, the owner 2026-11-24: launch on AppSumo; 2026-11-25: Pro for life, not Business): a
// signed code is redeemed once, by one account, which then has Pro (Solo Dev since 2026-11-29) for life with its own
// limits (billing/plans.json version 10: 10 apps, 180 days, one developer), never billed; one code per account.
const SOLO = planById("team");

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
beforeEach(() => resetClock());

const redeem = (env: ReturnType<typeof setup>["env"], cookie: string, code: unknown) => call(env, "POST", "/api/account/appsumo", { body: { code }, cookie });
const grant = (sql: ReturnType<typeof setup>["sql"], id: string) => sql.rows("SELECT comp_plan, comp_until FROM accounts WHERE id = ?", id)[0] as { comp_plan: string | null; comp_until: string | null };

describe("AppSumo codes: what a code is (src/appsumo.ts)", () => {
  it("a code is GC-<12>-<8> in Crockford base32, signed with the secret; another secret's code or a changed one fails", async () => {
    const code = await makeCode(SECRET);
    expect(code).toMatch(/^GC-[0-9A-HJKMNP-TV-Z]{12}-[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(await isCode(SECRET, code)).toBe(true);
    expect(await isCode("another-secret-0123456789abcdef0123456789", code)).toBe(false);
    const flipped = code.slice(0, -1) + (code.endsWith("0") ? "1" : "0");
    expect(await isCode(SECRET, flipped)).toBe(false);
    // pasted with spaces or in lower case, it is the same code
    expect(normaliseCode(` ${code.toLowerCase()} `)).toBe(code);
    expect(normaliseCode("GC-XXXX")).toBeNull();
  });

  it("the CSV script makes codes the collector accepts, all different", async () => {
    const codes = await makeCodes(SECRET, 200);
    expect(new Set(codes).size).toBe(200);
    for (const c of codes.slice(0, 20)) expect(await isCode(SECRET, c)).toBe(true);
  });
});

describe("AppSumo codes: redeeming (POST /api/account/appsumo, /account/appsumo)", () => {
  it("a code gives Solo Dev for life with Solo Dev's own limits (version 10: 10 apps, one developer); a second code on the account is refused", async () => {
    const { env, sql } = setup({ APPSUMO_CODE_SECRET: SECRET });
    const me = await signedIn(env);
    const [a, b] = await makeCodes(SECRET, 2);
    const r1 = await redeem(env, me.cookie, a);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ ok: true, plan: "Solo Dev", codes: 1, already: false });
    expect(grant(sql, me.account.id)).toEqual({ comp_plan: "team", comp_until: LIFETIME_UNTIL });
    const access = accessOf({ plan: null, stripe_mode: null, ...grant(sql, me.account.id) }, null, now());
    expect(access).toMatchObject({ source: "comp", lifetime: true, seats: 1 });
    expect(access.plan.id).toBe("team");
    // a grant GenClass gives by hand covers every app; a lifetime one covers Solo Dev's (10 since plans.json version 10)
    expect(SOLO.limits.apps).toBe(10);
    expect(await appsCovered(sql.api, me.account.id, env, now())).toBe(SOLO.limits.apps);
    const r2 = await redeem(env, me.cookie, b);
    expect(r2.status).toBe(409);
    expect(((await r2.json()) as any).error).toContain("one code is all an account takes");
    expect(await codesOf(sql.api, me.account.id)).toBe(1);
    expect(grant(sql, me.account.id).comp_plan).toBe("team");
  });

  it("Plan and billing shows Solo Dev for life with its code and no price or trial; checkout is refused; the sidebar says 0 of 10 apps (version 10)", async () => {
    const { env } = setup({ APPSUMO_CODE_SECRET: SECRET, STRIPE_SECRET_KEY: "sk_live_fake" });
    const me = await signedIn(env);
    const code = await makeCode(SECRET);
    expect((await redeem(env, me.cookie, code)).status).toBe(200);
    const html = await (await call(env, "GET", "/account/billing", { cookie: me.cookie })).text();
    expect(html).toContain("<b>Solo Dev for life</b> from AppSumo");
    expect(html).toContain(`<code>${code}</code>`);
    expect(html).toContain("up to 10 apps, 20,000 recordings a month across them and one developer");
    expect(html).toContain("nothing is ever billed");
    expect(html).toContain("Lifetime, from AppSumo");
    // the usage tiles on top say the same: the plan for life, its apps against Solo Dev's 10, no trial anywhere
    expect(html).toContain('<p class="ut-v name">Solo Dev</p>');
    expect(html).toContain("For life, from AppSumo<br>180 days of history");
    for (const sold of ["$25", "$79", "days free", "Upgrade to", "billed monthly", "set up by GenClass"]) expect(html).not.toContain(sold);
    const s = fakeStripe();
    const r = await call(env, "POST", "/api/billing/checkout", { body: { plan: "business" }, cookie: me.cookie, fetch: s.fetch });
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error).toContain("for life, from AppSumo");
    expect(s.calls).toEqual([]);
    const g = (await (await call(env, "GET", "/api/account/glance", { cookie: me.cookie })).json()) as any;
    expect(g).toMatchObject({ plan: "Solo Dev", status: "for life", apps: { used: 0, of: 10 }, note: "0 of 10 apps" });
  });

  it("a code works once: the same account again is told it has it, another account is refused", async () => {
    const { env } = setup({ APPSUMO_CODE_SECRET: SECRET });
    const ada = await signedIn(env, "ada@example.com");
    const bob = await signedIn(env, "bob@example.com");
    const code = await makeCode(SECRET);
    expect((await redeem(env, ada.cookie, code)).status).toBe(200);
    const again = await redeem(env, ada.cookie, code);
    expect(await again.json()).toMatchObject({ ok: true, already: true, codes: 1 });
    const other = await redeem(env, bob.cookie, code);
    expect(other.status).toBe(409);
    expect(((await other.json()) as any).error).toBe("this code was redeemed already");
  });

  it("a code that is not ours is refused and records nothing", async () => {
    const { env, sql } = setup({ APPSUMO_CODE_SECRET: SECRET });
    const me = await signedIn(env);
    const forged = await makeCode("someone-else-0123456789abcdef0123456789");
    for (const bad of [forged, "GC-AAAA", "", 42]) {
      const r = await redeem(env, me.cookie, bad);
      expect(r.status).toBe(400);
    }
    expect(sql.rows("SELECT COUNT(*) AS n FROM appsumo_codes")[0]!.n).toBe(0);
    expect(grant(sql, me.account.id).comp_until).toBeNull();
  });

  it("a higher grant GenClass gave by hand stays as it is", async () => {
    const { env, sql } = setup({ APPSUMO_CODE_SECRET: SECRET });
    const me = await signedIn(env);
    sql.db.prepare("UPDATE accounts SET comp_plan = 'enterprise', comp_until = '2027-06-01T00:00:00.000Z' WHERE id = ?").run(me.account.id);
    expect((await redeem(env, me.cookie, await makeCode(SECRET))).status).toBe(200);
    expect(grant(sql, me.account.id)).toEqual({ comp_plan: "enterprise", comp_until: "2027-06-01T00:00:00.000Z" });
  });

  it("only a signed-in browser on genclass.dev redeems: signed out 401, another site 403, the CLI's token 403; no secret 503", async () => {
    const { env } = setup({ APPSUMO_CODE_SECRET: SECRET });
    const me = await signedIn(env);
    const code = await makeCode(SECRET);
    expect((await call(env, "POST", "/api/account/appsumo", { body: { code } })).status).toBe(401);
    expect((await call(env, "POST", "/api/account/appsumo", { body: { code }, cookie: me.cookie, origin: "https://evil.example" })).status).toBe(403);
    const bearer = await cliToken(env, me.cookie);
    expect((await call(env, "POST", "/api/account/appsumo", { body: { code }, bearer, origin: null })).status).toBe(403);
    const off = setup({});
    const you = await signedIn(off.env);
    expect((await redeem(off.env, you.cookie, code)).status).toBe(503);
  });

  it("the page sends a signed-out buyer to sign in and back with the code, and fills it in", async () => {
    const { env } = setup({ APPSUMO_CODE_SECRET: SECRET });
    const code = await makeCode(SECRET);
    const out = await call(env, "GET", `/account/appsumo?code=${code}`);
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/account/appsumo?code=${code}`)}`);
    const me = await signedIn(env);
    const html = await (await call(env, "GET", `/account/appsumo?code=${code.toLowerCase()}`, { cookie: me.cookie })).text();
    expect(html).toContain("Redeem your AppSumo code");
    expect(html).toContain(`value="${code}"`);
    // a query that is not a code is not echoed
    const odd = await (await call(env, "GET", `/account/appsumo?code=%22%3E%3Cscript%3E`, { cookie: me.cookie })).text();
    expect(odd).not.toContain("<script>alert");
    expect(odd).toContain('value=""');
  });
});
