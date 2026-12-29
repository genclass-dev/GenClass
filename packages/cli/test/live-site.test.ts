// Why an installed app's dashboard is empty (src/live-site.mjs), and which app a fresh project is (src/actions.mjs appFor).
import { describe, expect, it } from "vitest";
import { appFor } from "../src/actions.mjs";
import { lookAtSite, mayConnect, publicUrl, siteOf, siteWords } from "../src/live-site.mjs";
import { TOKEN } from "./helpers.js";

const OTHER = "gc_ZZZZZZZZZZZZZZZZZZZZZZ";
/** A site: path -> body, and the page's headers. */
function web(files: Record<string, string>, headers: Record<string, string> = {}) {
  const asked: string[] = [];
  const fetchFn = (async (u: string | URL) => {
    asked.push(String(u));
    const body = files[new URL(String(u)).pathname];
    return new Response(body ?? "", { status: body === undefined ? 404 : 200, headers });
  }) as unknown as typeof fetch;
  return { asked, fetchFn };
}
const look = (files: Record<string, string>, headers?: Record<string, string>) => lookAtSite(publicUrl("shop.example.com")!, TOKEN, { fetchFn: web(files, headers).fetchFn });

describe("the live site of an app that never sent anything (src/live-site.mjs)", () => {
  it("found by its key, in the page or in a script the page names", async () => {
    expect((await look({ "/": `<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/x.js" data-token="${TOKEN}"></script>` })).found).toBe("here");
    expect((await look({ "/": '<script type="module" src="/assets/app.js"></script>', "/assets/app.js": `GenClass.init({token:"${TOKEN}"})` })).found).toBe("here");
    expect((await look({ "/": '<link rel="modulepreload" href="/assets/v.js">', "/assets/v.js": `"${TOKEN}"` })).found).toBe("here");
  });

  it("another app's key, no key, not there, no answer", async () => {
    expect((await look({ "/": `<script data-token="${OTHER}"></script>` })).found).toBe("other");
    expect((await look({ "/": '<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/x.js"></script>' })).found).toBe("nokey");
    expect(await look({ "/": '<script src="/a.js"></script>', "/a.js": "1" })).toMatchObject({ found: "none", scripts: 1 });
    expect(await look({})).toMatchObject({ found: "unreachable", status: 404 });
    expect((await lookAtSite(publicUrl("shop.example.com")!, TOKEN, { fetchFn: (async () => Promise.reject(new Error("no"))) as never })).found).toBe("unreachable");
  });

  it("the site's own policy can stop it from sending", async () => {
    const page = { "/": `<script data-token="${TOKEN}"></script>` };
    expect((await look(page, { "content-security-policy": "default-src 'self'" })).found).toBe("blocked");
    expect((await look(page, { "content-security-policy": "default-src 'self'; connect-src 'self' https://genclass.dev" })).found).toBe("here");
    expect(mayConnect("script-src 'self'")).toBe(true);
    expect(mayConnect(null)).toBe(true);
    expect(mayConnect("connect-src https:")).toBe(true);
    // two policies: both must allow it
    expect(mayConnect("connect-src *, connect-src 'self'")).toBe(false);
  });

  it("asks only that site's own domain, and never a private or government address", async () => {
    const w = web({ "/": '<script src="https://ads.other.net/t.js"></script><script src="https://static.example.com/a.js"></script>', "/a.js": "1" });
    await lookAtSite(publicUrl("shop.example.com")!, TOKEN, { fetchFn: w.fetchFn });
    expect(w.asked).toEqual(["https://shop.example.com/", "https://static.example.com/a.js"]);
    for (const v of ["localhost:3000", "http://192.168.1.4/", "10.0.0.1", "shop", "My Shop", "", null, "canada.ca", "whitehouse.gov"]) expect(publicUrl(v)).toBeNull();
    expect(siteOf({ app: { name: "https://shop.com/", site: null } })?.host).toBe("shop.com");
    expect(siteOf({ app: { name: "https://shop.com/", site: "https://www.shop.com" } }, "beta.shop.com")?.host).toBe("beta.shop.com");
    expect(siteOf({ app: { name: "Shop", site: null } })).toBeNull();
  });

  it("each answer has its sentence", () => {
    for (const found of ["here", "blocked", "other", "nokey", "none", "unreachable"] as const) expect(siteWords({ found, site: "shop.com", scripts: 1, status: null })).toContain("shop.com");
  });
});

describe("which app of the account a fresh project is (src/actions.mjs appFor)", () => {
  const now = Date.parse("2026-12-20T02:00:00.000Z");
  const p = (name: string, over = {}) => ({ id: name, name, token: TOKEN, created: "2026-12-20T01:30:00.000Z", last_event: null, ...over });

  it("the same name, however it is written", () => {
    expect(appFor("harbour", [p("Harbour")], now)).toMatchObject({ app: { name: "Harbour" }, made: false });
    expect(appFor("my-shop", [p("My Shop"), p("blog")], now).app?.name).toBe("My Shop");
    expect(appFor("shop", [p("Shop"), p("shop")], now).app?.name).toBe("shop");
    // two that could be meant: neither
    expect(appFor("shop", [p("Shop"), p("SHOP")], now).app).toBeNull();
    expect(appFor("shop", [p("Shop", { shared: true })], now).app).toBeNull();
  });

  it("the one app named on genclass.dev today that still waits for its install", () => {
    const site = p("https://harbour.example.dev", { installed: false });
    expect(appFor("boats-web", [site], now)).toMatchObject({ app: { name: site.name }, made: true });
    // installed already (it is another project's), seen already, older than a day, or two of them: a new app, as before
    for (const list of [[{ ...site, installed: true }], [{ ...site, last_event: "2026-12-20T01:40:00.000Z" }], [{ ...site, created: "2026-12-18T00:00:00.000Z" }], [site, p("other", { installed: false })]]) expect(appFor("boats-web", list, now).app).toBeNull();
    // a server that does not say whether it was installed: never guessed
    expect(appFor("boats-web", [p("https://harbour.example.dev")], now).app).toBeNull();
  });
});
