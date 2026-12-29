// The emails a new account gets from Karan (src/founder.ts, src/founder-email.ts, src/founder-routes.ts, migration
// 0050): who gets which and when, what they say, what ends them, the stop page, and mail to karan@. Real rows, the real
// collector and the real hourly run; no network.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/collector.js";
import { firstNameOf, founderEmail, PROBLEMS, STEPS, type Told } from "../src/founder-email.js";
import { FOUNDER, founderInbox, nextStep, type IncomingEmail } from "../src/founder.js";
import { CHECK_KINDS, KINDS, type EmailMessage } from "../src/report.js";
import { fillMailboxes } from "../src/report-confirm.js";
import { reportSweep } from "../src/report-sweep.js";
import { call, cliToken, confirmMailbox, createApp, detection, resetClock, sendBatch, setNow, setup, signedIn } from "./account-helpers.js";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const T = new Date("2026-10-13T15:00:00Z");
const HOUR = 3_600_000, DAY = 24 * HOUR;
const at = (h: number): Date => new Date(T.getTime() + h * HOUR + 7 * 60_000);
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;
const page = { t: "session", seq: 0, at: 0, host: "shop.example", route: "/", effectiveMode: "observe" };

async function world(over: Partial<Env> = {}, email = "ada@example.com") {
  setNow(T);
  const sent: EmailMessage[] = [];
  const w = setup({ EMAIL: { async send(m: EmailMessage) { sent.push(m); return {}; } }, INTEGRATIONS_KEY: KEY, FOUNDER_EMAILS_FROM: "2026-10-13T00:00:00Z", ...over } as Partial<Env>);
  const { cookie, account } = await signedIn(w.env, email);
  confirmMailbox(w.sql, account.id);
  await fillMailboxes(w.env.DB!);
  sent.length = 0;
  const set = (cols: Record<string, unknown>) => w.sql.db.prepare(`UPDATE accounts SET ${Object.keys(cols).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...(Object.values(cols) as never[]), account.id);
  const karan = () => sent.filter((m) => m.from.email === FOUNDER.email);
  const sweep = (h: number) => reportSweep(w.env, at(h), noModel);
  const kinds = () => w.sql.rows("SELECT kind FROM founder_emails WHERE account_id = ? ORDER BY at, kind", account.id).map((r) => r.kind);
  return { ...w, sent, karan, cookie, account, set, sweep, kinds };
}
const told = (over: Partial<Told> = {}): Told => ({ firstName: "Alex", app: { id: "p1", name: "Fernly", live: false, installed: false }, week: null, terminal: false, origin: "https://genclass.dev", stop: "https://genclass.dev/account/from-karan?a=1&t=2", ...over });
const week = (over: Partial<NonNullable<Told["week"]>> = {}): NonNullable<Told["week"]> => ({ loads: 214, top: null, any: false, observing: false, recordings: 0, ...over });
const liveTold = (w: Partial<NonNullable<Told["week"]>>, over: Partial<Told> = {}): string => founderEmail("live", told({ app: { id: "p1", name: "Fernly", live: true, installed: true }, week: week(w), ...over }))!.text;

beforeEach(() => void resetClock());

describe("the texts", () => {
  it("the story says who made the apps: most were written for this, and none is somebody's product (realapps/README.md)", () => {
    expect(founderEmail("story", told())!.text).toContain("We built 144 web apps just for this and added 14 open source ones.");
  });

  it("a Shopify store is told of no command, folder or code: its owner has none of them", () => {
    const shop = { app: { id: "p1", name: "Fernly", live: true, installed: false, shop: true } };
    const t = liveTold({ any: true, top: { kind: "duplicate", count: 3 }, observing: true, recordings: 4 }, shop);
    expect(t).toContain("There are 4 recordings on your dashboard");
    expect(t).toContain("How did you get started with Fernly?");
    expect(t).not.toMatch(/npx|folder|coding agent|building/);
    expect(founderEmail("stuck", told(shop))).toBeNull();
  });

  it("the welcome: from Karan, by name, plain text, with a way to stop", () => {
    expect(founderEmail("welcome", told())).toEqual({
      subject: "Hey, it's Karan from GenClass",
      text: `Hey Alex,

I'm Karan, one of the founders of GenClass. Just wanted to personally welcome you!

My brother and I built GenClass because we got tired of finding out our software was broken from our customers.

One of the coolest things we've built is a model that runs directly in your user's browser and can intervene when something breaks, while they're still using your app.

I'd love to hear what you're building and what brought you to GenClass.

You can reply directly to this email. I read these myself.

Karan
Co-founder & CEO, GenClass

--
GenClass, Inc.
Don't want emails from me? This stops them: https://genclass.dev/account/from-karan?a=1&t=2
`,
    });
  });

  it("no name is never a guess, and a name is only what looks like one", () => {
    expect(founderEmail("welcome", told({ firstName: null }))!.text).toMatch(/^Hey there,\n/);
    expect(["Alex", "alex", "ALEX", "Mary Ann", "Zoë", "Jean-Luc", "O'Neil", "李雷", "McKenzie", "JP"].map(firstNameOf)).toEqual(["Alex", "Alex", "Alex", "Mary Ann", "Zoë", "Jean-Luc", "O'Neil", "李雷", "McKenzie", "JP"]);
    expect(["", "A", "x9", "alex@example.com", "Buy now http://x.test", "one two three four", "a".repeat(31), null, 5].map(firstNameOf)).toEqual(Array(9).fill(null));
  });

  it("stuck: says what is there, for no app, an app, and one init has put GenClass in", () => {
    const app = { id: "p1", name: "Fernly", live: false, installed: false };
    expect(founderEmail("stuck", told({ app: null }))!.text).toContain("there's no app in it yet");
    expect(founderEmail("stuck", told({ app }))!.text).toContain("You added Fernly to your account, but GenClass hasn't heard from it yet.");
    const installed = founderEmail("stuck", told({ app: { ...app, installed: true } }))!;
    expect(installed.subject).toBe("Getting Fernly live on GenClass");
    expect(installed.text).toContain("GenClass is in Fernly's code now, but it hasn't seen a visit yet.");
  });

  it("live: the numbers, what stands out, and one thing they have not used", () => {
    expect(liveTold({ top: { kind: "failing", count: 12 }, any: true })).toContain("214 page loads on Fernly in the last week, and what I'd look at first is a request that keeps failing. It saw that 12 times.");
    expect(liveTold({ top: { kind: "failing", count: 12 }, any: true })).toContain("npx genclass fix");
    expect(liveTold({ top: { kind: "failing", count: 1 }, any: true, observing: true }, { terminal: true })).toMatch(/It saw that once\.[^]*only watching Fernly right now[^]*init --mode guard/);
    expect(liveTold({ loads: 1, recordings: 1 })).toMatch(/1 page load on Fernly in the last week, and it hasn't caught anything breaking\.[^]*There is 1 recording on/);
    expect(liveTold({ any: true })).toContain("so far it only found small things");
    expect(founderEmail("live", told())).toBeNull();
  });

  it("every problem it can name is one the dashboard has; none of the texts sells, pads or decorates", () => {
    for (const k of Object.keys(PROBLEMS)) expect(k in KINDS || k in CHECK_KINDS, k).toBe(true);
    const texts = STEPS.map((s) => founderEmail(s, told({ week: week({ top: { kind: "stale", count: 3 } }) }))!);
    for (const t of texts) {
      expect(t.text).not.toMatch(/[–—*]|upgrade|\$|pricing|\bplan\b/i);
      expect(t.text.split("--")[0]!.trim().split(/\s+/).length).toBeLessThan(135);
    }
  });

  it("an app's name stays on one line, and the postal address is added when set", () => {
    const m = founderEmail("stuck", told({ app: { id: "p", name: `A\r\nBcc: x@y.z ${"n".repeat(90)}`, live: false, installed: false }, address: "1 Main St, Toronto" }))!;
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.subject.length).toBeLessThan(90);
    expect(m.text).toContain("GenClass, Inc., 1 Main St, Toronto\n");
  });
});

describe("which one is due", () => {
  const iso = (h: number) => new Date(T.getTime() + h * HOUR).toISOString();
  const facts = (firstEvent: string | null = null, lastEvent = firstEvent) => ({ created: iso(0), firstEvent, lastEvent });
  const due = (h: number, had: Record<string, string> = {}, f = facts()) => nextStep(f, new Map(Object.entries(had)), new Date(iso(h)));
  it("by age, what reported and what was sent", () => {
    expect([0.1, 1, 24 * 7, 24 * 9].map((h) => due(h))).toEqual([null, "welcome", "welcome", null]);
    expect([24, 50].map((h) => due(h, { welcome: iso(1) }))).toEqual([null, "stuck"]);
    expect(due(200, { welcome: iso(1), stuck: iso(50) })).toBeNull();
    const w = { welcome: iso(1) };
    expect(due(60, w, facts(iso(10), iso(60)))).toBeNull();
    expect(due(90, w, facts(iso(10), iso(89)))).toBe("live");
    expect(due(200, w, facts(iso(10), iso(20)))).toBeNull();
    expect(due(200, { ...w, live: iso(90) }, facts(iso(10), iso(199)))).toBeNull();
    expect(due(260, { ...w, live: iso(90) }, facts(iso(10), iso(259)))).toBe("story");
    expect(due(24 * 46, { ...w, live: iso(90) }, facts(iso(10), iso(24 * 46)))).toBeNull();
  });
  it("a reply or a stop ends them", () => {
    for (const k of ["reply", "stop"]) expect(due(60, { welcome: iso(1), [k]: iso(2) })).toBeNull();
  });
});

describe("the first name", () => {
  const GOOGLE = { GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "shh" };
  /** Signs up with Google, or links it to the account of `cookie`; the names kept afterwards. */
  async function names(over: Partial<Env>, link = false) {
    const w = await world({ ...GOOGLE, ...over });
    const start = await call(w.env, "GET", link ? "/auth/google?link=1" : "/auth/google", { origin: null, cookie: link ? w.cookie : undefined });
    const state = new URL(start.headers.get("location")!).searchParams;
    const jar = [start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), ...(link ? [w.cookie] : [])].join("; ");
    const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
    const claims = { iss: "https://accounts.google.com", aud: GOOGLE.GOOGLE_CLIENT_ID, exp: Math.floor(T.getTime() / 1000) + 3600, nonce: state.get("nonce"), sub: "g-1", email: "grace@example.com", email_verified: true, given_name: "Grace" };
    const token = (async () => new Response(JSON.stringify({ id_token: `${b64({ alg: "RS256" })}.${b64(claims)}.sig` }))) as never;
    const res = await call(w.env, "GET", `/auth/google/callback?state=${state.get("state")}&code=4%2Fabc`, { cookie: jar, origin: null, fetch: token });
    expect(res.status).toBeLessThan(400);
    expect(w.sql.rows("SELECT id FROM accounts WHERE google_sub = 'g-1'").map((r) => r.id === w.account.id)).toEqual([link]);
    return w.sql.rows("SELECT first_name FROM accounts WHERE google_sub = 'g-1'").map((r) => r.first_name);
  }

  it("is kept for an account that gets these emails, made with Google or linked to it", async () => {
    expect(await names({})).toEqual(["Grace"]);
    expect(await names({}, true)).toEqual(["Grace"]);
  });
  it("is not kept while the emails are off, nor for an account from before they began", async () => {
    expect(await names({ FOUNDER_EMAILS_FROM: undefined })).toEqual([null]);
    expect(await names({ FOUNDER_EMAILS_FROM: undefined }, true)).toEqual([null]);
    expect(await names({ FOUNDER_EMAILS_FROM: "2026-10-14T00:00:00Z" }, true)).toEqual([null]);
  });
});

describe("the hourly run", () => {
  it("someone who never sets up: a welcome, one more, and no setup reminder from report@", async () => {
    const w = await world();
    w.set({ first_name: "Ada" });
    for (let h = 0; h < 24 * 14; h++) await w.sweep(h);
    expect(w.sent.map((m) => [m.from.email, m.subject])).toEqual([
      ["karan@genclass.dev", "Hey, it's Karan from GenClass"],
      ["karan@genclass.dev", "Adding your app to GenClass"],
    ]);
    const m = w.sent[0]!;
    expect(m).toMatchObject({ to: "ada@example.com", from: { email: "karan@genclass.dev", name: "Karan from GenClass" }, replyTo: "karan@genclass.dev" });
    expect(m.html).toBeUndefined();
    expect(m.text).toMatch(/^Hey Ada,/);
    expect(m.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/genclass\.dev\/api\/founder\/stop\?a=/);
    expect(w.sql.rows("SELECT kind, ok FROM founder_emails")).toEqual([{ kind: "stuck", ok: 1 }, { kind: "welcome", ok: 1 }]);
  });

  it("the last lines hold the postal address of the secret FOUNDER_ADDRESS, as `secret put` saves a piped one", async () => {
    const w = await world({ FOUNDER_ADDRESS: "1 Main St, Toronto, Ontario\n" });
    await w.sweep(1);
    expect(w.karan()[0]!.text).toContain("\n--\nGenClass, Inc., 1 Main St, Toronto, Ontario\n");
  });

  it("a new terminal on such an account is still told by report@", async () => {
    const w = await world();
    await cliToken(w.env, w.cookie);
    for (let h = 0; h < 30; h++) await w.sweep(h);
    expect(w.sent.map((m) => m.from.email).sort()).toEqual(["karan@genclass.dev", "report@genclass.dev"]);
  });

  it("an app that reports: what GenClass saw on it, then the story, then no more", async () => {
    const w = await world();
    const app = await createApp(w.env, w.cookie, "Fernly");
    await sendBatch(w.env, app.token, [page, ...detection("failing", "/secret-page"), ...detection("failing", "/secret-page"), ...detection("failing", "/secret-page")]);
    for (let h = 0; h < 24 * 20; h += 1) {
      w.sql.db.prepare("UPDATE projects SET last_event = ?").run(at(h).toISOString());
      if (h % 24 === 0) { setNow(at(h)); await sendBatch(w.env, app.token, [page, ...detection("failing", "/secret-page"), ...detection("failing", "/secret-page")]); }
      if (at(h).getUTCHours() >= 13 && at(h).getUTCHours() <= 22) await w.sweep(h);
    }
    expect(w.karan().map((m) => m.subject)).toEqual(["Hey, it's Karan from GenClass", "What GenClass saw on Fernly", "How we taught GenClass what a bug is"]);
    expect(w.karan()[0]!.text).toContain("Fernly is already connected, that was quick!");
    const live = w.karan()[1]!.text;
    expect(live).toMatch(/looked at \d+ page loads? on Fernly in the last week, and what I'd look at first is a request that keeps failing\. It saw that \d+ times\./);
    expect(live).toContain(`https://genclass.dev/account/apps/${app.id}`);
    // page names come from visitors' browsers
    expect(live).not.toContain("secret-page");
    // its reports go on as they were
    expect(w.sent.some((m) => m.from.email === "report@genclass.dev")).toBe(true);
  }, 30_000);

  it("a Shopify store added to the account: found among the stores, and told of no command", async () => {
    const w = await world();
    const app = await createApp(w.env, w.cookie, "Fernly");
    w.sql.db.prepare("INSERT INTO shopify_shops (shop, token, link, installed, updated) VALUES ('fernly.myshopify.com', ?, 'x', 'x', 'x')").run(app.token);
    for (let h = 0; h < 24 * 5; h += 24) {
      setNow(at(h));
      await sendBatch(w.env, app.token, [page, ...detection("failing", "/"), ...detection("failing", "/"), ...detection("failing", "/")]);
      w.sql.db.prepare("UPDATE projects SET last_event = ?").run(at(h).toISOString());
      for (let i = 0; i < 6; i++) await w.sweep(h + i);
    }
    const live = w.karan().find((m) => m.subject === "What GenClass saw on Fernly")!.text;
    expect(live).toContain("a request that keeps failing");
    expect(live).not.toMatch(/npx|project folder/);
  });

  it("off without the date, and never to an account from before it: those keep their setup reminders", async () => {
    for (const from of [undefined, "", "soon", "2026-10-14T00:00:00Z"]) {
      const w = await world({ FOUNDER_EMAILS_FROM: from });
      for (let h = 0; h < 30; h++) await w.sweep(h);
      expect(w.karan()).toEqual([]);
      expect(w.sent.map((m) => m.from.email)).toEqual(["report@genclass.dev"]);
    }
  });

  it("only in the day's hours", async () => {
    const w = await world();
    for (const h of [8, 12, 20, 22]) await w.sweep(h); // 23:07, 3:07, 11:07 and 13:07 UTC
    expect(w.karan()).toEqual([]);
    expect(await w.sweep(23)).toMatchObject({ founder: 1 });
  });

  it("nobody who has not confirmed the address, stopped the emails, turned them off or is on the unsubscribe list", async () => {
    const stops: ((w: Awaited<ReturnType<typeof world>>) => unknown)[] = [
      (w) => w.set({ report_address: null }),
      (w) => w.set({ report_stopped: T.toISOString() }),
      (w) => w.set({ report_every: "off" }),
      (w) => call(w.env, "POST", "/unsubscribe", { body: "email=ada%40example.com", headers: { "content-type": "application/x-www-form-urlencoded" }, origin: null }),
    ];
    for (const stop of stops) {
      const w = await world();
      await stop(w);
      await w.sweep(1);
      expect(w.karan()).toEqual([]);
    }
  });

  it("two runs at once send one, a second account at the same mailbox gets none, and a failed send is not repeated", async () => {
    const w = await world();
    const b = await signedIn(w.env, "ada+two@example.com");
    confirmMailbox(w.sql, b.account.id);
    w.sql.db.prepare("UPDATE accounts SET created = ? WHERE id = ?").run(at(3).toISOString(), b.account.id);
    await Promise.all([w.sweep(1), w.sweep(1)]);
    await w.sweep(5);
    expect(w.karan().map((m) => m.to)).toEqual(["ada@example.com"]);
    let tries = 0;
    const f = await world({ EMAIL: { async send() { tries++; throw Object.assign(new Error("x"), { code: "E_INTERNAL" }); } } } as Partial<Env>);
    tries = 0;
    await f.sweep(1);
    await f.sweep(2);
    expect(tries).toBe(1);
    expect(f.sql.rows("SELECT kind, ok FROM founder_emails")).toEqual([{ kind: "welcome", ok: 0 }]);
  });

  it("without migration 0050 the rest of the run goes on", async () => {
    const w = await world();
    w.sql.db.exec("DROP TABLE founder_emails");
    expect(await w.sweep(1)).toEqual({ reports: 0, alerts: 0 });
  });

  it("deleting the account deletes its rows", async () => {
    const w = await world();
    await w.sweep(1);
    expect(w.kinds()).toEqual(["welcome"]);
    expect((await call(w.env, "DELETE", "/api/account", { cookie: w.cookie, body: { confirm: "delete" } })).ok).toBe(true);
    expect(w.sql.rows("SELECT * FROM founder_emails")).toEqual([]);
  });
});

describe("the page that stops them", () => {
  const link = (w: Awaited<ReturnType<typeof world>>): URL => new URL(/https:\/\/genclass\.dev\/account\/from-karan\?\S+/.exec(w.karan()[0]!.text)![0]);
  it("opening the link changes nothing; the button and one-click unsubscribe stop them, reports go on", async () => {
    for (const how of ["form", "one-click"]) {
      const w = await world();
      await w.sweep(1);
      const u = link(w);
      const r = await call(w.env, "GET", u.pathname + u.search, { origin: null });
      expect(r.status).toBe(200);
      const html = await r.text();
      expect(html).toContain('action="/api/founder/stop"');
      expect(html).not.toContain("ada@example.com");
      expect(w.kinds()).toEqual(["welcome"]);
      const type = { "content-type": "application/x-www-form-urlencoded" };
      const s =
        how === "form"
          ? await call(w.env, "POST", "/api/founder/stop", { body: u.searchParams.toString(), headers: type, origin: null })
          : await call(w.env, "POST", `/api/founder/stop${u.search}`, { body: "List-Unsubscribe=One-Click", headers: type, origin: null });
      expect(s.status).toBe(how === "form" ? 303 : 200);
      expect(w.kinds()).toContain("stop");
      expect(w.sql.rows("SELECT report_every, report_stopped FROM accounts WHERE id = ?", w.account.id)).toEqual([{ report_every: null, report_stopped: null }]);
      for (let h = 2; h < 24 * 6; h++) await w.sweep(h);
      expect(w.karan()).toHaveLength(1);
    }
  });
  it("a link that is not ours does nothing", async () => {
    const w = await world();
    await w.sweep(1);
    const bad = `?a=${w.account.id}&t=${"x".repeat(32)}`;
    expect((await call(w.env, "GET", `/account/from-karan${bad}`, { origin: null })).status).toBe(404);
    expect((await call(w.env, "POST", `/api/founder/stop${bad}`, { origin: null })).status).toBe(403);
    expect((await call(w.env, "GET", `/api/founder/stop${bad}`, { origin: null })).status).toBe(405);
    // a report's own signature opens nothing here
    expect(w.kinds()).toEqual(["welcome"]);
  });
});

describe("mail to karan@", () => {
  const mail = (from: string, headers: Record<string, string> = {}) => {
    const did: string[] = [];
    const m: IncomingEmail = { from, headers: new Headers({ from: `Ada <${from}>`, ...headers }), async forward(to) { did.push(`forward ${to}`); }, setReject(r) { did.push(`reject ${r}`); } };
    return { m, did };
  };
  const INBOX = { FOUNDER_INBOX: "karan@inbox.example" };

  it("goes to his inbox, and an answer ends the emails to that person", async () => {
    const w = await world(INBOX);
    await w.sweep(1);
    const { m, did } = mail("Ada@Example.com");
    await founderInbox(m, w.env, at(2));
    expect(did).toEqual(["forward karan@inbox.example"]);
    expect(w.kinds()).toEqual(["welcome", "reply"]);
    for (let h = 3; h < 24 * 6; h++) await w.sweep(h);
    expect(w.karan()).toHaveLength(1);
  });

  it("a stranger's mail and an out-of-office answer are forwarded and mark nobody", async () => {
    const w = await world(INBOX);
    await w.sweep(1);
    for (const x of [mail("someone@else.example"), mail("ada@example.com", { "auto-submitted": "auto-replied" }), mail("ada@example.com", { precedence: "bulk" })]) {
      await founderInbox(x.m, w.env, at(2));
      expect(x.did).toHaveLength(1);
    }
    expect(w.kinds()).toEqual(["welcome"]);
  });

  it("nothing here can lose his mail: a broken database still forwards, a failed forward is not swallowed", async () => {
    const w = await world(INBOX);
    const a = mail("ada@example.com");
    await founderInbox(a.m, { ...w.env, DB: { prepare() { throw new Error("down"); }, batch() { throw new Error("down"); } } } as unknown as Env, at(1));
    expect(a.did).toEqual(["forward karan@inbox.example"]);
    const b = mail("ada@example.com");
    b.m.forward = async () => { throw new Error("not verified"); };
    await expect(founderInbox(b.m, w.env, at(1))).rejects.toThrow("not verified");
    const c = mail("ada@example.com");
    await founderInbox(c.m, { ...w.env, FOUNDER_INBOX: undefined }, at(1));
    expect(c.did[0]).toMatch(/^reject /);
  });
});

describe("scripts/founder-numbers.sql", () => {
  it("counts replies, apps, first data and paying accounts, since the emails and before them, and names nobody", async () => {
    const w = await world();
    const sql = readFileSync(new URL("../scripts/founder-numbers.sql", import.meta.url), "utf8");
    // none sent yet: no rows, not an error
    expect(w.sql.db.prepare(sql).all()).toEqual([]);
    const db = w.sql.db;
    const day = (n: number): string => new Date(Date.now() - n * DAY).toISOString();
    db.prepare("DELETE FROM accounts").run();
    const add = (id: string, made: number, email: string | null = `${id}@example.com`) => db.prepare("INSERT INTO accounts (id, email, created) VALUES (?, ?, ?)").run(id, email, day(made));
    const app = (id: string, made: number, first: number | null) => db.prepare("INSERT INTO projects (token, secret_hash, name, created, first_event, account_id) VALUES (?, ?, 'x', ?, ?, ?)").run(`gc_${id}`, id, day(made), first === null ? null : day(first), id);
    const mail = (id: string, kind: string) => db.prepare("INSERT INTO founder_emails (account_id, kind, at, ok) VALUES (?, ?, ?, 1)").run(id, kind, day(1));
    add("before1", 60); app("before1", 59, 30); // data after 30 days: not within 14
    add("before2", 50);
    add("early", 200); // more than 12 weeks before
    add("s1", 20); app("s1", 20, 18); mail("s1", "welcome"); mail("s1", "reply");
    add("s2", 19); mail("s2", "welcome"); mail("s2", "stop");
    add("s3", 3); app("s3", 3, 2); mail("s3", "welcome"); // too new for the shares
    add("gh", 10, null); add("us", 10, "mehar@genclass.dev");
    db.prepare("UPDATE accounts SET plan = 'pro', subscription_status = 'active', stripe_mode = 'live' WHERE id = 's1'").run();
    const rows = db.prepare(sql).all().map((r) => ({ ...(r as object) }));
    expect(rows).toEqual([
      { accounts_made: "since the emails", accounts: 3, welcomed: 3, replied: 1, stopped: 1, of_14_days_old: 2, added_an_app_in_14_days: 1, sent_data_in_14_days: 1, pays_now: 1 },
      { accounts_made: "12 weeks before", accounts: 2, welcomed: 0, replied: 0, stopped: 0, of_14_days_old: 2, added_an_app_in_14_days: 1, sent_data_in_14_days: 0, pays_now: 0 },
    ]);
  });
});
