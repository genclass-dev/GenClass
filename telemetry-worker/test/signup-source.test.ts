// Where a new account came from (src/source.ts, migration 0041): a tag (?src=, or utm_source) and the linking site's
// host (?from=, or the Referer header's host), read on /signup, /login and /start and wherever a signed-out visitor is
// sent on to them, carried through every way an account is made, written once when its row is made. The browser side
// (SOURCE_JS, on every page a signed-out visitor gets) is run here on the pages' own markup. Requests go through the
// real router against node:sqlite running the real migrations.
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { GITHUB_TOKEN_URL, GITHUB_USER_URL, GOOGLE_TOKEN_URL } from "../src/auth.js";
import type { Env } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { CLI_TAG, cleanSource, fromCli, gpc, querySource, recordSource, refererHost, SOURCE_JS, sourceFields, sourceHost, sourceHref, sourceParams, sourceTag, withSource } from "../src/source.js";
import { call, now, ORIGIN, PASSWORD, resetClock, setup, signedIn } from "./account-helpers.js";
import { githubSetup } from "./github-helpers.js";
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

  it("a host is lower-cased, has a dot, at most 80 characters and a letter or digit at both ends, and is no IP address; anything else is dropped", () => {
    expect(sourceHost("news.ycombinator.com")).toBe("news.ycombinator.com");
    expect(sourceHost("News.YCombinator.com")).toBe("news.ycombinator.com");
    expect(sourceHost("a.b")).toBe("a.b");
    expect(sourceHost("xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
    expect(sourceHost(`${"a".repeat(76)}.com`)).toBe(`${"a".repeat(76)}.com`);
    for (const bad of ["", "localhost", "com", `${"a".repeat(77)}.com`, "example.com.", ".example.com", "-a.example", "example.com/pricing", "https://example.com", "example.com:8443", "a b.com", "ex_ample.com", "user@example.com", "<i>.com", 1, null, undefined]) {
      expect(sourceHost(bad), JSON.stringify(bad)).toBeNull();
    }
    // an IP address is no site's name and is never kept (PRIVACY.md: no IP address): a host that ends in a number
    for (const ip of ["127.0.0.1", "203.0.113.7", "192.168.1.20", "10.0.0.5", "1.1", "example.123", "10.0.0.0x1f", "0x7f.0.0.0x"]) expect(sourceHost(ip), ip).toBeNull();
    // a name with digits in it is still a name
    for (const name of ["1password.com", "4.example", "365.example.org", "0x.example", "a.b1", "10.0.0.5.nip.io"]) expect(sourceHost(name), name).toBe(name);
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
    expect(page).toContain(`<a href="/login${q}">Sign in</a><div class="mode-t"`);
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
    expect(setupHtml).toContain(`<a href="/login${q}">Sign in</a><div class="mode-t"`);
    expect(setupHtml).not.toContain('href="/login"');
    // without them, and for a browser with Global Privacy Control, the pages are as they were
    const plain = await call(env, "POST", "/start", form);
    expect(plain.headers.get("location")).toMatch(/^\/start\/[A-Za-z0-9]{32}$/);
    const plainLink = plain.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    const plainSetup = await (await call(env, "GET", plain.headers.get("location")!, { origin: null, cookie: plainLink })).text();
    expect(plainSetup).toContain('id="save" href="/signup?next=%2Faccount%3Fsave%3D1">Save to an account</a>');
    expect(plainSetup).toContain('<a href="/login">Sign in</a><div class="mode-t"');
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
async function openEntry(env: Env, path: string, o: { headers?: Record<string, string>; stored?: string } = {}) {
  const res = await call(env, "GET", path, { origin: null, headers: o.headers });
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
  // what the tab keeps from an earlier page (sessionStorage "gc.src"), when the test gives one
  const sessionStorage = { getItem: (k: string) => (k === "gc.src" ? (o.stored ?? null) : null), setItem: () => undefined, removeItem: () => undefined };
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
    if (m[1]!.trim()) new Function("window", "document", "location", "history", "fetch", "navigator", "sessionStorage", "localStorage", m[1]!)(win, doc, location, history, fetch, navigator, sessionStorage, { getItem: () => null });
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

// ------------------------------------------------------------------------------------------------- sent on to sign in

const ADDED = "src=launch-hn&from=news.ycombinator.com";
/** `path` with `more` added to its query. */
const withQuery = (path: string, more: string): string => `${path}${path.includes("?") ? "&" : "?"}${more}`;
const JOIN = `/account/join/${"a".repeat(32)}`;
const MOVE = `/account/move/${"b".repeat(32)}`;
/** Every page that sends a signed-out visitor on to an entry page, and where it sends them when the request carries nothing. */
const SENT_ON: [string, string][] = [
  ["/account", "/login?next=%2Faccount"],
  ["/account/get-started", "/login?next=%2Faccount%2Fget-started"],
  ["/account/new?name=Shop", `/login?next=${encodeURIComponent("/account/new?name=Shop")}`],
  ["/account/apps/0123456789abcdef", "/login?next=%2Faccount%2Fapps%2F0123456789abcdef"],
  ["/account/billing", "/login?next=%2Faccount%2Fbilling"],
  ["/account/billing?plan=solo-dev&interval=yearly&start=1", `/login?next=${encodeURIComponent("/account/billing?plan=solo-dev&interval=yearly&start=1")}`],
  ["/account/billing?project=0123456789abcdef&start=1", `/login?next=${encodeURIComponent("/account/billing?project=0123456789abcdef&start=1")}`],
  ["/account/trial", "/signup?next=%2Faccount"],
  ["/account/report", "/login?next=%2Faccount%2Freport"],
  ["/account/report/preview", "/login?next=%2Faccount%2Freport%2Fpreview"],
  [JOIN, `/login?next=${encodeURIComponent(JOIN)}`],
  [MOVE, `/login?next=${encodeURIComponent(MOVE)}`],
  ["/account/appsumo", "/login?next=%2Faccount%2Fappsumo"],
  ["/account/github", "/login?next=%2Faccount%2Fgithub"],
  ["/auth/google?link=1", "/login?next=%2Faccount"],
  ["/dashboard", "/start"],
];

describe("sign-up source: a signed-out visitor sent on to /login, /signup or /start keeps src and from (auth.ts entryRedirect)", () => {
  it("withSource adds the values to an address after its own query, and nothing when there are none", () => {
    expect(withSource("/login?next=%2Faccount", { src: "hn", from: "example.com" })).toBe("/login?next=%2Faccount&src=hn&from=example.com");
    expect(withSource("/start", { src: "hn", from: null })).toBe("/start?src=hn");
    expect(withSource("/login?error=google", { src: null, from: "example.com" })).toBe("/login?error=google&from=example.com");
    expect(withSource("/login?next=%2Faccount", { src: null, from: null })).toBe("/login?next=%2Faccount");
    expect(withSource("/login", null)).toBe("/login");
    expect(sourceFields({ src: "hn", from: null })).toEqual({ src: "hn" });
    expect(sourceFields({ src: null, from: "example.com" })).toEqual({ from: "example.com" });
    expect(sourceFields(null)).toEqual({});
  });

  it("every such redirect keeps both values, drops the invalid ones, and is as it was without them or under Sec-GPC: 1", async () => {
    const { env } = githubSetup({ ...GOOGLE, ...GITHUB });
    for (const [path, plain] of SENT_ON) {
      const to = async (p: string, headers: Record<string, string> = {}) => {
        const r = await call(env, "GET", p, { origin: null, headers });
        expect(r.status, p).toBe(302);
        expect(r.headers.get("cache-control"), p).toBe("no-store");
        expect(r.headers.getSetCookie().join(";"), p).not.toMatch(/launch-hn|ycombinator/);
        return r.headers.get("location");
      };
      expect(await to(path), path).toBe(plain);
      expect(await to(withQuery(path, CAME)), path).toBe(withQuery(plain, ADDED));
      expect(await to(withQuery(path, "utm_source=Newsletter")), path).toBe(withQuery(plain, "src=newsletter"));
      // each on its own: a bad tag with a good host, a good tag with a bad host, both bad
      expect(await to(withQuery(path, `src=${encodeURIComponent("bad tag")}&from=example.com`)), path).toBe(withQuery(plain, "from=example.com"));
      expect(await to(withQuery(path, "src=hn&from=nodot")), path).toBe(withQuery(plain, "src=hn"));
      expect(await to(withQuery(path, `src=${encodeURIComponent('"><script>')}&from=${encodeURIComponent("evil.example/x")}`)), path).toBe(plain);
      expect(await to(withQuery(path, CAME), GPC), path).toBe(plain);
    }
    // signing out leads to the sign-in page too: the same helper, and its address has nothing to keep
    const out = await call(env, "POST", "/logout", {});
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe("/login?signed_out=1");
  });

  it("the plan page the genclass command opens uses from=cli for itself: that is no host, and it stays inside next", async () => {
    const { env } = setup();
    const path = "/account/billing?project=0123456789abcdef&start=1&from=cli&new=1";
    const plain = `/login?next=${encodeURIComponent(path)}`;
    expect((await call(env, "GET", path, { origin: null })).headers.get("location")).toBe(plain);
    expect((await call(env, "GET", `${path}&src=hn`, { origin: null })).headers.get("location")).toBe(`${plain}&src=hn`);
    // its own from=cli is on the address, so the Referer does not stand in for it
    expect((await call(env, "GET", path, { origin: null, headers: { referer: "https://news.ycombinator.com/" } })).headers.get("location")).toBe(plain);
  });

  it("a plan button on the site (/account/billing?plan=...&start=1): the sign-in page it lands on carries them, and the account made there keeps them", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    const next = "/account/billing?plan=solo-dev&interval=yearly&start=1";
    const sent = await call(env, "GET", `${next}&${CAME}`, { origin: null });
    const to = sent.headers.get("location")!;
    expect(to).toBe(`/login?next=${encodeURIComponent(next)}&${ADDED}`);
    const html = await (await call(env, "GET", to, { origin: null })).text();
    const q = `?next=${encodeURIComponent(next)}&amp;src=launch-hn&amp;from=news.ycombinator.com`;
    expect(html).toContain(`<a role="tab" href="/signup${q}" data-m="up"`);
    expect(html).toContain(`href="/auth/google${q}"`);
    expect(html).toContain(`href="/auth/github${q}"`);
    expect(html).toContain(`<script type="application/json" id="cfg">{"next":"${next}","src":"launch-hn","from":"news.ycombinator.com"}</script>`);
    // Create account on that page: the form sends them, the row keeps them, and the person goes on to the plan
    const up = await openEntry(env, to.replace(/^\/login/, "/signup"));
    (up.doc.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (up.doc.getElementById("password") as HTMLInputElement).value = PASSWORD;
    up.doc.getElementById("pwf")!.dispatchEvent(new up.win.Event("submit", { cancelable: true }) as unknown as Event);
    await up.settle();
    expect(up.posted).toEqual([{ url: "/api/auth/password/signup", body: { email: "ada@example.com", password: PASSWORD, next, src: "launch-hn", from: "news.ycombinator.com" } }]);
    expect(up.location.href).toBe(next);
    expect(kept(sql)).toEqual([KEPT]);
    up.close();
    // Continue with Google from that page
    expect((await google(env, { query: `next=${encodeURIComponent(next)}&${ADDED}` })).headers.get("location")).toBe(next);
    expect(kept(sql)).toEqual([KEPT, KEPT]);
  });

  it("a Google or GitHub sign-in that is cancelled or does not finish goes back to a sign-in page that still has them", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    for (const p of ["google", "github"] as const) {
      const begin = async (query: string) => {
        const start = await call(env, "GET", `/auth/${p}${query}`, { origin: null });
        expect(start.status, p).toBe(302);
        return { state: new URL(start.headers.get("location")!).searchParams.get("state")!, jar: cookieOf(start, `gc_oauth_${p}`)! };
      };
      // the person pressed Cancel on the provider's page
      const a = await begin(`?next=%2Faccount&${CAME}`);
      const cancelled = await call(env, "GET", `/auth/${p}/callback?error=access_denied&state=${encodeURIComponent(a.state)}`, { origin: null, cookie: a.jar });
      expect(cancelled.status, p).toBe(302);
      expect(cancelled.headers.get("location"), p).toBe(`/login?error=${p}&${ADDED}`);
      const page = await (await call(env, "GET", cancelled.headers.get("location")!, { origin: null })).text();
      expect(page, p).toContain(`${p === "google" ? "Google" : "GitHub"} sign-in was cancelled or refused.`);
      expect(page, p).toContain(`href="/auth/${p}?src=launch-hn&amp;from=news.ycombinator.com"`);
      expect(page, p).toContain('<script type="application/json" id="cfg">{"next":null,"src":"launch-hn","from":"news.ycombinator.com"}</script>');
      // a flow that carried nothing returns as it always did
      const b = await begin("");
      expect((await call(env, "GET", `/auth/${p}/callback?error=access_denied&state=${encodeURIComponent(b.state)}`, { origin: null, cookie: b.jar })).headers.get("location"), p).toBe(`/login?error=${p}`);
      // no flow of this browser at all (the cookie is gone)
      expect((await call(env, "GET", `/auth/${p}/callback?error=access_denied&state=x`, { origin: null })).headers.get("location"), p).toBe(`/login?error=${p}`);
      // an answer that does not pass (a state that is not ours): the page's Try again has them
      const c = await begin(`?${CAME}`);
      const wrong = await call(env, "GET", `/auth/${p}/callback?code=c0de&state=not-ours`, { origin: null, cookie: c.jar });
      expect(wrong.status, p).toBe(400);
      expect(await wrong.text(), p).toContain('href="/login?src=launch-hn&#38;from=news.ycombinator.com">Try again</a>');
      const none = await begin("");
      expect(await (await call(env, "GET", `/auth/${p}/callback?code=c0de&state=not-ours`, { origin: null, cookie: none.jar })).text(), p).toContain('href="/login">Try again</a>');
      // a browser with Global Privacy Control gets the plain address back
      const d = await begin(`?${CAME}`);
      expect((await call(env, "GET", `/auth/${p}/callback?error=access_denied&state=${encodeURIComponent(d.state)}`, { origin: null, cookie: d.jar, headers: GPC })).headers.get("location"), p).toBe(`/login?error=${p}`);
      // the page a return lands on never takes the provider for the linking site
      const back = await (await call(env, "GET", `/login?error=${p}`, { origin: null, headers: { referer: p === "google" ? "https://accounts.google.com/" : "https://github.com/" } })).text();
      expect(back, p).toContain(`href="/auth/${p}"`);
      expect(back, p).toContain('<script type="application/json" id="cfg">{"next":null}</script>');
    }
    expect(sql.rows("SELECT COUNT(*) AS n FROM accounts")[0]!.n).toBe(0);
  });

  it("Forgot? on the sign-in page and Back to sign in on /login/forgot carry them there and back", async () => {
    const { env } = setup();
    const q = "?src=launch-hn&amp;from=news.ycombinator.com";
    expect(await (await call(env, "GET", `/login?${CAME}`, { origin: null })).text()).toContain(`<a class="m-in" href="/login/forgot${q}">Forgot?</a>`);
    expect(await (await call(env, "GET", `/login/forgot?${CAME}`, { origin: null })).text()).toContain(`<a class="btn ghost" href="/login${q}">Back to sign in</a>`);
    // without them, with invalid ones and under Global Privacy Control the two links are the ones the pages always had
    expect(await (await call(env, "GET", "/login", { origin: null })).text()).toContain('<a class="m-in" href="/login/forgot">Forgot?</a>');
    for (const [query, headers] of [["", {}], [`?src=${encodeURIComponent("bad tag")}&from=localhost`, {}], [`?${CAME}`, GPC]] as [string, Record<string, string>][]) {
      expect(await (await call(env, "GET", `/login/forgot${query}`, { origin: null, headers })).text(), query).toContain('<a class="btn ghost" href="/login">Back to sign in</a>');
    }
  });

  it("an account that exists is never changed: signed in it is not sent on, and signing in after a redirect writes nothing", async () => {
    const { env, sql } = setup(GOOGLE);
    const me = await signedIn(env, "ada@example.com");
    const HN = { referer: "https://news.ycombinator.com/item?id=42" };
    // signed in: the plan link opens the plan page, whatever its address and Referer say
    const plan = await call(env, "GET", `/account/billing?plan=solo-dev&${CAME}`, { origin: null, cookie: me.cookie, headers: HN });
    expect(plan.status).toBe(200);
    expect(await plan.text()).not.toMatch(/launch-hn|ycombinator/);
    for (const path of ["/signup", "/login"]) expect((await call(env, "GET", `${path}?${CAME}`, { origin: null, cookie: me.cookie, headers: HN })).headers.get("location"), path).toBe("/account#projects");
    // signed out: sent on with the values, then a sign-in (a password, then Google) to accounts that exist
    const to = (await call(env, "GET", `/account?${CAME}`, { origin: null, headers: HN })).headers.get("location")!;
    expect(to).toBe(`/login?next=%2Faccount&${ADDED}`);
    expect((await call(env, "POST", "/api/auth/password/login", { body: { email: "ada@example.com", password: PASSWORD, next: "/account", src: "launch-hn", from: "news.ycombinator.com" }, headers: HN })).status).toBe(200);
    expect((await google(env, { sub: "g-bob", email: "bob@gmail.com" })).headers.get("location")).toBe("/account?welcome=1");
    expect((await google(env, { query: `next=%2Faccount&${ADDED}`, sub: "g-bob", email: "bob@gmail.com", headers: HN })).headers.get("location")).toBe("/account");
    expect(kept(sql)).toEqual([NOTHING, NOTHING]);
  });
});

// ------------------------------------------------------------------------------------------------- the Referer header

describe("sign-up source: with no from= on the address, the host of the Referer header is the linking site", () => {
  const HN = { referer: "https://news.ycombinator.com/item?id=42" };
  const at = (path: string, referer?: string, headers: Record<string, string> = {}) => new Request(`${ORIGIN}${path}`, { headers: { ...(referer ? { referer } : {}), ...headers } });

  it("refererHost: another site's host name; never one of GenClass's own, the host the request came to, or anything that is not a host name", () => {
    expect(refererHost(at("/signup", "https://news.ycombinator.com/item?id=42"))).toBe("news.ycombinator.com");
    expect(refererHost(at("/signup", "HTTP://Old.Reddit.com:8080/r/webdev?x=1#top"))).toBe("old.reddit.com");
    expect(refererHost(at("/signup", "https://user:pw@example.org/"))).toBe("example.org");
    for (const own of ["https://genclass.dev/pricing", "https://www.genclass.dev/", "https://docs.genclass.dev/cli", "https://GenClass.dev", "http://genclass.dev/x"]) expect(refererHost(at("/signup", own)), own).toBeNull();
    // a name that only ends like ours is another site
    expect(refererHost(at("/signup", "https://notgenclass.dev/"))).toBe("notgenclass.dev");
    // the collector's own origin wherever it runs: localhost (no dot anyway), a workers.dev name, a server of your own
    expect(refererHost(new Request("http://localhost:8787/signup", { headers: { referer: "http://localhost:8787/login" } }))).toBeNull();
    expect(refererHost(new Request("http://127.0.0.1:8787/signup", { headers: { referer: "http://127.0.0.1:8787/login" } }))).toBeNull();
    expect(refererHost(new Request("https://collector.example.workers.dev/signup", { headers: { referer: "https://collector.example.workers.dev/login" } }))).toBeNull();
    expect(refererHost(new Request("https://collector.example.workers.dev/signup", HN ? { headers: HN } : {}))).toBe("news.ycombinator.com");
    for (const bad of ["", "not an address", "/pricing", "about:blank", "android-app://com.example.app/", "ftp://example.com/", "https://localhost/", "https://intranet/x", "https://example.com./", "http://[::1]/", `https://${"a".repeat(78)}.com/`, `https://example.com/${"x".repeat(2100)}`]) {
      expect(refererHost(at("/signup", bad || undefined)), bad).toBeNull();
    }
    expect(refererHost(at("/signup"))).toBeNull();
    // a page served from an IP address (a server by its number, someone's own network) is never the linking site
    for (const ip of ["http://203.0.113.7/post", "https://192.168.1.20:3000/", "http://10.0.0.5/wiki?x=1", "http://2130706433/", "http://0x7f.1/"]) expect(refererHost(at("/signup", ip)), ip).toBeNull();
  });

  it("querySource: from= wins; an invalid from= is dropped with nothing in its place; nothing under Sec-GPC: 1 or on a return from a provider", () => {
    const q = (s: string) => new URLSearchParams(s);
    const hn = at("/signup", HN.referer);
    expect(querySource(hn, q(""))).toEqual({ src: null, from: "news.ycombinator.com" });
    expect(querySource(hn, q("src=Launch"))).toEqual({ src: "launch", from: "news.ycombinator.com" });
    expect(querySource(hn, q("from=lobste.rs"))).toEqual({ src: null, from: "lobste.rs" });
    expect(querySource(hn, q("from="))).toEqual({ src: null, from: "news.ycombinator.com" });
    expect(querySource(hn, q("from=cli"))).toEqual({ src: null, from: null });
    expect(querySource(hn, q(`from=${encodeURIComponent("evil.example/x")}`))).toEqual({ src: null, from: null });
    expect(querySource(hn, q("from=203.0.113.7&src=hn"))).toEqual({ src: "hn", from: null });
    expect(querySource(at("/signup", "http://192.168.1.20:3000/"), q("src=hn"))).toEqual({ src: "hn", from: null });
    expect(querySource(at("/signup", "https://genclass.dev/pricing"), q("src=hn"))).toEqual({ src: "hn", from: null });
    expect(querySource(at("/signup", HN.referer, GPC), q("src=hn"))).toEqual({ src: null, from: null });
    expect(querySource(at("/login", "https://github.com/"), q("error=github"))).toEqual({ src: null, from: null });
    expect(querySource(at("/login", "https://github.com/"), q("error=github&src=hn&from=lobste.rs"))).toEqual({ src: "hn", from: "lobste.rs" });
  });

  it("/signup, /login and /start reached by a link on another site: the page carries that site's host; from genclass.dev it carries none", async () => {
    const { env } = setup({ ...GOOGLE, ...GITHUB });
    for (const path of ["/signup", "/login"]) {
      const html = await (await call(env, "GET", `${path}?next=%2Faccount`, { origin: null, headers: HN })).text();
      const q = "?next=%2Faccount&amp;from=news.ycombinator.com";
      expect(html, path).toContain(`href="/auth/google${q}"`);
      expect(html, path).toContain(`href="/auth/github${q}"`);
      expect(html, path).toContain(`<a role="tab" href="/signup${q}" data-m="up"`);
      expect(html, path).toContain('<a href="/start?from=news.ycombinator.com">Create a dashboard without an account</a>');
      expect(html, path).toContain('<script type="application/json" id="cfg">{"next":"/account","from":"news.ycombinator.com"}</script>');
      // with a tag on the address too
      expect(await (await call(env, "GET", `${path}?src=Launch-HN`, { origin: null, headers: HN })).text(), path).toContain(`href="/auth/google?${ADDED.replace("&", "&amp;")}"`);
      // from= on the address wins over the Referer
      const won = await (await call(env, "GET", `${path}?from=lobste.rs`, { origin: null, headers: HN })).text();
      expect(won, path).toContain('href="/auth/google?from=lobste.rs"');
      expect(won, path).not.toContain("ycombinator");
      // one of GenClass's own pages is not a linking site, and Global Privacy Control keeps nothing
      for (const headers of [{ referer: "https://genclass.dev/pricing" }, { referer: "https://www.genclass.dev/" }, { referer: `${ORIGIN}/login` }, { ...HN, ...GPC }]) {
        const own = await (await call(env, "GET", path, { origin: null, headers })).text();
        expect(own, path).toContain('href="/auth/google"');
        expect(own, path).toContain('<script type="application/json" id="cfg">{"next":null}</script>');
        expect(own, path).not.toContain("ycombinator");
      }
    }
    const start = await (await call(env, "GET", "/start", { origin: null, headers: HN })).text();
    expect(start).toContain('<form id="f" class="st-card" method="post" action="/start?from=news.ycombinator.com" data-lock>');
    expect(start).toContain('<p class="st-alt">Have an account? <a href="/login?from=news.ycombinator.com">Sign in</a></p>');
    expect(await (await call(env, "GET", "/start?from=lobste.rs", { origin: null, headers: HN })).text()).toContain('action="/start?from=lobste.rs" data-lock>');
    for (const headers of [{ referer: "https://genclass.dev/" }, { ...HN, ...GPC }]) expect(await (await call(env, "GET", "/start", { origin: null, headers })).text()).toContain('action="/start" data-lock>');
  });

  it("the signed-out /account/billing reached by a link on another site: the redirect carries that site's host", async () => {
    const { env } = setup();
    const path = "/account/billing?plan=solo-dev&interval=yearly&start=1";
    const plain = `/login?next=${encodeURIComponent(path)}`;
    const to = async (p: string, headers: Record<string, string>) => (await call(env, "GET", p, { origin: null, headers })).headers.get("location");
    expect(await to(path, HN)).toBe(`${plain}&from=news.ycombinator.com`);
    expect(await to(`${path}&src=Launch-HN`, HN)).toBe(`${plain}&${ADDED}`);
    expect(await to(`${path}&from=lobste.rs`, HN)).toBe(`${plain}&from=lobste.rs`);
    expect(await to(path, { referer: "https://genclass.dev/pricing" })).toBe(plain);
    expect(await to(path, { referer: "https://www.genclass.dev/pricing" })).toBe(plain);
    expect(await to(path, { ...HN, ...GPC })).toBe(plain);
    // the same for the other pages that send a signed-out visitor on
    expect(await to("/account", HN)).toBe("/login?next=%2Faccount&from=news.ycombinator.com");
    expect(await to("/account/trial", HN)).toBe("/signup?next=%2Faccount&from=news.ycombinator.com");
    expect(await to("/dashboard", HN)).toBe("/start?from=news.ycombinator.com");
  });

  it("an account made on a page reached that way stores the host: the form, the passkey, Google and GitHub", async () => {
    const { env, sql } = setup({ ...GOOGLE, ...GITHUB });
    const HOST = { source: null, source_host: "news.ycombinator.com" };
    const up = await openEntry(env, "/signup", { headers: HN });
    (up.doc.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (up.doc.getElementById("password") as HTMLInputElement).value = PASSWORD;
    up.doc.getElementById("pwf")!.dispatchEvent(new up.win.Event("submit", { cancelable: true }) as unknown as Event);
    await up.settle();
    expect(up.posted).toEqual([{ url: "/api/auth/password/signup", body: { email: "ada@example.com", password: PASSWORD, next: null, src: null, from: "news.ycombinator.com" } }]);
    up.close();
    const pk = await openEntry(env, "/signup?src=Launch-HN", { headers: HN });
    pk.doc.getElementById("pk")!.click();
    await pk.settle();
    expect(pk.posted[0]!.body).toEqual({ next: null, src: "launch-hn", from: "news.ycombinator.com" });
    pk.close();
    // a link on another site straight to the provider's start, and the same with Global Privacy Control
    expect((await google(env, { headers: HN })).status).toBe(302);
    expect((await github(env, { headers: HN })).status).toBe(302);
    expect((await google(env, { sub: "g-quiet", email: "quiet@gmail.com", headers: { ...HN, ...GPC } })).status).toBe(302);
    expect(kept(sql)).toEqual([HOST, KEPT, HOST, HOST, NOTHING]);
  });
});

// ------------------------------------------------------------------------------------------------- the browser side

/**
 * One page view: SOURCE_JS run on a made-up page, or on `markup` (a page's own body). `stored`: what the tab already
 * keeps under "gc.src". Storage, the address and the page before are plain objects, so every read and write shows.
 */
function view(o: { url: string; referrer?: string; stored?: string; gpc?: boolean; off?: boolean; links?: string[]; markup?: string; storage?: "broken" }) {
  const win = new Window({ url: o.url });
  const doc = win.document as unknown as Document;
  if (o.markup !== undefined) doc.body.innerHTML = o.markup;
  for (const href of o.links ?? []) doc.body.appendChild(Object.assign(doc.createElement("a"), { textContent: "x" })).setAttribute("href", href);
  const session = new Map<string, string>(o.stored === undefined ? [] : [["gc.src", o.stored]]);
  const writes: string[] = [];
  const broken = (): never => {
    throw new Error("storage is blocked");
  };
  const sessionStorage = o.storage === "broken" ? { getItem: broken, setItem: broken, removeItem: broken } : { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void (writes.push(v), session.set(k, v)), removeItem: (k: string) => void session.delete(k) };
  const localStorage = o.storage === "broken" ? { getItem: broken } : { getItem: (k: string) => (k === "genclass.telemetry" && o.off ? "off" : null) };
  const u = new URL(o.url);
  const location = { href: u.href, hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash };
  const listeners: { type: string; fn: (e: unknown) => void; capture: unknown }[] = [];
  const document = { referrer: o.referrer ?? "", cookie: "", querySelectorAll: (s: string) => doc.querySelectorAll(s), addEventListener: (type: string, fn: (e: unknown) => void, capture: unknown) => void listeners.push({ type, fn, capture }) };
  const window: { gcCame?: { t: string | null; h: string | null } } = {};
  const anchors = [...doc.querySelectorAll("a[href]")] as HTMLAnchorElement[];
  const hrefs = () => anchors.map((a) => a.getAttribute("href")!);
  const was = hrefs();
  let requests = 0;
  const fetch = () => void requests++;
  new Function("window", "document", "location", "navigator", "sessionStorage", "localStorage", "fetch", SOURCE_JS)(window, document, location, { globalPrivacyControl: o.gpc === true }, sessionStorage, localStorage, fetch);
  return { kept: session.get("gc.src") ?? null, was, writes, came: window.gcCame, hrefs, anchors, listeners, doc, cookie: () => document.cookie, requests: () => requests, close: () => win.happyDOM.close() };
}

const PAGE = `${ORIGIN}/github`;
const HN_PAGE = "https://news.ycombinator.com/item?id=42";

describe("sign-up source: the browser side every page of this worker runs for a signed-out visitor (src/source.ts SOURCE_JS)", () => {
  it('the tab keeps {"t": tag or null, "h": host or null} under "gc.src": the tag from the address, the host of the page before', () => {
    expect(view({ url: `${PAGE}?src=Launch-HN`, referrer: HN_PAGE }).kept).toBe('{"t":"launch-hn","h":"news.ycombinator.com"}');
    expect(view({ url: `${PAGE}?utm_source=Newsletter&utm_medium=email` }).kept).toBe('{"t":"newsletter","h":null}');
    expect(view({ url: `${PAGE}?src=hn&utm_source=newsletter` }).kept).toBe('{"t":"hn","h":null}');
    // an invalid src is dropped and utm_source does not stand in for it; an empty one lets it
    expect(view({ url: `${PAGE}?src=${encodeURIComponent("bad tag")}&utm_source=newsletter` }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${PAGE}?src=&utm_source=newsletter` }).kept).toBe('{"t":"newsletter","h":null}');
    expect(view({ url: PAGE, referrer: "https://Old.Reddit.com:8443/r/webdev" }).kept).toBe('{"t":null,"h":"old.reddit.com"}');
    // nothing to keep is kept as that, as the public site's script keeps it
    expect(view({ url: PAGE }).kept).toBe('{"t":null,"h":null}');
    // never GenClass's own hosts, this host, or a page before that is no http(s) address with a host name
    for (const referrer of ["https://genclass.dev/pricing", "https://www.genclass.dev/", "https://docs.genclass.dev/cli", `${ORIGIN}/login`, "android-app://com.example.app/", "https://localhost/", "https://intranet/", "not an address"]) {
      expect(view({ url: PAGE, referrer }).kept, referrer).toBe('{"t":null,"h":null}');
    }
    expect(view({ url: "http://localhost:8787/github", referrer: "http://localhost:8787/login" }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: "https://collector.example.workers.dev/github", referrer: "https://collector.example.workers.dev/start" }).kept).toBe('{"t":null,"h":null}');
    for (const tag of ["-hn", ".hn", "a".repeat(41), "h/n", "<b>"]) expect(view({ url: `${PAGE}?src=${encodeURIComponent(tag)}` }).kept, tag).toBe('{"t":null,"h":null}');
    // never an IP address: as the page before, on the address, or in what the tab kept; the tag beside it stays
    expect(view({ url: `${PAGE}?src=hn`, referrer: "http://203.0.113.7/post" }).kept).toBe('{"t":"hn","h":null}');
    expect(view({ url: `${PAGE}?from=192.168.1.20`, referrer: "http://10.0.0.5/wiki" }).kept).toBe('{"t":null,"h":null}');
    const numbered = view({ url: `${PAGE}?src=other`, stored: '{"t":"hn","h":"127.0.0.1"}', links: ["/signup"] });
    expect(numbered.came).toEqual({ t: "hn", h: null });
    expect(numbered.hrefs()).toEqual(["/signup?src=hn"]);
    expect(view({ url: PAGE, referrer: "https://10.0.0.5.nip.io/" }).kept).toBe('{"t":null,"h":"10.0.0.5.nip.io"}');
  });

  it("a value that is set is never replaced in the tab; a null is filled by the first later page view that has a value", () => {
    // the first page had neither: a tagged page later in the same tab is taken (round 1 kept the nulls for good)
    const later = view({ url: `${PAGE}?src=hn`, stored: '{"t":null,"h":null}' });
    expect(later.kept).toBe('{"t":"hn","h":null}');
    expect(view({ url: PAGE, referrer: HN_PAGE, stored: later.kept! }).kept).toBe('{"t":"hn","h":"news.ycombinator.com"}');
    expect(view({ url: `${PAGE}?src=hn`, referrer: HN_PAGE, stored: '{"t":null,"h":null}' }).kept).toBe('{"t":"hn","h":"news.ycombinator.com"}');
    // each on its own: the one that is set stays, the other is filled
    expect(view({ url: `${PAGE}?src=other`, referrer: "https://lobste.rs/", stored: '{"t":"hn","h":null}' }).kept).toBe('{"t":"hn","h":"lobste.rs"}');
    expect(view({ url: `${PAGE}?src=other`, referrer: "https://lobste.rs/", stored: '{"t":null,"h":"news.ycombinator.com"}' }).kept).toBe('{"t":"other","h":"news.ycombinator.com"}');
    // both set: nothing is replaced, and the tab's value is not even written again
    const full = view({ url: `${PAGE}?src=other`, referrer: "https://lobste.rs/", stored: '{"t":"hn","h":"news.ycombinator.com"}' });
    expect(full.kept).toBe('{"t":"hn","h":"news.ycombinator.com"}');
    expect(full.writes).toEqual([]);
    expect(view({ url: PAGE, stored: '{"t":null,"h":null}' }).writes).toEqual([]);
    // what the public site's script wrote is read as it is (same key, same shape), in any key order and with more in it
    expect(view({ url: `${PAGE}?src=other`, stored: '{"h":"news.ycombinator.com","t":"hn","v":2}' }).came).toEqual({ t: "hn", h: "news.ycombinator.com" });
    // a kept value that is no value (not JSON, another shape, a tag or host that breaks the rule) counts as nothing kept
    for (const stored of ["", "hn", "null", "[]", '"hn"', '{"t":"Bad Tag","h":"nodot"}', '{"t":{},"h":"example.com/x"}']) {
      expect(view({ url: `${PAGE}?src=hn`, referrer: HN_PAGE, stored }).came, stored).toEqual({ t: "hn", h: "news.ycombinator.com" });
    }
  });

  it("the host also comes from ?from= on the address (a redirect of this server put it there), before the page before", () => {
    expect(view({ url: `${ORIGIN}/login?next=%2Faccount&from=News.YCombinator.com` }).kept).toBe('{"t":null,"h":"news.ycombinator.com"}');
    expect(view({ url: `${ORIGIN}/login?from=lobste.rs`, referrer: HN_PAGE }).kept).toBe('{"t":null,"h":"lobste.rs"}');
    // the plan page's own from=cli is no host; an invalid from= lets the page before stand in, as nothing else would be kept
    expect(view({ url: `${ORIGIN}/account/billing?project=0123456789abcdef&from=cli` }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${ORIGIN}/login?from=${encodeURIComponent("evil.example/x")}` }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${ORIGIN}/login?from=lobste.rs`, stored: '{"t":null,"h":"news.ycombinator.com"}' }).kept).toBe('{"t":null,"h":"news.ycombinator.com"}');
  });

  it("a return from Google or GitHub is not a visit from a linking site: the page before is not used there", () => {
    expect(view({ url: `${ORIGIN}/login?error=github`, referrer: "https://github.com/" }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${ORIGIN}/login?error=google`, referrer: "https://accounts.google.com/" }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${ORIGIN}/auth/google/callback?state=s&code=c`, referrer: "https://accounts.google.com/" }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${ORIGIN}/auth/github/callback?state=s&code=c`, referrer: "https://github.com/" }).kept).toBe('{"t":null,"h":null}');
    expect(view({ url: `${ORIGIN}/github/callback?state=s&code=c`, referrer: "https://github.com/" }).kept).toBe('{"t":null,"h":null}');
    // what the address itself carries is still kept there
    expect(view({ url: `${ORIGIN}/login?error=github&src=hn&from=lobste.rs`, referrer: "https://github.com/" }).kept).toBe('{"t":"hn","h":"lobste.rs"}');
    // a link on github.com to any other page is a visit from github.com
    expect(view({ url: PAGE, referrer: "https://github.com/genclass-dev/GenClass" }).kept).toBe('{"t":null,"h":"github.com"}');
    expect(view({ url: `${ORIGIN}/github/setup?installation_id=1`, referrer: "https://github.com/" }).kept).toBe('{"t":null,"h":"github.com"}');
  });

  it("every link to /signup, /start, /login or /account/billing, and to this server's own sign-up starts, gets src= and from=; its own parameters and fragment stay", () => {
    const links = [
      "/signup", "/start", "/login", "/account/billing?plan=solo-dev&start=1", "/login?next=%2Faccount%3Fclaim%3D1", "/signup?next=%2Faccount%3Fsave%3D1#top", "/start/", "https://genclass.dev/start", "https://genclass.dev/account/billing?plan=startup&seats=5&interval=yearly#plans",
      "/auth/google?next=%2Faccount", "/auth/github", "/github/connect",
    ];
    const others = ["#main", "", "/login/forgot", "/login/device?code=BCDF-GHJK", "/start/open-source", `/start/${"a".repeat(32)}`, "/account", "/account/billing/x", "/dashboard/sample", "/github/install", "https://genclass.dev/docs", "https://genclass.dev/", "https://example.com/login", "//example.com/signup", "mailto:mehar@genclass.dev"];
    const v = view({ url: `${PAGE}?src=Launch-HN`, referrer: HN_PAGE, links: [...links, ...others] });
    expect(v.hrefs()).toEqual([
      `/signup?${ADDED}`, `/start?${ADDED}`, `/login?${ADDED}`, `/account/billing?plan=solo-dev&start=1&${ADDED}`, `/login?next=%2Faccount%3Fclaim%3D1&${ADDED}`, `/signup?next=%2Faccount%3Fsave%3D1&${ADDED}#top`, `/start/?${ADDED}`, `https://genclass.dev/start?${ADDED}`,
      `https://genclass.dev/account/billing?plan=startup&seats=5&interval=yearly&${ADDED}#plans`, `/auth/google?next=%2Faccount&${ADDED}`, `/auth/github?${ADDED}`, `/github/connect?${ADDED}`,
      ...others,
    ]);
    // only the ones there are
    expect(view({ url: `${PAGE}?src=hn`, links: ["/login", "/account/billing?plan=solo-dev"] }).hrefs()).toEqual(["/login?src=hn", "/account/billing?plan=solo-dev&src=hn"]);
    expect(view({ url: PAGE, referrer: HN_PAGE, links: ["/login"] }).hrefs()).toEqual(["/login?from=news.ycombinator.com"]);
    // from what the tab keeps, on a page whose own address and page before say nothing
    expect(view({ url: `${ORIGIN}/login/forgot`, referrer: `${ORIGIN}/login`, stored: '{"t":"hn","h":"lobste.rs"}', links: ["/login"] }).hrefs()).toEqual(["/login?src=hn&from=lobste.rs"]);
    // a parameter the link already has is never replaced: the plan page's from=cli, a link's own tag
    expect(view({ url: `${PAGE}?src=hn`, referrer: HN_PAGE, links: ["/account/billing?project=0123456789abcdef&from=cli", "/signup?src=footer", `/login?${ADDED}`] }).hrefs()).toEqual([
      "/account/billing?project=0123456789abcdef&from=cli&src=hn", "/signup?src=footer&from=news.ycombinator.com", `/login?${ADDED}`,
    ]);
    // nothing to add: no link is touched and nothing listens
    const none = view({ url: PAGE, links });
    expect(none.hrefs()).toEqual(links);
    expect(none.listeners).toEqual([]);
  });

  it("a link a page's script writes later is done when it is pressed (pointerdown and click, before the page's own handlers)", () => {
    const v = view({ url: `${PAGE}?src=hn`, links: ["/login"] });
    expect(v.listeners.map((l) => [l.type, l.capture])).toEqual([["pointerdown", true], ["click", true]]);
    const late = v.doc.body.appendChild(v.doc.createElement("a"));
    late.setAttribute("href", "/account/billing?plan=solo-dev&start=1");
    const inside = late.appendChild(v.doc.createElement("span"));
    v.listeners[0]!.fn({ target: inside });
    expect(late.getAttribute("href")).toBe("/account/billing?plan=solo-dev&start=1&src=hn");
    // a second press adds nothing more, and a press on anything else is left alone
    v.listeners[1]!.fn({ target: inside });
    expect(late.getAttribute("href")).toBe("/account/billing?plan=solo-dev&start=1&src=hn");
    expect(() => v.listeners[1]!.fn({ target: v.doc.body })).not.toThrow();
    expect(() => v.listeners[1]!.fn({})).not.toThrow();
  });

  it("with Global Privacy Control on, or telemetry turned off, nothing is kept and nothing is added", () => {
    const links = ["/signup", "/start", "/login", "/account/billing?plan=solo-dev&start=1", "/auth/github"];
    for (const quiet of [{ gpc: true }, { off: true }, { gpc: true, off: true }]) {
      const v = view({ url: `${PAGE}?src=Launch-HN`, referrer: HN_PAGE, links, ...quiet });
      expect(v.kept, JSON.stringify(quiet)).toBeNull();
      expect(v.writes).toEqual([]);
      expect(v.hrefs()).toEqual(links);
      expect(v.came).toBeUndefined();
      expect(v.listeners).toEqual([]);
      // what the tab kept before the setting was turned on is removed
      const had = view({ url: PAGE, stored: '{"t":"hn","h":"news.ycombinator.com"}', links, ...quiet });
      expect(had.kept).toBeNull();
      expect(had.hrefs()).toEqual(links);
    }
  });

  it("no cookie and no request; a browser that blocks storage still gets its links done from the page's own address, and nothing throws", () => {
    const v = view({ url: `${PAGE}?src=hn`, referrer: HN_PAGE, links: ["/login"] });
    expect(v.cookie()).toBe("");
    expect(v.requests()).toBe(0);
    expect(SOURCE_JS).not.toMatch(/cookie|fetch\(|XMLHttpRequest|sendBeacon|new Image/);
    const blocked = view({ url: `${PAGE}?src=hn`, referrer: HN_PAGE, links: ["/login"], storage: "broken" });
    expect(blocked.hrefs()).toEqual(["/login?src=hn&from=news.ycombinator.com"]);
    expect(blocked.kept).toBeNull();
    // the two rules are the server's own (one definition): the script carries the same patterns
    expect(SOURCE_JS).toContain("TAG = /^[a-z0-9][a-z0-9._-]{0,39}$/");
    expect(SOURCE_JS).toContain("HOST = /^[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/");
    expect(SOURCE_JS).toContain('KEY = "gc.src"');
    expect(SOURCE_JS).not.toContain("</script");
  });
});

// ------------------------------------------------------------------------------------------------- the pages

/** A page through the router: its markup without scripts, and the code of each inline script its policy's nonce allows. */
async function pageOf(env: Env, path: string, o: { cookie?: string; status?: number } = {}) {
  const res = await call(env, "GET", path, { origin: null, cookie: o.cookie });
  expect(res.status, path).toBe(o.status ?? 200);
  expect(res.headers.get("content-type"), path).toBe("text/html; charset=utf-8");
  expect(res.headers.get("cache-control"), path).toBe("no-store");
  const html = await res.text();
  const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(res.headers.get("content-security-policy") ?? "")![1]!;
  const scriptRe = new RegExp(`<script nonce="${nonce}">([\\s\\S]*?)</script>`, "g");
  const scripts = [...html.matchAll(scriptRe)].map((m) => m[1]!);
  const markup = (/<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!).replace(/<script[\s\S]*?<\/script>/g, "");
  return { html, scripts, markup };
}

/** The page's links after its own script ran on its own markup, for a visitor who came by a tagged link from another site. */
async function arrived(env: Env, path: string, o: { cookie?: string; status?: number; stored?: string } = {}) {
  const p = await pageOf(env, path, o);
  // the script is the first thing in the page's own inline script, under the page's nonce
  expect(p.scripts.filter((s) => s.startsWith(SOURCE_JS)), path).toHaveLength(1);
  expect(p.html.split(SOURCE_JS), path).toHaveLength(2);
  const v = view({ url: `${ORIGIN}${withQuery(path, "src=Launch-HN")}`, referrer: HN_PAGE, markup: p.markup, stored: o.stored });
  const before = v.was;
  const after = v.hrefs();
  expect(before.length, path).toBeGreaterThan(0);
  const changed = after.flatMap((h, i) => (h === before[i] ? [] : [[before[i]!, h] as [string, string]]));
  return { changed, kept: v.kept, before };
}

describe("sign-up source: the pages this worker serves to a signed-out visitor run the browser side on their own links", () => {
  const TAB = '{"t":"launch-hn","h":"news.ycombinator.com"}';
  /** Each link the script changed must be the same link with the values (`added`) after its own query. */
  const tagged = (changed: [string, string][], path: string, added = ADDED) => {
    for (const [was, now_] of changed) {
      const [addr, hash = ""] = was.split("#");
      expect(now_, `${path}: ${was}`).toBe(`${withQuery(addr!, added)}${hash ? `#${hash}` : ""}`);
      expect(new URL(was, ORIGIN).pathname.replace(/\/$/, ""), `${path}: ${was}`).toMatch(/^\/(signup|start|login|account\/billing|auth\/google|auth\/github|github\/connect)$/);
    }
  };

  it("/github, the GitHub App's public page: Sign in and Get started in its header", async () => {
    const { env } = githubSetup();
    const p = await arrived(env, "/github");
    expect(p.changed).toEqual([["/login", `/login?${ADDED}`], ["/start", `/start?${ADDED}`]]);
    expect(p.kept).toBe(TAB);
    expect(p.before).toContain("/github/install");
  });

  it("/github/setup, where GitHub sends someone after installing: Continue with GitHub and sign in to it", async () => {
    const { env } = githubSetup();
    const p = await arrived(env, "/github/setup");
    expect(p.changed).toEqual(expect.arrayContaining([["/github/connect", `/github/connect?${ADDED}`], ["/login?next=%2Faccount%2Fgithub", `/login?next=%2Faccount%2Fgithub&${ADDED}`], ["/login", `/login?${ADDED}`], ["/start", `/start?${ADDED}`]]));
    tagged(p.changed, "/github/setup");
  });

  it("/cyber-safe carries no sign-up link today; it keeps where the visitor came from for the pages after it", async () => {
    const { env } = setup();
    const p = await arrived(env, "/cyber-safe");
    expect(p.changed).toEqual([]);
    expect(p.before).toContain("https://genclass.dev");
    expect(p.kept).toBe(TAB);
  });

  it("the other pages a signed-out visitor gets: the ways in, the setup pages, the dashboards without an account, the message pages", async () => {
    const { env } = githubSetup({ ...GOOGLE, ...GITHUB });
    const form = { body: new URLSearchParams({ name: "shop", password: "a long test password" }).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } };
    const made = await call(env, "POST", "/start", form);
    const setupPath = made.headers.get("location")!;
    const secret = setupPath.split("/")[2]!;
    const link = made.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    const pages: [string, { cookie?: string; status?: number }, string[]][] = [
      // [the page, how it is asked for, links it must have tagged]
      ["/signup", {}, ["/auth/github", "/auth/google", "/start"]],
      ["/login", {}, ["/auth/github", "/auth/google", "/start"]],
      ["/login/forgot", {}, ["/login"]],
      ["/login/device?code=BCDF-GHJK", {}, [`/signup?next=${encodeURIComponent("/login/device?code=BCDF-GHJK")}`, `/auth/github?next=${encodeURIComponent("/login/device?code=BCDF-GHJK")}`]],
      ["/login/passkey", { status: 400 }, ["/login"]],
      ["/start", {}, ["/login"]],
      [setupPath, { cookie: link }, ["/login", "/signup?next=%2Faccount%3Fsave%3D1"]],
      [setupPath, {}, ["/login"]], // the unlock page of a protected link
      ["/start/open-source", {}, ["/login", "/start", "/signup"]],
      [`/dashboard/${secret}`, { cookie: link }, ["/login", "/start"]],
      ["/dashboard/sample", {}, ["/login", "/start"]],
      [`/dashboard/${"z".repeat(32)}`, { status: 404 }, ["/login", "/start"]],
      [JOIN.replace(/a$/, "-"), { status: 404 }, []],
      ["/unsubscribe", {}, []],
      ["/auth/google/callback?code=c0de&state=not-ours", { status: 400 }, ["/login"]],
      ["/github/callback?code=c0de&state=not-ours", { status: 400 }, []],
    ];
    for (const [path, how, must] of pages) {
      const p = await arrived(env, path, how);
      // the page before is used everywhere but on a return from a provider, where only the address's tag is kept
      const back = /^\/(auth|github\/callback)/.test(path);
      tagged(p.changed, path, back ? "src=launch-hn" : ADDED);
      for (const was of must) expect(p.changed.map((c) => c[0]), `${path}: ${was}`).toContain(was);
      expect(p.kept, path).toBe(back ? '{"t":"launch-hn","h":null}' : TAB);
    }
  });

  it("the sign-up page's own script sends what the tab keeps when its address carries nothing, and the address wins when it does", async () => {
    const { env, sql } = setup();
    // reached with a bare address (a link or a redirect that had nothing), in a tab that came from a tagged link
    const up = await openEntry(env, "/signup", { stored: TAB });
    (up.doc.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (up.doc.getElementById("password") as HTMLInputElement).value = PASSWORD;
    up.doc.getElementById("pwf")!.dispatchEvent(new up.win.Event("submit", { cancelable: true }) as unknown as Event);
    await up.settle();
    expect(up.posted).toEqual([{ url: "/api/auth/password/signup", body: { email: "ada@example.com", password: PASSWORD, next: null, src: "launch-hn", from: "news.ycombinator.com" } }]);
    up.close();
    const pk = await openEntry(env, "/signup?src=footer", { stored: TAB });
    pk.doc.getElementById("pk")!.click();
    await pk.settle();
    expect(pk.posted[0]!.body).toEqual({ next: null, src: "footer", from: "news.ycombinator.com" });
    pk.close();
    // a sign-in sends neither
    const inn = await openEntry(env, "/login", { stored: TAB });
    (inn.doc.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (inn.doc.getElementById("password") as HTMLInputElement).value = PASSWORD;
    inn.doc.getElementById("pwf")!.dispatchEvent(new inn.win.Event("submit", { cancelable: true }) as unknown as Event);
    await inn.settle();
    expect(inn.posted).toEqual([{ url: "/api/auth/password/login", body: { email: "ada@example.com", password: PASSWORD, next: null } }]);
    inn.close();
    expect(kept(sql)).toEqual([KEPT, { source: "footer", source_host: "news.ycombinator.com" }]);
  });

  it("a signed-in page does not run it: an account that exists has nothing left to keep", async () => {
    const { env } = githubSetup();
    const me = await signedIn(env, "ada@example.com");
    expect((await call(env, "POST", "/api/account/projects", { body: { name: "Shop" }, cookie: me.cookie })).status).toBe(201);
    for (const path of ["/account", "/account/get-started", "/account/billing", "/account/new", "/account/github", "/account/report"]) {
      const p = await pageOf(env, path, { cookie: me.cookie });
      expect(p.html, path).not.toContain('"gc.src"');
    }
  });
});
