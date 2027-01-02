// A Shopify store set up by hand, until GenClass for Shopify is listed (the owner, 2026-12-21: "a proper onboarding
// user facing for shopify stores right now temporarily as we get our app approved"): genclass.dev/shopify starts it,
// /account/new?via=shopify makes the store's app, and the app's card and Connect window give the two theme lines with
// that app's own key (src/connect-ways.ts shopifyLines). The first line keeps Shopify's own background calls out
// (requests.ignore, checked here with the runtime's own matcher), so they never show as the store's problems.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { connectWays, SHOPIFY_IGNORE, shopifyLines, WAYS_JS } from "../src/connect-ways.js";
import { COPY_JS } from "../src/studio.js";
import { safeNext } from "../src/auth.js";
import { compileMatchers } from "../../packages/runtime/src/util/match.js";
import { call, ORIGIN, resetClock, setup, signedIn } from "./account-helpers.js";
import { APP } from "./shopify-helpers.js";

const TOKEN = "gc_TestToken0123456789abc";
const STORE = "https://acme-gear.myshopify.com";

describe("Shopify stores by hand: the two theme lines", () => {
  it("carry the app's own key, what the Shopify app turns on, and the ignore list before the script", () => {
    const [cfg, tag] = shopifyLines(TOKEN).split("\n");
    expect(cfg).toBe(
      '<script>window.GENCLASS_CONFIG=Object.assign(window.GENCLASS_CONFIG||{},{requests:{ignore:["https://*.shopifysvc.com/*","/.well-known/shopify/","/api/collect"]}});</script>',
    );
    expect(tag).toBe(
      `<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0" data-token="${TOKEN}" data-mode="heal" data-visual="fix" data-watch="on" data-analytics="on" defer></script>`,
    );
  });

  it("the first line sets the ignore list and keeps a config the theme already has", async () => {
    const win = new Window({ url: `${STORE}/` });
    (win as any).GENCLASS_CONFIG = { mode: "observe" };
    const code = /<script>(.*)<\/script>/.exec(shopifyLines(TOKEN).split("\n")[0]!)![1]!;
    new Function("window", code)(win);
    expect((win as any).GENCLASS_CONFIG).toEqual({ mode: "observe", requests: { ignore: SHOPIFY_IGNORE } });
    await win.happyDOM.close();
  });

  it("the runtime's own matcher skips Shopify's background calls and still watches the store's requests", () => {
    const m = compileMatchers(SHOPIFY_IGNORE, "nomatch", true);
    const skip = (url: string, method = "POST") => !!m.match({ url, method, channel: "fetch" });
    for (const u of [
      "https://otlp-http-production.shopifysvc.com/v1/metrics",
      "https://otlp-http-production.shopifysvc.com/v1/logs",
      "https://monorail-edge.shopifysvc.com/v1/produce",
      "https://error-analytics-sessions-production.shopifysvc.com/observeonly",
      `${STORE}/.well-known/shopify/monorail/unstable/produce_batch`,
      `${STORE}/.well-known/shopify/fec/produce`,
      `${STORE}/api/collect`,
    ])
      expect(skip(u), u).toBe(true);
    for (const u of [
      `${STORE}/cart/add.js`,
      `${STORE}/cart.js`,
      `${STORE}/cart/change.js`,
      `${STORE}/search/suggest?q=snow`,
      `${STORE}/recommendations/products?product_id=1`,
      `${STORE}/api/2026-01/graphql.json`,
      `${STORE}/products/hydrogen?section_id=main`,
      `${STORE}/checkout`,
    ])
      expect(skip(u), u).toBe(false);
  });
});

describe("Shopify stores by hand: the app's card and Connect window", () => {
  it("the card has a Shopify way: copy the lines, open theme.liquid in Shopify, paste above </head> and save", () => {
    const html = connectWays({ token: TOKEN, name: "Acme Gear", appId: "0123456789abcdef", install: null });
    expect(html).toContain('id="wz-t-shop" aria-controls="wz-p-shop" aria-selected="false" tabindex="-1"><b>A Shopify store</b><span>Two lines in your theme</span>');
    const panel = html.slice(html.indexOf('id="wz-p-shop"'));
    expect(panel).toContain("<h3>Copy your two lines</h3><span>Your key is already in them.</span>");
    expect(panel).toContain(`data-token=&#34;${TOKEN}&#34;`);
    expect(panel).toContain('data-target="wz-shop" data-shp-done aria-label="Copy the lines for your Shopify theme">');
    expect(panel).toContain("<span data-say>Copy lines</span></button>");
    expect(panel).toContain(
      '<a class="shp-btn go" href="https://admin.shopify.com/themes/current?key=layout/theme.liquid" target="_blank" rel="noopener" data-shp-done>Open theme.liquid in Shopify',
    );
    expect(panel).toContain("find <code>&lt;/head&gt;</code>, paste the lines just above it and press <b>Save</b>. Then open your store once.");
    expect(panel).toContain("Wrong store? In your Shopify admin: Online Store &rsaquo; Themes &rsaquo; &hellip; &rsaquo; Edit code, then layout/theme.liquid.");
    expect(panel).toContain("To turn GenClass off, delete the lines and save.");
    // the key stands out in the lines shown
    expect(panel).toContain(`<span class="a"><span class="k">data-token</span>=<span class="tok">&#34;${TOKEN}&#34;</span></span>`);
    // inside the block genclass.dev keeps out of its own recordings (test/self.test.ts)
    expect(html.indexOf("data-genclass-block")).toBeLessThan(html.indexOf('id="wz-p-shop"'));
  });

  it("shows the two lines in full, exactly what Copy lines copies, and nothing caps their height", async () => {
    const win = new Window({ url: `${ORIGIN}/account/apps/0123456789abcdef` });
    const doc = win.document;
    doc.body.innerHTML = connectWays({ token: TOKEN, name: "Acme Gear", appId: "0123456789abcdef", install: null });
    const pre = doc.getElementById("wz-shop")!;
    expect([...pre.children].map((l) => l.textContent)).toEqual(shopifyLines(TOKEN).split("\n"));
    expect(doc.querySelector('#wz-p-shop [data-copy]')!.getAttribute("data-copy")).toBe(shopifyLines(TOKEN));
    await win.happyDOM.close();
    const { WAYS_CSS } = await import("../src/connect-ways.js");
    const rule = /\.shp-code pre\{[^}]*\}/.exec(WAYS_CSS)![0];
    expect(rule).not.toMatch(/max-height|overflow:(auto|scroll|hidden)/);
  });

  it("ticks a step when its button is pressed, and Copied keeps the copy icon", async () => {
    const win = new Window({ url: `${ORIGIN}/account/apps/0123456789abcdef?via=shopify` });
    const doc = win.document;
    doc.body.innerHTML = connectWays({ token: TOKEN, name: "Acme Gear", appId: "0123456789abcdef", install: null });
    new Function("window", "document", WAYS_JS)(win, doc);
    new Function("window", "document", "navigator", COPY_JS + "; window.gcCopy = gcCopy;")(win, doc, { clipboard: { writeText: () => Promise.resolve() } });
    doc.addEventListener("click", (e) => e.preventDefault(), true);
    const steps = [...doc.querySelectorAll(".shp-step")];
    expect(steps.map((s) => s.classList.contains("done"))).toEqual([false, false, false]);
    const copy = doc.querySelector<HTMLElement>("#wz-p-shop [data-copy]")!;
    copy.click();
    (doc.querySelector('#wz-p-shop a.shp-btn') as HTMLElement).click();
    expect(steps.map((s) => s.classList.contains("done"))).toEqual([true, true, false]);
    // the label alone changes: the icon stays
    (win as any).gcCopy(copy, "x", null);
    await new Promise((r) => setTimeout(r, 0));
    expect(copy.querySelector("[data-say]")!.textContent).toBe("Copied");
    expect(copy.querySelector("svg")).not.toBeNull();
    expect(copy.classList.contains("copied")).toBe(true);
    await win.happyDOM.close();
  });

  it("opens on the Shopify way with ?via=shopify, and on the coding agent otherwise", async () => {
    for (const [url, want] of [
      [`${ORIGIN}/account/apps/0123456789abcdef?via=shopify`, "shop"],
      [`${ORIGIN}/account/apps/0123456789abcdef`, "agent"],
    ] as const) {
      const win = new Window({ url });
      const doc = win.document;
      doc.body.innerHTML = connectWays({ token: TOKEN, name: "Acme Gear", appId: "0123456789abcdef", install: null });
      new Function("window", "document", WAYS_JS)(win, doc);
      const on = [...doc.querySelectorAll<HTMLElement>(".wz-way")].filter((b) => b.getAttribute("aria-selected") === "true");
      expect(on.map((b) => b.id)).toEqual([`wz-t-${want}`]);
      expect(doc.getElementById(`wz-p-${want}`)!.hidden).toBe(false);
      await win.happyDOM.close();
    }
  });

  it("an app's dashboard has a Shopify tab in its Connect window, with the app's own lines", async () => {
    resetClock();
    const { env } = setup();
    const { cookie } = await signedIn(env, "ada@example.com");
    const made = (await (await call(env, "POST", "/api/account/projects", { body: { name: "Acme Gear" }, cookie })).json()) as any;
    const html = await (await call(env, "GET", `/account/apps/${made.project.id}`, { cookie })).text();
    expect(html).toContain('id="tab-shop" aria-controls="tp-shop"');
    const panel = html.slice(html.indexOf('id="tp-shop"'), html.indexOf('id="tp-keys"'));
    // the card's three steps, with the app's own key
    expect(panel).toContain(`data-token=&#34;${made.project.token}&#34;`);
    expect(panel).toContain('data-target="cshop" data-shp-done aria-label="Copy the lines for your Shopify theme">');
    expect(panel).toContain('href="https://admin.shopify.com/themes/current?key=layout/theme.liquid" target="_blank" rel="noopener" data-shp-done>Open theme.liquid in Shopify');
    expect(panel).toContain('<div data-genclass-block><div class="shp"><ol class="shp-steps">');
    // #shopify opens it (the New app form's way for a store)
    expect(html).toContain('id === "shopify" ? "shop"');
  });
});

describe("Shopify stores by hand: genclass.dev/shopify and /account/new?via=shopify", () => {
  beforeEach(() => resetClock());

  it("/shopify, before the app is listed: an account, then a new app on the Shopify way", async () => {
    const w = setup(APP);
    const r = await call(w.env, "GET", "/shopify", { origin: null });
    expect(r.status).toBe(200);
    const html = await r.text();
    const next = encodeURIComponent("/account/new?via=shopify");
    expect(html).toContain(`<a class="btn prov green" href="/signup?next=${next}"><span>Set it up on your store</span></a>`);
    expect(html).toContain(`<a class="btn prov ghost" href="/login?next=${next}"><span>Sign in</span></a>`);
    expect(html).toContain("Set up in about two minutes.");
    // orders are made in Shopify's checkout, where GenClass does not run: never claimed as found or fixed (2026-12-25)
    expect(html).not.toMatch(/double orders?/i);
    expect(html).toContain("Shopify's checkout pages are not covered.");
    expect(html).not.toContain("Two clicks to set up");
    expect(safeNext("/account/new?via=shopify")).toBe("/account/new?via=shopify");
  });

  it("/shopify, once listed: Add to Shopify, as before", async () => {
    const w = setup({ ...APP, SHOPIFY_LISTING_URL: "https://apps.shopify.com/genclass" });
    const html = await (await call(w.env, "GET", "/shopify", { origin: null })).text();
    expect(html).toContain('href="https://apps.shopify.com/genclass"><span>Add to Shopify</span>');
    expect(html).toContain("Two clicks to set up, nothing to code.");
    expect(html).not.toContain("Set it up on your store");
  });

  it("production names the published app, so genclass.dev/shopify opens the App Store (published 2026-12-31)", () => {
    const prod = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    expect(prod).toMatch(/^SHOPIFY_LISTING_URL = "https:\/\/apps\.shopify\.com\/genclass"$/m);
  });

  it("/account/new?via=shopify keeps the way through sign-in, names the store and opens the new app on it", async () => {
    const { env } = setup();
    const out = await call(env, "GET", "/account/new?via=shopify", {});
    expect(out.headers.get("location")).toBe("/login?next=%2Faccount%2Fnew%3Fvia%3Dshopify");
    const both = await call(env, "GET", "/account/new?name=acme.ca&via=shopify", {});
    expect(both.headers.get("location")).toBe("/login?next=%2Faccount%2Fnew%3Fname%3Dacme.ca%26via%3Dshopify");
    const { cookie } = await signedIn(env, "ada@example.com");
    const html = await (await call(env, "GET", "/account/new?via=shopify", { cookie })).text();
    expect(html).toContain("<h1 data-dev>Add your Shopify store</h1>");
    expect(html).toContain('placeholder="e.g. My Store"');
    expect(html).toContain('<label for="appname">Store name</label>');
    expect(html).toContain('location.href = "/account/apps/" + encodeURIComponent(j.project.id) + "#shopify";');
    const plain = await (await call(env, "GET", "/account/new", { cookie })).text();
    expect(plain).toContain("<h1 data-dev>Create a new app</h1>");
    expect(plain).toContain('<label for="appname">App name</label>');
    expect(plain).toContain('+ "#connect";');
  });
});
