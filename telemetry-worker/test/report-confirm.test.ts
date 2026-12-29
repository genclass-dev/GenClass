// Whether GenClass may write to an address (src/report-confirm.ts, migration 0045), through the real handlers with a
// stand-in for the EMAIL binding: a stranger who signs up with somebody else's address makes GenClass send that person
// one email and no more, whatever they press; confirming decides email and nothing about signing in; a stop holds.
// The modules of the feature itself are only imported inside the last describe, so the rest also runs on older code.
import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { accountToken, type EmailMessage } from "../src/report.js";
import { reportRetention, reportSweep } from "../src/report-sweep.js";
import { advance, call, createApp, detection, now, ORIGIN, PASSWORD, resetClock, sendBatch, setNow, setup, signedIn, type CallOpts } from "./account-helpers.js";
import { d1 } from "./d1.js";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const GOOGLE = { GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "test-only" };
const VICTIM = "victim@example.com";
const LURE = "URGENT call +1 555 0100 now";
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;
const FORM = { "content-type": "application/x-www-form-urlencoded" };

type World = ReturnType<typeof world>;
function world(over: Partial<Env> = {}, sql = d1()) {
  const sent: EmailMessage[] = [];
  const state = { fail: false };
  const EMAIL = {
    async send(m: EmailMessage) {
      if (state.fail) throw Object.assign(new Error("no"), { code: "E_DOWN" });
      sent.push(m);
      return { messageId: `m${sent.length}` };
    },
  };
  const env: Env = { ...setup().env, DB: sql.api, EMAIL, INTEGRATIONS_KEY: KEY, ...GOOGLE, ...over };
  return { env, sql, sent, state };
}
const row = (w: World, id: string) =>
  w.sql.db.prepare("SELECT email, email_verified, google_sub, report_every, report_next, report_alerts, report_address, report_asked, report_stopped FROM accounts WHERE id = ?").get(id) as Record<string, unknown>;
const kinds = (w: World): (string | undefined)[] => w.sent.map((m) => m.headers?.["X-GenClass-Report"]);
/** The path of the confirmation link in the last (or that) email. */
const linkIn = (m: EmailMessage | undefined): string => {
  const x = /https:\/\/genclass\.dev(\/account\/report\/confirm\?a=[A-Za-z0-9]+&i=\d+&[A-Za-z0-9_=&-]+)/.exec(String(m?.text));
  expect(x, "a confirmation link").not.toBeNull();
  return x![1]!;
};
/** Presses a button on the link's page, as a browser without script does. */
const press = (w: World, link: string, what: "confirm" | "not-me", o: CallOpts = {}) =>
  call(w.env, "POST", `/api/report/${what}`, { body: link.split("?")[1]!, headers: FORM, ...o });
const send = (w: World, cookie: string) => call(w.env, "POST", "/api/account/report/confirm", { body: {}, cookie });
/** The hourly run, hour by hour, for `days` days from now. */
async function hours(w: World, days: number): Promise<void> {
  for (let h = 0; h < days * 24; h++) await reportSweep(w.env, advance(3_600_000), noModel);
}
/** A stranger signs up with `email` and gives an app a name they chose, with a problem that is worth an alert. */
async function stranger(w: World, email = VICTIM) {
  const s = await signedIn(w.env, email);
  const app = await createApp(w.env, s.cookie, LURE);
  const page = { t: "session", seq: 0, at: 0, host: "shop.example", route: "/", effectiveMode: "observe" };
  await sendBatch(w.env, app.token, [page, ...[1, 2, 3].flatMap(() => detection("failing", "/api/items"))]);
  return { ...s, app };
}
/** Sign in with Google as `email`, vouched for by Google unless `verified` is false; the answer of the callback. */
async function google(w: World, email: string, sub: string, verified = true): Promise<Response> {
  const start = await call(w.env, "GET", "/auth/google", { origin: null });
  const loc = new URL(start.headers.get("location")!);
  const oauth = /gc_oauth_google=([^;]+)/.exec(start.headers.getSetCookie().join("; "))![1]!;
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
  const claims = { iss: "https://accounts.google.com", aud: GOOGLE.GOOGLE_CLIENT_ID, exp: Math.floor(now().getTime() / 1000) + 3600, nonce: loc.searchParams.get("nonce"), sub, email, email_verified: verified };
  const token = (async () => new Response(JSON.stringify({ id_token: `${b64({ alg: "RS256" })}.${b64(claims)}.sig` }), { status: 200 })) as never;
  return call(w.env, "GET", `/auth/google/callback?state=${loc.searchParams.get("state")}&code=4%2Fabc`, { cookie: `gc_oauth_google=${oauth}`, origin: null, fetch: token });
}

const sessionOf = (r: Response): string => r.headers.getSetCookie().find((c) => c.startsWith("__Host-gc_session="))!.split(";")[0]!;
const remove = (w: World, cookie: string) => call(w.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie });
const page = async (w: World, path: string, cookie = ""): Promise<string> => (await call(w.env, "GET", path, { cookie, origin: null })).text();

beforeEach(() => resetClock());

describe("a stranger signs up with somebody else's address", () => {
  it("no report, alert, reminder or test reaches that address, before an unsubscribe and after the stranger turns them on again", async () => {
    const w = world();
    const s = await stranger(w);
    const t = (await accountToken(w.env, s.account.id))!;
    const got = () => w.sent.filter((m) => m.headers?.["X-GenClass-Report"] !== "confirm").map((m) => `${m.headers?.["X-GenClass-Report"]}: ${m.subject}`);
    const tryAll = async () => {
      await call(w.env, "POST", "/api/account/report", { body: { every: "hourly", alerts: true }, cookie: s.cookie });
      await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie: s.cookie });
      await hours(w, 2);
    };
    await tryAll();
    const before = got();
    await call(w.env, "POST", `/api/report/unsubscribe?a=${s.account.id}&t=${t}`, { body: "List-Unsubscribe=One-Click", headers: FORM, origin: null });
    await tryAll();
    expect({ before, after: got().slice(before.length) }).toEqual({ before: [], after: [] });
  });

  it("that person gets one email, with nothing the stranger wrote in it, whatever the stranger presses", async () => {
    const w = world();
    const s = await stranger(w);
    expect(w.sent).toHaveLength(1);
    const m = w.sent[0]!;
    expect(m).toMatchObject({ to: VICTIM, subject: "Confirm your email address for GenClass", replyTo: "mehar@genclass.dev" });
    for (const part of [m.subject, String(m.text), String(m.html)]) {
      expect(part).not.toContain("URGENT");
      expect(part).not.toContain("555");
      expect(part).not.toContain("victim");
    }
    expect(String(m.text)).toContain("This wasn't me");

    // "Send me one now": refused before a model is asked or a test is counted
    const test = await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie: s.cookie });
    expect(test.status).toBe(409);
    expect(((await test.json()) as any).error).toContain("confirm your email address first");
    expect(w.sql.rows("SELECT * FROM report_sends")).toEqual([]);
    // every schedule can be saved, and none of them sends
    for (const every of ["daily", "weekly", "monthly", "hourly"]) {
      const r = await call(w.env, "POST", "/api/account/report", { body: { every, alerts: true }, cookie: s.cookie });
      expect(await r.json()).toMatchObject({ ok: true, state: "unconfirmed", next: null });
    }
    await hours(w, 9);
    expect(w.sent).toHaveLength(1);
  });

  it("an unsubscribe holds: the stranger's session and the link its preview shows cannot start the emails again", async () => {
    const w = world();
    const s = await stranger(w);
    expect((await press(w, linkIn(w.sent[0]), "confirm")).status).toBe(303);
    const t = (await accountToken(w.env, s.account.id))!;
    // the preview gives the session the same token the email's links carry
    expect(await (await call(w.env, "GET", "/account/report/preview", { cookie: s.cookie })).text()).toContain(t);
    advance(60_000);
    expect((await call(w.env, "POST", `/api/report/unsubscribe?a=${s.account.id}&t=${t}`, { body: "List-Unsubscribe=One-Click", headers: FORM, origin: null })).status).toBe(200);
    expect(row(w, s.account.id)).toMatchObject({ report_every: "off", report_alerts: 0, report_next: null, report_address: null });

    const again = await call(w.env, "POST", "/api/account/report", { body: { every: "hourly", alerts: true }, cookie: s.cookie });
    expect(again.status).toBe(409);
    expect((await call(w.env, "POST", "/api/report/settings", { body: { a: s.account.id, t, every: "daily", alerts: true } })).status).toBe(409);
    expect((await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie: s.cookie })).status).toBe(409);
    // the first email's link was sent before the stop, so it does not undo it either
    await press(w, linkIn(w.sent[0]), "confirm");
    expect(row(w, s.account.id)).toMatchObject({ report_every: "off", report_address: null });
    expect(await (await call(w.env, "GET", linkIn(w.sent[0]))).text()).toContain("These emails are stopped");
    const before = w.sent.length;
    await hours(w, 3);
    expect(w.sent).toHaveLength(before);

    // only an email sent after the stop, answered from the mailbox, starts them again
    expect((await send(w, s.cookie)).status).toBe(200);
    expect(w.sent).toHaveLength(before + 1);
    expect((await press(w, linkIn(w.sent.at(-1)), "confirm")).status).toBe(303);
    expect(row(w, s.account.id)).toMatchObject({ report_every: null, report_alerts: 1, report_address: VICTIM, report_stopped: null });
    await hours(w, 1);
    expect(kinds(w).slice(before + 1)).toContain("report");
  });

  it("\"This wasn't me\" is for good, for every account and every way to write the mailbox; only a hash is kept", async () => {
    const w = world();
    const s = await stranger(w, "victim@gmail.com");
    const other = await signedIn(w.env, "victim+shop@gmail.com");
    expect(w.sent).toHaveLength(2);
    expect((await press(w, linkIn(w.sent[0]), "not-me")).status).toBe(303);
    expect(await (await call(w.env, "GET", linkIn(w.sent[0]))).text()).toContain("GenClass will not write to you again");

    for (const cookie of [s.cookie, other.cookie]) {
      expect((await send(w, cookie)).status).toBe(409);
      expect((await call(w.env, "POST", "/api/account/report", { body: { every: "daily" }, cookie })).status).toBe(409);
      expect((await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie })).status).toBe(409);
    }
    // neither account's own link confirms any more, and new sign-ups send nothing
    await press(w, linkIn(w.sent[0]), "confirm");
    await press(w, linkIn(w.sent[1]), "confirm");
    for (const email of ["v.i.c.t.i.m@gmail.com", "victim@googlemail.com", "victim+2@gmail.com"]) await signedIn(w.env, email);
    await hours(w, 9);
    expect(w.sent).toHaveLength(2);
    // deleting the account does not lift it
    expect((await remove(w, s.cookie)).status).toBe(204);
    await signedIn(w.env, "victim@gmail.com");
    expect(w.sent).toHaveLength(2);
    const blocks = w.sql.rows("SELECT * FROM report_blocks") as { hash: string }[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(blocks)).not.toContain("victim");
  });

  it("\"This wasn't me\" works when the stranger deleted the account, and the next sign-ups send nothing", async () => {
    const w = world();
    const s = await signedIn(w.env, VICTIM);
    const link = linkIn(w.sent[0]);
    expect((await remove(w, s.cookie)).status).toBe(204);
    const gone = await call(w.env, "GET", link, { origin: null });
    expect(gone.status).toBe(200);
    const html = await gone.text();
    expect(html).toContain("Nothing to confirm");
    expect(html).toContain("This wasn't me");
    expect(html).not.toContain("Confirm this address");
    expect((await call(w.env, "POST", "/api/report/confirm", { body: Object.fromEntries(new URLSearchParams(link.split("?")[1])) })).status).toBe(409);
    expect(w.sql.rows("SELECT * FROM report_blocks")).toEqual([]);

    // from an old email too
    setNow(new Date(now().getTime() + 20 * 86_400_000));
    const pressed = await press(w, link, "not-me");
    expect(pressed.status).toBe(303);
    expect(await page(w, pressed.headers.get("location")!)).toContain("GenClass will not write to you again");
    for (const email of [VICTIM, "victim+a@example.com", "Victim@Example.com"]) {
      const again = await signedIn(w.env, email).catch(() => null);
      if (again) await remove(w, again.cookie);
    }
    expect(w.sent).toHaveLength(1);
  });

  it("\"This wasn't me\" on a link sent to an address the account no longer has is about that address only", async () => {
    const w = world();
    const s = await signedIn(w.env, VICTIM);
    w.sql.db.prepare("UPDATE accounts SET email = 'new@example.com', report_address = 'new@example.com' WHERE id = ?").run(s.account.id);
    expect((await press(w, linkIn(w.sent[0]), "not-me")).status).toBe(303);
    expect(row(w, s.account.id)).toMatchObject({ report_stopped: null, report_address: "new@example.com" });
    await signedIn(w.env, "victim+b@example.com");
    expect(w.sent).toHaveLength(1);
  });

  it("an address typed at genclass.dev/unsubscribe is not asked at a sign-up or a slot; its account's button sends one, once in 30 days", async () => {
    // one row from before migration 0045, without the mailbox's hash, and one written now
    const w = world({}, d1({ before: "0045", seed: (db) => void db.exec("INSERT INTO unsubscribes (email, created) VALUES ('old@example.com', '2026-10-01T00:00:00.000Z')") }));
    const said = await call(w.env, "POST", "/unsubscribe", { body: `email=${encodeURIComponent(VICTIM)}`, headers: FORM, origin: null });
    expect(await said.text()).toContain(`We will not write to ${VICTIM} again.`);
    const cookies: Record<string, string> = {};
    for (const email of [VICTIM, "victim+tag@example.com", "old@example.com"]) {
      const s = await signedIn(w.env, email);
      cookies[email] = s.cookie;
      expect(row(w, s.account.id).report_asked, email).toBe("");
      // as an account from before the migration, which would be asked at its slot
      w.sql.db.prepare("UPDATE accounts SET report_asked = NULL WHERE id = ?").run(s.account.id);
    }
    await hours(w, 3);
    expect(w.sent).toEqual([]);
    expect(w.sql.rows("SELECT id FROM accounts WHERE report_asked IS NULL")).toEqual([]);
    expect(w.sql.rows("SELECT email FROM unsubscribes WHERE mailbox IS NULL")).toEqual([]);
    // the account asks for it itself: the one email, and no second one to that mailbox from any account, for 30 days
    w.state.fail = true;
    expect((await send(w, cookies["old@example.com"]!)).status).toBe(502); // one that failed is not the one it gets
    w.state.fail = false;
    expect((await send(w, cookies["old@example.com"]!)).status).toBe(200);
    expect((await send(w, cookies[VICTIM]!)).status).toBe(200);
    for (let d = 0; d < 25; d++) {
      for (const c of Object.values(cookies)) expect((await send(w, c)).status, `day ${d}`).toBe(429);
      advance(86_400_000);
    }
    expect(w.sent.map((m) => [m.to, m.headers?.["X-GenClass-Report"]])).toEqual([["old@example.com", "confirm"], [VICTIM, "confirm"]]);
    // somebody else at that domain is asked as ever
    await signedIn(w.env, "bea@example.com");
    expect(w.sent.map((m) => m.to).slice(2)).toEqual(["bea@example.com"]);
  }, 60_000);

  it("an existing account whose address is on that list gets its reports back by the button", async () => {
    const w = world({}, d1({ before: "0045", seed: (db) => void db.exec("INSERT INTO unsubscribes (email, created) VALUES ('old@example.com', '2026-10-01T00:00:00.000Z')") }));
    const s = await stranger(w, "old@example.com");
    w.sql.db.prepare("UPDATE accounts SET report_asked = NULL WHERE id = ?").run(s.account.id);
    await hours(w, 2);
    expect(w.sent).toEqual([]);
    expect(await page(w, "/account", s.cookie)).toMatch(/id="mailtop">.*Send the link/);
    expect((await send(w, s.cookie)).status).toBe(200);
    await press(w, linkIn(w.sent[0]), "confirm");
    await hours(w, 1);
    expect(kinds(w)).toContain("report");
  });

  it("a domain whose every address is one mailbox gets 10 questions a day and 60 in 30 days, however many sign up", async () => {
    const w = world();
    let n = 0;
    const strangers = async (k: number, at: (i: number) => string) => {
      const before = w.sent.length;
      for (let i = 0; i < k; i++) await signedIn(w.env, at(n++));
      return w.sent.length - before;
    };
    expect(await strangers(12, (i) => `x${i}@victims-own-shop.example`)).toBe(10);
    // a host under it is the same owner's, and what that account's button says is about the domain
    expect(await strangers(1, (i) => `x@m${i}.victims-own-shop.example`)).toBe(0);
    const late = await signedIn(w.env, "late@victims-own-shop.example");
    for (let i = 0; i < 7; i++) {
      const busy = await send(w, late.cookie);
      expect(busy.status).toBe(429);
      expect(((await busy.json()) as any).error, `press ${i}`).toContain("at this domain"); // never "this address has had"
    }
    // other domains and large mail providers go on
    expect(await strangers(2, (i) => `x${i}@another-shop.example`)).toBe(2);
    expect(await strangers(11, (i) => `person${i}@gmail.com`)).toBe(11);
    // 10 on each of four days before makes 50; so ten more the next day, and then none
    for (const day of ["2026-10-02", "2026-10-04", "2026-10-06", "2026-10-08"]) w.sql.db.exec(`INSERT INTO report_confirm_sends (key, day, n) SELECT key, '${day}', 10 FROM report_confirm_sends WHERE key LIKE 'h:%' AND n = 10 AND day = '2026-10-13'`);
    advance(86_400_000);
    // the refused presses took nothing from that mailbox's own few
    expect((await send(w, late.cookie)).status).toBe(200);
    expect(await strangers(11, (i) => `x${i}@victims-own-shop.example`)).toBe(9);
    advance(86_400_000);
    expect(await strangers(2, (i) => `x${i}@victims-own-shop.example`)).toBe(0);
  }, 60_000);

  it("a company whose people confirm never meets that limit, and a full mailbox does not use up its domain's day", async () => {
    const w = world();
    for (let i = 0; i < 13; i++) {
      await signedIn(w.env, `person${i}@company.example`);
      expect(w.sent, `person ${i}`).toHaveLength(i + 1);
      await press(w, linkIn(w.sent.at(-1)), "confirm");
    }
    const v = world();
    const s = await signedIn(v.env, "one@company.example");
    for (let i = 0; i < 20; i++) await send(v, s.cookie);
    expect(v.sent).toHaveLength(3);
    for (let i = 0; i < 7; i++) await signedIn(v.env, `person${i}@company.example`);
    expect(v.sent).toHaveLength(10);
  }, 60_000);

  it("many accounts cannot fill one mailbox, and one account cannot either; the account page's button has the same limits", async () => {
    const w = world();
    const s = await signedIn(w.env, VICTIM);
    expect([(await send(w, s.cookie)).status, (await send(w, s.cookie)).status, (await send(w, s.cookie)).status]).toEqual([200, 200, 429]);
    // the same person's mailbox from other accounts, the same day
    for (const tag of ["a", "b", "c"]) await signedIn(w.env, `victim+${tag}@example.com`);
    expect(w.sent).toHaveLength(3);
    // and over a month
    for (let d = 0; d < 20; d++) {
      advance(86_400_000);
      await signedIn(w.env, `victim+d${d}@example.com`);
    }
    expect(w.sent).toHaveLength(6);
    // an address nobody could write to yet is not said to have been written to
    const late = await signedIn(w.env, "victim+late@example.com");
    expect(row(w, late.account.id).report_asked).toBe("");
    expect(await (await call(w.env, "GET", "/account/report", { cookie: late.cookie })).text()).toContain("Send it the link");
    await hours(w, 3);
    expect(w.sent).toHaveLength(6);
  });

  it("confirming never signs anybody in or joins accounts: the person's own Google sign-in stays apart from the stranger's account", async () => {
    const w = world();
    const s = await stranger(w);
    const pressed = await press(w, linkIn(w.sent[0]), "confirm");
    expect(pressed.headers.getSetCookie()).toEqual([]);
    expect(row(w, s.account.id)).toMatchObject({ email_verified: 0, google_sub: null, report_address: VICTIM });

    const res = await google(w, VICTIM, "g-victim");
    // the page that asks, and no session: an equal address is never enough
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-gc_session="))).toBe(false);
    expect(row(w, s.account.id)).toMatchObject({ google_sub: null, email_verified: 0 });
    // "Create a separate account"
    const pending = res.headers.getSetCookie().find((c) => c.includes("gc_pending="))!.split(";")[0]!;
    const made = await call(w.env, "POST", "/api/auth/pending", { body: {}, cookie: pending });
    expect(made.status).toBe(200);
    const own = w.sql.rows("SELECT id, email_verified, google_sub FROM accounts WHERE google_sub = 'g-victim'") as { id: string }[];
    expect(own).toHaveLength(1);
    expect(own[0]!.id).not.toBe(s.account.id);
    // the stranger's account still opens with the stranger's password only, and sees none of it
    expect((await call(w.env, "POST", "/api/auth/password/login", { body: { email: VICTIM, password: PASSWORD } })).status).toBe(200);
    expect(row(w, s.account.id).google_sub).toBeNull();
  });
});

describe("the link in the email", () => {
  it("opening it changes nothing; the button confirms; then reports, alerts and a test report come", async () => {
    const w = world();
    const s = await stranger(w, "ada@example.com");
    const link = linkIn(w.sent[0]);
    for (const m of ["GET", "HEAD", "GET"]) expect((await call(w.env, m, link, { origin: null })).status).toBe(200);
    expect(row(w, s.account.id)).toMatchObject({ report_address: null, report_every: null });
    const html = await (await call(w.env, "GET", link)).text();
    expect(html).toContain("Confirm this address");
    expect(html).toContain("This wasn't me");
    expect(html).toContain("It gives nobody a way to sign in");
    expect(html).not.toContain("URGENT");

    const back = await press(w, link, "confirm");
    expect(back.headers.get("location")).toBe(link);
    expect(await (await call(w.env, "GET", link)).text()).toContain("Your address is confirmed");
    expect((await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie: s.cookie })).status).toBe(200);
    // no report is due for days on a weekly schedule, so the first run sends the alert; then a daily one's report
    expect((await call(w.env, "POST", "/api/account/report", { body: { every: "weekly", alerts: true }, cookie: s.cookie })).status).toBe(200);
    await hours(w, 1);
    expect(kinds(w)).toEqual(["confirm", "test", "alert"]);
    expect((await call(w.env, "POST", "/api/account/report", { body: { every: "daily", alerts: true }, cookie: s.cookie })).status).toBe(200);
    await hours(w, 1);
    expect(kinds(w)).toEqual(["confirm", "test", "alert", "report"]);
    // the sentence at the foot says what stopping does for a typed address
    expect(String(w.sent.at(-1)!.text)).toContain("only you can start them again, by confirming this address again");
  });

  it("is for that account and that address, for 7 days; \"This wasn't me\" works from an old one too", async () => {
    const w = world();
    const a = await signedIn(w.env, "ada@example.com");
    const b = await signedIn(w.env, "bea@example.com");
    const link = linkIn(w.sent[0]);
    const bad = async (l: string) => {
      expect((await call(w.env, "GET", l)).status).toBe(404);
      expect((await press(w, l, "confirm")).status).toBe(403);
      expect((await press(w, l, "not-me")).status).toBe(403);
    };
    await bad(link.replace(a.account.id, b.account.id));
    await bad(link.replace(/i=\d+/, `i=${now().getTime() + 1000}`));
    await bad(link.replace(/t=.+$/, "t="));
    // the token of the report's own links is another one
    await bad(link.replace(/t=.+$/, `t=${await accountToken(w.env, a.account.id)}`));
    await bad(link.replace(/m=[0-9a-f]+/, `m=${"0".repeat(64)}`));
    // another address voids it, one that only differs by a +tag too
    for (const other of ["new@example.com", "ada+x@example.com"]) {
      w.sql.db.prepare("UPDATE accounts SET email = ? WHERE id = ?").run(other, a.account.id);
      expect(await page(w, link)).toContain("Nothing to confirm");
      expect(await page(w, link)).not.toContain(other);
      await press(w, link, "confirm");
      expect(row(w, a.account.id).report_address).toBeNull();
    }
    w.sql.db.prepare("UPDATE accounts SET email = 'ada@example.com' WHERE id = ?").run(a.account.id);

    setNow(new Date(now().getTime() + 7 * 86_400_000));
    expect(await (await call(w.env, "GET", link)).text()).toContain("This link has ended");
    expect((await call(w.env, "POST", "/api/report/confirm", { body: Object.fromEntries(new URLSearchParams(link.split("?")[1])) })).status).toBe(409);
    expect(row(w, a.account.id).report_address).toBeNull();
    expect((await press(w, link, "not-me")).status).toBe(303);
    expect(w.sql.rows("SELECT COUNT(*) AS n FROM report_blocks")).toEqual([{ n: 1 }]);
  });

  it("a confirmed address counts only while it is the account's address", async () => {
    const w = world();
    const s = await stranger(w, "ada@example.com");
    await press(w, linkIn(w.sent[0]), "confirm");
    w.sql.db.prepare("UPDATE accounts SET email = ? WHERE id = ?").run(VICTIM, s.account.id);
    expect((await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie: s.cookie })).status).toBe(409);
    await hours(w, 2);
    expect(w.sent.filter((m) => m.to === VICTIM)).toEqual([]);
  });

  it("the answers to the button never hold the link, and a page elsewhere cannot press it", async () => {
    const w = world();
    const s = await signedIn(w.env, VICTIM);
    const r = await send(w, s.cookie);
    expect(await r.text()).not.toMatch(/[?&]t=|confirm\?/);
    expect((await call(w.env, "POST", "/api/account/report/confirm", { body: {}, cookie: s.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(w.env, "POST", "/api/account/report/confirm", { body: {} })).status).toBe(401);
    for (const path of ["/account", "/account/report", "/account/get-started", "/account/report/preview"]) {
      expect(await (await call(w.env, "GET", path, { cookie: s.cookie })).text(), path).not.toMatch(/report\/confirm\?/);
    }
  });
});

describe("accounts from before, and other senders", () => {
  /** The accounts table as it was: a typed address on each schedule, and one Google vouched for. */
  const older = () =>
    d1({
      before: "0045",
      seed: (db) => {
        const add = db.prepare("INSERT INTO accounts (id, email, email_verified, google_sub, created, report_every, report_next) VALUES (?, ?, ?, ?, '2026-10-12T00:00:00.000Z', ?, ?)");
        add.run("typedDaily", "daily@example.com", 0, null, null, "2026-10-13T13:00:00.000Z");
        add.run("typedMonthly", "monthly@example.com", 0, null, "monthly", "2026-11-01T13:00:00.000Z");
        add.run("typedOff", "off@example.com", 0, null, "off", null);
        add.run("google", "gina@example.com", 1, "g-1", null, "2026-10-13T13:00:00.000Z");
      },
    });

  it("a typed address gets the question once, in place of its report; an address Google vouched for goes on as before", async () => {
    const w = world({}, older());
    await hours(w, 1);
    // confirmed, the schedule the account had goes on
    await press(w, linkIn(w.sent.find((m) => m.to === "monthly@example.com")), "confirm");
    expect(row(w, "typedMonthly")).toMatchObject({ report_every: "monthly", report_address: "monthly@example.com", report_next: "2026-11-01T13:00:00.000Z" });
    await hours(w, 11);
    const to = (who: string) => w.sent.filter((m) => m.to === who).map((m) => m.headers?.["X-GenClass-Report"]);
    expect(to("daily@example.com")).toEqual(["confirm"]);
    expect(to("monthly@example.com")).toEqual(["confirm"]);
    expect(to("off@example.com")).toEqual([]);
    expect(to("gina@example.com")).toEqual(["report", "report", "report"]); // setup reminders, as before
  });

  it("the questions go out under the hourly cap", async () => {
    const w = world({}, d1({ before: "0045", seed: (db) => {
      const add = db.prepare("INSERT INTO accounts (id, email, email_verified, created, report_next) VALUES (?, ?, 0, '2026-10-12T00:00:00.000Z', '2026-10-13T13:00:00.000Z')");
      for (let i = 0; i < 60; i++) add.run(`acct${i}`, `p${i}@example.com`);
    } }));
    const each: number[] = [];
    for (let h = 0; h < 5; h++) {
      const n = w.sent.length;
      await reportSweep(w.env, advance(3_600_000), noModel);
      each.push(w.sent.length - n);
    }
    expect(each).toEqual([25, 25, 10, 0, 0]);
  });

  it("accounts already asked take no place in the queue: a confirmed one's report goes out in the first run", async () => {
    const w = world({}, d1({ before: "0045", seed: (db) => {
      const add = db.prepare("INSERT INTO accounts (id, email, email_verified, created, report_next) VALUES (?, ?, ?, '2026-10-12T00:00:00.000Z', ?)");
      for (let i = 0; i < 30; i++) add.run(`acct${i}`, `p${i}@example.com`, 0, "2026-10-13T12:00:00.000Z");
      add.run("google", "gina@example.com", 1, "2026-10-13T13:00:00.000Z");
    } }));
    w.sql.db.exec("UPDATE accounts SET report_asked = '2026-10-12T13:00:00.000Z' WHERE email_verified = 0");
    await reportSweep(w.env, advance(3_600_000), noModel);
    expect(w.sent.map((m) => [m.to, m.headers?.["X-GenClass-Report"]])).toEqual([["gina@example.com", "report"]]);
  });

  it("the email of an account from before says that its reports and alerts are paused; a sign-up's does not", async () => {
    const w = world({}, older());
    await signedIn(w.env, "new@example.com");
    await hours(w, 1);
    const of = (who: string) => w.sent.find((m) => m.to === who)!;
    for (const body of [String(of("daily@example.com").text), String(of("daily@example.com").html)]) {
      expect(body).toContain("that account's reports and alerts are paused");
      expect(body).not.toMatch(/was entered|daily@/);
    }
    expect(of("daily@example.com").subject).toBe("GenClass reports are paused until you confirm your email address");
    expect(String(of("new@example.com").text)).toContain("This address was entered for an account on genclass.dev.");
    expect(of("new@example.com").subject).toBe("Confirm your email address for GenClass");
    for (const m of [of("daily@example.com"), of("new@example.com")]) expect(String(m.text)).toContain("After that, sign in at genclass.dev/account to have a new one sent.");
  });

  it("a failed send at the first slot is tried again on a later day, whatever the schedule, and the reports go on", async () => {
    const w = world({}, older());
    w.sql.db.exec("INSERT INTO accounts (id, email, email_verified, created, report_every, report_next) VALUES ('typedHourly', 'hourly@example.com', 0, '2026-10-12T00:00:00.000Z', 'hourly', '2026-10-13T13:00:00.000Z')");
    const typed = ["typedDaily", "typedMonthly", "typedHourly"];
    // the email service is down for the rest of that day
    w.state.fail = true;
    for (let h = 0; h < 10; h++) await reportSweep(w.env, advance(3_600_000), noModel);
    expect(typed.map((id) => row(w, id).report_asked)).toEqual([null, null, null]);
    expect(w.sql.rows("SELECT key, SUM(n) AS n FROM report_confirm_sends GROUP BY key HAVING SUM(n) > 0 ORDER BY key")).toEqual(typed.map((id) => ({ key: `a:${id}`, n: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)));
    w.state.fail = false;
    await hours(w, 2);
    const confirms = w.sent.filter((m) => m.headers?.["X-GenClass-Report"] === "confirm");
    expect(confirms.map((m) => m.to).sort()).toEqual(["daily@example.com", "hourly@example.com", "monthly@example.com"]);
    await press(w, linkIn(confirms.find((m) => m.to === "daily@example.com")), "confirm");
    await hours(w, 1);
    expect(w.sent.filter((m) => m.to === "daily@example.com").map((m) => m.headers?.["X-GenClass-Report"])).toEqual(["confirm", "report"]);
  });

  it("so is one the database stopped after the account was claimed: no page says an email went out", async () => {
    const w = world({}, older());
    const db = w.env.DB!;
    let down = true;
    w.env.DB = { ...db, batch: db.batch.bind(db), prepare: (q: string) => { if (down && q.includes("FROM unsubscribes WHERE mailbox")) throw new Error("D1_ERROR: network"); return db.prepare(q); } } as never;
    await hours(w, 1);
    expect([row(w, "typedDaily").report_asked, row(w, "typedMonthly").report_asked]).toEqual([null, null]);
    down = false;
    await hours(w, 2);
    expect(w.sent.filter((m) => m.headers?.["X-GenClass-Report"] === "confirm").map((m) => m.to).sort()).toEqual(["daily@example.com", "monthly@example.com"]);
  });

  it("more accounts at one mailbox than a day's emails: the others are asked the next day, and none for ever", async () => {
    const seed = (n: number) => d1({ before: "0045", seed: (db) => {
      const add = db.prepare("INSERT INTO accounts (id, email, email_verified, created, report_next) VALUES (?, ?, 0, '2026-10-12T00:00:00.000Z', '2026-10-13T13:00:00.000Z')");
      for (let i = 0; i < n; i++) add.run(`acct${i}`, `me+${i}@example.com`);
    } });
    const w = world({}, seed(5));
    await hours(w, 1);
    expect(w.sent).toHaveLength(3);
    await hours(w, 1);
    expect(new Set(w.sent.map((m) => m.to)).size).toBe(5);
    // past the mailbox's 6 in 30 days the rest leave the queue after their tries
    const v = world({}, seed(9));
    await hours(v, 5);
    expect(v.sent).toHaveLength(6);
    expect(v.sql.rows("SELECT id FROM accounts WHERE report_asked IS NULL")).toEqual([]);
  });

  it("a sign-up whose email failed is tried on two later days, then only by the button", async () => {
    const w = world();
    w.state.fail = true;
    const s = await signedIn(w.env, "ada@example.com");
    const asked = () => row(w, s.account.id).report_asked;
    expect(asked()).toBeNull();
    await hours(w, 1);
    expect(asked()).toBeNull();
    await hours(w, 3);
    expect(asked()).toBe("");
    expect(w.sql.rows("SELECT SUM(n) AS n FROM report_confirm_sends WHERE key LIKE 'a:%'")).toEqual([{ n: 3 }]);
    w.state.fail = false;
    await hours(w, 3);
    expect(w.sent).toHaveLength(0);
    expect((await send(w, s.cookie)).status).toBe(200);
    expect(w.sent).toHaveLength(1);
  });

  it("emails that failed use up nothing of the mailbox's or the domain's", async () => {
    const w = world();
    w.state.fail = true;
    for (let i = 0; i < 12; i++) await signedIn(w.env, `person${i}@company.example`);
    for (const tag of ["a", "b", "c", "d"]) await signedIn(w.env, `victim+${tag}@example.com`);
    w.state.fail = false;
    await signedIn(w.env, "late@company.example");
    await signedIn(w.env, "victim+e@example.com");
    expect(w.sent.map((m) => m.to)).toEqual(["late@company.example", "victim+e@example.com"]);
  });

  it("signing up while emails fail is no way around a domain's 10 a day: the later tries count", async () => {
    const w = world();
    w.state.fail = true;
    for (let i = 0; i < 40; i++) await signedIn(w.env, `person${i}@company.example`);
    w.state.fail = false;
    const n = w.sent.length;
    // an account's next slot is a day away, so two days hold at most two of them: without the limit all 40 went out
    await hours(w, 2);
    expect(w.sent.length - n).toBeGreaterThan(0);
    expect(w.sent.length - n).toBeLessThanOrEqual(20);
  });

  it("an address typed when a password is added is asked too, and an app is not offered to an address nobody confirmed", async () => {
    const w = world();
    const a = await signedIn(w.env, "ada@example.com");
    const app = await createApp(w.env, a.cookie, LURE);
    const v = await signedIn(w.env, VICTIM);
    const n = w.sent.length;
    const move = () => call(w.env, "POST", `/api/account/projects/${app.id}/move`, { body: { to: v.account.id }, cookie: a.cookie });
    expect((await move()).status).toBe(404);
    expect(w.sent).toHaveLength(n);
    await press(w, linkIn(w.sent.find((m) => m.to === VICTIM)), "confirm");
    expect((await move()).status).toBe(201);
    expect(w.sent).toHaveLength(n + 1);

    // a GitHub account has no address; the one typed with its password is as unproven as a sign-up's
    w.sql.db.prepare("UPDATE accounts SET email = NULL, github_id = '7', github_login = 'ada', report_asked = NULL WHERE id = ?").run(a.account.id);
    w.sql.db.prepare("DELETE FROM passwords WHERE account_id = ?").run(a.account.id);
    const set = await call(w.env, "POST", "/api/auth/password", { body: { email: "typed@example.com", password: PASSWORD }, cookie: a.cookie });
    expect(set.status, await set.clone().text()).toBe(200);
    expect(w.sent.at(-1)).toMatchObject({ to: "typed@example.com", subject: "Confirm your email address for GenClass" });
  });

  it("a Google sign-in whose address Google did not vouch for gets the question, and nothing else", async () => {
    const w = world();
    const s = sessionOf(await google(w, VICTIM, "g-1", false));
    expect(kinds(w)).toEqual(["confirm"]); // at the sign-in, not hours later at the account's slot
    const app = await createApp(w.env, s, LURE);
    await sendBatch(w.env, app.token, [{ t: "session", seq: 0, at: 0, host: "shop.example", route: "/", effectiveMode: "observe" }, ...[1, 2, 3].flatMap(() => detection("failing", "/api/items"))]);
    await hours(w, 2);
    expect(w.sent.map((m) => [m.to, m.headers?.["X-GenClass-Report"]])).toEqual([[VICTIM, "confirm"]]);
  });

  it("a mailbox that said \"This wasn't me\" gets no alert of a confirmed account with another way to write it, whatever that account's row says", async () => {
    const w = world();
    const s = await stranger(w, "victim+a@gmail.com");
    await press(w, linkIn(w.sent[0]), "confirm");
    await call(w.env, "POST", "/api/account/report", { body: { every: "weekly", alerts: true }, cookie: s.cookie });
    await signedIn(w.env, "victim@gmail.com");
    await press(w, linkIn(w.sent[1]), "not-me");
    expect(row(w, s.account.id).report_stopped).not.toBeNull();
    // had only the block been saved, sendReport still asks right before the send
    w.sql.db.prepare("UPDATE accounts SET report_every = 'weekly', report_alerts = 1, report_stopped = NULL WHERE id = ?").run(s.account.id);
    await reportSweep(w.env, advance(3_600_000), noModel);
    expect(kinds(w)).toEqual(["confirm", "confirm"]);
    // the block is what stopped it: without it the alert goes out
    w.sql.db.exec("DELETE FROM report_blocks");
    await reportSweep(w.env, advance(3_600_000), noModel);
    expect(kinds(w)).toEqual(["confirm", "confirm", "alert"]);
  });

  it("a block GenClass lifts by hand leaves the emails stopped: that mailbox has to confirm again", async () => {
    const w = world();
    const s = await stranger(w, "victim+a@gmail.com");
    await press(w, linkIn(w.sent[0]), "confirm");
    await signedIn(w.env, "victim@gmail.com");
    await press(w, linkIn(w.sent[1]), "not-me");
    w.sql.db.exec("DELETE FROM report_blocks");
    await hours(w, 2);
    const asker = await signedIn(w.env, "asker@example.com");
    const app = await createApp(w.env, asker.cookie, LURE);
    expect((await call(w.env, "POST", `/api/account/projects/${app.id}/move`, { body: { to: s.account.id }, cookie: asker.cookie })).status).toBe(404);
    expect(kinds(w)).toEqual(["confirm", "confirm", "confirm"]);
    expect((await send(w, s.cookie)).status).toBe(200);
    await press(w, linkIn(w.sent.at(-1)), "confirm");
    await hours(w, 1);
    expect(kinds(w).at(-1)).toBe("report");
  });

  it("\"your app moved\" is not written to an old owner whose address nobody confirmed", async () => {
    const w = world();
    const move = async (confirmed: boolean) => {
      const from = await signedIn(w.env, `from-${confirmed}@example.com`);
      if (confirmed) await press(w, linkIn(w.sent.at(-1)), "confirm");
      const to = await signedIn(w.env, `to-${confirmed}@example.com`);
      await press(w, linkIn(w.sent.at(-1)), "confirm");
      const app = await createApp(w.env, from.cookie, LURE);
      expect((await call(w.env, "POST", `/api/account/projects/${app.id}/move`, { body: { to: to.account.id }, cookie: from.cookie })).status).toBe(201);
      const code = /account\/move\/([A-Za-z0-9]+)/.exec(String(w.sent.at(-1)!.text))![1];
      const n = w.sent.length;
      expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: to.cookie })).status).toBe(200);
      return w.sent.slice(n).map((m) => m.to);
    };
    expect(await move(false)).toEqual([]);
    expect(await move(true)).toEqual(["from-true@example.com"]);
  });

  it("before migration 0045 everything is sent as it was, and no page says otherwise", async () => {
    const w = world();
    w.sql.db.exec("DROP INDEX accounts_report_mailbox; DROP INDEX unsubscribes_mailbox; ALTER TABLE unsubscribes DROP COLUMN mailbox");
    for (const c of ["report_address", "report_asked", "report_stopped", "report_mailbox"]) w.sql.db.exec(`ALTER TABLE accounts DROP COLUMN ${c}`);
    w.sql.db.exec("DROP TABLE report_confirm_sends; DROP TABLE report_blocks");
    const s = await stranger(w, "ada@example.com");
    expect(w.sent).toHaveLength(0);
    expect((await call(w.env, "POST", "/api/account/report/test", { body: {}, cookie: s.cookie })).status).toBe(200);
    await hours(w, 2);
    expect(new Set(kinds(w))).toEqual(new Set(["test", "alert", "report"]));
    expect(await (await call(w.env, "GET", "/account", { cookie: s.cookie })).text()).not.toContain('id="mailtop"');
    const t = (await accountToken(w.env, s.account.id))!;
    expect((await call(w.env, "POST", `/api/report/unsubscribe?a=${s.account.id}&t=${t}`, { body: "", headers: FORM, origin: null })).status).toBe(200);
    expect((await call(w.env, "POST", "/api/account/report", { body: { every: "daily" }, cookie: s.cookie })).status).toBe(200);
    expect((await call(w.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: s.cookie })).status).toBe(204);
    await reportRetention(w.env.DB!, now());
    // the unsubscribe page saves as before
    expect((await call(w.env, "POST", "/unsubscribe", { body: `email=${encodeURIComponent(VICTIM)}`, headers: FORM, origin: null })).status).toBe(200);
    expect(w.sql.rows("SELECT email FROM unsubscribes")).toEqual([{ email: VICTIM }]);
  });
});

describe("what the pages say", () => {
  const text = async (w: World, path: string, cookie: string) => (await call(w.env, "GET", path, { cookie })).text();

  it("the account page, Get started and Email reports say why nothing comes, with the button; then that it does", async () => {
    const w = world();
    const s = await signedIn(w.env, "ada@example.com");
    let account = await text(w, "/account", s.cookie);
    expect(account).toContain("Confirm your email address.");
    expect(account).toContain("Send it again");
    expect(await text(w, "/account/get-started", s.cookie)).toContain('id="gs-mail"');
    let report = await text(w, "/account/report", s.cookie);
    expect(report).toContain("Reports are paused: ada@example.com is not confirmed.");
    expect(report).toMatch(/id="rptest" disabled/);

    await press(w, linkIn(w.sent[0]), "confirm");
    account = await text(w, "/account", s.cookie);
    expect(account).not.toContain('id="mailtop"');
    expect(account).toContain("Reports and alerts go to <b>ada@example.com</b>.");
    expect(await text(w, "/account/get-started", s.cookie)).not.toContain('id="gs-mail"');
    report = await text(w, "/account/report", s.cookie);
    expect(report).toContain("Sent to ada@example.com");
    expect(report).not.toMatch(/id="rptest" disabled/);

    const t = (await accountToken(w.env, s.account.id))!;
    advance(1000);
    const off = await call(w.env, "POST", "/api/report/settings", { body: new URLSearchParams({ a: s.account.id, t, every: "off" }).toString(), headers: FORM });
    expect(off.status).toBe(303);
    expect(await text(w, off.headers.get("location")!, "")).toContain("These emails are stopped");
    expect(await text(w, "/account/report", s.cookie)).toContain("Send a link to start them again");
    expect(await text(w, "/account", s.cookie)).toContain("were stopped from a link in one of them");
    // "Send me the link" on the email's own page, from the mailbox that stopped them
    const asked = await call(w.env, "POST", "/api/report/settings", { body: new URLSearchParams({ a: s.account.id, t, again: "1" }).toString(), headers: FORM });
    expect(asked.headers.get("location")).toMatch(/&asked=sent$/);
    expect(await (await call(w.env, "GET", linkIn(w.sent.at(-1)))).text()).toContain("Start these emails again?");
  });

  it("\"This wasn't me\" names the person's own account before and after, however the stranger wrote the address; the account page says it too", async () => {
    const typed: [string, string][] = [
      ["victim@gmail.com", "victim@gmail.com"],
      ["victim@gmail.com", "victim+x@gmail.com"],
      ["victim@gmail.com", "v.ictim@gmail.com"],
      ["Victim@gmail.com", "victim@googlemail.com"],
      ["victim@shop.example", "victim+x@shop.example"],
      ["victim@proton.me", "vic-tim@pm.me"],
    ];
    for (const [i, [own, stranger]] of typed.entries()) {
      const deleted = i % 2 === 0;
      const w = world();
      const mine = sessionOf(await google(w, own, "g-victim"));
      if (deleted) await hours(w, 1); // one of them with its hash filled in by the hourly run
      const n = w.sent.length;
      const s = await signedIn(w.env, stranger);
      const link = linkIn(w.sent[n]);
      if (deleted) await remove(w, s.cookie);
      const before = await page(w, link);
      expect(before, stranger).toContain(`You also get emails for another GenClass account here:</b> <b>${own}</b>. <b>Those stop too.</b>`);
      const after = await page(w, (await press(w, link, "not-me")).headers.get("location")!);
      expect(after, stranger).toContain("This stopped your own GenClass emails too:");
      expect(after, stranger).toContain(`the account with <b>${own}</b> gets no reports or alerts now. To start them again, write to`);
      const account = await page(w, "/account", mine);
      const top = /<p class="notice" id="mailtop">.*?<\/p>/s.exec(account)?.[0] ?? "";
      expect(top, stranger).toContain("You get no reports or alerts.");
      expect(top, stranger).toContain("write to mehar@genclass.dev from that address");
      expect(top, stranger).not.toContain("data-askmail");
      expect(account, stranger).toContain("GenClass does not write to your address now (see Email below)");
      expect(account, stranger).not.toContain("Confirm your email address first");
    }
  }, 60_000);

  it("somebody else's account is not named, and neither is one that gets no emails", async () => {
    const w = world();
    await google(w, "victims@example.com", "g-1");
    await signedIn(w.env, "victim+other@example.com");
    await signedIn(w.env, VICTIM);
    const link = linkIn(w.sent.at(-1));
    expect(await page(w, link)).not.toContain("You also get emails");
    const after = await page(w, (await press(w, link, "not-me")).headers.get("location")!);
    expect(after).toContain("will not write to you again");
    expect(after).not.toContain('id="own"');
  });

  it("emails stopped from a link are said at the top of the account page, with the way to start them; a schedule turned off there is not", async () => {
    const w = world();
    const mine = sessionOf(await google(w, "ada@example.com", "g-1"));
    const id = (w.sql.rows("SELECT id FROM accounts") as { id: string }[])[0]!.id;
    expect((await call(w.env, "POST", "/api/account/report", { body: { every: "off" }, cookie: mine })).status).toBe(200);
    expect(await page(w, "/account", mine)).not.toContain('id="mailtop"');
    await call(w.env, "POST", `/api/report/unsubscribe?a=${id}&t=${await accountToken(w.env, id)}`, { body: "", headers: FORM, origin: null });
    const top = /<p class="notice" id="mailtop">.*?<\/p>/s.exec(await page(w, "/account", mine))![0];
    expect(top).toContain("were stopped from a link in one of them");
    expect(top).toContain("data-askmail");
    // an address Google vouched for still hears about a project somebody sends it
    expect(await page(w, "/account", mine)).not.toContain("Confirm your email address first");
  });

  it("a server that sends no email says nothing about it", async () => {
    const w = world({ EMAIL: undefined });
    const s = await signedIn(w.env, "ada@example.com");
    expect(await text(w, "/account", s.cookie)).not.toContain('id="mailtop"');
    expect(await text(w, "/account/report", s.cookie)).not.toContain('id="rpstate"');
  });
});

describe("the parts (src/report-confirm.ts)", () => {
  it("one mailbox however it is written; different people stay different", async () => {
    const { mailboxHash, mailboxOf } = await import("../src/report-confirm.js");
    for (const e of ["ada.love@gmail.com", " Ada.Love+x@GMAIL.com", "adalove+a+b@googlemail.com", "a.d.a.love@gmail.com."]) expect(mailboxOf(e), e).toBe("adalove@gmail.com");
    expect(mailboxOf("Ada.Love+x@Example.com")).toBe("ada.love@example.com");
    expect(mailboxOf("+x@example.com")).toBe("+x@example.com");
    // Proton: a name is one person's at all its domains, with or without . - _
    for (const e of ["ada.love@proton.me", "ada-love+x@protonmail.com", "a_d.a-love@pm.me", "adalove@protonmail.ch"]) expect(mailboxOf(e), e).toBe("adalove@proton.me");
    expect(mailboxOf("ada-love@example.com")).toBe("ada-love@example.com");
    // Fastmail: anything@name.fastmail.com
    for (const e of ["shop@ada.fastmail.com", "x+y@ada.fastmail.com", "ada+x@fastmail.com"]) expect(mailboxOf(e), e).toBe("ada@fastmail.com");
    expect(mailboxOf("shop@ada.fastmail.fm")).toBe("ada@fastmail.fm");
    expect(mailboxOf("x@john.smith.fastmail.com")).toBe("x@john.smith.fastmail.com"); // never somebody else's smith@
    expect(mailboxOf("shop@ada.notfastmail.com")).toBe("shop@ada.notfastmail.com");
    expect(mailboxOf("ada@bücher.example")).toBe(mailboxOf("ada@xn--bcher-kva.example"));
    for (const odd of ["", "@", "a@", "a@b c", "a@b/c", "nothing"]) expect(typeof mailboxOf(odd)).toBe("string");
    expect(await mailboxHash("a@example.com")).not.toBe(await mailboxHash("b@example.com"));
    // what README's command for lifting a block prints (a changed hash would forget every "This wasn't me")
    expect(await mailboxHash("Ada.Love+x@gmail.com")).toBe("91e6cc6d0e36cbf8ec21fd493007de1396ca70fd1bbd92762a343792cb092a78");
  });

  it("the domain an address is at: its owner's, and none at a large mail provider", async () => {
    const { domainOf } = await import("../src/report-confirm.js");
    for (const e of ["a@shop.example", "b@mail.shop.example", "c@x.y.shop.example"]) expect(domainOf(e), e).toBe("shop.example");
    expect(domainOf("a@mail.shop.co.uk")).toBe("shop.co.uk");
    expect(domainOf("a@shop.co.uk")).toBe("shop.co.uk");
    expect(domainOf("a@student.uwaterloo.ca")).toBe("uwaterloo.ca");
    for (const e of ["a@gmail.com", "a@googlemail.com", "a@pm.me", "x@ada.fastmail.com", "a@outlook.com", "a@yahoo.co.uk", "a@icloud.com", "", "nothing"]) expect(domainOf(e), e).toBeNull();
  });

  it("the hourly run gives each account and each unsubscribed address the hash of its mailbox", async () => {
    const { mailboxHash } = await import("../src/report-confirm.js");
    const w = world({}, d1({ before: "0045", seed: (db) => void db.exec("INSERT INTO accounts (id, email, email_verified, created) VALUES ('old', 'O.ld@Gmail.com', 1, '2026-10-01T00:00:00.000Z'), ('github', NULL, 0, '2026-10-01T00:00:00.000Z')") }));
    await signedIn(w.env, "ada+x@example.com");
    await reportSweep(w.env, advance(3_600_000), noModel);
    expect(w.sql.rows("SELECT email, report_mailbox FROM accounts ORDER BY email")).toEqual([
      { email: null, report_mailbox: null },
      { email: "O.ld@Gmail.com", report_mailbox: await mailboxHash("old@gmail.com") },
      { email: "ada+x@example.com", report_mailbox: await mailboxHash("ada@example.com") },
    ]);
  });

  it("a read that fails for another reason than the migration sends nothing", async () => {
    const { mailOf } = await import("../src/report-confirm.js");
    const broken = { prepare: () => ({ bind: () => ({ first: async () => { throw new Error("D1_ERROR: database is locked"); } }) }) } as never;
    expect((await mailOf(broken, "a", "ada@example.com")).state).toBe("unknown");
    expect((await mailOf(broken, "a", null)).state).toBe("none");
  });

  it("without INTEGRATIONS_KEY no link can be made, so a typed address stays unwritten to", async () => {
    const w = world({ INTEGRATIONS_KEY: undefined });
    const s = await signedIn(w.env, VICTIM);
    expect((await send(w, s.cookie)).status).toBe(503);
    await hours(w, 2);
    expect(w.sent).toHaveLength(0);
  });

  it("the counts go after 31 days, an account's own with the account; the blocks stay", async () => {
    const w = world();
    const s = await signedIn(w.env, VICTIM);
    const b = await signedIn(w.env, "bea@example.com");
    await press(w, linkIn(w.sent[0]), "not-me");
    // two accounts, two mailboxes, one domain
    expect(w.sql.rows("SELECT key FROM report_confirm_sends")).toHaveLength(5);
    await call(w.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: b.cookie });
    expect(w.sql.rows("SELECT key FROM report_confirm_sends WHERE key LIKE 'a:%'")).toEqual([{ key: `a:${s.account.id}` }]);
    await reportRetention(w.env.DB!, advance(40 * 86_400_000));
    expect(w.sql.rows("SELECT key FROM report_confirm_sends")).toEqual([]);
    expect(w.sql.rows("SELECT COUNT(*) AS n FROM report_blocks")).toEqual([{ n: 1 }]);
  });

  it("the sign-up does not wait for the email where the runtime can finish it after the answer", async () => {
    const w = world();
    const later: Promise<unknown>[] = [];
    const req = new Request(`${ORIGIN}/api/auth/password/signup`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email: "ada@example.com", password: PASSWORD }) });
    expect((await handle(req, w.env, { now, waitUntil: (p: Promise<unknown>) => void later.push(p) })).status).toBe(200);
    await Promise.all(later);
    expect(w.sent).toHaveLength(1);
  });
});
