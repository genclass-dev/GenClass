import { beforeEach, describe, expect, it } from "vitest";
import { authRetention } from "../src/auth.js";
import { resetTokenCache } from "../src/dashboard.js";
import { maskEmail, MOVE_MS, requestEmail } from "../src/move.js";
import { resetOwnerCache } from "../src/paid.js";
import { clearUpstreamCache } from "../src/platform/upstream.js";
import { FREE } from "../src/plans.js";
import type { EmailMessage } from "../src/report.js";
import { advance, call, cliToken, confirmMailbox, createApp, now, resetClock, setPlan, setup, signedIn } from "./account-helpers.js";

// Moving a project to another account (src/move.ts): the owner asks with the other account's ID, GenClass emails that
// account a link, and the project moves when that account, signed in, accepts.

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
});

const json = async (r: Promise<Response> | Response) => (await (await r).json()) as any;

function world(over: Record<string, unknown> = {}) {
  const sent: EmailMessage[] = [];
  const w = setup({ EMAIL: { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; } }, ...over });
  return { ...w, sent };
}
/** Two accounts, the first with an app. */
async function two(w: ReturnType<typeof world>) {
  const a = await signedIn(w.env, "ada@example.com");
  const b = await signedIn(w.env, "bea@daybot.ca");
  for (const x of [a, b]) confirmMailbox(w.sql, x.account.id);
  const app = await createApp(w.env, a.cookie, "Polar Parts");
  return { a, b, app };
}
const ask = (w: ReturnType<typeof world>, cookie: string, id: string, to: unknown, o: { origin?: string | null } = {}) =>
  call(w.env, "POST", `/api/account/projects/${id}/move`, { body: { to }, cookie, ...o });
const codeOf = (m: EmailMessage): string => /\/account\/move\/([A-Za-z0-9]{32})/.exec(String(m.text))![1]!;

describe("moving a project to another account (src/move.ts)", () => {
  it("asks by account ID, emails that account, and moves the project when it accepts: same key, data and settings", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    // the app's own data and an alert integration, a private link and an unlock, to see what moves and what does not
    w.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, '2026-10-13', 'sessions', '', 4)").run(app.token);
    w.sql.db.prepare("INSERT INTO integrations (project_id, kind, config, enabled, created) VALUES (?, 'slack', '{}', 1, ?)").run(app.id, now().toISOString());
    w.sql.db.prepare("UPDATE projects SET private_link = 1, secret_hash = 'oldhash' WHERE id = ?").run(app.id);

    const r = await ask(w, a.cookie, app.id, ` ${b.account.id} `);
    expect(r.status).toBe(201);
    const j = (await r.json()) as any;
    // the asker sees the other address masked, never whole
    expect(j.pending).toEqual({ to: "b***@daybot.ca", expires: new Date(now().getTime() + MOVE_MS).toISOString() });
    expect(await json(call(w.env, "GET", `/api/account/projects/${app.id}/move`, { cookie: a.cookie }))).toEqual({ pending: j.pending });
    // one email, to the other account, summary first, with a single-use link; only the code's hash is stored
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ to: "bea@daybot.ca", from: { email: "report@genclass.dev", name: "GenClass" }, subject: 'Accept "Polar Parts" into your GenClass account?', replyTo: "ada@example.com" });
    expect(String(w.sent[0]!.text).split("\n")[0]).toBe('ada@example.com wants to move the project "Polar Parts" to your GenClass account (bea@daybot.ca).');
    const code = codeOf(w.sent[0]!);
    expect(JSON.stringify(w.sql.rows("SELECT * FROM project_moves"))).not.toContain(code);

    // signed out, the link asks for the sign-in first; the asker's own session is told it is for another account
    const out = await call(w.env, "GET", `/account/move/${code}`);
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/account/move/${code}`)}`);
    const wrong = await call(w.env, "GET", `/account/move/${code}`, { cookie: a.cookie });
    expect(wrong.status).toBe(403);
    const wrongHtml = await wrong.text();
    expect(wrongHtml).toContain("This request is for another GenClass account");
    expect(wrongHtml).toContain("the email went to <b>b***@daybot.ca</b>");
    // one button signs out and comes back to the link for the sign-in
    expect(wrongHtml).toContain(`action="/logout?next=${encodeURIComponent(`/account/move/${code}`)}"`);
    const bye = await call(w.env, "POST", `/logout?next=${encodeURIComponent(`/account/move/${code}`)}`, { cookie: a.cookie });
    expect(bye.status).toBe(303);
    expect(bye.headers.get("location")).toBe(`/login?signed_out=1&next=${encodeURIComponent(`/account/move/${code}`)}`);
    // a next that is not one of ours is dropped
    const odd = await call(w.env, "POST", "/logout?next=https%3A%2F%2Fevil.example", { cookie: (await signedIn(w.env, "zed@example.com")).cookie });
    expect(odd.headers.get("location")).toBe("/login?signed_out=1");
    const a2 = { cookie: (await call(w.env, "POST", "/api/auth/password/login", { body: { email: "ada@example.com", password: "correct horse battery staple" } })).headers.getSetCookie().find((x) => x.startsWith("__Host-gc_session="))!.split(";")[0]! };
    expect((await call(w.env, "GET", `/account/move/${code}`, { cookie: a2.cookie })).status).toBe(403);
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: a2.cookie })).status).toBe(404);
    // the account it names is asked, and told what comes and what does not
    const pg = await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie });
    expect(pg.status).toBe(200);
    const html = await pg.text();
    expect(html).toContain("Move Polar Parts into your account?");
    expect(html).toContain("<b>ada@example.com</b> wants to give you the project <b>Polar Parts</b>");
    expect(html).toContain(
      "Its old private dashboard link stops working, and its alert integrations, a linked GitHub repository and the copy to the app's own Sentry are removed: set up your own after.",
    );
    expect(html).not.toContain("would be locked");

    const ok = await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: b.cookie });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, next: `/account/apps/${app.id}` });
    const row = w.sql.rows("SELECT account_id, token, private_link, secret_hash FROM projects WHERE id = ?", app.id)[0]!;
    expect(row).toMatchObject({ account_id: b.account.id, token: app.token, private_link: 0 });
    expect(row.secret_hash).not.toBe("oldhash");
    expect(w.sql.rows("SELECT count FROM daily WHERE token = ?", app.token)).toEqual([{ count: 4 }]);
    expect(w.sql.rows("SELECT * FROM integrations WHERE project_id = ?", app.id)).toEqual([]);
    expect(w.sql.rows("SELECT * FROM project_moves")).toEqual([]);
    // the new owner lists and opens it; the old one no longer does
    expect((await json(call(w.env, "GET", "/api/account/projects", { cookie: b.cookie }))).projects.map((p: any) => p.id)).toEqual([app.id]);
    expect((await json(call(w.env, "GET", "/api/account/projects", { cookie: a2.cookie }))).projects).toEqual([]);
    expect((await call(w.env, "GET", `/api/account/projects/${app.id}/move`, { cookie: a2.cookie })).status).toBe(404);
    // the old owner is told
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1]).toMatchObject({ to: "ada@example.com", subject: '"Polar Parts" moved to another account' });
    expect(String(w.sent[1]!.text)).toContain("(b***@daybot.ca)");
    // the link works once
    expect((await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: b.cookie })).status).toBe(404);
  });

  it("refuses what it should: a wrong or own ID, an unknown account, a member, a terminal, another site, no email, an app paying for itself", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    expect((await json(ask(w, a.cookie, app.id, "nope"))).error).toMatch(/22 letters and digits/);
    expect((await ask(w, a.cookie, app.id, a.account.id)).status).toBe(400);
    expect((await ask(w, a.cookie, app.id, "A".repeat(22))).status).toBe(404);
    // an account without an address cannot confirm, and reads like an unknown one
    w.sql.db.prepare("UPDATE accounts SET email = NULL WHERE id = ?").run(b.account.id);
    expect((await ask(w, a.cookie, app.id, b.account.id)).status).toBe(404);
    w.sql.db.prepare("UPDATE accounts SET email = 'bea@daybot.ca' WHERE id = ?").run(b.account.id);
    // only the owner asks: not another account, not a team member, not a terminal, not another site
    expect((await ask(w, b.cookie, app.id, b.account.id)).status).toBe(404);
    const m = await signedIn(w.env, "max@example.com");
    setPlan(w.sql, a.account.id, "free", { comp_plan: "team", comp_until: "2027-06-01T00:00:00.000Z" });
    w.sql.db.prepare("INSERT INTO team_members (account_id, member_id, created) VALUES (?, ?, ?)").run(a.account.id, m.account.id, now().toISOString());
    expect((await ask(w, m.cookie, app.id, m.account.id)).status).toBe(404);
    const bearer = await cliToken(w.env, a.cookie);
    expect((await call(w.env, "POST", `/api/account/projects/${app.id}/move`, { body: { to: b.account.id }, bearer, origin: null })).status).toBe(403);
    expect((await ask(w, a.cookie, app.id, b.account.id, { origin: "https://evil.example" })).status).toBe(403);
    // an app with its own subscription stays until it is cancelled
    w.sql.db.prepare("UPDATE projects SET subscription_status = 'active' WHERE id = ?").run(app.id);
    expect((await json(ask(w, a.cookie, app.id, b.account.id))).error).toMatch(/has a paid plan of its own/);
    w.sql.db.prepare("UPDATE projects SET subscription_status = NULL WHERE id = ?").run(app.id);
    expect(w.sent).toEqual([]);
    expect(w.sql.rows("SELECT * FROM project_moves")).toEqual([]);
    // a server that sends no email cannot confirm, and one whose email fails keeps nothing
    const quiet = world({ EMAIL: undefined });
    const q = await two(quiet);
    expect((await ask(quiet, q.a.cookie, q.app.id, q.b.account.id)).status).toBe(503);
    const broken = world({ EMAIL: { async send() { throw new Error("down"); } } });
    const k = await two(broken);
    expect((await ask(broken, k.a.cookie, k.app.id, k.b.account.id)).status).toBe(502);
    expect(broken.sql.rows("SELECT * FROM project_moves")).toEqual([]);
  });

  it("declining, cancelling and a new request each end the old link; the project stays", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    await ask(w, a.cookie, app.id, b.account.id);
    const first = codeOf(w.sent[0]!);
    // a new request replaces the first, whose link stops working
    await ask(w, a.cookie, app.id, b.account.id);
    const second = codeOf(w.sent[1]!);
    expect((await call(w.env, "GET", `/account/move/${first}`, { cookie: b.cookie })).status).toBe(404);
    expect(await json(call(w.env, "POST", "/api/account/moves/decline", { body: { code: second }, cookie: b.cookie }))).toEqual({ ok: true, next: "/account" });
    expect(w.sql.rows("SELECT * FROM project_moves")).toEqual([]);
    await ask(w, a.cookie, app.id, b.account.id);
    const third = codeOf(w.sent[2]!);
    expect((await call(w.env, "DELETE", `/api/account/projects/${app.id}/move`, { cookie: a.cookie })).status).toBe(204);
    expect(await json(call(w.env, "GET", `/api/account/projects/${app.id}/move`, { cookie: a.cookie }))).toEqual({ pending: null });
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code: third }, cookie: b.cookie })).status).toBe(404);
    expect(w.sql.rows("SELECT account_id FROM projects WHERE id = ?", app.id)).toEqual([{ account_id: a.account.id }]);
  });

  it("a link lasts 7 days; the sweep, deleting the project and deleting an account take the request away", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    await ask(w, a.cookie, app.id, b.account.id);
    const code = codeOf(w.sent[0]!);
    advance(MOVE_MS + 1000);
    expect((await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie })).status).toBe(404);
    await authRetention(w.env.DB!, now());
    expect(w.sql.rows("SELECT * FROM project_moves")).toEqual([]);
    await ask(w, a.cookie, app.id, b.account.id);
    expect(w.sql.rows("SELECT * FROM project_moves")).toHaveLength(1);
    expect((await call(w.env, "DELETE", `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie: a.cookie })).status).toBe(204);
    expect(w.sql.rows("SELECT * FROM project_moves")).toEqual([]);
    const app2 = await createApp(w.env, a.cookie, "Second");
    await ask(w, a.cookie, app2.id, b.account.id);
    expect((await call(w.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: b.cookie })).status).toBe(204);
    expect(w.sql.rows("SELECT * FROM project_moves")).toEqual([]);
  });

  it("the receiving account is told when its plan would lock the project, and the move still happens", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    // Free covers 3 apps since plans.json version 10 (test/move-v9.test.ts: version 9's one)
    const free = FREE.limits.apps!;
    expect(free).toBe(3);
    for (let i = 1; i <= free; i++) await createApp(w.env, b.cookie, `Bea's own ${i}`);
    await ask(w, a.cookie, app.id, b.account.id);
    const code = codeOf(w.sent[0]!);
    expect(await (await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie })).text()).toContain("Your plan covers 3 projects, and you have that many already. Polar Parts would be locked");
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: b.cookie })).status).toBe(200);
  });

  it("the receiving account below its plan's apps is not warned (version 10: Free covers 3)", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    await createApp(w.env, b.cookie, "Bea's own");
    await ask(w, a.cookie, app.id, b.account.id);
    const code = codeOf(w.sent[0]!);
    expect(await (await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie })).text()).not.toContain("would be locked");
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: b.cookie })).status).toBe(200);
  });

  it("the Sentry DSN the old owner saved for the app is removed when it moves; the app's own flag stays", async () => {
    const KEY = Buffer.alloc(32, 7).toString("base64");
    const DSN = "https://abcdef0123456789abcdef0123456789@o1.ingest.sentry.io/42";
    const w = world({ INTEGRATIONS_KEY: KEY });
    clearUpstreamCache();
    const { a, b, app } = await two(w);
    expect((await call(w.env, "PUT", `/api/account/projects/${app.id}/platform/upstream`, { body: { dsn: DSN }, cookie: a.cookie })).status).toBe(200);
    // the app's old errors were copied into issues once: that is the app's, and moves with it
    w.sql.db.prepare("UPDATE platform_settings SET backfilled = '2026-10-01T00:00:00.000Z' WHERE token = ?").run(app.token);
    await ask(w, a.cookie, app.id, b.account.id);
    // (the newest email: with a key to sign links, both accounts were first asked to confirm their addresses)
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code: codeOf(w.sent.at(-1)!) }, cookie: b.cookie })).status).toBe(200);
    expect(w.sql.rows("SELECT upstream, upstream_account, upstream_host, upstream_project, upstream_set, backfilled FROM platform_settings WHERE token = ?", app.token)).toEqual([
      { upstream: null, upstream_account: null, upstream_host: null, upstream_project: null, upstream_set: null, backfilled: "2026-10-01T00:00:00.000Z" },
    ]);
    // the new owner sees none and can save their own
    const seen = await json(call(w.env, "GET", `/api/account/projects/${app.id}/platform/upstream`, { cookie: b.cookie }));
    expect(seen.upstream).toMatchObject({ set: false, host: null });
  });

  it("a database without the platform's settings table (migration 0059 not applied) still moves the project", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    w.sql.db.exec("DROP TABLE platform_settings");
    await ask(w, a.cookie, app.id, b.account.id);
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code: codeOf(w.sent[0]!) }, cookie: b.cookie })).status).toBe(200);
    expect(w.sql.rows("SELECT account_id FROM projects WHERE id = ?", app.id)).toEqual([{ account_id: b.account.id }]);
  });

  it("a project that changed hands since the request does not move", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    await ask(w, a.cookie, app.id, b.account.id);
    const code = codeOf(w.sent[0]!);
    const c = await signedIn(w.env, "cy@example.com");
    w.sql.db.prepare("UPDATE projects SET account_id = ? WHERE id = ?").run(c.account.id, app.id);
    expect((await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: b.cookie })).status).toBe(409);
    expect(w.sql.rows("SELECT account_id FROM projects WHERE id = ?", app.id)).toEqual([{ account_id: c.account.id }]);
  });

  it("Account settings shows the account's ID to give, and Project Settings has Move project for the owner", async () => {
    const w = world();
    const { a, app } = await two(w);
    const acct = await (await call(w.env, "GET", "/account", { cookie: a.cookie })).text();
    expect(acct).toContain(`<code id="acid">${a.account.id}</code>`);
    expect(acct).toContain("give its owner this ID");
    const dash = await (await call(w.env, "GET", `/account/apps/${app.id}`, { cookie: a.cookie })).text();
    expect(dash).toContain('id="moveproj"');
    expect(dash).toContain('href="#moveproj"');
  });

  it("masks an address to its first letter and domain; the email reads summary first", () => {
    expect(maskEmail("mehar@daybot.ca")).toBe("m***@daybot.ca");
    expect(maskEmail(null)).toBe("that account");
    expect(maskEmail("@x")).toBe("that account");
    const m = requestEmail({ project: "A <b>", from: "ada@example.com", to: "bea@daybot.ca", url: "https://genclass.dev/account/move/x", expires: "2026-10-20T12:00:00.000Z" });
    expect(m.html).not.toContain("A <b>");
    expect(m.text).toContain("until 2026-10-20");
  });
});
