// Where a new account came from (src/source.ts, migration 0041): a tag (?src=, or utm_source) and the linking site's
// host (?from=), read on /signup, /login and /start, carried through every way an account is made, written once when
// its row is made. Requests go through the real router against node:sqlite running the real migrations.
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { GITHUB_TOKEN_URL, GITHUB_USER_URL, GOOGLE_TOKEN_URL } from "../src/auth.js";
import type { Env } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { CLI_TAG, cleanSource, fromCli, gpc, querySource, recordSource, sourceHost, sourceHref, sourceParams, sourceTag } from "../src/source.js";
import { call, now, ORIGIN, PASSWORD, resetClock, setup } from "./account-helpers.js";
import { b64url, fromB64url, makeAuthenticator } from "./authenticator.mjs";

const GOOGLE = { GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "shh" };
const GITHUB = { GITHUB_CLIENT_ID: "Iv1.abc", GITHUB_CLIENT_SECRET: "gh-shh" };
/** What a browser with Global Privacy Control on sends with every request. */
const GPC = { "sec-gpc": "1" };
/** The address a link from another site ends on: a tag in mixed case and the linking site's host. */
const CAME = "src=Launch-HN&from=news.ycombinator.com";
const KEPT = { source: "launch-hn", source_host: "news.ycombinator.com" };
const NOTHING = { source: null, source_host: null };

beforeEach(() => {
  resetClock();
  resetTokenCache();
});

type Sql = ReturnType<typeof setup>["sql"];
/** What is kept about where each account came from, oldest account first. */
const kept = (sql: Sql) => sql.rows("SELECT source, source_host FROM accounts ORDER BY created, rowid");
const cookieOf = (r: Response, name: string): string | null => {
  const c = r.headers.getSetCookie().find((x) => x.startsWith(`${name}=`));
  return c ? `${name}=${c.slice(name.length + 1).split(";")[0]!}` : null;
};
const session = (r: Response): string => cookieOf(r, "__Host-gc_session")!;

/** POST /api/auth/password/signup, as the sign-up page's script sends it. */
const signUp = (env: Env, email: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  call(env, "POST", "/api/auth/password/signup", { body: { email, password: PASSWORD, ...extra }, headers });

/** A passkey sign-up: the options (with what the page sends on), the authenticator, verify. */
async function passkeySignUp(env: Env, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const auth = await makeAuthenticator(-7);
  const o = (await (await call(env, "POST", "/api/auth/passkey/register/options", { body: extra, headers })).json()) as any;
  const credential = await auth.register(o.publicKey);
  return call(env, "POST", "/api/auth/passkey/register/verify", { body: { id: o.id, credential }, headers });
}

const jwt = (claims: Record<string, unknown>): string => {
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  return `${enc({ alg: "RS256", kid: "k" })}.${enc(claims)}.c2ln`;
};

/** /auth/google?<query>, then Google's redirect back to the callback, with the token endpoint mocked. */
async function google(env: Env, o: { query?: string; sub?: string; email?: string; cookie?: string; headers?: Record<string, string> } = {}) {
  const start = await call(env, "GET", `/auth/google${o.query ? `?${o.query}` : ""}`, { origin: null, cookie: o.cookie, headers: o.headers });
  expect(start.status).toBe(302);
  const loc = new URL(start.headers.get("location")!);
  const claims = { iss: "https://accounts.google.com", aud: GOOGLE.GOOGLE_CLIENT_ID, exp: Math.floor(now().getTime() / 1000) + 3600, nonce: loc.searchParams.get("nonce"), sub: o.sub ?? "g-1001", email: o.email ?? "ada@gmail.com", email_verified: true };
  const fetch = async (url: string) => {
    expect(url).toBe(GOOGLE_TOKEN_URL);
    return new Response(JSON.stringify({ access_token: "ya29.x", id_token: jwt(claims), token_type: "Bearer" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const jar = [cookieOf(start, "gc_oauth_google"), o.cookie ?? ""].filter(Boolean).join("; ");
  return call(env, "GET", `/auth/google/callback?state=${encodeURIComponent(loc.searchParams.get("state")!)}&code=4%2Fabc`, { origin: null, cookie: jar, fetch, headers: o.headers });
}

/** /auth/github?<query>, then GitHub's redirect back to the callback, with the token and user endpoints mocked. */
async function github(env: Env, o: { query?: string; id?: number; headers?: Record<string, string> } = {}) {
  const start = await call(env, "GET", `/auth/github${o.query ? `?${o.query}` : ""}`, { origin: null, headers: o.headers });
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const fetch = async (url: string) => {
    if (url === GITHUB_TOKEN_URL) return new Response(JSON.stringify({ access_token: "gho_x", token_type: "bearer" }), { status: 200 });
    expect(url).toBe(GITHUB_USER_URL);
    return new Response(JSON.stringify({ id: o.id ?? 4242, login: "octo-ada" }), { status: 200 });
  };
  return call(env, "GET", `/auth/github/callback?code=c0de&state=${state}`, { origin: null, cookie: cookieOf(start, "gc_oauth_github")!, fetch, headers: o.headers });
}

// ------------------------------------------------------------------------------------------------- the two values

describe("sign-up source: the tag and the host (src/source.ts)", () => {
  it("a tag is lower-cased and is 1 to 40 of a-z 0-9 . _ - with a letter or digit first; anything else is dropped", () => {
    expect(sourceTag("hn")).toBe("hn");
    expect(sourceTag("Launch-HN")).toBe("launch-hn");
    expect(sourceTag("r_webdev.2026")).toBe("r_webdev.2026");
    expect(sourceTag("7")).toBe("7");
    expect(sourceTag("a".repeat(40))).toBe("a".repeat(40));
    for (const bad of ["", "a".repeat(41), "-hn", ".hn", "_hn", "h n", " hn", "hn/x", "hn?x=1", "<b>", "hn\n", "hé", 7, null, undefined, {}, ["hn"]]) expect(sourceTag(bad), JSON.stringify(bad)).toBeNull();
  });

  it("a host is lower-cased, has a dot, at most 80 characters and a letter or digit at both ends; anything else is dropped", () => {
    expect(sourceHost("news.ycombinator.com")).toBe("news.ycombinator.com");
    expect(sourceHost("News.YCombinator.com")).toBe("news.ycombinator.com");
    expect(sourceHost("a.b")).toBe("a.b");
    expect(sourceHost("xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
    expect(sourceHost(`${"a".repeat(76)}.com`)).toBe(`${"a".repeat(76)}.com`);
    for (const bad of ["", "localhost", "com", `${"a".repeat(77)}.com`, "example.com.", ".example.com", "-a.example", "example.com/pricing", "https://example.com", "example.com:8443", "a b.com", "ex_ample.com", "user@example.com", "<i>.com", 1, null, undefined]) {
      expect(sourceHost(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("on an address src wins over utm_source; a request with Sec-GPC: 1 gives nothing; the values go into a link as a query", () => {
    const plain = new Request(`${ORIGIN}/signup`);
    const q = (s: string) => new URLSearchParams(s);
    expect(querySource(plain, q("src=HN&utm_source=newsletter&from=example.com"))).toEqual({ src: "hn", from: "example.com" });
    expect(querySource(plain, q("utm_source=Newsletter"))).toEqual({ src: "newsletter", from: null });
    expect(querySource(plain, q("src=bad tag&utm_source=newsletter"))).toEqual({ src: null, from: null });
    expect(querySource(plain, q(""))).toEqual({ src: null, from: null });
    const private_ = new Request(`${ORIGIN}/signup`, { headers: GPC });
    expect(gpc(private_)).toBe(true);
    expect(gpc(plain)).toBe(false);
    expect(gpc(new Request(ORIGIN, { headers: { "sec-gpc": "0" } }))).toBe(false);
    expect(querySource(private_, q("src=hn&from=example.com"))).toEqual({ src: null, from: null });
    expect(cleanSource({ src: "HN", from: "localhost" })).toEqual({ src: "hn", from: null });
    expect(cleanSource(null)).toEqual({ src: null, from: null });
    expect(sourceParams({ src: "hn", from: "example.com" })).toBe("src=hn&from=example.com");
    expect(sourceHref({ src: "hn", from: "example.com" })).toBe("src=hn&amp;from=example.com");
    expect(sourceParams({ src: null, from: "example.com" })).toBe("from=example.com");
    expect(sourceParams({ src: null, from: null })).toBe("");
    expect(sourceParams(null)).toBe("");
    expect(CLI_TAG).toBe("cli");
    expect(fromCli("/login/device?code=BCDF-GHJK")).toBe(true);
    expect(fromCli("/login/device")).toBe(true);
    for (const no of [null, undefined, "", "/account", "/login/devices", "/account?x=/login/device"]) expect(fromCli(no), String(no)).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------- the entry pages

describe("sign-up source: /signup, /login and /start read ?src= and ?from= and carry them on", () => {
  it("the sign-in page's buttons, tabs and script carry the validated values; without them the page is as it was", async () => {
    const { env } = setup({ ...GOOGLE, ...GITHUB });
    for (const path of ["/signup", "/login"]) {
      const html = await (await call(env, "GET", `${path}?next=%2Faccount&${CAME}`, { origin: null })).text();
      const q = "?next=%2Faccount&amp;src=launch-hn&amp;from=news.ycombinator.com";
      expect(html, path).toContain(`href="/auth/google${q}"`);
      expect(html, path).toContain(`href="/auth/github${q}"`);
      expect(html, path).toContain(`<a role="tab" href="/signup${q}" data-m="up"`);
      expect(html, path).toContain(`<a role="tab" href="/login${q}" data-m="in"`);
      expect(html, path).toContain('<a href="/start?src=launch-hn&amp;from=news.ycombinator.com">Create a dashboard without an account</a>');
      expect(html, path).toContain('<script type="application/json" id="cfg">{"next":"/account","src":"launch-hn","from":"news.ycombinator.com"}</script>');
      // the script sends them with a sign-up (the password form and the passkey), and a reload keeps them
      expect(html, path).toContain('gcDropQuery(["next", "src", "utm_source", "from"]);');
      expect(html, path).toContain("if (up) { body.src = came.src; body.from = came.from; }");
      expect(html, path).toContain("gcRegister({ next: cfg.next || null, src: came.src, from: came.from })");
      // utm_source stands in for src
      expect(await (await call(env, "GET", `${path}?utm_source=Newsletter`, { origin: null })).text(), path).toContain('href="/auth/google?src=newsletter"');
      // nothing on the address: the links and the script's settings are the ones the page always had
      const bare = await (await call(env, "GET", path, { origin: null })).text();
      expect(bare, path).toContain('href="/auth/google"');
      expect(bare, path).toContain('href="/auth/github"');
      expect(bare, path).toContain('<a href="/start">Create a dashboard without an account</a>');
      expect(bare, path).toContain('<script type="application/json" id="cfg">{"next":null}</script>');
    }
  });

  it("invalid values are dropped on the page, and never reach its markup", async () => {
    const { env } = setup(GOOGLE);
    const html = await (await call(env, "GET", `/signup?src=${encodeURIComponent('"><script>alert(1)</script>')}&from=${encodeURIComponent("evil.example/x?y=<b>")}`, { origin: null })).text();
    expect(html).toContain('href="/auth/google"');
    expect(html).toContain('<script type="application/json" id="cfg">{"next":null}</script>');
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("evil.example");
    // one valid, one not: only the valid one goes on
    const half = await (await call(env, "GET", "/signup?src=hn&from=localhost", { origin: null })).text();
    expect(half).toContain('href="/auth/google?src=hn"');
    expect(half).toContain('{"next":null,"src":"hn"}');
  });

  it("/start carries them to its sign-in links, through the dashboard it makes, to Save to an account", async () => {
    const { env, sql } = setup();
    const page = await (await call(env, "GET", `/start?${CAME}`, { origin: null })).text();
    const q = "?src=launch-hn&amp;from=news.ycombinator.com";
    expect(page).toContain(`<form id="f" class="st-card" method="post" action="/start${q}" data-lock>`);
    expect(page).toContain(`<p class="st-alt">Have an account? <a href="/login${q}">Sign in</a></p>`);
    expect(page).toContain(`<a href="/login${q}">Sign in</a><button`);
    // the page's script posts to the form's own query
    expect(page).toContain('gcLkPost("/start" + (f.getAttribute("action") || "").replace(/^[^?]*/, ""), b)');
    const bare = await (await call(env, "GET", "/start", { origin: null })).text();
    expect(bare).toContain('<form id="f" class="st-card" method="post" action="/start" data-lock>');
    expect(bare).toContain('<p class="st-alt">Have an account? <a href="/login">Sign in</a></p>');
    // the form's post (no scripts) and the script's JSON post both go on to the setup page with the values
    const form = { body: new URLSearchParams({ name: "shop", password: "a long test password" }).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } };
    const made = await call(env, "POST", `/start?${CAME}`, form);
    expect(made.status).toBe(303);
    expect(made.headers.get("location")).toMatch(/^\/start\/[A-Za-z0-9]{32}\?src=launch-hn&from=news\.ycombinator\.com$/);
    const j = (await (await call(env, "POST", `/start?${CAME}`, { body: { name: "shop", password: "a long test password" }, headers: { accept: "application/json" } })).json()) as Record<string, string>;
    expect(j.url).toMatch(/^\/start\/[A-Za-z0-9]{32}\?src=launch-hn&from=news\.ycombinator\.com$/);
    expect(j.copiedUrl).toMatch(/^\/start\/[A-Za-z0-9]{32}\?copied=1&src=launch-hn&from=news\.ycombinator\.com$/);
    const link = made.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    const setupHtml = await (await call(env, "GET", made.headers.get("location")!, { origin: null, cookie: link })).text();
    expect(setupHtml).toContain('id="save" href="/signup?next=%2Faccount%3Fsave%3D1&amp;src=launch-hn&amp;from=news.ycombinator.com">Save to an account</a>');
    // the setup page's own Sign in (its header) leads to a page that can make an account too, so it carries them as well
    expect(setupHtml).toContain(`<a href="/login${q}">Sign in</a><button`);
    expect(setupHtml).not.toContain('href="/login"');
    // without them, and for a browser with Global Privacy Control, the pages are as they were
    const plain = await call(env, "POST", "/start", form);
    expect(plain.headers.get("location")).toMatch(/^\/start\/[A-Za-z0-9]{32}$/);
    const plainLink = plain.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    const plainSetup = await (await call(env, "GET", plain.headers.get("location")!, { origin: null, cookie: plainLink })).text();
    expect(plainSetup).toContain('id="save" href="/signup?next=%2Faccount%3Fsave%3D1">Save to an account</a>');
    expect(plainSetup).toContain('<a href="/login">Sign in</a><button');
    const quiet = await call(env, "POST", `/start?${CAME}`, { ...form, headers: { ...form.headers, ...GPC } });
    expect(quiet.headers.get("location")).toMatch(/^\/start\/[A-Za-z0-9]{32}$/);
    expect(await (await call(env, "GET", `/start?${CAME}`, { origin: null, headers: GPC })).text()).toContain('action="/start" data-lock>');
    // a dashboard made on /start has no account: nothing about the source is kept with it
    expect(sql.rows("SELECT COUNT(*) AS n FROM accounts")[0]!.n).toBe(0);
    expect(JSON.stringify(sql.rows("SELECT * FROM projects"))).not.toContain("launch-hn");
  });

  it("the sign-up page's own script sends them with the password form and with the passkey, and not with a sign-in", async () => {
    const { env, sql } = setup();
    // the password form on /signup
    const up = await openEntry(env, `/signup?${CAME}&x=1`);
    expect(up.location.search).toBe(`?${CAME}`); // other parameters leave the address; these stay for the other tab and a reload
    (up.doc.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (up.doc.getElementById("password") as HTMLInputElement).value = PASSWORD;
    up.doc.getElementById("pwf")!.dispatchEvent(new up.win.Event("submit", { cancelable: true }) as unknown as Event);
    await up.settle();
    expect(up.doc.getElementById("err")!.textContent).toBe("");
    expect(up.posted).toEqual([{ url: "/api/auth/password/signup", body: { email: "ada@example.com", password: PASSWORD, next: null, src: "launch-hn", from: "news.ycombinator.com" } }]);
    expect(up.location.href).toBe("/account?welcome=1"); // where a new account lands, as before
    expect(kept(sql)).toEqual([KEPT]);
    up.close();

    // the passkey button on /signup
    const pk = await openEntry(env, `/signup?${CAME}`);
    pk.doc.getElementById("pk")!.click();
    await pk.settle();
    expect(pk.doc.getElementById("err")!.textContent).toBe("");
    expect(pk.posted.map((p) => p.url)).toEqual(["/api/auth/passkey/register/options", "/api/auth/passkey/register/verify"]);
    expect(pk.posted[0]!.body).toEqual({ next: null, src: "launch-hn", from: "news.ycombinator.com" });
    expect(kept(sql)).toEqual([KEPT, KEPT]);
    pk.close();

    // a sign-in from another link sends neither, and the account it opens keeps what it had
    const inn = await openEntry(env, "/login?src=other&from=other.example");
    (inn.doc.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (inn.doc.getElementById("password") as HTMLInputElement).value = PASSWORD;
    inn.doc.getElementById("pwf")!.dispatchEvent(new inn.win.Event("submit", { cancelable: true }) as unknown as Event);
    await inn.settle();
    expect(inn.posted).toEqual([{ url: "/api/auth/password/login", body: { email: "ada@example.com", password: PASSWORD, next: null } }]);
    expect(inn.location.href).toBe("/account");
    expect(kept(sql)).toEqual([KEPT, KEPT]);
    inn.close();
  });
});

/**
 * /signup or /login in happy-dom with the page's own script run. What the page posts goes to the same worker; the
 * address bar is a plain object, so nothing is loaded when the script moves on.
 */
async function openEntry(env: Env, path: string) {
  const res = await call(env, "GET", path, { origin: null });
  expect(res.status, path).toBe(200);
  const html = await res.text();
  const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(res.headers.get("content-security-policy") ?? "")![1]!;
  const scriptRe = new RegExp(`<script nonce="${nonce}"[^>]*>([\\s\\S]*?)</script>`, "g");
  const inBody = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!;
  const win = new Window({ url: `${ORIGIN}/` });
  const doc = win.document as unknown as Document;
  doc.body.innerHTML = inBody.replace(scriptRe, "");
  const at = new URL(`${ORIGIN}${path}`);
  const location = { pathname: at.pathname, search: at.search, hash: "", hostname: at.hostname, href: "" };
  const history = { replaceState: (_s: unknown, _t: string, to: string) => void ([location.pathname, location.search] = [to.split("?")[0]!, to.includes("?") ? `?${to.split("?")[1]!}` : ""]) };
  const posted: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = (u: string, init: { method?: string; body?: string } = {}) => {
    posted.push({ url: u, body: init.body ? JSON.parse(init.body) : {} });
    return call(env, init.method ?? "GET", u, { body: init.body });
  };
  const auth = await makeAuthenticator(-7);
  const bytes = (b: ArrayBuffer) => b64url(new Uint8Array(b));
  const navigator = {
    credentials: {
      create: async ({ publicKey: pk }: any) => {
        const c = await auth.register({ ...pk, challenge: bytes(pk.challenge), user: { ...pk.user, id: bytes(pk.user.id) } });
        const r = c.response;
        return { id: c.id, rawId: fromB64url(c.rawId), type: c.type, response: { clientDataJSON: fromB64url(r.clientDataJSON), attestationObject: fromB64url(r.attestationObject), getTransports: () => r.transports } };
      },
    },
  };
  (win as any).PublicKeyCredential = class {};
  for (const m of inBody.matchAll(scriptRe)) {
    if (m[1]!.trim()) new Function("window", "document", "location", "history", "fetch", "navigator", m[1]!)(win, doc, location, history, fetch, navigator);
  }
  const settle = async () => {
    for (let i = 0; i < 40 && !location.href && !doc.getElementById("err")!.textContent; i++) await new Promise((r) => setTimeout(r, 10));
  };
  return { win, doc, location, posted, settle, close: () => win.happyDOM.close() };
}

// ------------------------------------------------------------------------------------------------- every way in

describe("sign-up source: each way an account is made stores the values with its row (migration 0041)", () => {
  it("an email and a password", async () => {
    const { env, sql } = setup();
    expect((await signUp(env, "ada@example.com", { src: "Launch-HN", from: "News.YCombinator.com" })).status).toBe(200);
    expect(kept(sql)).toEqual([KEPT]);
    // one of the two is enough, and none keeps none
    expect((await signUp(env, "bob@example.com", { src: "reddit" })).status).toBe(200);
    expect((await signUp(env, "cy@example.com", { from: "example.org" })).status).toBe(200);
    expect((await signUp(env, "di@example.com")).status).toBe(200);
    expect(kept(sql).slice(1)).toEqual([{ source: "reddit", source_host: null }, { source: null, source_host: "example.org" }, NOTHING]);
  });

  it("a passkey: the values wait in the sign-up's single-use challenge", async () => {
    const { env, sql } = setup();
    const r = await passkeySignUp(env, { src: "Launch-HN", from: "news.ycombinator.com" });
    expect(r.status).toBe(200);
    expect(kept(sql)).toEqual([KEPT]);
    expect((await passkeySignUp(env)).status).toBe(200);
    expect(kept(sql)[1]).toEqual(NOTHING);
    // the challenge is used up: nothing of it is left to read
    expect(sql.rows("SELECT COUNT(*) AS n FROM challenges WHERE kind = 'register'")[0]!.n).toBe(0);
  });

  it("Google: the button's link carries them into the flow's server-side state", async () => {
    const { env, sql } = setup(GOOGLE);
    const r = await google(env, { query: CAME });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/account?welcome=1");
    expect(sql.rows("SELECT google_sub, source, source_host FROM accounts")).toEqual([{ google_sub: "g-1001", ...KEPT }]);
    // nothing of it goes to Google: the redirect names only the OAuth parameters
    const start = await call(env, "GET", `/auth/google?${CAME}`, { origin: null });
    expect(start.headers.get("location")).not.toContain("launch-hn");
    expect(start.headers.get("location")).not.toContain("ycombinator");
  });

  it("GitHub", async () => {
    const { env, sql } = setup(GITHUB);
    const r = await github(env, { query: `next=%2Faccount&${CAME}` });
    expect(r.status).toBe(302);
    expect(sql.rows("SELECT github_id, source, source_host FROM accounts")).toEqual([{ github_id: "4242", ...KEPT }]);
    const start = await call(env, "GET", `/auth/github?${CAME}`, { origin: null });
    expect(start.headers.get("location")).not.toContain("launch-hn");
  });

  it("a sign-up that waits for a choice (an email another account uses): the separate account gets them, the other account nothing", async () => {
    const { env, sql } = setup(GOOGLE);
    expect((await signUp(env, "ada@gmail.com")).status).toBe(200);
    const waiting = await google(env, { query: CAME, sub: "g-ada", email: "ada@gmail.com" });
    expect(waiting.status).toBe(200);
    expect(await waiting.text()).toContain("This email already has a GenClass account");
    expect(sql.rows("SELECT COUNT(*) AS n FROM accounts")[0]!.n).toBe(1);
    const ok = await call(env, "POST", "/api/auth/pending", { body: {}, cookie: cookieOf(waiting, "__Host-gc_pending")! });
    expect(ok.status).toBe(200);
    expect(sql.rows("SELECT google_sub, source, source_host FROM accounts ORDER BY created, rowid")).toEqual([{ google_sub: null, ...NOTHING }, { google_sub: "g-ada", ...KEPT }]);
  });

  it("invalid values are dropped, each on its own, whatever way the account is made", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    expect((await signUp(env, "ada@example.com", { src: "bad tag!", from: "localhost" })).status).toBe(200);
    expect((await signUp(env, "bob@example.com", { src: "a".repeat(41), from: "example.com/pricing" })).status).toBe(200);
    expect((await signUp(env, "cy@example.com", { src: ["hn"], from: 7 })).status).toBe(200);
    expect((await signUp(env, "di@example.com", { src: "hn", from: "https://example.com" })).status).toBe(200);
    expect((await signUp(env, "ed@example.com", { src: "-hn", from: "example.com" })).status).toBe(200);
    expect((await passkeySignUp(env, { src: "<b>", from: "exa mple.com" })).status).toBe(200);
    expect((await google(env, { query: `src=${encodeURIComponent("hn news")}&from=nodot` })).status).toBe(302);
    expect((await github(env, { query: "src=.x&from=example.com." })).status).toBe(302);
    expect(kept(sql)).toEqual([NOTHING, NOTHING, NOTHING, { source: "hn", source_host: null }, { source: null, source_host: "example.com" }, NOTHING, NOTHING, NOTHING]);
  });
});

// ------------------------------------------------------------------------------------------------- written once

describe("sign-up source: written once, when the row is made; an account that exists is never changed", () => {
  it("signing in again, with a password, Google or GitHub, from another link changes nothing", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    const up = await signUp(env, "ada@example.com", { src: "first", from: "first.example" });
    const FIRST = { source: "first", source_host: "first.example" };
    // the same email again from another link: refused, nothing changes
    expect((await signUp(env, "ada@example.com", { src: "second", from: "second.example" })).status).toBe(409);
    // a sign-in whose page carried other values
    expect((await call(env, "POST", "/api/auth/password/login", { body: { email: "ada@example.com", password: PASSWORD, src: "second", from: "second.example" } })).status).toBe(200);
    expect(kept(sql)).toEqual([FIRST]);
    // Link Google from a link with values, then sign in with Google from yet another link
    const linked = await google(env, { query: "link=1&src=second&from=second.example", cookie: session(up) });
    expect(linked.headers.get("location")).toBe("/account?linked=google");
    expect((await google(env, { query: "src=third&from=third.example" })).headers.get("location")).toBe("/account");
    expect(sql.rows("SELECT google_sub, source, source_host FROM accounts")).toEqual([{ google_sub: "g-1001", ...FIRST }]);
    // an account made with nothing stays with nothing, however it signs in later
    expect((await github(env)).status).toBe(302);
    expect((await github(env, { query: CAME })).headers.get("location")).toBe("/account");
    expect(sql.rows("SELECT source, source_host FROM accounts WHERE github_id = '4242'")).toEqual([NOTHING]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM accounts")[0]!.n).toBe(2);
  });

  it("an account made before migration 0041 has neither value and keeps none (the migration on a populated database)", async () => {
    const { d1 } = await import("./d1.js");
    const old = d1({
      before: "0041_",
      seed: (db) => db.prepare("INSERT INTO accounts (id, email, email_verified, google_sub, created) VALUES (?, ?, 1, ?, ?)").run("OldAccount0123456789ab", "old@gmail.com", "g-old", "2026-10-01T00:00:00.000Z"),
    });
    const env: Env = { BUCKET: { async put() {} }, DB: old.api, ...GOOGLE };
    expect(old.rows("SELECT source, source_host FROM accounts")).toEqual([NOTHING]);
    expect((await google(env, { query: CAME, sub: "g-old", email: "old@gmail.com" })).headers.get("location")).toBe("/account");
    expect(old.rows("SELECT id, source, source_host FROM accounts")).toEqual([{ id: "OldAccount0123456789ab", ...NOTHING }]);
  });

  it("recordSource fills empty columns of the named row only, and never throws", async () => {
    const { env, sql } = setup();
    const a = ((await (await signUp(env, "ada@example.com", { src: "first" })).json()) as any).account.id as string;
    const b = ((await (await signUp(env, "bob@example.com")).json()) as any).account.id as string;
    const req = new Request(`${ORIGIN}/x`);
    await recordSource(sql.api, req, a, { src: "second", from: "second.example" });
    await recordSource(sql.api, req, "NoSuchAccount012345678", { src: "second", from: null });
    await recordSource(sql.api, req, b, { src: null, from: null });
    await recordSource(sql.api, req, b, null);
    expect(kept(sql)).toEqual([{ source: "first", source_host: null }, NOTHING]);
    await recordSource(sql.api, new Request(`${ORIGIN}/x`, { headers: GPC }), b, { src: "second", from: "second.example" }, true);
    expect(kept(sql)[1]).toEqual(NOTHING);
    // a database where the write fails (no migration 0041 yet): no error reaches the sign-up
    const broken = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error("no such column: source"); } }) }) } as never;
    await expect(recordSource(broken, req, b, { src: "hn", from: null })).resolves.toBeUndefined();
  });

  it("a collector deployed before the migration still makes accounts, and keeps no source", async () => {
    const { env, sql } = setup({ ...GOOGLE });
    sql.db.exec("ALTER TABLE accounts DROP COLUMN source; ALTER TABLE accounts DROP COLUMN source_host;");
    expect((await signUp(env, "ada@example.com", { src: "hn", from: "example.com" })).status).toBe(200);
    expect((await passkeySignUp(env, { src: "hn" })).status).toBe(200);
    expect((await google(env, { query: CAME })).headers.get("location")).toBe("/account?welcome=1");
    expect(sql.rows("SELECT COUNT(*) AS n FROM accounts")[0]!.n).toBe(3);
  });
});

// ------------------------------------------------------------------------------------------------- Global Privacy Control

describe("sign-up source: a request with Sec-GPC: 1 stores neither value", () => {
  it("an email and a password, a passkey, Google, GitHub, the waiting choice and the command line: nothing is kept", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    expect((await signUp(env, "ada@example.com", { src: "hn", from: "example.com" }, GPC)).status).toBe(200);
    expect((await passkeySignUp(env, { src: "hn", from: "example.com" }, GPC)).status).toBe(200);
    expect((await google(env, { query: CAME, headers: GPC })).status).toBe(302);
    expect((await github(env, { query: CAME, headers: GPC })).status).toBe(302);
    // the email-collision choice
    const waiting = await google(env, { query: CAME, sub: "g-ada", email: "ada@example.com", headers: GPC });
    expect((await call(env, "POST", "/api/auth/pending", { body: {}, cookie: cookieOf(waiting, "__Host-gc_pending")!, headers: GPC })).status).toBe(200);
    // the command line's sign-up, "cli" included
    expect((await signUp(env, "cli@example.com", { next: "/login/device?code=BCDF-GHJK" }, GPC)).status).toBe(200);
    expect(kept(sql)).toEqual([NOTHING, NOTHING, NOTHING, NOTHING, NOTHING, NOTHING]);
    // nor does it wait anywhere on the way: the stored flows hold no tag and no host
    expect((await call(env, "GET", `/auth/google?${CAME}`, { origin: null, headers: GPC })).status).toBe(302);
    expect((await call(env, "POST", "/api/auth/passkey/register/options", { body: { src: "hn", from: "example.com" }, headers: GPC })).status).toBe(200);
    expect(JSON.stringify(sql.rows("SELECT data FROM challenges"))).not.toMatch(/launch-hn|ycombinator|"hn"|example\.com"/);
  });

  it("the header on the request that makes the account is enough: values gathered earlier are not written", async () => {
    const { env, sql } = setup(GOOGLE);
    // the options came without the header (the values wait in the challenge), the verify comes with it
    const auth = await makeAuthenticator(-7);
    const o = (await (await call(env, "POST", "/api/auth/passkey/register/options", { body: { src: "hn", from: "example.com" } })).json()) as any;
    expect((await call(env, "POST", "/api/auth/passkey/register/verify", { body: { id: o.id, credential: await auth.register(o.publicKey) }, headers: GPC })).status).toBe(200);
    expect(kept(sql)).toEqual([NOTHING]);
  });

  it("the entry pages carry nothing on for such a browser", async () => {
    const { env } = setup({ ...GOOGLE, ...GITHUB });
    for (const path of ["/signup", "/login"]) {
      const html = await (await call(env, "GET", `${path}?${CAME}`, { origin: null, headers: GPC })).text();
      expect(html, path).toContain('href="/auth/google"');
      expect(html, path).toContain('href="/auth/github"');
      expect(html, path).toContain('<script type="application/json" id="cfg">{"next":null}</script>');
      expect(html, path).not.toContain("launch-hn");
      expect(html, path).not.toContain("ycombinator");
    }
  });
});

// ------------------------------------------------------------------------------------------------- the command line

describe('sign-up source: a sign-up the genclass command started stores "cli" when it has no tag', () => {
  /** POST /api/device/code as the command sends it: the page it opens, and where a sign-in there goes on to. */
  async function deviceLink(env: Env): Promise<{ page: string; next: string }> {
    const code = (await (await call(env, "POST", "/api/device/code", { origin: null, body: { client_name: "genclass 0.3.22" } })).json()) as any;
    const url = new URL(code.verification_uri_complete);
    expect(url.pathname).toBe("/login/device");
    return { page: `${url.pathname}${url.search}`, next: `/login/device?code=${code.user_code}` };
  }

  it("the page the command opens leads to a sign-up that comes back to it; an account made on the way is from the command line", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    const { page, next } = await deviceLink(env);
    const html = await (await call(env, "GET", page, { origin: null })).text();
    const q = `?next=${encodeURIComponent(next)}`;
    expect(html).toContain(`href="/signup${q}"`);
    expect(html).toContain(`href="/auth/github${q}"`);
    // Create a free account: the sign-up page sends its next with the form and with the passkey
    const up = await signUp(env, "ada@example.com", { next });
    expect(((await up.json()) as any).next).toBe(next);
    expect((await passkeySignUp(env, { next })).status).toBe(200);
    // Continue with Google or GitHub on the command's page
    expect((await google(env, { query: `next=${encodeURIComponent(next)}` })).headers.get("location")).toBe(next);
    expect((await github(env, { query: `next=${encodeURIComponent(next)}` })).headers.get("location")).toBe(next);
    expect(kept(sql)).toEqual([{ source: "cli", source_host: null }, { source: "cli", source_host: null }, { source: "cli", source_host: null }, { source: "cli", source_host: null }]);
  });

  it("the email-collision choice on the command's way keeps it too; a tag on the way wins over it; a host is kept beside it", async () => {
    const { env, sql } = setup(GOOGLE);
    const { next } = await deviceLink(env);
    expect((await signUp(env, "ada@gmail.com", { next, src: "Launch-HN" })).status).toBe(200);
    expect((await signUp(env, "bob@example.com", { next, from: "docs.example.com" })).status).toBe(200);
    const waiting = await google(env, { query: `next=${encodeURIComponent(next)}`, sub: "g-ada", email: "ada@gmail.com" });
    const ok = await call(env, "POST", "/api/auth/pending", { body: {}, cookie: cookieOf(waiting, "__Host-gc_pending")! });
    expect(((await ok.json()) as any).next).toBe(next);
    expect(kept(sql)).toEqual([{ source: "launch-hn", source_host: null }, { source: "cli", source_host: "docs.example.com" }, { source: "cli", source_host: null }]);
  });

  it("an account that exists and approves a terminal is not changed, and a sign-up elsewhere is not from the command line", async () => {
    const { env, sql } = setup();
    const up = await signUp(env, "ada@example.com", { next: "/account" });
    const { next } = await deviceLink(env);
    const code = next.split("=")[1]!;
    expect((await call(env, "POST", "/api/auth/password/login", { body: { email: "ada@example.com", password: PASSWORD, next } })).status).toBe(200);
    expect((await call(env, "POST", "/api/device/approve", { body: { user_code: code, approve: true }, cookie: session(up) })).status).toBe(200);
    expect(kept(sql)).toEqual([NOTHING]);
  });
});

// ------------------------------------------------------------------------------------------------- never shown

describe("sign-up source: nothing about it is shown to the account", () => {
  it("the account's pages and API answers never hold the tag or the host", async () => {
    const { env, sql } = setup();
    const up = await signUp(env, "ada@example.com", { src: "zq-tag-77", from: "zq-host-77.example" });
    expect(kept(sql)).toEqual([{ source: "zq-tag-77", source_host: "zq-host-77.example" }]);
    expect(JSON.stringify(await up.clone().json())).not.toMatch(/zq-(tag|host)-77/);
    const cookie = session(up);
    expect((await call(env, "POST", "/api/account/projects", { body: { name: "Shop" }, cookie })).status).toBe(201);
    for (const path of ["/api/me", "/api/account/projects", "/api/account/glance", "/account", "/account/get-started", "/account/billing", "/account/report", "/account/new"]) {
      const r = await call(env, "GET", path, { cookie, origin: null });
      expect(r.status, path).toBe(200);
      expect(await r.text(), path).not.toMatch(/zq-(tag|host)-77/);
    }
    // and deleting the account deletes its row, so both values go with it
    expect((await call(env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie })).status).toBe(204);
    expect(sql.rows("SELECT COUNT(*) AS n FROM accounts")[0]!.n).toBe(0);
  });
});
