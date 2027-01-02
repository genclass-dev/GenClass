// GenClass for Shopify (src/shopify/*) through the collector's own request handler: session tokens, the first open
// (token exchange, the store's app, the metafield), the pages, the API, webhooks, the store's products, the framed
// dashboard without a way to GenClass's own site, and the runtime mirror. Shopify is a fake: token exchange and GraphQL answer from here.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { Window } from "happy-dom";
import { handle } from "../src/collector.js";
import { signSessionToken, verifySessionToken, cleanShop } from "../src/shopify/session.js";
import { CONFIG_PIN, readSettings, runtimeConfig, SHOPIFY_RUNTIME, SHOPIFY_RUNTIME_SRI } from "../src/shopify/store.js";
import { productCounts, productHandle, productsQuery, readsProducts } from "../src/shopify/products.js";
import { EARLIER_RUNTIMES, CODE_ONLY, OUTSIDE } from "../src/shopify/routes.js";
import { shopifyLines } from "../src/connect-ways.js";
import { call, ORIGIN, sendBatch, setup, signedIn, now, resetClock, advance, detection, type Fetch } from "./account-helpers.js";
import { APP, KEY, SECRET, SHOP, api, claims, fakeShopify, open, product, tokenFor, type FakeShopify } from "./shopify-helpers.js";

function signed(body: unknown, secret = SECRET) {
  const raw = JSON.stringify(body);
  return { raw, hmac: createHmac("sha256", secret).update(raw).digest("base64") };
}

async function webhook(env: any, topic: string, body: unknown, o: { secret?: string; shop?: string } = {}) {
  const w = signed(body, o.secret);
  return handle(
    new Request(`${ORIGIN}/shopify/webhooks`, { method: "POST", body: w.raw, headers: { "content-type": "application/json", "x-shopify-hmac-sha256": w.hmac, "x-shopify-topic": topic, "x-shopify-shop-domain": o.shop ?? SHOP } }),
    env,
    { now },
  );
}

describe("GenClass for Shopify (src/shopify): session tokens", () => {
  beforeEach(() => resetClock());
  const app = { key: KEY, secret: SECRET, handle: "genclass" };

  it("accepts Shopify's token and takes the store from dest", async () => {
    expect(await verifySessionToken(await tokenFor(), app, now())).toEqual({ shop: SHOP, user: "42" });
  });

  it("refuses another secret, another app, an old token, a foreign issuer and a store that is not *.myshopify.com", async () => {
    expect(await verifySessionToken(await tokenFor(SHOP, {}, "other"), app, now())).toBeNull();
    expect(await verifySessionToken(await tokenFor(SHOP, { aud: "someone-else" }), app, now())).toBeNull();
    expect(await verifySessionToken(await tokenFor(SHOP, { exp: Math.floor(now().getTime() / 1000) - 30 }), app, now())).toBeNull();
    expect(await verifySessionToken(await tokenFor(SHOP, { iss: "https://evil.myshopify.com/admin" }), app, now())).toBeNull();
    expect(await verifySessionToken(await signSessionToken({ ...claims(), dest: "https://evil.example", iss: "https://evil.example/admin" }, SECRET), app, now())).toBeNull();
    expect(await verifySessionToken("not.a.jwt", app, now())).toBeNull();
    expect(cleanShop("ACME.myshopify.com")).toBe("acme.myshopify.com");
    expect(cleanShop("acme.myshopify.com.evil.com")).toBeNull();
  });
});

describe("GenClass for Shopify (src/shopify): install and the admin pages", () => {
  beforeEach(() => resetClock());

  it("says it is not set up without the app's credentials", async () => {
    const w = setup();
    expect((await call(w.env, "GET", "/shopify")).status).toBe(503);
    expect((await call(w.env, "POST", "/shopify/webhooks", { body: {} })).status).toBe(503);
  });

  it("makes the store's GenClass app on the first open: token exchange, the app, the metafield, framed by this store only", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    const r = await open(w.env, sh);
    expect(r.status).toBe(200);
    // the token exchange asked for an expiring offline token
    expect(sh.exchanges).toHaveLength(1);
    expect(Object.fromEntries(sh.exchanges[0]!)).toMatchObject({
      client_id: KEY,
      client_secret: SECRET,
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1",
    });
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain(`frame-ancestors https://${SHOP} https://admin.shopify.com`);
    expect(r.headers.get("x-frame-options")).toBeNull();
    const html = await r.text();
    // App Bridge is the first script
    expect(html.indexOf("app-bridge.js")).toBeLessThan(html.indexOf("<script", html.indexOf("app-bridge.js") + 1));
    expect(html.indexOf("<script")).toBe(html.indexOf('<script nonce="') );
    expect(html).toContain(`<meta name="shopify-api-key" content="${KEY}">`);
    expect(html).toContain("Acme Gear");
    // the store's app: an ordinary app with no account, its link sealed
    const rows = w.sql.rows("SELECT * FROM shopify_shops");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.shop).toBe(SHOP);
    expect(String(row.link)).toMatch(/^v1\./);
    expect(String(row.access)).toMatch(/^v1\./);
    expect(String(row.access)).not.toContain("shpat_");
    expect(row.domain).toBe("acmegear.com");
    const p = w.sql.rows("SELECT * FROM projects WHERE token = ?", row.token)[0]!;
    expect(p.name).toBe("Acme Gear");
    expect(p.account_id).toBeNull();
    // the metafield the embed reads: the key, the runtime from GenClass's own mirror with its SRI hash
    expect(sh.metafields).toHaveLength(1);
    const m = sh.metafields[0]!;
    expect(m).toMatchObject({ token: row.token, mode: "heal", visual: "fix", watch: "on", analytics: "on", mask: "off", sri: SHOPIFY_RUNTIME_SRI });
    expect(String(m.src)).toMatch(/^https:\/\/genclass\.dev\/shopify\/cdn\/npm\/@genclass\/runtime@[^/]+\/dist\/genclass\.global\.min\.js$/);
    expect(String(m.ort)).toMatch(/^https:\/\/genclass\.dev\/shopify\/cdn\/npm\/onnxruntime-web@/);
    expect(String(m.model)).toMatch(/^https:\/\/genclass\.dev\/shopify\/cdn\/npm\/@genclass\/runtime-model@/);
    expect(m.endpoint).toBeUndefined();

    // a second open is the same app: no new exchange, no new metafield write
    const again = await open(w.env, sh, "/shopify/settings");
    expect(again.status).toBe(200);
    expect(sh.exchanges).toHaveLength(1);
    expect(sh.metafields).toHaveLength(1);
    expect(w.sql.rows("SELECT * FROM projects")).toHaveLength(1);
  });

  it("opens a page without a token in one step: a page that asks App Bridge for one; App Bridge's own reload is sent on with it", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    // inside the admin without a token (a title bar button, a reload of the frame): the token page, at once
    const b = await call(w.env, "GET", `/shopify/dashboard?embedded=1&shop=${SHOP}&host=abc&view=live`, { origin: null });
    expect(b.status).toBe(200);
    const page = await b.text();
    expect(page).toContain(`<meta name="shopify-api-key" content="${KEY}">`);
    expect(page.indexOf("app-bridge.js")).toBeLessThan(page.indexOf("shopify.idToken()"));
    expect(page).toContain('u.searchParams.set("id_token", t)');
    expect(page).toContain("w-grid");
    expect(b.headers.get("content-security-policy")).toContain(`frame-ancestors https://${SHOP} https://admin.shopify.com`);
    // the Live view's looks like the Live view
    const live = await (await call(w.env, "GET", `/shopify/live?embedded=1&shop=${SHOP}`, { origin: null })).text();
    expect(live).toContain("Opening your live screens");
    // a frame that names no store (the admin's own reload) gets it too
    const framed = await call(w.env, "GET", "/shopify/settings", { origin: null, headers: { "sec-fetch-dest": "iframe" } });
    expect(framed.status).toBe(200);
    expect(await framed.text()).toContain("shopify.idToken()");
    // App Bridge's reload (?shopify-reload) fetches with the token in a header: the answer sends the frame on with it
    const t = await tokenFor(SHOP);
    const rel = await call(w.env, "GET", `/shopify/live?embedded=1&shop=${SHOP}&host=abc`, { origin: null, bearer: t, headers: { "x-shopify-bounce": "1" } });
    expect(rel.status).toBe(200);
    const meta = /content="0;url=([^"]+)"/.exec(await rel.text())![1]!.replace(/&#38;/g, "&");
    const to = new URL(meta, ORIGIN);
    expect(to.pathname).toBe("/shopify/live");
    expect(to.searchParams.get("id_token")).toBe(t);
    expect(to.searchParams.get("host")).toBe("abc");
    // a forged one in that header is not
    const bad = await call(w.env, "GET", `/shopify/live?embedded=1&shop=${SHOP}`, { origin: null, bearer: await tokenFor(SHOP, {}, "wrong"), headers: { "x-shopify-bounce": "1" } });
    expect(await bad.text()).not.toContain("http-equiv");
    // the old bounce page still loads App Bridge, for links made before
    const bounce = await call(w.env, "GET", `/shopify/bounce?shop=${SHOP}&shopify-reload=%2Fshopify`, { origin: null });
    expect(await bounce.text()).toContain(`data-api-key="${KEY}"`);
    const out = await call(w.env, "GET", `/shopify?shop=${SHOP}`, { origin: null });
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe("https://admin.shopify.com/store/acme-gear/apps/genclass");
    const land = await call(w.env, "GET", "/shopify", { origin: null });
    expect(land.status).toBe(200);
    expect(await land.text()).toContain("GenClass for Shopify");
    // a forged token is not a store
    const forged = await open(w.env, sh, "/shopify", SHOP, await tokenFor(SHOP, {}, "wrong"));
    expect(forged.status).toBe(200);
    expect(await forged.text()).toContain("shopify.idToken()");
    expect(sh.exchanges).toHaveLength(0);
  });

  it("says so in the admin when Shopify refuses the token exchange", async () => {
    const w = setup(APP);
    const r = await open(w.env, fakeShopify({ deny: true }));
    expect(r.status).toBe(500);
    expect(await r.text()).toContain("Shopify did not let GenClass into this store");
    expect(w.sql.rows("SELECT * FROM shopify_shops")).toHaveLength(0);
  });

  it("refreshes an expired offline token with its refresh token", async () => {
    const w = setup(APP);
    const sh = fakeShopify({ expiresIn: 3600 });
    await open(w.env, sh);
    advance(2 * 3600_000);
    const r = await api(w.env, sh, "PUT", "/shopify/api/settings", { mode: "observe" });
    expect(r.status).toBe(200);
    expect(sh.exchanges.map((p) => p.get("grant_type"))).toEqual(["urn:ietf:params:oauth:grant-type:token-exchange", "refresh_token"]);
    expect(sh.exchanges[1]!.get("refresh_token")).toBe("shprt_1");
  });
});

describe("GenClass for Shopify (src/shopify): the API", () => {
  beforeEach(() => resetClock());

  it("needs a session token, then reports the first visit", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    expect((await call(w.env, "GET", "/shopify/api/state", { origin: null })).status).toBe(401);
    expect((await api(w.env, sh, "GET", "/shopify/api/state")).status).toBe(401); // not opened yet
    await open(w.env, sh);
    let s = (await (await api(w.env, sh, "GET", "/shopify/api/state")).json()) as any;
    expect(s).toMatchObject({ ok: true, firstEvent: null, name: "Acme Gear", domain: "acmegear.com", linked: true });
    const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
    await sendBatch(w.env, token, detection("duplicate", "/cart"));
    s = (await (await api(w.env, sh, "GET", "/shopify/api/state")).json()) as any;
    expect(s.firstEvent).toBeTruthy();
    // another store's token reads nothing of this one
    expect((await api(w.env, sh, "GET", "/shopify/api/state", undefined, "other.myshopify.com")).status).toBe(401);
  });

  it("saves the settings and rewrites the metafield", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    await open(w.env, sh);
    const r = await api(w.env, sh, "PUT", "/shopify/api/settings", { mode: "observe", watch: false, mask: true, junk: 1 });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).pushed).toBe(true);
    expect(sh.metafields.at(-1)).toMatchObject({ mode: "observe", visual: "on", watch: "off", analytics: "on", mask: "on" });
    expect(readSettings(w.sql.rows("SELECT settings FROM shopify_shops")[0]!.settings)).toEqual({ mode: "observe", visual: true, watch: false, analytics: true, mask: true });
    expect((await api(w.env, sh, "PUT", "/shopify/api/settings", "nope")).status).toBe(400);
  });

  // Written out on purpose, not read from the pin: moving stores to another runtime has to change this test too.
  it("keeps every store on 1.0.0: a new one, one that opens the app and one that saves its settings", async () => {
    const at = "/@genclass/runtime@1.0.0/dist/genclass.global.min.js";
    const w = setup(APP);
    const sh = fakeShopify();
    // a new store
    await open(w.env, sh);
    expect(sh.metafields).toHaveLength(1);
    expect(sh.metafields[0]).toMatchObject({ runtime: "1.0.0", mode: "heal" });
    expect(String(sh.metafields[0]!.src)).toContain(at);
    expect(w.sql.rows("SELECT pushed FROM shopify_shops")[0]!.pushed).toBe(CONFIG_PIN);
    // it opens the app again: nothing is written
    await open(w.env, sh, "/shopify/settings");
    expect((await api(w.env, sh, "GET", "/shopify/api/state")).status).toBe(200);
    expect(sh.metafields).toHaveLength(1);
    // it saves its settings: the same runtime, with the hash of the same file
    expect((await api(w.env, sh, "PUT", "/shopify/api/settings", { mode: "guard" })).status).toBe(200);
    expect(sh.metafields).toHaveLength(2);
    expect(sh.metafields[1]).toMatchObject({ runtime: "1.0.0", mode: "guard", sri: SHOPIFY_RUNTIME_SRI });
    expect(String(sh.metafields[1]!.src)).toContain(at);
    // the lines a store pastes by hand
    expect(shopifyLines("gc_x")).toContain('src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0"');
  });

  it("reads settings defensively and writes the runtime's attributes", () => {
    expect(readSettings("{bad")).toEqual({ mode: "heal", visual: true, watch: true, analytics: true, mask: false });
    expect(readSettings({ mode: "chaos", visual: "yes" })).toEqual({ mode: "heal", visual: true, watch: true, analytics: true, mask: false });
    const c = runtimeConfig("gc_x", { mode: "guard", visual: false, watch: true, analytics: false, mask: false }, "http://127.0.0.1:8787");
    expect(c).toMatchObject({ mode: "guard", visual: "off", analytics: "off", endpoint: "http://127.0.0.1:8787/api/v1/events" });
  });
});

describe("GenClass for Shopify (src/shopify): webhooks", () => {
  beforeEach(() => resetClock());

  it("refuses a bad signature and anything that is not a JSON object", async () => {
    const w = setup(APP);
    expect((await webhook(w.env, "app/uninstalled", { shop_domain: SHOP }, { secret: "wrong" })).status).toBe(401);
    const raw = "[1]";
    const hmac = createHmac("sha256", SECRET).update(raw).digest("base64");
    const r = await handle(new Request(`${ORIGIN}/shopify/webhooks`, { method: "POST", body: raw, headers: { "x-shopify-hmac-sha256": hmac, "x-shopify-topic": "app/uninstalled" } }), w.env, { now });
    expect(r.status).toBe(401);
  });

  it("drops the tokens on uninstall, keeps the app for a reinstall, and deletes it all on shop/redact", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    await open(w.env, sh);
    const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
    await sendBatch(w.env, token, detection());
    const batch = {
      schema: "genclass-ingest/1",
      source: "node",
      errors: [{ type: "TypeError", message: "x", level: "error", ts: now().getTime() }],
      logs: [{ ts: now().getTime(), level: "error", body: "order failed" }],
      metrics: [{ name: "orders", type: "counter", value: 1, ts: now().getTime() }],
      checkins: [{ slug: "nightly", status: "ok", ts: now().getTime() }],
    };
    expect((await handle(new Request("https://genclass.dev/v1/ingest", { method: "POST", body: JSON.stringify(batch), headers: { authorization: `Bearer ${token}` } }), w.env, { now })).status).toBe(202);
    /** Every table that still holds a row under the store's project key, whichever migration made it. */
    const holding = () =>
      w.sql
        .rows("SELECT m.name AS name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'token' WHERE m.type = 'table'")
        .map((r) => String(r.name))
        .filter((t) => w.sql.rows(`SELECT 1 AS x FROM "${t}" WHERE token = ? LIMIT 1`, token).length > 0);
    expect(holding()).toEqual(expect.arrayContaining(["issues", "logs", "monitors", "projects"]));
    expect((await webhook(w.env, "app/uninstalled", { id: 1, myshopify_domain: SHOP })).status).toBe(200);
    let row = w.sql.rows("SELECT * FROM shopify_shops")[0]!;
    expect(row.access).toBeNull();
    expect(row.refresh).toBeNull();
    expect(row.uninstalled).toBeTruthy();
    // a reinstall is the same app
    await open(w.env, sh);
    row = w.sql.rows("SELECT * FROM shopify_shops")[0]!;
    expect(row.token).toBe(token);
    expect(row.uninstalled).toBeNull();
    expect(sh.exchanges).toHaveLength(2);
    // the compliance topics answer 200; customers/* have nothing to delete
    expect((await webhook(w.env, "customers/data_request", { shop_domain: SHOP, customer: { id: 1 } })).status).toBe(200);
    expect((await webhook(w.env, "customers/redact", { shop_domain: SHOP, customer: { id: 1 } })).status).toBe(200);
    expect(w.sql.rows("SELECT * FROM projects WHERE token = ?", token)).toHaveLength(1);
    expect((await webhook(w.env, "shop/redact", { shop_domain: SHOP })).status).toBe(200);
    expect(w.sql.rows("SELECT * FROM shopify_shops")).toHaveLength(0);
    expect(w.sql.rows("SELECT * FROM projects WHERE token = ?", token)).toHaveLength(0);
    expect(w.sql.rows("SELECT * FROM daily WHERE token = ?", token)).toHaveLength(0);
    expect(holding()).toEqual([]);
  });

  it("takes the store's counts of Cluks along on shop/redact, whether or not its app stays", async () => {
    for (const held of [false, true]) {
      const w = setup(APP);
      const sh = fakeShopify();
      await open(w.env, sh);
      const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
      if (held) w.sql.db.prepare("UPDATE projects SET account_id = ?, id = COALESCE(id, 'aaaaaaaaaaaaaaaa') WHERE token = ?").run((await signedIn(w.env)).account.id, token);
      const count = (id: string) => w.sql.db.prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, 1)").run(id, now().toISOString().slice(0, 10));
      for (const id of [`cluks:shop:${SHOP}`, `insights:shop:${SHOP}`, "cluks:shop:other.myshopify.com", `insights-run:${token}`, `insights-wait:${token}`, `insights-tries:${token}`]) count(id);
      await webhook(w.env, "shop/redact", { shop_domain: SHOP });
      const left = w.sql.rows("SELECT account_id FROM suggest_usage ORDER BY account_id").map((r) => r.account_id);
      expect(left).toEqual(held ? ["cluks:shop:other.myshopify.com", `insights-run:${token}`, `insights-tries:${token}`, `insights-wait:${token}`] : ["cluks:shop:other.myshopify.com"]);
      // asked again with the store's row gone already: the counts still go
      count(`cluks:shop:${SHOP}`);
      await webhook(w.env, "shop/redact", { shop_domain: SHOP });
      expect(w.sql.rows("SELECT account_id FROM suggest_usage WHERE account_id = ?", `cluks:shop:${SHOP}`)).toEqual([]);
    }
  });

  it("keeps an app that a GenClass account holds on shop/redact", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    await open(w.env, sh);
    const a = await signedIn(w.env);
    const token = String(w.sql.rows("SELECT token FROM shopify_shops")[0]!.token);
    w.sql.db.prepare("UPDATE projects SET account_id = ?, id = COALESCE(id, 'aaaaaaaaaaaaaaaa') WHERE token = ?").run(a.account.id, token);
    await webhook(w.env, "shop/redact", { shop_domain: SHOP });
    expect(w.sql.rows("SELECT * FROM shopify_shops")).toHaveLength(0);
    expect(w.sql.rows("SELECT * FROM projects WHERE token = ?", token)).toHaveLength(1);
  });
});

describe("GenClass for Shopify (src/shopify/products.ts): the store's products", () => {
  beforeEach(() => resetClock());

  /** Counts for the store's app as the collector keeps them, on the day the fake clock says. */
  function count(w: ReturnType<typeof setup>, metric: string, key: string, n: number, daysAgo = 0) {
    const day = new Date(now().getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    w.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES ((SELECT token FROM shopify_shops), ?, ?, ?, ?)").run(day, metric, key, n);
  }

  it("reads the handle from every kind of product page, and none from the rest", () => {
    expect(["/products/blue-hat", "/fr/products/blue-hat", "/en-ca/products/Blue-Hat/", "/collections/hats/products/blue-hat", "/fr/collections/hats/products/blue-hat"].map(productHandle)).toEqual(Array(5).fill("blue-hat"));
    expect(["/products", "/products/:id", "/cart", "/blogs/products/x/y", "/products/a/b", "/products/%E0%A4%A", "/products/a%20b"].map(productHandle)).toEqual(Array(7).fill(null));
    expect(["read_products", "read_orders,read_products", "write_products"].map(readsProducts)).toEqual([true, true, true]);
    expect(["", null, "read_product_listings"].map(readsProducts)).toEqual([false, false, false]);
  });

  it("lists them from Shopify with the last 7 days on each page: problems first, then the most opened, then the newest", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    // the hat is older than every product the newest-first list holds: it is there because shoppers opened it
    sh.products = [product(1, "wool-scarf", { totalInventory: 0 }), product(2, "gift-card", { isGiftCard: true, totalInventory: 0, featuredMedia: null }), ...Array.from({ length: 12 }, (_, i) => product(20 + i, `mug-${"abcdefghijkl"[i]}`)), product(3, "blue-hat"), product(4, "old-boots", { status: "ARCHIVED" })];
    await open(w.env, sh);
    count(w, "page_route", "/products/blue-hat", 30);
    count(w, "page_route", "/fr/collections/hats/products/blue-hat", 10, 6);
    count(w, "page_route", "/products/blue-hat", 500, 7); // a day too old
    count(w, "detect_route", "/products/blue-hat", 2);
    count(w, "check_issue", "text-cut\t/products/blue-hat", 1);
    count(w, "page_route", "/products/wool-scarf", 90);
    count(w, "page_route", "/products/old-boots", 5);
    count(w, "page_route", "/cart", 40);
    const r = await api(w.env, sh, "GET", "/shopify/api/products");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const j = (await r.json()) as any;
    expect(j).toMatchObject({ ok: true, access: true, total: 15 });
    expect(j.products).toHaveLength(8);
    expect(j.products[0]).toEqual({ id: "3", title: "Blue Hat", handle: "blue-hat", image: "https://cdn.shopify.com/s/files/1/3.png?v=1", price: { amount: "49.95", currency: "CAD" }, stock: 5, loads: 40, problems: 3 });
    expect(j.products[1]).toMatchObject({ handle: "wool-scarf", stock: 0, loads: 90, problems: 0 });
    expect(j.products[2]).toMatchObject({ handle: "gift-card", image: null, stock: null, loads: 0 });
    expect(j.products.map((p: any) => p.handle)).not.toContain("old-boots");
    // the handles came from storefront addresses: they are variables, never query text
    expect(sh.asked[0]).toEqual({ n: 12, h0: "blue-hat", h1: "wool-scarf", h2: "old-boots" });
    expect(sh.queries.at(-1)).toBe(productsQuery(3));
    expect(productsQuery(3)).not.toContain("blue-hat");
  });

  it("says it cannot tell a product's page apart when its address holds a code, instead of saying nobody came", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    sh.products = [product(1, "the-3p-fulfilled-snowboard")];
    await open(w.env, sh);
    count(w, "page_route", "/products/:id", 12);
    const j = (await (await api(w.env, sh, "GET", "/shopify/api/products")).json()) as any;
    expect(j.products[0]).toMatchObject({ handle: "the-3p-fulfilled-snowboard", loads: null, problems: null });
  });

  it("stores no product, and needs the store's own session", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    sh.products = [product(1, "secret-prototype")];
    await open(w.env, sh);
    await api(w.env, sh, "GET", "/shopify/api/products");
    const tables = w.sql.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => String(t.name));
    for (const t of tables) expect([t, JSON.stringify(w.sql.rows(`SELECT * FROM "${t}"`)).includes("secret-prototype")]).toEqual([t, false]);
    expect((await call(w.env, "GET", "/shopify/api/products", { fetch: sh.fetch, origin: null })).status).toBe(401);
    expect((await api(w.env, sh, "POST", "/shopify/api/products", {})).status).toBe(405);
  });

  it("a store that installed before the app read products: says so, then gets a new token with the scope once it is approved", async () => {
    const w = setup(APP);
    const before = fakeShopify({ scope: "" });
    await open(w.env, before);
    expect(await (await api(w.env, before, "GET", "/shopify/api/products")).json()).toMatchObject({ ok: true, access: false, products: [] });
    // approved in Shopify: the next open exchanges the session token again, the one after does not
    const sh = fakeShopify();
    sh.products = [product(1, "blue-hat")];
    await open(w.env, sh);
    expect(sh.exchanges).toHaveLength(1);
    expect(w.sql.rows("SELECT scopes FROM shopify_shops")[0]!.scopes).toBe("read_products");
    expect(((await (await api(w.env, sh, "GET", "/shopify/api/products")).json()) as any).products).toHaveLength(1);
    await open(w.env, sh);
    expect(sh.exchanges).toHaveLength(1);
  });

  it("opens with the token it has when Shopify refuses the new one", async () => {
    const w = setup(APP);
    await open(w.env, fakeShopify({ scope: "" }));
    const down = fakeShopify({ scope: "", deny: true });
    expect((await open(w.env, down)).status).toBe(200);
    expect(down.exchanges).toHaveLength(1);
  });

  it("answers 502 when Shopify fails, and counts nothing for a store with no visits", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    await open(w.env, sh);
    const down = { ...sh, fetch: async () => new Response("", { status: 503 }) } as FakeShopify;
    expect((await api(w.env, down, "GET", "/shopify/api/products")).status).toBe(502);
    expect((await productCounts(w.env.DB as any, "gc_nobody", now())).size).toBe(0);
  });
});

describe("GenClass for Shopify (src/shopify): nothing in the app leads to GenClass's own site or plans", () => {
  beforeEach(() => resetClock());

  it("offers no GenClass account, no plan and no price on any page of the app", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    for (const path of ["/shopify", "/shopify/live", "/shopify/dashboard", "/shopify/settings", "/shopify/plan"]) {
      const html = await (await open(w.env, sh, path)).text();
      for (const word of ["GenClass account", "/account", "/signup", "/login", "/pricing", "/hunt", "Solo Dev", "Startup", "free trial", "Upgrade", "US$", "Plan page", "Stripe"]) expect([path, word, html.includes(word)]).toEqual([path, word, false]);
      expect([path, /https:\/\/(www\.)?genclass\.(dev|ai)/.test(html)]).toEqual([path, false]);
    }
  });

  it("has no route that adds the store to an account any more", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    await open(w.env, sh);
    expect((await api(w.env, sh, "POST", "/shopify/api/connect")).status).toBe(404);
    const a = await signedIn(w.env);
    const code = "a".repeat(24);
    expect((await call(w.env, "POST", `/api/account/shopify/${code}`, { cookie: a.cookie, body: {} })).status).toBe(404);
    expect((await call(w.env, "GET", `/account/shopify/${code}`, { cookie: a.cookie, origin: null })).status).toBe(404);
  });
});

describe("GenClass for Shopify (src/shopify): the framed dashboard and the runtime mirror", () => {
  beforeEach(() => resetClock());
  afterEach(() => resetClock());

  async function storeWithSecret() {
    const w = setup(APP);
    const sh = fakeShopify();
    const page = await (await open(w.env, sh)).text();
    const secret = /"secret":"([A-Za-z0-9]{32})"/.exec(page)![1]!;
    return { w, sh, secret };
  }

  it("lets this store's admin frame its own dashboard, and nothing else changes", async () => {
    const { w, sh, secret } = await storeWithSecret();
    // with data: a dashboard that still waits for its first visit opens no tour anywhere
    await sendBatch(w.env, (w.sql.db.prepare("SELECT token FROM projects").get() as { token: string }).token, detection());
    const framed = await call(w.env, "GET", `/dashboard/${secret}?embed=shopify`, { origin: null });
    expect(framed.status).toBe(200);
    expect(framed.headers.get("x-frame-options")).toBeNull();
    expect(framed.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' https://${SHOP} https://admin.shopify.com`);
    const html = await framed.text();
    expect(html).toContain('a.target="_blank"');
    // every link to GenClass's own site, where plans are paid through Stripe, is hidden in the frame, and what is left
    // is the dashboard itself, the support address and the store
    const css = OUTSIDE.join(",");
    expect(html).toContain(`${css}{display:none!important}`);
    const doc = new Window().document;
    doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "");
    const links = [...doc.querySelectorAll("a[href]")];
    expect(links.filter((a) => a.matches(css)).length).toBeGreaterThan(5);
    const left = [...new Set(links.filter((a) => !a.matches(css) && !a.closest(CODE_ONLY.join(","))).map((a) => a.getAttribute("href")!))].filter((h) => !h.startsWith("#"));
    expect(left.sort()).toEqual(["https://acmegear.com/", "mailto:support@genclass.dev"]);
    // the app's Home welcomes the store: the dashboard's own tour does not open by itself in the frame
    expect(html).not.toContain("data-tour-auto=");
    // the same link without embed=shopify, and the dashboard page in Shopify
    const plain = await call(w.env, "GET", `/dashboard/${secret}`, { origin: null });
    expect(await plain.clone().text()).toContain("data-tour-auto=");
    expect(plain.headers.get("x-frame-options")).toBe("DENY");
    expect(plain.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const dash = await (await open(w.env, sh, "/shopify/dashboard")).text();
    expect(dash).toContain(`data-src="/dashboard/${secret}?embed=shopify"`);
    // another app's private link is never framable
    const other = (await (await call(w.env, "POST", "/api/projects", { body: { name: "Other" } })).json()) as any;
    const o = await call(w.env, "GET", `${new URL(other.dashboardUrl).pathname}?embed=shopify`, { origin: null });
    expect(o.headers.get("x-frame-options")).toBe("DENY");
    // the empty document recordings are rebuilt in may sit under the admin
    const frame = await call(w.env, "GET", "/dashboard-frame", { origin: null });
    expect(frame.headers.get("content-security-policy")).toMatch(/frame-ancestors 'self' https:\/\/admin\.shopify\.com https:\/\/\*\.myshopify\.com$/);
  });

  it("shows a store owner the Shopify setup and nothing meant for a coding agent", async () => {
    const { w, secret } = await storeWithSecret();
    const token = (w.sql.db.prepare("SELECT token FROM projects").get() as { token: string }).token;
    const seen = async (query: string) => {
      const html = await (await call(w.env, "GET", `/dashboard/${secret}${query}`, { origin: null })).text();
      const doc = new Window().document;
      doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "");
      if (query) for (const e of [...doc.querySelectorAll([...CODE_ONLY, ...OUTSIDE].join(","))]) e.remove();
      return { html, doc, text: doc.body.textContent!.replace(/\s+/g, " ") };
    };
    const CODE = /coding agent|claude|cursor|codex|\bMCP\b|closed loop|\bnpx\b|\bnpm\b|terminal|script tag|api key|project key|\bDSN\b|copy prompt|markdown/i;
    // before the first visit: turn it on in the theme, open the store
    const waiting = await seen("?embed=shopify");
    expect(waiting.text).not.toMatch(CODE);
    expect(waiting.text).toContain("Turn on GenClass in your theme");
    expect(waiting.doc.querySelector('#nodata [data-shop="activate"]')!.textContent).toBe("Turn on GenClass");
    expect(waiting.doc.querySelector('#nodata a[target="_blank"]')!.getAttribute("href")).toMatch(/^https:\/\/[a-z0-9.-]+\/$/);
    // the ids the dashboard's script writes to are still there
    for (const id of ["nodata", "wz-wait", "wz-wt", "ixsetup", "ixold", "content"]) expect([id, waiting.doc.querySelectorAll(`#${id}`).length]).toEqual([id, 1]);
    // with visits, too
    await sendBatch(w.env, token, detection());
    const on = await seen("?embed=shopify");
    expect(on.text).not.toMatch(CODE);
    expect(on.html).toContain(CODE_ONLY.join(","));
    // the buttons the dashboard's script makes for a prompt carry the mark the frame hides
    expect(on.html.match(/"Copy prompt"\); b\.type = "button";\s+b\.setAttribute\("data-agent", ""\)/g)!.length).toBe(3);
    // the same dashboard outside Shopify keeps its own setup
    expect((await seen("")).text).toMatch(/Copy prompt/);
  });

  it("goes on serving the runtime a store's theme still asks for after the pin moves on", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    // 0.3.0 is what every store's metafield named until 2026-12-23, 0.3.5 until GenClass 1; only opening the app there rewrites it
    for (const v of new Set(["0.3.0", "0.3.5", ...EARLIER_RUNTIMES])) {
      const old = await call(w.env, "GET", `/shopify/cdn/npm/@genclass/runtime@${v}/dist/genclass.global.min.js`, { fetch: sh.fetch, origin: null });
      expect([v, old.status]).toEqual([v, 200]);
      expect(await old.text()).toBe("console.log('genclass')");
    }
    expect(EARLIER_RUNTIMES).not.toContain(SHOPIFY_RUNTIME);
    expect(String(runtimeConfig("gc_x", readSettings({}), ORIGIN).src)).toContain(`@genclass/runtime@${SHOPIFY_RUNTIME}/dist/`);
  });

  it("mirrors only the pinned runtime, model and onnxruntime-web files, with open CORS", async () => {
    const w = setup(APP);
    const sh = fakeShopify();
    const m = runtimeConfig("gc_x", readSettings({}), ORIGIN);
    const src = new URL(String(m.src)).pathname;
    const ok = await call(w.env, "GET", src, { fetch: sh.fetch, origin: null });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe("*");
    expect(ok.headers.get("cache-control")).toContain("immutable");
    expect(await ok.text()).toBe("console.log('genclass')");
    expect(sh.cdn).toEqual([src.replace("/shopify/cdn", "")]);
    const wasm = await call(w.env, "GET", `${new URL(String(m.ort)).pathname}ort-wasm-simd-threaded.wasm`, { fetch: sh.fetch, origin: null });
    expect(wasm.status).toBe(200);
    for (const bad of [
      "/shopify/cdn/npm/@genclass/runtime@0.0.1/dist/genclass.global.min.js",
      "/shopify/cdn/npm/left-pad@1.0.0/index.js",
      `${src.replace("genclass.global.min.js", "")}../../package.json`,
      "/shopify/cdn/npm/onnxruntime-web@1.30.0/dist/",
    ]) {
      expect((await call(w.env, "GET", bad, { fetch: sh.fetch, origin: null })).status).toBe(404);
    }
    expect(sh.cdn).toHaveLength(2);
    // it works on a collector without the Shopify app set up too
    const bare = setup();
    expect((await call(bare.env, "GET", src, { fetch: sh.fetch, origin: null })).status).toBe(200);
  });
});
