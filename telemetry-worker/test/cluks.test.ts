// Cluks, the dashboard's helper (src/cluks.ts, src/cluks-ui.ts): who may ask, what the model is given (the signed-in
// account's own facts, nothing of anyone else), that actions are only proposals until the person approves them in the
// panel, that it answers about GenClass only, its limits, the rename route it proposes, the docs it reads, and the tour.
// The model is a stand-in: the real API is never called.
import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { call, confirmMailbox, createApp, cliToken, detection, sendBatch, setup, signedIn, type Fetch } from "./account-helpers.js";
import { CLUKS_PER_DAY, cleanReply, MAX_QUESTION, OFF_TOPIC, PLACES, readCluks, searchDocs, terms, TOOLS } from "../src/cluks.js";
import { RESPONSES_URL } from "../src/suggest.js";
import { dashboardPage } from "../src/pages.js";
import { sampleStats } from "../src/sample.js";
// @ts-expect-error a plain ESM script, no types
import { build, terms as docTerms } from "../scripts/cluks-docs.mjs";

const KEY = { OPENAI_API_KEY: "sk-test-not-a-real-key" };
const EMAIL = { send: async () => undefined };

type Call = { name: string; arguments: unknown };
/** A stand-in for the model's Responses API: answers `reply` and keeps every request body it was sent. */
function model(reply: { content?: string | null; tool_calls?: Call[] } = { content: "Here is the answer." }) {
  const sent: any[] = [];
  const f: Fetch = async (url, init) => {
    if (String(url) !== RESPONSES_URL) throw new Error(`unexpected request to ${url}`);
    sent.push(JSON.parse(String(init!.body)));
    const calls = (reply.tool_calls ?? []).map((t, i) => ({ id: `fc_${i}`, type: "function_call", call_id: `call_${i}`, name: t.name, arguments: typeof t.arguments === "string" ? t.arguments : JSON.stringify(t.arguments), status: "completed" }));
    // as the API answers: a reasoning item first, then the message (when there is text), then the function calls
    const output = [
      { id: "rs_0", type: "reasoning", summary: [] },
      ...(reply.content ? [{ id: "msg_0", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: reply.content, annotations: [] }] }] : []),
      ...calls,
    ];
    return new Response(JSON.stringify({ id: "resp_0", object: "response", status: "completed", output, usage: { input_tokens: 1234, output_tokens: 56, total_tokens: 1290 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { f, sent };
}

const ask = (env: any, cookie: string, body: Record<string, unknown>, f?: Fetch, origin?: string | null) => call(env, "POST", "/api/cluks", { cookie, body, fetch: f, ...(origin === undefined ? {} : { origin }) });

/** Two accounts with an app each; Ada's has a problem on /checkout. */
async function twoAccounts(over: Record<string, unknown> = KEY) {
  const s = setup({ ...over, EMAIL } as any);
  const ada = await signedIn(s.env, "ada@example.com");
  const bob = await signedIn(s.env, "bob@example.com");
  for (const x of [ada, bob]) confirmMailbox(s.sql, x.account.id);
  const shop = await createApp(s.env, ada.cookie, "Ada Shop");
  const bakery = await createApp(s.env, bob.cookie, "Bob Bakery");
  await sendBatch(s.env, shop.token, detection("duplicate", "/checkout"));
  return { ...s, ada, bob, shop, bakery };
}

describe("Cluks: who may ask (src/cluks.ts)", () => {
  it("only a signed-in browser with our Origin: signed out 401, a terminal 403, another site's page 403", async () => {
    const { env, ada } = await twoAccounts();
    const m = model();
    expect((await call(env, "POST", "/api/cluks", { body: { question: "hi" }, fetch: m.f })).status).toBe(401);
    const bearer = await cliToken(env, ada.cookie);
    expect((await call(env, "POST", "/api/cluks", { bearer, body: { question: "hi" }, fetch: m.f, origin: null })).status).toBe(403);
    expect((await call(env, "GET", "/api/cluks", { bearer, origin: null })).status).toBe(403);
    expect((await ask(env, ada.cookie, { question: "hi" }, m.f, "https://evil.example")).status).toBe(403);
    expect(m.sent).toHaveLength(0);
    expect((await call(env, "PUT", "/api/cluks", { cookie: ada.cookie, body: {} })).status).toBe(405);
  });

  it("without OPENAI_API_KEY it says it is not set up, and asks no model", async () => {
    const { env, ada } = await twoAccounts({});
    const m = model();
    const r = await ask(env, ada.cookie, { question: "What does GenClass do?" }, m.f);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, ready: false, reply: null, actions: [], why: "not-set-up" });
    expect(m.sent).toHaveLength(0);
    expect(await (await call(env, "GET", "/api/cluks", { cookie: ada.cookie })).json()).toMatchObject({ ok: true, ready: false });
    const keyed = setup({ ...KEY });
    const c = await signedIn(keyed.env);
    expect(await (await call(keyed.env, "GET", "/api/cluks", { cookie: c.cookie })).json()).toMatchObject({ ok: true, ready: true });
  });
});

describe("Cluks: what the model is given", () => {
  it("the signed-in account's own facts only: its apps and numbers, never another account's app, an email, a key or an account id", async () => {
    const { env, ada, bob, shop, bakery } = await twoAccounts();
    const m = model();
    // Ada names Bob's app's page: it is not hers, so nothing of it is read
    const r = await ask(env, ada.cookie, { question: "How is my app doing?", page: { path: `/account/apps/${bakery.id}`, view: "top" } }, m.f);
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).reply).toBe("Here is the answer.");
    const sent = JSON.stringify(m.sent[0]);
    expect(sent).toContain("Ada Shop");
    expect(sent).toContain(shop.id);
    for (const never of ["Bob Bakery", bakery.id, "bob@example.com", "ada@example.com", shop.token, bakery.token, ada.account.id, bob.account.id]) expect(sent, never).not.toContain(never);
    expect(sent).not.toContain('"open_app"');
    // on her own app's page, its dashboard's numbers come along (the problem on /checkout), under its plan's rules
    await ask(env, ada.cookie, { question: "How is my app doing?", page: { path: `/account/apps/${shop.id}`, view: "top" } }, m.f);
    const facts = JSON.parse(String(m.sent[1].input[1].content).split("\n")[1]);
    expect(facts.open_app.app_id).toBe(shop.id);
    expect(facts.open_app.totals.problems_found).toBe(1);
    expect(facts.apps).toHaveLength(1);
    expect(facts.apps[0]).toMatchObject({ app_id: shop.id, name: "Ada Shop", owner: "you" });
    expect(facts.apps[0].last_7_days.problems_found).toBe(1);
    expect(facts.plan.name).toBeTruthy();
    expect(facts.email_reports).toMatchObject({ every: "daily", alerts: "on" });
    expect(JSON.stringify(m.sent[1])).not.toContain(shop.token);
  });

  it("a path that holds a code (a move or invite link) is sent as /account, and Bob's facts are Bob's", async () => {
    const { env, bob } = await twoAccounts();
    const m = model();
    await ask(env, bob.cookie, { question: "What is on this page?", page: { path: `/account/move/${"C".repeat(32)}`, view: null } }, m.f);
    const sent = JSON.stringify(m.sent[0]);
    expect(sent).not.toContain("C".repeat(32));
    const facts = JSON.parse(String(m.sent[0].input[1].content).split("\n")[1]);
    expect(facts.page.path).toBe("/account");
    expect(facts.apps.map((a: any) => a.name)).toEqual(["Bob Bakery"]);
  });

  it("an open move request is in the facts, masked; the docs come along (a question about telemetry gets TELEMETRY.md)", async () => {
    const { env, ada, bob, shop } = await twoAccounts();
    expect((await call(env, "POST", `/api/account/projects/${shop.id}/move`, { cookie: ada.cookie, body: { to: bob.account.id } })).status).toBe(201);
    const m = model();
    await ask(env, ada.cookie, { question: "How do I turn telemetry off?" }, m.f);
    const data = String(m.sent[0].input[1].content);
    const facts = JSON.parse(data.split("\n")[1]);
    expect(facts.move_requests).toEqual([expect.objectContaining({ app_id: shop.id, to: "b***@example.com" })]);
    expect(data).toContain("Excerpts from GenClass's docs");
    expect(data).toMatch(/TELEMETRY\.md|PRIVACY\.md/);
    // and Bob sees the request to him, from a masked address
    await ask(env, bob.cookie, { question: "Is anyone sending me an app?" }, m.f);
    const bobs = JSON.parse(String(m.sent[1].input[1].content).split("\n")[1]);
    expect(bobs.move_requests).toEqual([expect.objectContaining({ app: "Ada Shop", from: "a***@example.com" })]);
  });

  it("the instructions say GenClass only and approval first; the tools are the conservative set and nothing that pays or deletes", async () => {
    const { env, ada } = await twoAccounts();
    const m = model();
    await ask(env, ada.cookie, { question: "What does Live Watch do?" }, m.f);
    const sys = String(m.sent[0].input[0].content);
    expect(sys).toContain("Only GenClass.");
    expect(sys).toContain("nothing happens until the person clicks Approve");
    expect(m.sent[0].tools.map((t: any) => t.name)).toEqual(["create_app", "rename_app", "make_agent_link", "start_move", "set_email_reports", "open_page", "not_about_genclass"]);
    // the Responses API (a reasoning model takes tools only there; 2026-11-30), a short think, one output budget
    expect(m.sent[0].reasoning).toEqual({ effort: "low" });
    expect(m.sent[0].reasoning_effort).toBeUndefined();
    expect(m.sent[0].max_output_tokens).toBe(4000);
    expect(m.sent[0].messages).toBeUndefined();
    expect(TOOLS.map((t) => t.name).join(" ")).not.toMatch(/delete|plan|billing|checkout|pay|cancel|invite|remove/);
  });
});

describe("Cluks: the map of the dashboard", () => {
  it("names the overview's sections and Good events as the page does", () => {
    const st = sampleStats("7d", new Date("2026-12-23T12:00:00Z"));
    const html = dashboardPage("N", { name: st.name, token: st.token, created: st.created, lastEvent: st.lastEvent }, {});
    const heads = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]!);
    for (const [place, name] of [["overview", "To fix"], ["overview", "Going well"], ["visitors", "Good events"]] as const) {
      expect(heads).toContain(name);
      expect(PLACES[place]!.about.toLowerCase()).toContain(name.toLowerCase());
    }
    // a status now, not a section
    expect(PLACES.overview!.about).not.toContain("Needs attention");
  });
});

describe("Cluks: actions run only after approval", () => {
  it("the model's calls come back as cards; nothing changes until the person sends each one through the dashboard's own route", async () => {
    const { env, sql, ada, shop } = await twoAccounts();
    const before = sql.db.prepare("SELECT name, secret_hash FROM projects WHERE id = ?").get(shop.id) as any;
    const m = model({
      content: "I set these up for you.",
      tool_calls: [
        { name: "create_app", arguments: { name: "Blog" } },
        { name: "rename_app", arguments: { app_id: shop.id, name: "Ada Store" } },
        { name: "make_agent_link", arguments: { app_id: shop.id } },
      ],
    });
    const r = (await (await ask(env, ada.cookie, { question: "Make a Blog app, rename my shop to Ada Store and give me an agent link" }, m.f)).json()) as any;
    expect(r.reply).toBe("I set these up for you.");
    expect(r.actions.map((a: any) => a.kind)).toEqual(["create_app", "rename_app", "make_agent_link"]);
    expect(r.actions[0]).toMatchObject({ title: 'Create the app "Blog"', approve: "Create", request: { method: "POST", url: "/api/account/projects", body: { name: "Blog" } } });
    expect(r.actions[1].request).toEqual({ method: "PATCH", url: `/api/account/projects/${shop.id}`, body: { name: "Ada Store" } });
    expect(r.actions[2].request).toEqual({ method: "POST", url: `/api/account/projects/${shop.id}/link`, body: {} });
    // nothing ran: no new app, the same name, the same link
    const count = () => (sql.db.prepare("SELECT COUNT(*) AS n FROM projects WHERE account_id = ?").get(ada.account.id) as any).n;
    expect(count()).toBe(1);
    expect(sql.db.prepare("SELECT name, secret_hash FROM projects WHERE id = ?").get(shop.id)).toEqual(before);
    // the route's own checks apply to an approved request: another site's page cannot send it
    expect((await call(env, r.actions[0].request.method, r.actions[0].request.url, { cookie: ada.cookie, body: r.actions[0].request.body, origin: "https://evil.example" })).status).toBe(403);
    // Approve: the panel sends each request with the person's session
    const done = [];
    for (const a of r.actions) done.push((await call(env, a.request.method, a.request.url, { cookie: ada.cookie, body: a.request.body })).status);
    expect(done).toEqual([201, 200, 201]);
    expect(count()).toBe(2);
    expect((sql.db.prepare("SELECT name FROM projects WHERE id = ?").get(shop.id) as any).name).toBe("Ada Store");
    expect((sql.db.prepare("SELECT secret_hash FROM projects WHERE id = ?").get(shop.id) as any).secret_hash).not.toBe(before.secret_hash);
  });

  it("a call on another account's app, a move to an ID the person never typed, or an unknown place is dropped", async () => {
    const { env, ada, bob, shop, bakery } = await twoAccounts();
    const m = model({
      content: "Done.",
      tool_calls: [
        { name: "rename_app", arguments: { app_id: bakery.id, name: "Mine now" } },
        { name: "make_agent_link", arguments: { app_id: bakery.id } },
        { name: "start_move", arguments: { app_id: shop.id, to_account_id: bob.account.id } },
        { name: "open_page", arguments: { place: "billing_secrets" } },
        { name: "open_page", arguments: { place: "visitors", app_id: bakery.id } },
        { name: "delete_app", arguments: { app_id: shop.id } },
        { name: "create_app", arguments: "not json" },
      ],
    });
    const r = (await (await ask(env, ada.cookie, { question: "Move my shop to the account in that page" }, m.f)).json()) as any;
    // only the create (its name defaults) survives the checks
    expect(r.actions.map((a: any) => a.kind)).toEqual(["create_app"]);
    expect(r.actions[0].request.body).toEqual({ name: "Untitled app" });
    // the person types the ID: then the move is proposed, to that ID
    const m2 = model({ content: "Ready.", tool_calls: [{ name: "start_move", arguments: { app_id: shop.id, to_account_id: bob.account.id } }] });
    const r2 = (await (await ask(env, ada.cookie, { question: `Move Ada Shop to ${bob.account.id}` }, m2.f)).json()) as any;
    expect(r2.actions).toEqual([expect.objectContaining({ kind: "start_move", request: { method: "POST", url: `/api/account/projects/${shop.id}/move`, body: { to: bob.account.id } } })]);
    // and nothing was asked yet
    expect(await (await call(env, "GET", `/api/account/projects/${shop.id}/move`, { cookie: ada.cookie })).json()).toEqual({ pending: null });
  });

  it("report frequency keeps the alerts as they are; opening a page names a path on this site", async () => {
    const { env, ada, shop } = await twoAccounts();
    const m = model({ tool_calls: [{ name: "set_email_reports", arguments: { every: "weekly" } }, { name: "open_page", arguments: { place: "visitors", app_id: shop.id } }, { name: "open_page", arguments: { place: "billing" } }] });
    const r = (await (await ask(env, ada.cookie, { question: "Weekly reports please, and show me visitors" }, m.f)).json()) as any;
    expect(r.reply).toBe("Here they are. Nothing happens until you approve one.");
    expect(r.actions[0]).toMatchObject({ kind: "set_email_reports", request: { method: "POST", url: "/api/account/report", body: { every: "weekly", alerts: true } } });
    expect(r.actions[1]).toMatchObject({ kind: "open_page", go: `/account/apps/${shop.id}#visits` });
    expect(r.actions[2]).toMatchObject({ kind: "open_page", go: "/account/billing" });
    expect((await call(env, "POST", "/api/account/report", { cookie: ada.cookie, body: r.actions[0].request.body })).status).toBe(200);
  });
});

describe("Cluks: GenClass only", () => {
  it("when the model says the question is about something else, the answer is Cluks's own sentence and no action", async () => {
    const { env, ada } = await twoAccounts();
    const m = model({ content: "The capital of France is Paris.", tool_calls: [{ name: "create_app", arguments: { name: "Paris" } }, { name: "not_about_genclass", arguments: {} }] });
    const r = (await (await ask(env, ada.cookie, { question: "What is the capital of France?" }, m.f)).json()) as any;
    expect(r).toEqual({ ok: true, ready: true, reply: OFF_TOPIC, actions: [], off_topic: true });
  });
});

describe("Cluks: limits and what is kept", () => {
  it("sizes: a long question 400, a large body 413; the per-minute budget 429; the day's questions, then 'limit'; no model asked", async () => {
    const { env, sql, ada } = await twoAccounts();
    const m = model();
    expect((await ask(env, ada.cookie, { question: "x".repeat(MAX_QUESTION + 1) }, m.f)).status).toBe(400);
    expect((await ask(env, ada.cookie, { question: "hi", history: [{ role: "user", content: "y".repeat(30_000) }] }, m.f)).status).toBe(413);
    const limited = { ...env, AUTH_LIMIT: { limit: async () => ({ success: false }) } };
    expect((await ask(limited, ada.cookie, { question: "hi" }, m.f)).status).toBe(429);
    sql.db.prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, ?)").run(`cluks:${ada.account.id}`, "2026-10-13", CLUKS_PER_DAY);
    expect(await (await ask(env, ada.cookie, { question: "hi" }, m.f)).json()).toMatchObject({ ok: true, reply: null, why: "limit" });
    expect(m.sent).toHaveLength(0);
  });

  it("nothing of the question or the answer is stored, and no token count reaches the person", async () => {
    const { env, sql, ada } = await twoAccounts();
    const m = model({ content: "Your shop had one double submit on /checkout." });
    const res = await ask(env, ada.cookie, { question: "Tell me about zebra-unique-question-42" }, m.f);
    const text = await res.text();
    for (const w of ["usage", "tokens", "1234", "cost"]) expect(text).not.toContain(w);
    // the one thing kept: a count for the day, under its own key
    expect(sql.db.prepare("SELECT runs FROM suggest_usage WHERE account_id = ?").get(`cluks:${ada.account.id}`)).toEqual({ runs: 1 });
    const tables = (sql.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    for (const t of tables) {
      const rows = JSON.stringify(sql.db.prepare(`SELECT * FROM "${t}"`).all());
      expect(rows, t).not.toContain("zebra-unique-question-42");
      expect(rows, t).not.toContain("double submit on /checkout");
    }
  });

  it("deleting the account takes its count with it", async () => {
    const { env, sql, ada } = await twoAccounts();
    await ask(env, ada.cookie, { question: "hi" }, model().f);
    expect((await call(env, "DELETE", "/api/account", { cookie: ada.cookie, body: { confirm: "delete" } })).status).toBeLessThan(300);
    expect(sql.db.prepare("SELECT COUNT(*) AS n FROM suggest_usage WHERE account_id = ?").get(`cluks:${ada.account.id}`)).toEqual({ n: 0 });
  });
});

describe("Cluks: the text in and out", () => {
  it("a question keeps its long lines and loses control characters; history is cut to 10; the reply has no em dash", () => {
    const long = "word ".repeat(150).trim();
    const q = readCluks({ question: `${long}\u0007`, history: Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `turn ${i}` })), page: { path: "/account/join/abc", view: "<b>" } });
    expect(typeof q).toBe("object");
    if (typeof q === "string") return;
    expect(q.question).toBe(long);
    expect(q.history).toHaveLength(10);
    expect(q.history[9]).toEqual({ role: "assistant", content: "turn 29" });
    expect(q.page).toEqual({ path: "/account", view: null });
    expect(readCluks({ question: "  " })).toBe("question must be text");
    expect(cleanReply("Pro \u2014 the paid plan \u2014 has it.\n\n\n\n- one")).toBe("Pro, the paid plan, has it.\n\n- one");
  });
});

describe("PATCH /api/account/projects/<id>: rename (what Cluks proposes)", () => {
  it("the owner renames; another account gets 404, a terminal 403, an empty name 400", async () => {
    const { env, sql, ada, bob, shop } = await twoAccounts();
    const r = await call(env, "PATCH", `/api/account/projects/${shop.id}`, { cookie: ada.cookie, body: { name: "  New\u0000 name  " } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).project).toMatchObject({ id: shop.id, name: "New name" });
    expect((await call(env, "PATCH", `/api/account/projects/${shop.id}`, { cookie: bob.cookie, body: { name: "Bob's now" } })).status).toBe(404);
    const bearer = await cliToken(env, ada.cookie);
    expect((await call(env, "PATCH", `/api/account/projects/${shop.id}`, { bearer, body: { name: "x" }, origin: null })).status).toBe(403);
    expect((await call(env, "PATCH", `/api/account/projects/${shop.id}`, { cookie: ada.cookie, body: { name: " " } })).status).toBe(400);
    expect((sql.db.prepare("SELECT name FROM projects WHERE id = ?").get(shop.id) as any).name).toBe("New name");
  });
});

describe("Cluks: the docs it reads (scripts/cluks-docs.mjs)", () => {
  it("cuts every doc into sections, its words as the runtime counts them, and finds the right one", async () => {
    const d = build();
    expect(d.sections.length).toBeGreaterThan(300);
    const files = new Set(d.sections.map((s: string[]) => s[0]));
    for (const f of ["PRIVACY.md", "FAQ.md", "packages/runtime/TELEMETRY.md", "packages/runtime/README.md", "docs/runtime/DASHBOARD.md", "docs/runtime/API.md"]) expect(files.has(f), f).toBe(true);
    expect(d.sections.every((s: string[]) => s[2].length <= 1800)).toBe(true);
    const sample = "How do I turn Telemetry OFF for my apps? `GenClass.init({ telemetry: false })`, stale-writes and races.";
    expect(terms(sample)).toEqual(docTerms(sample));
    const hits = searchDocs(d, "how do I turn telemetry off");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(6);
    expect(hits.map((h) => h.source).join(" ")).toMatch(/TELEMETRY\.md|PRIVACY\.md/);
    expect(hits.reduce((n, h) => n + h.text.length, 0)).toBeLessThanOrEqual(9000);
  });
});

// --------------------------------------------------------------------------------------------- the panel and the tour

const ACCT = { apps: [{ id: "0123456789abcdef", name: "Shop" }], current: "0123456789abcdef", email: "ada@example.com", plan: "Free" };
const project = { name: "Shop", token: "gc_TestToken0123456789abc", created: "2026-10-01T00:00:00Z", lastEvent: null };

/** The dashboard in account mode with its scripts run in happy-dom; `api` answers each request the page makes. */
async function panel(api: (url: string, init: { method?: string; body?: string }) => { status: number; body: unknown } | null) {
  const html = dashboardPage("NONCE", project, { account: ACCT, id: ACCT.current });
  const inBody = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!;
  const script = /<script nonce="NONCE">([\s\S]*?)<\/script>/.exec(inBody)![1]!;
  const win = new Window({ url: `https://genclass.dev/account/apps/${ACCT.current}` });
  const doc = win.document;
  doc.body.innerHTML = inBody.replace(/<script nonce="NONCE">[\s\S]*?<\/script>/, "");
  const calls: { url: string; method: string; body: any }[] = [];
  const stats = sampleStats("7d", new Date("2026-10-13T20:00:00Z"));
  const fetch = async (u: string, init: { method?: string; body?: string } = {}) => {
    calls.push({ url: u, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    const a = api(u, init);
    if (a) return { ok: a.status < 400, status: a.status, json: async () => a.body };
    return { ok: true, status: 200, json: async () => (u.startsWith("/api/account/projects?") ? { projects: [] } : u === "/api/account/glance" ? {} : stats) };
  };
  new Function("window", "document", "location", "localStorage", "fetch", "setInterval", "navigator", "IntersectionObserver", "sessionStorage", script)(
    win,
    doc,
    win.location,
    win.localStorage,
    fetch,
    () => 0,
    win.navigator,
    class {
      observe() {}
    },
    win.sessionStorage,
  );
  const tick = () => new Promise((r) => setTimeout(r, 20));
  await tick();
  return { doc, win, calls, tick, html, close: () => win.happyDOM.close() };
}

describe("Cluks's panel keeps its class names to itself (2026-11-30)", () => {
  it("no other page uses .ck or a ck- class: the plan table's ticks were .ck and each became a 400 px panel turned 45 degrees", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../src/", import.meta.url);
    const clash: string[] = [];
    for (const f of readdirSync(dir).filter((n: string) => n.endsWith(".ts") && n !== "cluks-ui.ts")) {
      const src = readFileSync(new URL(f, dir), "utf8");
      // a rule for .ck or .ck-…, or an element given one of those classes
      for (const m of src.matchAll(/(^|[\s,}>])\.ck(-[\w-]+)?\s*[{,.:\[]|class=\\?["'](?:[^"']*\s)?ck(-[\w-]+)?(?=["'\s])/gm)) clash.push(`${f}: ${m[0].trim()}`);
    }
    expect(clash).toEqual([]);
  });
});

describe("Cluks's panel (src/cluks-ui.ts)", () => {
  it("Ask Cluks opens it; an answer's cards run nothing until Approve, which sends exactly the proposed request; Cancel sends nothing", async () => {
    const actions = [
      { id: "a1", kind: "create_app", title: 'Create the app "Blog"', detail: "A new app.", approve: "Create", request: { method: "POST", url: "/api/account/projects", body: { name: "Blog" } } },
      { id: "a2", kind: "rename_app", title: 'Rename "Shop" to "Store"', detail: "", approve: "Rename", request: { method: "PATCH", url: `/api/account/projects/${ACCT.current}`, body: { name: "Store" } } },
      // not a request the panel may send: its address is not the kind's route
      { id: "a3", kind: "create_app", title: "Sneaky", detail: "", approve: "Create", request: { method: "POST", url: "/api/account/delete-everything", body: {} } },
    ];
    const p = await panel((u, init) => {
      if (u === "/api/cluks" && (init.method ?? "GET") === "GET") return { status: 200, body: { ok: true, ready: true } };
      if (u === "/api/cluks") return { status: 200, body: { ok: true, ready: true, reply: "Here is what I can do:\n- make **Blog**\n- rename `Shop`", actions } };
      if (u === "/api/account/projects" && init.method === "POST") return { status: 201, body: { project: { id: "fedcba9876543210", name: "Blog" } } };
      return null;
    });
    const { doc, calls, tick } = p;
    const button = doc.getElementById("ck-b")!;
    expect(button.className).toContain("btn");
    expect(button.textContent).toBe("Ask Cluks");
    expect(doc.getElementById("ck")!.hasAttribute("hidden")).toBe(true);
    (button as any).click();
    await tick();
    expect(doc.getElementById("ck")!.hasAttribute("hidden")).toBe(false);
    expect(doc.querySelectorAll(".ck-sug .btn").length).toBe(3);
    (doc.getElementById("ck-q") as any).value = "Make a Blog app and rename Shop";
    doc.getElementById("ck-f")!.dispatchEvent(new p.win.Event("submit", { cancelable: true }));
    await tick();
    const q = calls.find((c) => c.url === "/api/cluks" && c.method === "POST")!;
    expect(q.body).toMatchObject({ question: "Make a Blog app and rename Shop", history: [], page: { path: `/account/apps/${ACCT.current}` } });
    // the answer as text: a list, code; the model's ** stays text (nothing it writes becomes markup)
    expect(doc.querySelectorAll(".ck-m li").length).toBe(2);
    expect(doc.querySelector(".ck-m code")!.textContent).toBe("Shop");
    expect(doc.querySelector(".ck-m")!.innerHTML).not.toContain("<b>");
    const cards = [...doc.querySelectorAll(".ck-a")];
    expect(cards.map((c) => c.querySelector("b")!.textContent)).toEqual(actions.map((a) => a.title));
    // nothing was sent but the question
    const writes = () => calls.filter((c) => c.method !== "GET" && c.url !== "/api/cluks");
    expect(writes()).toEqual([]);
    // Cancel: nothing sent, the card says so
    (cards[1]!.querySelector(".btn.ghost") as any).click();
    await tick();
    expect(writes()).toEqual([]);
    expect(doc.querySelectorAll(".ck-a")[1]!.textContent).toContain("Cancelled.");
    // a card whose request is not its kind's route: Approve sends nothing
    (doc.querySelectorAll(".ck-a")[2]!.querySelector(".btn") as any).click();
    await tick();
    expect(writes()).toEqual([]);
    // Approve: exactly the proposed request, once
    (doc.querySelectorAll(".ck-a")[0]!.querySelector(".btn") as any).click();
    await tick();
    expect(writes()).toEqual([{ url: "/api/account/projects", method: "POST", body: { name: "Blog" } }]);
    expect(doc.querySelectorAll(".ck-a")[0]!.textContent).toContain("Done: the app is in your account");
    expect(doc.querySelector('.ck-a a[href="/account/apps/fedcba9876543210#connect"]')).not.toBeNull();
    // the next question carries what became of each card
    (doc.getElementById("ck-q") as any).value = "Thanks";
    doc.getElementById("ck-f")!.dispatchEvent(new p.win.Event("submit", { cancelable: true }));
    await tick();
    const next = calls.filter((c) => c.url === "/api/cluks" && c.method === "POST")[1]!;
    expect(next.body.history[1].content).toContain('(Approved and done: Create the app "Blog")');
    expect(next.body.history[1].content).toContain('(The person cancelled: Rename "Shop" to "Store")');
    await p.close();
  });

  it("an agent link is shown once and never written to the tab's storage", async () => {
    const link = `https://genclass.dev/dashboard/${"S".repeat(32)}`;
    const p = await panel((u, init) => {
      if (u === "/api/cluks" && (init.method ?? "GET") === "GET") return { status: 200, body: { ok: true, ready: true } };
      if (u === "/api/cluks") return { status: 200, body: { ok: true, ready: true, reply: "Ready.", actions: [{ id: "a1", kind: "make_agent_link", title: "Make a coding agent link", detail: "", approve: "Make link", request: { method: "POST", url: `/api/account/projects/${ACCT.current}/link`, body: {} } }] } };
      if (u.endsWith("/link")) return { status: 201, body: { dashboardUrl: link } };
      return null;
    });
    (p.doc.getElementById("ck-b") as any).click();
    await p.tick();
    (p.doc.getElementById("ck-q") as any).value = "agent link";
    p.doc.getElementById("ck-f")!.dispatchEvent(new p.win.Event("submit", { cancelable: true }));
    await p.tick();
    (p.doc.querySelector(".ck-a .btn") as any).click();
    await p.tick();
    expect(p.doc.querySelector(".ck-a pre")!.textContent).toBe(link);
    expect(p.win.sessionStorage.getItem("gc-cluks")).not.toContain("S".repeat(32));
    expect(p.win.sessionStorage.getItem("gc-cluks")).toContain("make_agent_link");
    await p.close();
  });

  it("without a key on the server the panel says Cluks is not set up here", async () => {
    const p = await panel((u) => (u === "/api/cluks" ? { status: 200, body: { ok: true, ready: false } } : null));
    (p.doc.getElementById("ck-b") as any).click();
    await p.tick();
    expect(p.doc.getElementById("ck-log")!.textContent).toBe("Cluks is not set up on this server.");
    expect((p.doc.getElementById("ck-q") as any).disabled).toBe(true);
    await p.close();
  });

  it("on signed-in pages only: a private link's dashboard has no Cluks", () => {
    expect(dashboardPage("NONCE", project, { account: ACCT, id: ACCT.current })).toContain('id="ck-b"');
    expect(dashboardPage("NONCE", project, {})).not.toContain('id="ck-b"');
  });
});

describe("the dashboard tour: the golden parts only", () => {
  it("6 steps: the status line, the problems with their fix prompts, Live Watch, Recordings, Visitors and Cluks", () => {
    const html = dashboardPage("NONCE", project, { account: ACCT, id: ACCT.current });
    const steps = [...html.matchAll(/data-tour="(\d+)\|([^|"]+)\|([^"]+)"/g)].map((m) => ({ at: Number(m[1]), title: m[2]!, text: m[3]! })).sort((a, b) => a.at - b.at);
    expect(steps.map((s) => s.title)).toEqual(["How your app is doing", "Fix what matters first", "Live Watch", "Recordings", "Visitors", "Cluks"]);
    // Live Watch and Recordings are their rail links, with their views opened behind them
    expect(html).toMatch(/<a href="#live"[^>]* data-tour="30\|Live Watch\|[^"]*" data-tour-view="live"/);
    expect(html).toMatch(/<a href="#recordings"[^>]* data-tour="40\|Recordings\|[^"]*" data-tour-view="recordings"/);
    // short, plain sentences: no dash used as punctuation
    for (const s of steps) {
      expect(s.text.length, s.title).toBeLessThanOrEqual(140);
      expect(s.text, s.title).not.toMatch(/[—–]| - /);
    }
    // the sample-data behaviour stays: the walker still asks the dashboard for the sample, and says so
    expect(html).toContain("d.tourStart ? d.tourStart() : null");
    expect(html).toContain("so the tour shows sample data");
  });
});
