// Every feature that asks a model, at the server's ceiling (src/model-budget.ts): nothing breaks and nothing is asked.
// Then what the route for the suggestions from recordings (src/cluks-insights.ts) holds itself to, and the cron's turns.
// The model is a fake that counts its requests; no test here reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { CLI_ACCOUNT_FROM } from "../src/cli.js";
import { handle } from "../src/collector.js";
import { HOLD_MS, INSIGHTS_PER_DAY, insightsFor, insightSweep, MIN_VISITS, RENEW_MS, RETRY_MS, SWEEP_TRIES } from "../src/cluks-insights.js";
import { CLUKS_PER_DAY } from "../src/cluks.js";
import { CLUKS_JS, cluksHtml } from "../src/cluks-ui.js";
import { CALLS_KEY, limitsOf, MAX_REQUEST_BYTES } from "../src/model-budget.js";
import { renderReport } from "../src/report-email.js";
import { ACCOUNT_REPORT_COLUMNS, buildReport, type AccountRow } from "../src/report.js";
import { MODEL_URL, resetStandIns, RESPONSES_URL } from "../src/suggest.js";
import { advance, call, cliToken, createApp, detection, now, resetClock, sendBatch, setNow, setPlan, setup, signedIn, type Fetch } from "./account-helpers.js";
import { activeSub, api, APP, fakeShopify, open, SHOP, tokenFor } from "./shopify-helpers.js";

const KEYED = { OPENAI_API_KEY: "sk-test-not-a-real-key" };
const ANSWER = { headline: "Pay does nothing", intro: "i", suggestions: [], checked: [] };
const DIGEST = {
  app: { name: "shop", framework: "Next.js", site: "https://shop.example", payments: "stripe", hosting: "vercel" },
  checks: [["canonical", 2], ["text-without-js", 5], ["description", 3]].map(([id, weight]) => ({ id, area: "seo", title: `Title of ${id}`, weight, evidence: [], doc: "https://example.com" })),
  passed: 4,
  unknown: 0,
};

/** A model that answers both of the API's addresses and counts what it was asked; `status` other than 200 fails. */
function model(o: { status?: number; wait?: Promise<void>; other?: Fetch } = {}) {
  const asked: string[] = [];
  const f: Fetch = async (url, init) => {
    if (url !== MODEL_URL && url !== RESPONSES_URL) return o.other ? o.other(url, init) : new Response("", { status: 404 });
    asked.push(String(init!.body));
    await o.wait;
    if (o.status) return new Response("{}", { status: o.status });
    const text = url === MODEL_URL ? "Fine." : JSON.stringify(ANSWER);
    return Response.json(url === MODEL_URL ? { choices: [{ message: { content: text } }] } : { output: [{ type: "message", content: [{ type: "output_text", text }] }] });
  };
  return { f, asked };
}

type World = ReturnType<typeof setup>;
const runs = (w: World, id: string): number => Number(w.sql.rows("SELECT account_id, runs FROM suggest_usage").find((r) => r.account_id === id)?.runs ?? 0);
const verify = (w: World, id: string) => w.sql.db.prepare("UPDATE accounts SET email_verified = 1 WHERE id = ?").run(id);
const body = async (r: Response | Promise<Response>): Promise<any> => ((await r).status === 200 ? (await r).json() : { status: (await r).status });

/** MIN_VISITS recordings of an app, heard from now. */
function record(w: World, token: string, n = MIN_VISITS, prefix = "m") {
  const at = now().toISOString();
  const page = { i: 0, t: 0, ms: 20000, c: 0, sc: 0, route: "/checkout", load: 1, dev: "desktop", w: 1400, h: 800, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, depth: 1200 };
  for (let i = 0; i < n; i++) {
    const rec = `${prefix}${i}`;
    w.sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, ?, '2026-10', ?, ?, 'desktop', 60000, 1, 1)").run(token, rec, at, at);
    w.sql.db.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").run(token, rec, at, at, JSON.stringify({ v: 2, chunks: 1, ms: 60000, pages: [page], steps: [{ t: 0, k: "open", s: "Opened /checkout" }], clicks: [], problems: [] }));
  }
}

beforeEach(() => {
  resetClock();
  resetStandIns();
});
afterEach(() => vi.unstubAllGlobals());

describe("at the server's ceiling nothing is asked and nothing breaks", () => {
  /** An account with an app that has a problem and recordings, on a server whose day is used up. */
  async function full(over: Record<string, string> = { MODEL_CALLS_PER_DAY: "0" }) {
    const w = setup({ ...KEYED, ...over } as never);
    const me = await signedIn(w.env);
    const app = await createApp(w.env, me.cookie);
    await sendBatch(w.env, app.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("duplicate", "/checkout")]);
    record(w, app.token);
    return { w, me, app, m: model() };
  }

  it("genclass suggest: the measured checks in their own order, and the account's run given back", async () => {
    const { w, me, m } = await full();
    const bearer = await cliToken(w.env, me.cookie);
    const r = await call(w.env, "POST", "/api/cli/suggest", { bearer, body: DIGEST, origin: null, fetch: m.f });
    expect(r.status).toBe(200);
    const plan = (await r.json()) as any;
    expect(plan).toMatchObject({ ok: true, source: "checks", ideas: [], designs: [] });
    expect(plan.items.map((i: any) => i.id)).toEqual(["text-without-js", "description", "canonical"]);
    expect(plan.remaining_today).toBe(30);
    expect(runs(w, me.account.id)).toBe(0);
    expect(m.asked).toEqual([]);
  });

  it("genclass ask and Cluks: busy in plain words, the question not counted", async () => {
    setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
    const { w, me, app, m } = await full();
    const bearer = await cliToken(w.env, me.cookie);
    const ask = await body(call(w.env, "POST", "/api/cli/ask", { bearer, body: { id: app.id, question: "How is it?" }, origin: null, fetch: m.f }));
    expect(ask).toMatchObject({ ok: true, answer: null, why: "busy", remaining_today: 30 });
    const cluks = await body(call(w.env, "POST", "/api/cluks", { cookie: me.cookie, body: { question: "How is it?" }, fetch: m.f }));
    expect(cluks).toMatchObject({ ok: true, ready: true, reply: null, actions: [], why: "busy" });
    expect([runs(w, me.account.id), runs(w, `cluks:${me.account.id}`)]).toEqual([0, 0]);
    expect(m.asked).toEqual([]);
  });

  it("Cluks in the Shopify app: the same", async () => {
    const w = setup({ ...APP, ...KEYED, MODEL_CALLS_PER_DAY: "0" } as never);
    const sh = fakeShopify();
    await open(w.env, sh);
    const m = model({ other: sh.fetch });
    const r = await body(call(w.env, "POST", "/shopify/api/cluks", { bearer: await tokenFor(), body: { question: "How is it?" }, fetch: m.f, origin: null }));
    expect(r).toMatchObject({ ok: true, ready: true, reply: null, why: "busy" });
    expect(runs(w, `cluks:shop:${SHOP}`)).toBe(0);
    expect(m.asked).toEqual([]);
  });

  it("the panel says it: Cluks is busy today", async () => {
    const win = new Window({ url: "https://genclass.dev/account" });
    const doc = win.document;
    doc.body.innerHTML = `<div class="sb-shell"></div>${cluksHtml(() => "")}`;
    const fetch = async (_u: string, init?: RequestInit) => ({ ok: true, status: 200, json: async () => (init?.method === "POST" ? { ok: true, ready: true, reply: null, actions: [], why: "busy" } : { ok: true, ready: true }) });
    const el = (t: string, c?: string, x?: string) => { const e = doc.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
    new Function("window", "document", "location", "sessionStorage", "fetch", "el", CLUKS_JS)(win, doc, win.location, win.sessionStorage, fetch, el);
    (doc.getElementById("ck-q") as any).value = "How is it?";
    doc.getElementById("ck-f")!.dispatchEvent(new win.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(doc.body.textContent).toContain("Cluks is busy today. Ask again tomorrow."));
  });

  it("suggestions from recordings: the last ones kept, however old; a plain sentence when there are none", async () => {
    const { w, me, app, m } = await full();
    vi.stubGlobal("fetch", m.f);
    const get = (q = "") => call(w.env, "GET", `/api/account/projects/${app.id}/cluks/insights${q}`, { cookie: me.cookie });
    const none = await get();
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ ok: false, error: "Cluks is busy today. Look again tomorrow." });
    expect(runs(w, `insights:${me.account.id}`)).toBe(0);
    const old = new Date(now().getTime() - 9 * 864e5).toISOString();
    w.sql.db.prepare("INSERT INTO cluks_insights (token, made, visits, result) VALUES (?, ?, 12, ?)").run(app.token, old, JSON.stringify({ ...ANSWER, v: 3, visits: 12, from: null, to: null }));
    for (const q of ["", "?refresh=1"]) expect(await body(get(q)), q).toMatchObject({ ok: true, kept: true, stale: true, made: old, headline: ANSWER.headline });
    expect(await insightSweep(w.env, m.f, now())).toBe(0);
    expect(m.asked).toEqual([]);
    // the ceiling raised: the next reader's run is made at once, nothing waits for a hold
    w.env.MODEL_CALLS_PER_DAY = "10";
    expect(await body(get())).toMatchObject({ ok: true, kept: false });
    expect(m.asked).toHaveLength(1);
  });

  it("a report goes out without its summary", async () => {
    const { w, me, m } = await full();
    const row = w.sql.db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).get(me.account.id) as unknown as AccountRow;
    const built = (await buildReport(w.env, row, { kind: "report", now: now(), model: true, fetch: m.f as typeof fetch }))!.report;
    expect(built.summary).toBeNull();
    expect(built.items.length).toBeGreaterThan(0);
    expect(renderReport(built).html).toContain("/checkout");
    expect(m.asked).toEqual([]);
    // with calls left the same report asks for one
    w.env.MODEL_CALLS_PER_DAY = "10";
    await buildReport(w.env, row, { kind: "report", now: now(), model: true, fetch: m.f as typeof fetch });
    expect(m.asked).toHaveLength(1);
    expect(runs(w, `${CALLS_KEY}:background-unverified`)).toBe(1);
  });

  it("no model is asked for a summary nobody would read: no app measured yet, or an hourly report that is not sent", async () => {
    const w = setup(KEYED as never);
    const m = model();
    const me = await signedIn(w.env);
    const app = await createApp(w.env, me.cookie);
    const report = (every: string) => {
      w.sql.db.prepare("UPDATE accounts SET report_every = ? WHERE id = ?").run(every, me.account.id);
      const row = w.sql.db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).get(me.account.id) as unknown as AccountRow;
      return buildReport(w.env, row, { kind: "report", now: now(), model: true, fetch: m.f as typeof fetch });
    };
    await report("daily");
    expect(m.asked).toEqual([]);
    await sendBatch(w.env, app.token, [{ t: "session", host: "shop.example", route: "/" }]);
    advance(3 * 3.6e6);
    await report("hourly"); // nothing in the last hour: src/report-sweep.ts does not send it
    expect(m.asked).toEqual([]);
    await report("daily");
    expect(m.asked).toHaveLength(1);
  });
});

describe("accounts anyone can make do not use up everyone's calls", () => {
  it("many throwaway accounts stop at their share together; a verified one and a paying one are still answered", async () => {
    const w = setup({ ...KEYED, MODEL_CALLS_PER_DAY: "20" } as never); // a share of 3
    const m = model();
    const ask = async (cookie: string) => ((await body(call(w.env, "POST", "/api/cluks", { cookie, body: { question: "hi" }, fetch: m.f }))) as any).why ?? "answered";
    const got: string[] = [];
    for (let i = 0; i < 6; i++) {
      const t = await signedIn(w.env, `throwaway${i}@example.com`);
      got.push(await ask(t.cookie), await ask(t.cookie));
    }
    expect(got.filter((x) => x === "busy")).toHaveLength(9);
    expect(m.asked).toHaveLength(3);
    const ada = await signedIn(w.env, "ada@example.com");
    expect(await ask(ada.cookie)).toBe("busy");
    verify(w, ada.account.id);
    expect(await ask(ada.cookie)).not.toBe("busy");
    const pays = await signedIn(w.env, "pays@example.com");
    setPlan(w.sql, pays.account.id, "team", { subscription_status: "active" });
    expect(await ask(pays.cookie)).not.toBe("busy");
    expect(runs(w, CALLS_KEY)).toBe(5);
    expect(runs(w, `${CALLS_KEY}:unverified`)).toBe(3);
    expect(runs(w, `${CALLS_KEY}:verified`)).toBe(1);
  });

  it("genclass suggest and ask, and a report's summary, take from the share of whoever asks; a paying account from no Free one", async () => {
    setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
    const taken = async (who: "unverified" | "verified" | "paid", what: "suggest" | "ask" | "report") => {
      const w = setup(KEYED as never);
      const m = model();
      const me = await signedIn(w.env);
      if (who === "verified") verify(w, me.account.id);
      if (who === "paid") setPlan(w.sql, me.account.id, "team", { subscription_status: "active" });
      const app = await createApp(w.env, me.cookie);
      if (what === "report") {
        await sendBatch(w.env, app.token, [{ t: "session", host: "shop.example", route: "/" }]);
        const row = w.sql.db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).get(me.account.id) as unknown as AccountRow;
        await buildReport(w.env, row, { kind: "report", now: now(), model: true, fetch: m.f as typeof fetch });
      } else {
        const r = await call(w.env, "POST", `/api/cli/${what}`, { bearer: await cliToken(w.env, me.cookie), body: what === "ask" ? { id: app.id, question: "How is it?" } : DIGEST, origin: null, fetch: m.f });
        expect(r.status).toBe(200);
      }
      expect(m.asked.length, `${who} ${what}`).toBeGreaterThan(0);
      expect(runs(w, CALLS_KEY)).toBe(m.asked.length);
      return w.sql.rows("SELECT account_id FROM suggest_usage").map((r) => String(r.account_id)).filter((k) => k.startsWith(`${CALLS_KEY}:`)).map((k) => k.slice(CALLS_KEY.length + 1)).sort();
    };
    for (const what of ["suggest", "ask"] as const) {
      expect(await taken("unverified", what), what).toEqual(["unverified"]);
      expect(await taken("verified", what), what).toEqual(["verified"]);
      expect(await taken("paid", what), what).toEqual([]);
    }
    expect(await taken("unverified", "report")).toEqual(["background", "background-free", "background-unverified"]);
    expect(await taken("verified", "report")).toEqual(["background", "background-free"]);
    expect(await taken("paid", "report")).toEqual(["background"]);
  });

  /** Signs in with Google as this person; Google's token endpoint is a stand-in. */
  async function google(w: World, sub: string, email: string) {
    const start = await call(w.env, "GET", "/auth/google", { origin: null });
    const at = new URL(start.headers.get("location")!);
    const jar = (r: Response): string => r.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    const claims = { iss: "https://accounts.google.com", aud: GOOGLE.GOOGLE_CLIENT_ID, exp: Math.floor(now().getTime() / 1000) + 3600, nonce: at.searchParams.get("nonce"), sub, email, email_verified: true };
    const part = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
    const f: Fetch = async () => Response.json({ id_token: `${part({ alg: "RS256" })}.${part(claims)}.sig` });
    const res = await call(w.env, "GET", `/auth/google/callback?${new URLSearchParams({ state: at.searchParams.get("state")!, code: "c" })}`, { cookie: jar(start), origin: null, fetch: f });
    const cookie = jar(res);
    expect(cookie).toContain("session");
    return { cookie, id: String(w.sql.rows("SELECT id FROM accounts WHERE google_sub = ?", sub)[0]!.id) };
  }
  const GOOGLE = { GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "sec" };

  it("one Google account, deleted and made again, has one day of questions, not one each time", async () => {
    const w = setup({ ...KEYED, ...GOOGLE } as never);
    const m = model();
    const ask = async (cookie: string) => ((await body(call(w.env, "POST", "/api/cluks", { cookie, body: { question: "hi" }, fetch: m.f }))) as any).why ?? "answered";
    const ids = new Set<string>();
    for (let round = 0; round < 4; round++) {
      const me = await google(w, "g-one", "one@gmail.com");
      ids.add(me.id);
      for (let i = 0; i < CLUKS_PER_DAY; i++) if ((await ask(me.cookie)) === "limit") break;
      expect((await call(w.env, "DELETE", "/api/account", { cookie: me.cookie, body: { confirm: "delete" } })).status).toBeLessThan(300);
    }
    expect(ids.size).toBe(4); // a new account each time
    expect(m.asked).toHaveLength(CLUKS_PER_DAY);
    // what stays when the account is gone is a number under a hash, and it goes with the sweep like the others
    const left = w.sql.rows("SELECT account_id FROM suggest_usage").map((r) => String(r.account_id));
    for (const id of ids) expect(left.join()).not.toContain(id);
    expect(left.filter((k) => !k.startsWith("server:")).every((k) => /^cluks:person:[0-9a-f]{32}$/.test(k))).toBe(true);
    // another person is not held to it, and the next day this one has a new day
    expect(await ask((await google(w, "g-two", "two@gmail.com")).cookie)).toBe("answered");
    advance(24 * 3.6e6);
    expect(await ask((await google(w, "g-one", "one@gmail.com")).cookie)).toBe("answered");
  });

  it("deleting and making the account again gives no new day of genclass suggest or ask either", async () => {
    setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
    const w = setup({ ...KEYED, ...GOOGLE } as never);
    const m = model();
    let me = await google(w, "g-one", "one@gmail.com");
    const post = async (path: string, b: unknown) => body(call(w.env, "POST", path, { bearer: await cliToken(w.env, me.cookie), body: b, origin: null, fetch: m.f }));
    expect(await post("/api/cli/suggest", DIGEST)).toMatchObject({ remaining_today: 29 });
    await call(w.env, "DELETE", "/api/account", { cookie: me.cookie, body: { confirm: "delete" } });
    me = await google(w, "g-one", "one@gmail.com");
    expect(await body(call(w.env, "GET", "/api/cli/overview", { bearer: await cliToken(w.env, me.cookie), origin: null }))).toMatchObject({ suggestions: { used_today: 1 } });
    const app = await createApp(w.env, me.cookie);
    expect(await post("/api/cli/ask", { id: app.id, question: "How is it?" })).toMatchObject({ remaining_today: 28 });
  });

  it("any number of checked Free accounts stop at their share: the paying always have a part of the day", async () => {
    const w = setup({ ...KEYED, MODEL_CALLS_PER_DAY: "20" } as never);
    const m = model();
    const ask = async (cookie: string) => ((await body(call(w.env, "POST", "/api/cluks", { cookie, body: { question: "hi" }, fetch: m.f }))) as any).why ?? "answered";
    const got: string[] = [];
    for (let i = 0; i < 4; i++) {
      const t = await signedIn(w.env, `checked${i}@example.com`);
      verify(w, t.account.id);
      for (let j = 0; j < 4; j++) got.push(await ask(t.cookie));
    }
    expect(got.filter((x) => x === "answered")).toHaveLength(limitsOf("verified", 20)[1]!.cap);
    expect(got.at(-1)).toBe("busy");
    const pays = await signedIn(w.env, "pays@example.com");
    setPlan(w.sql, pays.account.id, "team", { subscription_status: "active" });
    for (let i = 0; i < 4; i++) expect(await ask(pays.cookie)).toBe("answered");
  });
});

describe("GET .../cluks/insights: what one reader can start", () => {
  async function shop(o: Parameters<typeof model>[0] = {}, over: Record<string, unknown> = {}) {
    const w = setup({ ...KEYED, ...over } as never);
    const me = await signedIn(w.env);
    const app = await createApp(w.env, me.cookie);
    record(w, app.token);
    const m = model(o);
    vi.stubGlobal("fetch", m.f);
    const get = (q = "?refresh=1", id = app.id) => body(call(w.env, "GET", `/api/account/projects/${id}/cluks/insights${q}`, { cookie: me.cookie }));
    return { w, me, app, m, get };
  }

  it("ten refreshes at the same moment make one call, and take one run of the day", async () => {
    let done = () => {};
    const s = await shop({ wait: new Promise<void>((r) => (done = r)) });
    const all = Promise.all(Array.from({ length: 10 }, () => s.get()));
    await vi.waitFor(() => expect(s.m.asked.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    done();
    const got = await all;
    expect(s.m.asked).toHaveLength(1);
    expect(got.filter((r) => r.ok && r.kept === false)).toHaveLength(1);
    for (const r of got.filter((r) => !r.ok)) expect(r.error).toBe("Cluks is going through your recordings now. Look again in a minute.");
    expect(runs(s.w, `insights:${s.me.account.id}`)).toBe(1);
    expect(runs(s.w, CALLS_KEY)).toBe(1);
    // and everyone gets the kept ones from then on
    expect(await s.get()).toMatchObject({ ok: true, kept: true, headline: ANSWER.headline });
    expect(s.m.asked).toHaveLength(1);
  });

  it("a run that fails is not repeated by every page that opens: one try, then a wait", async () => {
    const s = await shop({ status: 500 });
    expect(await s.get("")).toEqual({ ok: false, error: "Cluks could not finish this time. Try again in a few minutes." });
    for (let i = 0; i < 5; i++) expect((await s.get(i % 2 ? "" : "?refresh=1")).ok).toBe(false);
    expect(s.m.asked).toHaveLength(1);
    advance(RETRY_MS + 1000);
    await s.get("");
    expect(s.m.asked).toHaveLength(2);
  });

  it("a reader who leaves during the first run does not lock the app: the next one a minute later gets it", async () => {
    // Workers cancel the request when its reader leaves: the model's answer never comes and no timer runs again
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const o = { wait: new Promise<void>(() => {}) as Promise<void> | undefined };
      const s = await shop(o);
      void s.get("");
      await vi.waitFor(() => expect(s.m.asked).toHaveLength(1));
      expect(await s.get("")).toEqual({ ok: false, error: "Cluks is going through your recordings now. Look again in a minute." });
      o.wait = undefined;
      advance(60e3);
      expect(await s.get("")).toMatchObject({ ok: true, kept: false, headline: ANSWER.headline });
      expect(s.m.asked).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a run that takes long keeps the app by renewing its hold, and lets it go at the end", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      let done = () => {};
      const s = await shop({ wait: new Promise<void>((r) => (done = r)) });
      const first = s.get("");
      await vi.waitFor(() => expect(s.m.asked).toHaveLength(1));
      for (let gone = 0; gone < 4 * HOLD_MS; gone += RENEW_MS) {
        advance(RENEW_MS);
        await vi.advanceTimersByTimeAsync(RENEW_MS);
        expect((await s.get("")).error, `${gone}`).toBe("Cluks is going through your recordings now. Look again in a minute.");
      }
      expect(await insightSweep(s.w.env, s.m.f, now())).toBe(0);
      expect(s.m.asked).toHaveLength(1);
      done();
      expect(await first).toMatchObject({ ok: true, kept: false });
      expect(s.w.sql.rows("SELECT account_id FROM suggest_usage").filter((r) => /^insights-(run|wait):/.test(String(r.account_id)))).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the run is handed to waitUntil, so it can finish and be kept when the reader has left", async () => {
    const s = await shop();
    const until: Promise<unknown>[] = [];
    const req = new Request(`https://genclass.dev/api/account/projects/${s.app.id}/cluks/insights`, { headers: { cookie: s.me.cookie } });
    const r = await handle(req, s.w.env, { now, fetch: s.m.f as typeof fetch, waitUntil: (p) => void until.push(p) } as never);
    expect(((await r.json()) as any).kept).toBe(false);
    expect(until.length).toBeGreaterThan(0);
    await Promise.all(until);
    expect(s.w.sql.rows("SELECT token FROM cluks_insights")).toHaveLength(1);
    // a run that throws never rejects what waitUntil holds
    until.length = 0;
    await insightsFor(s.w.env.DB as never, s.w.env as never, () => { throw new Error("gone"); }, now(), s.app.token, true, { id: "x", runs: "insights:x", share: "paid", waitUntil: (p) => void until.push(p) });
    await expect(Promise.all(until)).resolves.toBeDefined();
  });

  it("the store's run is handed to waitUntil too", async () => {
    const w = setup({ ...APP, ...KEYED } as never);
    const sh = fakeShopify();
    await open(w.env, sh);
    const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
    await sendBatch(w.env, token, detection("duplicate", "/cart"));
    record(w, token);
    const m = model({ other: sh.fetch });
    const until: Promise<unknown>[] = [];
    const req = new Request("https://genclass.dev/shopify/api/cluks/insights", { headers: { authorization: `Bearer ${await tokenFor()}` } });
    expect(await body(handle(req, w.env, { now, fetch: m.f as typeof fetch, waitUntil: (p) => void until.push(p) } as never))).toMatchObject({ ok: true, kept: false });
    expect(until.length).toBeGreaterThan(0);
  });

  it("a very busy site's stories are cut to what one call may hold: it is still asked, the most telling first", async () => {
    const s = await shop();
    const long = "\u4e16\u754c\u4f60\u597d".repeat(60);
    for (const { rec } of s.w.sql.rows("SELECT rec FROM watch_stories")) {
      const steps = Array.from({ length: 200 }, (_, i) => ({ t: i * 100, k: "click", s: `${long}${i}` }));
      s.w.sql.db.prepare("UPDATE watch_stories SET story = json_set(story, '$.steps', json(?)) WHERE rec = ?").run(JSON.stringify(steps), rec as string);
    }
    expect(await s.get("")).toMatchObject({ ok: true, kept: false });
    expect(s.m.asked).toHaveLength(1);
    expect(new TextEncoder().encode(s.m.asked[0]!).length).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
  });

  it(`an account starts ${INSIGHTS_PER_DAY} runs a day over all its apps, then reads what is kept; the next day it goes on`, async () => {
    const s = await shop();
    s.w.sql.db.prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, ?)").run(`insights:${s.me.account.id}`, now().toISOString().slice(0, 10), INSIGHTS_PER_DAY - 1);
    const blog = await createApp(s.w.env, s.me.cookie, "Blog");
    record(s.w, blog.token);
    expect(await s.get()).toMatchObject({ ok: true, kept: false });
    expect(await s.get("?refresh=1", blog.id)).toEqual({ ok: false, error: "Cluks has gone through your recordings as often as it can today. Look again tomorrow." });
    advance(2 * 3.6e6);
    expect(await s.get()).toMatchObject({ ok: true, kept: true, stale: true });
    expect(s.m.asked).toHaveLength(1);
    advance(24 * 3.6e6);
    expect(await s.get("?refresh=1", blog.id)).toMatchObject({ ok: true, kept: false });
    expect(s.m.asked).toHaveLength(2);
  });

  it("AUTH_LIMIT's budget per account: past it the kept ones, and no call; reading kept ones takes none of it", async () => {
    const keys: string[] = [];
    let open = true;
    const s = await shop({}, { AUTH_LIMIT: { limit: async (o: { key: string }) => (keys.push(o.key), { success: open }) } });
    await s.get();
    expect(s.m.asked).toHaveLength(1);
    const before = keys.length;
    await s.get();
    expect(keys.length).toBe(before);
    open = false;
    advance(2 * 3.6e6);
    expect(await s.get()).toMatchObject({ ok: true, kept: true, stale: true });
    expect(keys.length).toBe(before + 1);
    expect(keys.join()).not.toContain(s.me.account.id); // keyed by a hash, like the other buckets
    expect(s.m.asked).toHaveLength(1);
  });

  it("without the counts' table nothing is asked", async () => {
    const s = await shop();
    s.w.sql.db.exec("DROP TABLE suggest_usage");
    expect((await s.get()).ok).toBe(false);
    expect(s.m.asked).toEqual([]);
  });

  it("a store's reader counts for the store", async () => {
    const w = setup({ ...APP, ...KEYED } as never);
    const sh = fakeShopify();
    await open(w.env, sh);
    const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
    await sendBatch(w.env, token, detection("duplicate", "/cart"));
    record(w, token);
    const m = model({ other: sh.fetch });
    const bearer = await tokenFor();
    const got = await Promise.all([1, 2].map(() => body(call(w.env, "GET", "/shopify/api/cluks/insights?refresh=1", { bearer, fetch: m.f, origin: null }))));
    expect(got.filter((r) => r.ok && r.kept === false)).toHaveLength(1);
    expect(m.asked).toHaveLength(1);
    expect(runs(w, `insights:shop:${SHOP}`)).toBe(1);
    expect(runs(w, `${CALLS_KEY}:store`)).toBe(1);
  });

  it("a store on a test charge has the stores' share, in its plan's whole; a real charge is paying", async () => {
    for (const [test, share] of [[true, "store"], [false, null]] as const) {
      const w = setup({ ...APP, ...KEYED, SHOPIFY_PLANS: "on" } as never);
      const sh = fakeShopify();
      await open(w.env, sh);
      const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
      sh.billing.active = [activeSub("GenClass Scale", { test })];
      await api(w.env, sh, "GET", "/shopify/api/plan");
      const plan = () => w.sql.rows("SELECT plan, stripe_mode, subscription_status FROM projects WHERE token = ?", token)[0];
      expect(plan()).toMatchObject({ plan: "business", stripe_mode: "shopify" });
      await sendBatch(w.env, token, detection("duplicate", "/cart"));
      record(w, token);
      const m = model({ other: sh.fetch });
      const bearer = await tokenFor();
      const ask = () => body(call(w.env, "POST", "/shopify/api/cluks", { bearer, body: { question: "hi" }, fetch: m.f, origin: null }));
      expect(await ask()).toMatchObject({ ok: true, reply: expect.any(String) });
      expect((await body(call(w.env, "GET", "/shopify/api/cluks/insights?refresh=1", { bearer, fetch: m.f, origin: null }))).ok).toBe(true);
      expect([runs(w, CALLS_KEY), runs(w, `${CALLS_KEY}:store`)], `test ${test}`).toEqual([2, share ? 2 : 0]);
      // connected to a Free account that shows who it is, and opened from its dashboard: that account's share, not the paying's
      const me = await signedIn(w.env);
      verify(w, me.account.id);
      w.sql.db.prepare("UPDATE projects SET account_id = ?, id = COALESCE(id, 'aaaaaaaaaaaaaaaa') WHERE token = ?").run(me.account.id, token);
      const id = String(w.sql.rows("SELECT id FROM projects WHERE token = ?", token)[0]!.id);
      advance(2 * 3.6e6);
      vi.stubGlobal("fetch", m.f);
      expect(await body(call(w.env, "GET", `/api/account/projects/${id}/cluks/insights?refresh=1`, { cookie: me.cookie }))).toMatchObject({ ok: true, kept: false });
      expect([runs(w, CALLS_KEY), runs(w, `${CALLS_KEY}:verified`)], `test ${test}`).toEqual([3, share ? 1 : 0]);
    }
  });

  it("deleting the account takes its count along", async () => {
    const s = await shop();
    await s.get();
    expect(runs(s.w, `insights:${s.me.account.id}`)).toBe(1);
    expect((await call(s.w.env, "DELETE", "/api/account", { cookie: s.me.cookie, body: { confirm: "delete" } })).status).toBeLessThan(300);
    expect(s.w.sql.rows("SELECT account_id FROM suggest_usage").filter((r) => String(r.account_id).includes(s.me.account.id))).toEqual([]);
  });
});

describe("suggestions made ahead by the cron", () => {
  it("apps whose runs fail are tried a few times a day and never hold up the others", async () => {
    const w = setup(KEYED as never);
    const me = await signedIn(w.env);
    verify(w, me.account.id);
    const bad = [await createApp(w.env, me.cookie, "Bad one"), await createApp(w.env, me.cookie, "Bad two")];
    for (const a of bad) record(w, a.token, MIN_VISITS, "bad");
    let asked = 0;
    const f: Fetch = async (_u, init) => {
      asked++;
      const ok = String(init!.body).includes("good");
      return ok ? Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(ANSWER) }] }] }) : new Response("{}", { status: 500 });
    };
    expect(await insightSweep(w.env, f, now())).toBe(0);
    const good = await createApp(w.env, me.cookie, "Good");
    record(w, good.token, MIN_VISITS, "good");
    advance(20 * 60e3);
    expect(await insightSweep(w.env, f, now())).toBe(1); // before either of the two gets its second try
    for (let i = 0; i < 12; i++) {
      advance(20 * 60e3);
      await insightSweep(w.env, f, now());
    }
    expect(asked).toBe(1 + bad.length * SWEEP_TRIES);
    expect(runs(w, `${CALLS_KEY}:background`)).toBe(asked);
    expect(w.sql.rows("SELECT token FROM cluks_insights").map((r) => r.token)).toEqual([good.token]);
  });

  it("two sweeps, or a sweep and a reader, at the same moment make one call for an app", async () => {
    const w = setup(KEYED as never);
    const me = await signedIn(w.env);
    const app = await createApp(w.env, me.cookie);
    record(w, app.token);
    const m = model();
    vi.stubGlobal("fetch", m.f);
    await Promise.all([insightSweep(w.env, m.f, now()), insightSweep(w.env, m.f, now()), call(w.env, "GET", `/api/account/projects/${app.id}/cluks/insights`, { cookie: me.cookie })]);
    expect(m.asked).toHaveLength(1);
  });
});
