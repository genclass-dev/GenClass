import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { normaliseEventCode } from "../src/event-codes.js";
import { personShare } from "../src/model-budget.js";
import { accessOf, appsCovered, pays, planById, projectAccess } from "../src/plans.js";
import { eventSql, makeEventCode } from "../scripts/event-codes.mjs";
import { call, cliToken, now, resetClock, setup, signedIn } from "./account-helpers.js";

// Event codes (src/event-codes.ts): one code per hackathon, used by many people, each of whom gets Solo Dev for the
// event's days with no card. The code ends by itself, by date and by count.
const SOLO = planById("team");
const DAY = 86_400_000;
beforeEach(() => resetClock());

type Sql = ReturnType<typeof setup>["sql"];
const later = (days: number) => new Date(now().getTime() + days * DAY).toISOString();
const add = (sql: Sql, o: { code?: string; max?: number; days?: number; closes?: string; opens?: string | null; off?: number } = {}) => {
  const code = o.code ?? "TESTHACKS-7Q2KXD";
  sql.db.prepare("INSERT INTO event_codes (code, event, plan, days, opens, closes, max_uses, created, off) VALUES (?, 'Test Hacks 2027', 'team', ?, ?, ?, ?, ?, ?)").run(code, o.days ?? 90, o.opens ?? null, o.closes ?? later(14), o.max ?? 300, now().toISOString(), o.off ?? 0);
  return code;
};
const redeem = (env: ReturnType<typeof setup>["env"], cookie: string, code: unknown) => call(env, "POST", "/api/account/event", { body: { code }, cookie });
const row = (sql: Sql, id: string) => sql.rows("SELECT plan, stripe_mode, comp_plan, comp_until, comp_own_limits, seats FROM accounts WHERE id = ?", id)[0] as any;

describe("event codes: redeeming", () => {
  it("gives Solo Dev until the end date with Solo Dev's own limits, and Free again after it", async () => {
    const { env, sql } = setup({});
    const me = await signedIn(env);
    const code = add(sql);
    const r = await redeem(env, me.cookie, ` ${code.toLowerCase()} `);
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(j).toMatchObject({ ok: true, plan: "Solo Dev", event: "Test Hacks 2027", already: false, next: "/account/get-started" });
    expect(Math.round((Date.parse(j.ends) - now().getTime()) / DAY)).toBe(90);
    const access = accessOf(row(sql, me.account.id), null, now());
    expect(access).toMatchObject({ source: "comp", capped: true, seats: 1 });
    expect(access.plan.id).toBe("team");
    expect(await appsCovered(sql.api, me.account.id, env, now())).toBe(SOLO.limits.apps);
    expect(accessOf(row(sql, me.account.id), null, new Date(now().getTime() + 91 * DAY)).plan.id).toBe("free");
    // the same code again once its days are over: told so, and nothing is given a second time
    sql.db.prepare("UPDATE event_redemptions SET ends = ? WHERE account_id = ?").run(later(-1), me.account.id);
    sql.db.prepare("UPDATE accounts SET comp_until = ?, comp_own_limits = ? WHERE id = ?").run(later(-1), later(-1), me.account.id);
    expect((await redeem(env, me.cookie, code)).status).toBe(410);
    expect(accessOf(row(sql, me.account.id), null, now()).plan.id).toBe("free");
  });

  it("draws on Free's part of the day's model calls, never on what is kept for customers; a grant by hand still does", async () => {
    const { env, sql } = setup({});
    const me = await signedIn(env);
    expect((await redeem(env, me.cookie, add(sql))).status).toBe(200);
    const mine = accessOf(row(sql, me.account.id), null, now());
    expect(mine.plan.id).toBe("team");
    expect(pays(mine)).toBe(false);
    expect(await personShare({ email_verified: 1 }, async () => pays(mine))).toBe("verified");
    // an app of the account too, which is what the background's share asks about
    sql.db.prepare("INSERT INTO projects (token, secret_hash, name, created, account_id) VALUES ('tok_event', 'h', 'Demo', ?, ?)").run(now().toISOString(), me.account.id);
    const app = await projectAccess(sql.api, sql.rows("SELECT * FROM projects WHERE token = 'tok_event'")[0] as any, env, now());
    expect(app.plan.id).toBe("team");
    expect(pays(app)).toBe(false);
    sql.db.prepare("UPDATE accounts SET comp_until = ? WHERE id = ?").run(later(400), me.account.id);
    expect(pays(accessOf(row(sql, me.account.id), null, now()))).toBe(true);
  });

  it("a grant given by hand afterwards is an ordinary one: every app, no seat limit", async () => {
    const { env, sql } = setup({});
    const me = await signedIn(env);
    expect((await redeem(env, me.cookie, add(sql))).status).toBe(200);
    sql.db.prepare("UPDATE accounts SET comp_until = ? WHERE id = ?").run(later(400), me.account.id);
    expect(accessOf(row(sql, me.account.id), null, now())).toMatchObject({ source: "comp", seats: null });
    expect(await appsCovered(sql.api, me.account.id, env, now())).toBeNull();
  });

  it("many people use one code, each once; the count stops it", async () => {
    const { env, sql } = setup({});
    const [ada, bob, cy] = [await signedIn(env, "ada@example.com"), await signedIn(env, "bob@example.com"), await signedIn(env, "cy@example.com")];
    const code = add(sql, { max: 2 });
    expect((await redeem(env, ada.cookie, code)).status).toBe(200);
    expect(await (await redeem(env, ada.cookie, code)).json()).toMatchObject({ ok: true, already: true });
    expect((await redeem(env, bob.cookie, code)).status).toBe(200);
    const full = await redeem(env, cy.cookie, code);
    expect(full.status).toBe(410);
    expect(row(sql, cy.account.id).comp_until).toBeNull();
    expect(sql.rows("SELECT COUNT(*) AS n FROM event_redemptions")[0]!.n).toBe(2);
  });

  it("a second event's code moves the end on, never adds up and never shortens a grant", async () => {
    const { env, sql } = setup({});
    const me = await signedIn(env);
    const long = (await (await redeem(env, me.cookie, add(sql, { code: "LONGHACKS-AAAAAA", days: 90 }))).json()) as any;
    const short = (await (await redeem(env, me.cookie, add(sql, { code: "SHORTHACKS-BBBBBB", days: 30 }))).json()) as any;
    expect(short).toMatchObject({ ok: true, ends: long.ends });
    const more = (await (await redeem(env, me.cookie, add(sql, { code: "MOREHACKS-CCCCCC", days: 120 }))).json()) as any;
    expect(Math.round((Date.parse(more.ends) - now().getTime()) / DAY)).toBe(120);
    expect(row(sql, me.account.id)).toMatchObject({ comp_until: more.ends, comp_own_limits: more.ends });
  });

  it("a higher grant stays as it is, and a paying account is refused and keeps its subscription", async () => {
    const { env, sql } = setup({ STRIPE_SECRET_KEY: "sk_live_fake" });
    const code = add(sql);
    const big = await signedIn(env, "big@example.com");
    sql.db.prepare("UPDATE accounts SET comp_plan = 'enterprise', comp_until = ? WHERE id = ?").run(later(10), big.account.id);
    expect(await (await redeem(env, big.cookie, code)).json()).toMatchObject({ ok: true, plan: "Enterprise", ends: later(10) });
    const pay = await signedIn(env, "pay@example.com");
    sql.db.prepare("UPDATE accounts SET plan = 'team', stripe_mode = 'live', subscription_status = 'active' WHERE id = ?").run(pay.account.id);
    const r = await redeem(env, pay.cookie, code);
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error).toContain("already pay for Solo Dev");
    expect(row(sql, pay.account.id).comp_until).toBeNull();
  });

  it("a code that is unknown, over, stopped or not open yet is refused and records nothing", async () => {
    const { env, sql } = setup({});
    const me = await signedIn(env);
    const over = add(sql, { code: "OVERHACKS-AAAAAA", closes: later(-1) });
    const off = add(sql, { code: "OFFHACKS-AAAAAA", off: 1 });
    const early = add(sql, { code: "EARLYHACKS-AAAAAA", opens: later(3) });
    for (const [code, status] of [["TESTHACKS-ZZZZZZ", 400], ["' OR 1=1 --", 400], [42, 400], ["", 400], [over, 410], [off, 410], [early, 409]] as const) expect((await redeem(env, me.cookie, code)).status, String(code)).toBe(status);
    expect(sql.rows("SELECT COUNT(*) AS n FROM event_redemptions")[0]!.n).toBe(0);
    expect(row(sql, me.account.id).comp_until).toBeNull();
  });

  it("only a signed-in browser on genclass.dev redeems", async () => {
    const { env, sql } = setup({});
    const me = await signedIn(env);
    const code = add(sql);
    expect((await call(env, "POST", "/api/account/event", { body: { code } })).status).toBe(401);
    expect((await call(env, "POST", "/api/account/event", { body: { code }, cookie: me.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(env, "POST", "/api/account/event", { body: { code }, bearer: await cliToken(env, me.cookie), origin: null })).status).toBe(403);
  });
});

describe("event codes: the pages", () => {
  it("a signed-out visitor goes to sign in and comes back with the code; what is not a code is not echoed", async () => {
    const { env } = setup({});
    const out = await call(env, "GET", "/account/event?code=testhacks-7q2kxd");
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent("/account/event?code=TESTHACKS-7Q2KXD")}`);
    const me = await signedIn(env);
    const html = await (await call(env, "GET", "/account/event?code=TESTHACKS-7Q2KXD", { cookie: me.cookie })).text();
    expect(html).toContain('value="TESTHACKS-7Q2KXD"');
    expect(html).toContain("No card, and nothing renews");
    expect(await (await call(env, "GET", '/account/event?code="><script>x', { cookie: me.cookie })).text()).toContain('value=""');
  });

  it("Plan and billing and the glance say when it ends", async () => {
    const { env, sql } = setup({ STRIPE_SECRET_KEY: "sk_live_fake" });
    const me = await signedIn(env);
    const { ends } = (await (await redeem(env, me.cookie, add(sql))).json()) as any;
    const html = await (await call(env, "GET", "/account/billing", { cookie: me.cookie })).text();
    expect(html).toContain(`<b>Solo Dev</b> until ${ends.slice(0, 10)} from your event code`);
    expect(html).toContain("up to 10 apps, 20,000 recordings a month across them and one developer");
    const g = (await (await call(env, "GET", "/api/account/glance", { cookie: me.cookie })).json()) as any;
    expect(g).toMatchObject({ plan: "Solo Dev", status: `until ${ends.slice(0, 10)}`, apps: { used: 0, of: 10 } });
  });
});

describe("event codes: making and counting them (scripts/)", () => {
  it("the script's codes are ones the collector takes, and its SQL runs", async () => {
    const { env, sql } = setup({});
    const code = makeEventCode("McHacks 14");
    expect(code).toMatch(/^MCHACKS14-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(normaliseEventCode(code)).toBe(code);
    sql.db.exec(eventSql({ name: "McHacks 14", event: "McHacks 14, Montreal's", closes: later(20).slice(0, 10), max_uses: 750 }, now(), code));
    const me = await signedIn(env);
    expect((await redeem(env, me.cookie, code)).status).toBe(200);
    for (const bad of [{ closes: "soon" }, { max_uses: 0 }, { max_uses: 90000 }, { days: 900 }, { event: "" }]) expect(() => eventSql({ name: "X HACKS", event: "X", closes: "2027-02-01", max_uses: 10, ...bad } as any)).toThrow();
    const report = sql.rows(readFileSync(new URL("../scripts/event-report.sql", import.meta.url), "utf8"));
    expect(report[0]).toMatchObject({ code, places: 750, redeemed: 1, connected: 0, day_30: 0, paying: 0 });
  });
});
