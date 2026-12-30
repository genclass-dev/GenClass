// Embedded Checkout (src/stripe.ts checkoutSession, embeddedCheckout; src/billing.ts checkoutStart, checkoutReturn;
// src/billing-pages.ts checkoutPage): with a publishable key of the secret key's mode, Stripe's form sits on
// genclass.dev's own page (/account/billing/start) and comes back to /account/billing/return; without one, or for a
// plan sold through Managed Payments, Checkout stays on Stripe's own page as before; a browser that cannot show the form
// is sent there too. On the real plans (billing/plans.json).
import { beforeEach, describe, expect, it } from "vitest";
import { resetTokenCache, sha256Hex } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { PAID_PLANS, PLANS_FILE, checkoutPath } from "../src/plans.js";
import { embeddedCheckout, publishableKey, resetStripeCache } from "../src/stripe.js";
import { call, cliToken, createApp, fakeStripe, GENCLASS_PORTAL, resetClock, setPlan, setup, signedIn, subscription, WEBHOOK_SECRET } from "./account-helpers.js";

const PK = "pk_live_0123456789abcdefABCDEF";
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION: GENCLASS_PORTAL };
const EMBEDDED = { ...LIVE, STRIPE_PUBLISHABLE_KEY: PK };
const text = async (r: Promise<Response> | Response) => (await r).text();
const cfgOf = (html: string) => JSON.parse(/<script type="application\/json" id="cfg">([^<]*)<\/script>/.exec(html)![1]!.replace(/\\u003c/g, "<"));
const solo = PAID_PLANS.find((p) => p.id === "team")!;
const startup = PAID_PLANS.find((p) => p.id === "business")!;

beforeEach(() => {
  resetTokenCache();
  resetOwnerCache();
  resetStripeCache();
  resetClock();
});

describe("embedded Checkout: which page (a publishable key of the secret key's mode; never for Managed Payments)", () => {
  it("publishableKey: only a well-formed pk_ of the same mode as STRIPE_SECRET_KEY; embeddedCheckout: and a plan not sold through Managed Payments", () => {
    expect(publishableKey({ ...LIVE, STRIPE_PUBLISHABLE_KEY: ` ${PK} ` } as any)).toBe(PK);
    expect(publishableKey(LIVE as any)).toBeNull();
    expect(publishableKey({ ...LIVE, STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789abcdef" } as any)).toBeNull();
    expect(publishableKey({ STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789abcdef" } as any)).toBe("pk_test_0123456789abcdef");
    expect(publishableKey({ STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_PUBLISHABLE_KEY: PK } as any)).toBeNull();
    expect(publishableKey({ ...LIVE, STRIPE_PUBLISHABLE_KEY: "sk_live_0123456789abcdef" } as any)).toBeNull();
    expect(publishableKey({ ...LIVE, STRIPE_PUBLISHABLE_KEY: "pk_live_short" } as any)).toBeNull();
    expect(publishableKey({ ...LIVE, STRIPE_PUBLISHABLE_KEY: 'pk_live_0123456789"><script>' } as any)).toBeNull();
    expect(publishableKey({ STRIPE_PUBLISHABLE_KEY: PK } as any)).toBeNull();
    expect(embeddedCheckout(EMBEDDED as any, solo)).toBe(true);
    expect(embeddedCheckout(LIVE as any, solo)).toBe(false);
    // a plan sold through Managed Payments stays on Stripe's page (no plan is today: plans.json managed_payments false)
    expect(PAID_PLANS.every((p) => p.managed_payments !== true)).toBe(true);
    const managed = { ...solo, managed_payments: true };
    expect(embeddedCheckout({ ...EMBEDDED, MANAGED_PAYMENTS: "on" } as any, managed)).toBe(false);
    expect(embeddedCheckout({ ...EMBEDDED, MANAGED_PAYMENTS: "off" } as any, managed)).toBe(true);
  });

  it("checkoutPath: the start page's link, with the plan as links name it", () => {
    expect(checkoutPath(solo)).toBe("/account/billing/start?plan=solo-dev");
    expect(checkoutPath(startup, { seats: 8, yearly: true, project: "p1", next: "/scan?url=x" })).toBe("/account/billing/start?plan=startup&seats=8&interval=yearly&project=p1&next=%2Fscan%3Furl%3Dx");
  });
});

describe("POST /api/billing/checkout with embedded Checkout: ui_mode embedded, a return_url, the client secret", () => {
  it("the checkout page keeps a margin at the sides, so nothing touches a phone's edge", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const html = await text(call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie }));
    const side = /\.co\{[^}]*padding:[\d.]+px ([\d.]+)(?:px)? /.exec(html);
    expect(Number(side?.[1])).toBeGreaterThanOrEqual(16);
  });

  it("Solo Dev's first checkout: the plan's 7 days free, a card up front, the return page; the client secret, never a URL; a second click gets the same session", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const s = fakeStripe();
    const r = await call(env, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: ada.cookie, fetch: s.fetch });
    expect(r.status).toBe(200);
    const j: any = await r.json();
    expect(j).toEqual({ client_secret: expect.stringMatching(/^cs_test_\d{6}_secret_/), trial_days: 7 });
    const posts = () => s.calls.filter((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions");
    const f = Object.fromEntries(posts()[0]!.form!);
    expect(f.ui_mode).toBe("embedded");
    expect(f.return_url).toBe("https://genclass.dev/account/billing/return?session_id={CHECKOUT_SESSION_ID}");
    expect(f.success_url).toBeUndefined();
    expect(f.cancel_url).toBeUndefined();
    expect(f["subscription_data[trial_period_days]"]).toBe(String(solo.trial_days));
    expect(f["metadata[genclass_trial_days]"]).toBe("7");
    expect(f["metadata[genclass_plan]"]).toBe("team");
    expect(f["metadata[genclass_account]"]).toBe(ada.account.id);
    expect(f.payment_method_collection).toBe("always");
    expect(f.allow_promotion_codes).toBe("true");
    expect(f["subscription_data[billing_mode][type]"]).toBe("flexible");
    expect(f["line_items[0][quantity]"]).toBe("1");
    expect(f.managed_payments).toBeUndefined();
    // a second click: the same open session, its client secret again, no new session
    const again: any = await (await call(env, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(again).toEqual(j);
    expect(posts()).toHaveLength(1);
  });

  it("Startup per seat and yearly: the seats asked for, adjustable on the form; no trial; an app's plan page and an offer's code ride on the return_url", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const shop = await createApp(env, ada.cookie, "Shop");
    const s = fakeStripe();
    const r: any = await (await call(env, "POST", "/api/billing/checkout", { body: { plan: "business", seats: 8, interval: "yearly", project_id: shop.id }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(r).toEqual({ client_secret: expect.any(String), trial_days: null });
    const f = Object.fromEntries(s.calls.find((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions")!.form!);
    expect(f["line_items[0][quantity]"]).toBe("8");
    expect(f["line_items[0][adjustable_quantity][enabled]"]).toBe("true");
    expect(f["metadata[genclass_seats]"]).toBe("8");
    expect(f["metadata[genclass_price]"]).toBe(startup.stripe_lookup_keys.yearly);
    expect(f["subscription_data[trial_period_days]"]).toBeUndefined();
    expect(f.return_url).toBe(`https://genclass.dev/account/billing/return?session_id={CHECKOUT_SESSION_ID}&project=${shop.id}`);
    // an offer link's code (plans.json offers, by its SHA-256): its days free, and the code on the return_url
    const code = "test-offer-14days";
    const key = await sha256Hex(code);
    const offers = (PLANS_FILE.offers ??= {});
    offers[key] = { plan: "team", trial_days: 14, until: null };
    try {
      const bea = await signedIn(env, "bea@example.com");
      const o: any = await (await call(env, "POST", "/api/billing/checkout", { body: { plan: "team", offer: code }, cookie: bea.cookie, fetch: s.fetch })).json();
      expect(o.trial_days).toBe(14);
      const g = Object.fromEntries(s.calls.filter((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions").pop()!.form!);
      expect(g.return_url).toBe(`https://genclass.dev/account/billing/return?session_id={CHECKOUT_SESSION_ID}&offer=${code}`);
      expect(g["subscription_data[trial_period_days]"]).toBe("14");
    } finally {
      delete offers[key];
    }
  });

  it("a hosted page left open from before the key was set is closed, and an embedded one opened; without the key, or with one of the other mode, Stripe's page as before", async () => {
    const { env } = setup(LIVE);
    const ada = await signedIn(env);
    const s = fakeStripe();
    const hosted: any = await (await call(env, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(hosted).toEqual({ url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//), trial_days: 7 });
    const first = [...s.sessions.values()][0]!;
    expect(first.ui_mode).toBe("hosted");
    // the other mode's key: still Stripe's page (the same session, reused)
    const wrong: any = await (await call({ ...env, STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789abcdef" }, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(wrong).toEqual(hosted);
    // the key set: the hosted page is closed, an embedded one made
    const embedded: any = await (await call({ ...env, STRIPE_PUBLISHABLE_KEY: PK }, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(embedded).toEqual({ client_secret: expect.any(String), trial_days: 7 });
    expect(first.status).toBe("expired");
    expect(s.calls.some((c) => c.method === "POST" && c.url.pathname === `/v1/checkout/sessions/${first.id}/expire`)).toBe(true);
    // the key taken away again: that embedded page is closed and Stripe's page is back
    const back: any = await (await call(env, "POST", "/api/billing/checkout", { body: { plan: "team" }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(back.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect([...s.sessions.values()].filter((x) => x.status === "open")).toHaveLength(1);
  });
});

describe("a browser that cannot show the form (js.stripe.com blocked, a key Stripe refuses): the same checkout on Stripe's own page", () => {
  /** The checkout page drawn for `cookie` and its script run: `stripe` is what becomes of Stripe.js; its posts reach the worker. */
  const open = async (env: ReturnType<typeof setup>["env"], cookie: string, s: ReturnType<typeof fakeStripe>, stripe: "here" | "blocked" | "silent" | "refuses" | "throws" | "hangs", o: { q?: string; before?: () => void } = {}) => {
    const html = await text(call(env, "GET", `/account/billing/start?${o.q ?? "plan=solo-dev"}`, { cookie }));
    o.before?.();
    const inline = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]!).find((x) => x.includes("initEmbeddedCheckout"))!;
    const script = inline.slice(inline.indexOf("(function(){\n  var cfg = JSON.parse"));
    const el = (textContent = "", hidden = false) => ({ textContent, hidden, click: () => {}, addEventListener(_: string, f: (e: { preventDefault: () => void }) => void) { this.click = () => f({ preventDefault() {} }); } });
    const els: Record<string, ReturnType<typeof el>> = { cfg: el(JSON.stringify(cfgOf(html))), cowait: el(), coerr: el(), coh: el(), cop: el(), cohost: el("", true) };
    const got = { posts: [] as any[], went: "", mounted: "", src: "" };
    let end = () => {};
    const ended = new Promise<void>((r) => (end = r));
    const win: Record<string, any> = {};
    const form = (key: string) => {
      expect(key).toBe(PK);
      if (stripe === "throws") throw new Error("Invalid API Key provided");
      return {
        initEmbeddedCheckout: async (x: { fetchClientSecret: () => Promise<string> }) => {
          if (stripe === "refuses") throw new Error("Expired API Key provided");
          if (stripe === "hangs") return (setTimeout(end), new Promise(() => {}));
          const secret = await x.fetchClientSecret();
          return { mount: (at: string) => { got.mounted = `${at} ${secret}`; setTimeout(end); } };
        },
      };
    };
    const doc = {
      getElementById: (id: string) => els[id],
      querySelectorAll: () => [],
      createElement: () => ({}),
      head: {
        appendChild: (t: { src: string; onload: () => void; onerror: () => void }) => {
          got.src = t.src;
          if (stripe === "silent") return;
          if (stripe !== "blocked") win.Stripe = form;
          queueMicrotask(stripe === "blocked" ? t.onerror : t.onload);
        },
      },
    };
    const post = async (path: string, body: unknown) => {
      got.posts.push(body);
      const r = await call(env, "POST", path, { body, cookie, fetch: s.fetch });
      const j = (await r.json()) as any;
      if (!r.ok) throw new Error(j.error);
      return j;
    };
    const later = (f: () => void, ms: number) => {
      expect(ms).toBe(10_000);
      if (stripe === "silent") queueMicrotask(f);
    };
    new Function("window", "document", "location", "gcPost", "gcWhy", "setTimeout", "Stripe", script)(win, doc, { replace: (u: string) => { got.went = u; end(); } }, post, (e: Error) => { end(); return e.message; }, later, undefined);
    await ended;
    /** The link under the form pressed, until the page goes somewhere or says why not. */
    const press = async (times = 1) => {
      const next = new Promise<void>((r) => (end = r));
      for (let n = 0; n < times; n++) els.cohost!.click();
      await next;
    };
    return Object.assign(got, { els, press });
  };

  it("Stripe.js here and the key good: the form, one session, Stripe's own page never asked for", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const s = fakeStripe();
    const r = await open(env, ada.cookie, s, "here");
    expect(r.src).toBe("https://js.stripe.com/basil/stripe.js");
    expect(r.mounted).toMatch(/^#checkout cs_test_\d{6}_secret_/);
    expect(r).toMatchObject({ posts: [{ plan: "team" }], went: "" });
    expect(r.els.cowait!.hidden).toBe(true);
    expect(s.sessions.size).toBe(1);
  });

  it("a failure only Stripe's frame shows, or a form that never answers: the link under it opens the same checkout on Stripe's own page, one open at a time; after an error it can be pressed again", async () => {
    for (const how of ["here", "hangs"] as const) {
      const { env } = setup(EMBEDDED);
      const ada = await signedIn(env);
      let down = false;
      const s = fakeStripe({ answer: (url, init) => (down && init.method === "POST" && url.pathname === "/v1/checkout/sessions" ? new Response("{}", { status: 500 }) : undefined) });
      expect(await text(call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie }))).toContain('<a href="#" id="cohost" hidden>Form not loading? Continue on Stripe\'s page</a>');
      const r = await open(env, ada.cookie, s, how);
      expect([r.went, r.els.cohost!.hidden], how).toEqual(["", false]);
      down = true;
      await r.press();
      expect([r.went, r.els.cowait!.hidden], how).toEqual(["", true]);
      expect(r.els.coerr!.textContent, how).not.toBe("");
      down = false;
      // pressed twice in a row: asked for once
      await r.press(2);
      expect(r.went, how).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      expect(r.els.coerr!.textContent, how).toBe("");
      expect(r.posts, how).toEqual([{ plan: "team" }, { plan: "team", hosted: true }, { plan: "team", hosted: true }]);
      expect([...s.sessions.values()].map((x) => [x.ui_mode, x.status]), how).toEqual([["embedded", "expired"], ["hosted", "open"]]);
    }
    // no key, no form: no link
    const plain = setup(LIVE);
    const bea = await signedIn(plain.env, "bea@example.com");
    expect(await text(call(plain.env, "GET", "/account/billing/start?plan=solo-dev", { cookie: bea.cookie }))).not.toContain('id="cohost" hidden');
  });

  it("blocked, silent for 10 s, or the key refused: the embedded session is closed first, then Stripe's page opens with the same plan, price and trial", async () => {
    for (const how of ["blocked", "silent", "refuses", "throws"] as const) {
      const { env } = setup(EMBEDDED);
      const ada = await signedIn(env);
      const s = fakeStripe();
      const r = await open(env, ada.cookie, s, how);
      expect(r.went, how).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      expect(r.posts, how).toEqual([{ plan: "team" }, { plan: "team", hosted: true }]);
      expect([r.mounted, r.els.coerr!.textContent, r.els.cowait!.textContent], how).toEqual(["", "", "Opening Stripe..."]);
      const all = [...s.sessions.values()];
      expect(all.map((x) => [x.ui_mode, x.status]), how).toEqual([["embedded", "expired"], ["hosted", "open"]]);
      const calls = s.calls.filter((c) => c.method === "POST" && c.url.pathname.startsWith("/v1/checkout/sessions"));
      expect(calls.map((c) => c.url.pathname.replace(/cs_\w+/, "ID")), how).toEqual(["/v1/checkout/sessions", "/v1/checkout/sessions/ID/expire", "/v1/checkout/sessions"]);
      const [first, , second] = calls.map((c) => Object.fromEntries(c.form!));
      for (const k of ["customer", "line_items[0][price]", "line_items[0][quantity]", "subscription_data[trial_period_days]", "metadata[genclass_account]", "metadata[genclass_plan]", "metadata[genclass_trial_days]"]) expect([k, second![k]], how).toEqual([k, first![k]]);
      expect(second!["subscription_data[trial_period_days]"]).toBe("7");
      expect(second!.success_url).toBe("https://genclass.dev/account/billing?done=1");
    }
  });

  it("seats and the yearly price ride along; an answer that refuses the checkout is shown, and Stripe's page is not asked for", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const s = fakeStripe();
    const r = await open(env, ada.cookie, s, "blocked", { q: "plan=startup&seats=8&interval=yearly" });
    expect(r.posts[1]).toEqual({ plan: "business", seats: 8, interval: "yearly", hosted: true });
    const last = [...s.sessions.values()].pop()!;
    expect(last).toMatchObject({ ui_mode: "hosted", status: "open" });
    expect(last.metadata).toMatchObject({ genclass_seats: "8", genclass_price: startup.stripe_lookup_keys.yearly });
    const made = s.sessions.size;
    const grant = () => void sql.db.prepare("UPDATE accounts SET comp_until = ?, comp_plan = ? WHERE id = ?").run("2027-10-13T00:00:00.000Z", "team", ada.account.id);
    const no = await open(env, ada.cookie, s, "blocked", { before: grant });
    expect(no.posts).toHaveLength(1);
    expect(no.els.coerr!.textContent).toContain("there is nothing to buy");
    expect([no.went, s.sessions.size]).toEqual(["", made]);
  });

  it("a switch asks for Stripe's page the same way; without a publishable key `hosted` changes nothing", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const s = fakeStripe();
    s.genclassCustomer("cus_ada0000001", ada.account.id);
    s.subs.set("sub_ada0000001", subscription("sub_ada0000001", ada.account.id, "cus_ada0000001", "genclass_team_monthly", "active"));
    setPlan(sql, ada.account.id, "team", { stripe_customer_id: "cus_ada0000001", subscription_id: "sub_ada0000001", subscription_status: "active", stripe_mode: "live", current_period_end: "2026-11-13T12:00:00.000Z" });
    const j: any = await (await call(env, "POST", "/api/billing/checkout", { body: { plan: "business", seats: 5, hosted: true }, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(j).toEqual({ url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//), switch: true });
    expect([...s.sessions.values()].pop()!.metadata.genclass_switch_from).toBe("sub_ada0000001");
    const plain = setup(LIVE);
    const bea = await signedIn(plain.env, "bea@example.com");
    const b = fakeStripe();
    const ask = async (body: object) => (await call(plain.env, "POST", "/api/billing/checkout", { body, cookie: bea.cookie, fetch: b.fetch })).json();
    const first = await ask({ plan: "team" });
    expect(await ask({ plan: "team", hosted: true })).toEqual(first);
    expect(b.sessions.size).toBe(1);
  });
});

describe("GET /account/billing/start: the checkout on genclass.dev (heading from plans.json, the price after it, Stripe's form)", () => {
  it("Solo Dev: 'Start your 7-day free trial', the price after it, Stripe.js and its CSP on this page only; signed out it goes through the sign-in", async () => {
    const { env } = setup(EMBEDDED);
    const out = await call(env, "GET", "/account/billing/start?plan=solo-dev", {});
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent("/account/billing/start?plan=solo-dev")}`);
    const ada = await signedIn(env);
    const res = await call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<h1 id="coh">Start your ${solo.trial_days}-day free trial</h1>`);
    // the trial's terms next to the form: its length, the price after it, the day of the first charge (T0 plus 7 days),
    // and where to cancel; the page script shows the day in the visitor's own time zone
    expect(html).toContain('<p class="lead" id="cop">Solo Dev is free until <time datetime="2026-10-20T12:00:00.000Z" data-day>October 20, 2026</time>. Then $25 a month, first charged that day. Cancel anytime in your dashboard.</p>');
    expect(html).toContain('document.querySelectorAll("time[data-day]")');
    expect(html).toContain('<p id="cowait" role="status">Loading the secure form...</p>');
    expect(html).toContain('s.src = "https://js.stripe.com/basil/stripe.js";');
    expect(html).toContain('<p class="back"><a href="/account/billing">Back</a><a href="#" id="cohost" hidden>');
    expect(html).not.toContain("Stripe test mode");
    expect(cfgOf(html)).toEqual({ key: PK, body: { plan: "team" }, alt: { h: "Start Solo Dev", p: "$25 a month. Cancel anytime in your dashboard." } });
    // the page's own scripts parse, and each carries the CSP nonce
    const inline = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(inline.some((s) => s.includes("initEmbeddedCheckout"))).toBe(true);
    for (const s of inline) expect(() => new Function(s)).not.toThrow();
    // Stripe's script, frames and API (Stripe's Embedded Checkout CSP list), and popups keep their opener
    const csp = res.headers.get("content-security-policy")!;
    for (const want of [
      "script-src 'nonce-",
      "https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com",
      "connect-src 'self' https://api.stripe.com https://checkout.stripe.com https://link.com https://*.link.com",
      "frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://checkout.stripe.com https://link.com https://*.link.com",
      "img-src 'self' data: https://genclass.dev https://*.stripe.com https://*.link.com",
      "frame-ancestors 'none'",
    ]) expect(csp).toContain(want);
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    // no em dashes, no amber notes
    expect(html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "")).not.toContain("—");
    // every other page keeps the strict CSP
    const plain = await call(env, "GET", "/account/billing", { cookie: ada.cookie });
    expect(plain.headers.get("content-security-policy")).not.toContain("stripe.com");
    expect(plain.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("without the key: the same page, no Stripe.js and the strict CSP; it sends the buyer on to Stripe's page", async () => {
    const { env } = setup(LIVE);
    const ada = await signedIn(env);
    const res = await call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h1 id=\"coh\">Start your 7-day free trial</h1>");
    expect(html).toContain("Opening Stripe...");
    expect(cfgOf(html).key).toBeNull();
    // in the start page's place, so Back from Stripe does not come here and get sent to Stripe again
    expect(html).toContain("if (j.url) { location.replace(j.url); return; }");
    expect(res.headers.get("content-security-policy")).not.toContain("stripe.com");
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("Startup: its seats and yearly price; an app's page, a page check's report and an offer link ride along; a switch says so", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const shop = await createApp(env, ada.cookie, "Shop");
    const html = await text(call(env, "GET", `/account/billing/start?plan=startup&seats=8&interval=yearly&project=${shop.id}`, { cookie: ada.cookie }));
    expect(html).toContain('<h1 id="coh">Start Startup</h1>');
    expect(html).toMatch(/<p class="lead" id="cop">\$[\d,]+ a year for 8 seats\. Cancel anytime in your dashboard\.<\/p>/);
    expect(cfgOf(html).body).toEqual({ plan: "business", seats: 8, interval: "yearly", project_id: shop.id });
    expect(html).toContain(`<a href="/account/billing?project=${shop.id}">Back</a>`);
    // too few seats: the plan's minimum
    expect(cfgOf(await text(call(env, "GET", "/account/billing/start?plan=startup&seats=1", { cookie: ada.cookie }))).body.seats).toBe(startup.limits.min_seats);
    // no seats named: the people the account has now, never fewer than the minimum
    expect(cfgOf(await text(call(env, "GET", "/account/billing/start?plan=startup", { cookie: ada.cookie }))).body.seats).toBe(startup.limits.min_seats);
    for (let n = 0; n < 6; n++) {
      const mate = await signedIn(env, `mate${n}@example.com`);
      sql.db.prepare("INSERT INTO team_members (account_id, member_id, created) VALUES (?, ?, ?)").run(ada.account.id, mate.account.id, "2026-10-01T00:00:00.000Z");
    }
    const team7 = await text(call(env, "GET", "/account/billing/start?plan=startup", { cookie: ada.cookie }));
    expect(cfgOf(team7).body.seats).toBe(7);
    expect(team7).toContain("$553 a month for 7 seats.");
    expect(cfgOf(await text(call(env, "GET", "/account/billing/start?plan=startup&seats=9", { cookie: ada.cookie }))).body.seats).toBe(9);
    sql.db.prepare("DELETE FROM team_members WHERE account_id = ?").run(ada.account.id);
    // from a page check: on version 10's plans Free already opens the detailed report, so straight back to it
    // (test/scan-pro-v9.test.ts has the checkout on the way, where Free does not)
    const next = "/scan?url=" + encodeURIComponent("https://shop.example.com/");
    const fromScan = await call(env, "GET", `/account/billing/start?plan=solo-dev&next=${encodeURIComponent(next)}`, { cookie: ada.cookie });
    expect(fromScan.headers.get("location")).toBe(next);
    // an offer link: its days, and its code sent with the checkout; an unknown code is no offer
    const code = "test-offer-14days";
    const key = await sha256Hex(code);
    const offers = (PLANS_FILE.offers ??= {});
    offers[key] = { plan: "team", trial_days: 14, until: null };
    try {
      const o = await text(call(env, "GET", `/account/billing/start?plan=solo-dev&offer=${code}`, { cookie: ada.cookie }));
      expect(o).toContain('<h1 id="coh">Start your 14-day free trial</h1>');
      expect(o).toContain("Solo Dev is free until <time datetime=\"2026-10-27T12:00:00.000Z\" data-day>October 27, 2026</time>.");
      expect(cfgOf(o).body).toEqual({ plan: "team", offer: code });
      const junk = await text(call(env, "GET", "/account/billing/start?plan=solo-dev&offer=nope", { cookie: ada.cookie }));
      expect(cfgOf(junk).body).toEqual({ plan: "team" });
    } finally {
      delete offers[key];
    }
    // already on Startup: Solo Dev is a switch (no trial); Startup itself is its plan page
    setPlan(sql, ada.account.id, "business", { subscription_id: "sub_b000000001", subscription_status: "active", current_period_end: "2026-11-13T12:00:00.000Z" });
    const sw = await text(call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie }));
    expect(sw).toContain('<h1 id="coh">Switch to Solo Dev</h1>');
    expect(sw).toContain("$25 a month. The unused days of your current plan are refunded.");
    expect(cfgOf(sw).alt).toBeUndefined();
    expect((await call(env, "GET", "/account/billing/start?plan=startup", { cookie: ada.cookie })).headers.get("location")).toBe("/account/billing");
    // a switch in a trial: nothing was paid, so no refund is promised
    setPlan(sql, ada.account.id, "team", { subscription_id: "sub_b000000001", subscription_status: "trialing", current_period_end: "2026-10-20T12:00:00.000Z" });
    const early = await text(call(env, "GET", "/account/billing/start?plan=startup", { cookie: ada.cookie }));
    expect(early).toContain('<h1 id="coh">Switch to Startup</h1>');
    expect(early).toContain("a month for 5 seats. It replaces your current plan.");
    expect(early).not.toContain("refunded");
  });

  it("a plan the account already has from GenClass (a grant) is never put on a checkout: the plan page says so, from the start page and from ?start=1; another plan still is", async () => {
    for (const keys of [EMBEDDED, LIVE]) {
      const { env, sql } = setup(keys);
      const ada = await signedIn(env);
      sql.db.prepare("UPDATE accounts SET comp_until = ?, comp_plan = ? WHERE id = ?").run("2027-10-13T00:00:00.000Z", "team", ada.account.id);
      let at = "/account/billing?plan=solo-dev&start=1";
      let res = await call(env, "GET", at, { cookie: ada.cookie });
      for (let n = 0; n < 3 && res.status === 302; n++) {
        at = res.headers.get("location")!;
        res = await call(env, "GET", at, { cookie: ada.cookie });
      }
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("You have <b>Solo Dev</b>, set up by GenClass.");
      expect(html).not.toContain('id="coh"');
      expect(html).not.toMatch(/<button[^>]* data-pick/);
      expect((await call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie })).headers.get("location")).toBe("/account/billing");
      expect(await text(call(env, "GET", "/account/billing/start?plan=startup", { cookie: ada.cookie }))).toContain('<h1 id="coh">Start Startup</h1>');
    }
  });

  it("a plan GenClass gave (by hand, or an event code's) holds the smaller ones too: neither they nor it open a checkout, on any way in, with the key and without; the next plan up is sold as before", async () => {
    const covered = { team: ["solo-dev"], business: ["solo-dev", "startup"], enterprise: ["solo-dev", "startup"] } as const;
    for (const keys of [EMBEDDED, LIVE]) {
      for (const how of ["by hand", "event code"] as const) {
        for (const [given, asked] of Object.entries(covered)) {
          const { env, sql } = setup(keys);
          const ada = await signedIn(env);
          await createApp(env, ada.cookie, "Shop");
          if (how === "by hand") sql.db.prepare("UPDATE accounts SET comp_until = ?, comp_plan = ? WHERE id = ?").run("2027-10-13T00:00:00.000Z", given, ada.account.id);
          else {
            sql.db.prepare("INSERT INTO event_codes (code, event, plan, days, opens, closes, max_uses, created, off) VALUES ('TESTHACKS-7Q2KXD', 'Test Hacks', ?, 90, NULL, '2026-11-01T00:00:00.000Z', 300, '2026-10-01T00:00:00.000Z', 0)").run(given);
            expect((await call(env, "POST", "/api/account/event", { body: { code: "TESTHACKS-7Q2KXD" }, cookie: ada.cookie })).status).toBe(200);
          }
          for (const plan of asked) {
            const label = `${given} ${how}, asked for ${plan}, ${keys === LIVE ? "no key" : "key"}`;
            for (const from of [`/account/billing?plan=${plan}&start=1`, `/account/billing/start?plan=${plan}`]) {
              let res = await call(env, "GET", from, { cookie: ada.cookie });
              for (let n = 0; n < 3 && res.status === 302; n++) res = await call(env, "GET", res.headers.get("location")!, { cookie: ada.cookie });
              expect(res.status, label).toBe(200);
              const html = await res.text();
              expect(html, label).not.toContain('id="coh"');
              expect(html, label).not.toMatch(/<button[^>]*data-pick/);
              expect(html, label).not.toContain(`data-plan="${plan === "startup" ? "business" : "team"}"`);
              expect(html, label).not.toMatch(/days free<\/span>/);
            }
            // a page left open from before: refused, and nothing is asked of Stripe
            const s = fakeStripe();
            const r = await call(env, "POST", "/api/billing/checkout", { body: { plan: plan === "startup" ? "business" : "team" }, cookie: ada.cookie, fetch: s.fetch });
            expect(r.status, label).toBe(409);
            expect(((await r.json()) as any).error, label).toMatch(how === "by hand" ? /from GenClass, so there is nothing to buy/ : /from GenClass until 2027-01-11, so there is nothing to buy/);
            expect(s.calls, label).toEqual([]);
          }
          if (given !== "team") continue;
          // Solo Dev given, Startup wanted: its checkout opens at once, as it did
          const up = await call(env, "GET", "/account/billing?plan=startup&start=1&interval=monthly", { cookie: ada.cookie });
          if (keys === LIVE) expect(await up.text()).toMatch(/<button[^>]*data-plan="business" data-pick/);
          else expect(up.headers.get("location")).toBe("/account/billing/start?plan=startup");
          const s = fakeStripe();
          expect((await call(env, "POST", "/api/billing/checkout", { body: { plan: "business", seats: 5 }, cookie: ada.cookie, fetch: s.fetch })).status).toBe(200);
        }
      }
    }
  });

  it("nothing to buy goes to the plan page: no plan, Free, Enterprise, an unknown plan, an AppSumo lifetime plan, or no sales", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    for (const q of ["", "?plan=", "?plan=free", "?plan=enterprise", "?plan=nope"]) {
      const r = await call(env, "GET", `/account/billing/start${q}`, { cookie: ada.cookie });
      expect([r.status, r.headers.get("location")], q).toEqual([302, "/account/billing"]);
    }
    sql.db.prepare("UPDATE accounts SET comp_until = ?, comp_plan = ? WHERE id = ?").run("2126-01-01T00:00:00.000Z", "team", ada.account.id);
    expect((await call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie })).headers.get("location")).toBe("/account/billing");
    // no Stripe key: nothing on sale
    const none = setup({});
    const bea = await signedIn(none.env, "bea@example.com");
    expect((await call(none.env, "GET", "/account/billing/start?plan=solo-dev", { cookie: bea.cookie })).headers.get("location")).toBe("/account/billing");
  });

  it("the plan page's ?start=1 (pricing page, the genclass command, Get started) goes straight here, with what it named", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const r = await call(env, "GET", "/account/billing?plan=startup&start=1&seats=12&interval=yearly", { cookie: ada.cookie });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/account/billing/start?plan=startup&seats=12&interval=yearly");
    expect((await call(env, "GET", "/account/billing?plan=solo-dev&start=1&interval=monthly", { cookie: ada.cookie })).headers.get("location")).toBe("/account/billing/start?plan=solo-dev");
    // a link that does not say how it is billed (one from before the yearly price) opens the choice, on yearly
    const old = await call(env, "GET", "/account/billing?plan=solo-dev&start=1", { cookie: ada.cookie });
    expect(old.status).toBe(200);
    expect(await old.text()).toMatch(/data-bill="yearly"/);
    // and a plain visit starts nothing
    expect((await call(env, "GET", "/account/billing?plan=startup", { cookie: ada.cookie })).status).toBe(200);
  });

  it("billed yearly: the year's price in the terms and in what the form asks for, and the same checkout by the month one click away (and back)", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const shop = await createApp(env, ada.cookie, "Shop");
    const year = await text(call(env, "GET", "/account/billing/start?plan=solo-dev&interval=yearly", { cookie: ada.cookie }));
    expect(year).toContain("</time>. Then $250 a year, first charged that day. Cancel anytime in your dashboard.</p>");
    expect(year).toContain('<p class="lead other"><a href="/account/billing/start?plan=solo-dev">Or $25 a month</a></p>');
    expect(cfgOf(year)).toEqual({ key: PK, body: { plan: "team", interval: "yearly" }, alt: { h: "Start Solo Dev", p: "$250 a year. Cancel anytime in your dashboard." } });
    const month = await text(call(env, "GET", "/account/billing/start?plan=solo-dev", { cookie: ada.cookie }));
    expect(month).toContain('<p class="lead other"><a href="/account/billing/start?plan=solo-dev&#38;interval=yearly">Or $250 a year</a></p>');
    // the seats and the app it was started from stay
    const team = await text(call(env, "GET", `/account/billing/start?plan=startup&seats=8&interval=yearly&project=${shop.id}`, { cookie: ada.cookie }));
    expect(team).toContain(`<p class="lead other"><a href="/account/billing/start?plan=startup&#38;seats=8&#38;project=${shop.id}">Or $632 a month for 8 seats</a></p>`);
    expect(team).toContain("$6,320 a year for 8 seats.");
    // what the page sends makes a checkout at the year's price, with the trial
    const s = fakeStripe();
    const r: any = await (await call(env, "POST", "/api/billing/checkout", { body: cfgOf(year).body, cookie: ada.cookie, fetch: s.fetch })).json();
    expect(r.trial_days).toBe(solo.trial_days);
    expect([...s.sessions.values()].at(-1)!.metadata).toMatchObject({ genclass_plan: "team", genclass_price: solo.stripe_lookup_keys.yearly });
  });

  it("every link and button that starts a checkout follows the key: with it, this page; without it, what they did before (the plan page opens Stripe's own page)", async () => {
    const at = async (keys: Record<string, string>) => {
      const { env } = setup(keys);
      const ada = await signedIn(env);
      const glance: any = await (await call(env, "GET", "/api/account/glance", { cookie: ada.cookie })).json();
      // the genclass command, before there is an app (with one, it names the app's plan page, whatever the key)
      const cli = await text(call(env, "GET", "/api/cli/overview", { bearer: await cliToken(env, ada.cookie), origin: null }));
      const shop = await createApp(env, ada.cookie, "Shop");
      const pages = [await text(call(env, "GET", "/account/billing", { cookie: ada.cookie })), await text(call(env, "GET", `/account/billing?project=${shop.id}`, { cookie: ada.cookie }))];
      // the plan pages' own scripts parse, and hold both ways: the start page, and Stripe's own page
      for (const html of pages) {
        for (const m of html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)) expect(() => new Function(m[1]!)).not.toThrow();
        expect(html).toContain('location.href = start; return; }');
        expect(html).toContain('.then(function(j){ location.href = j.url || start; }');
      }
      const start = await call(env, "GET", "/account/billing?plan=solo-dev&start=1&interval=yearly", { cookie: ada.cookie });
      return {
        glance: glance.action.href,
        cli: /"checkout_url":"([^"]*)"/.exec(cli)?.[1] ?? null,
        start: start.status === 302 ? start.headers.get("location") : cfgOf(await start.text()).go,
        plans: cfgOf(pages[0]!).embedded ?? null,
        app: cfgOf(pages[1]!).embedded ?? null,
      };
    };
    // yearly, the default wherever a plan has a yearly price; the page itself has the monthly price one click away
    const page = "/account/billing/start?plan=solo-dev&interval=yearly";
    const with_ = await at(EMBEDDED);
    expect(with_).toEqual({ glance: page, cli: `https://genclass.dev${page}`, start: page, plans: ["team", "business"], app: ["team", "business"] });
    const without = await at(LIVE);
    const before = "/account/billing?plan=solo-dev&start=1";
    expect(without).toEqual({ glance: before, cli: `https://genclass.dev${before}`, start: true, plans: null, app: null });
    // the other mode's key counts as none
    expect(await at({ ...LIVE, STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789abcdef" })).toEqual(without);
  });
});

describe("GET /account/billing/return: where the embedded form sends the buyer (the session read from Stripe, the account's own)", () => {
  /** A session as GenClass makes it for this account, put straight into the fake Stripe. */
  const session = (s: ReturnType<typeof fakeStripe>, accountId: string, status: string, meta: Record<string, string> = {}) => {
    const id = `cs_test_r${String(s.sessions.size + 1).padStart(5, "0")}`;
    s.sessions.set(id, { id, object: "checkout.session", status, ui_mode: "embedded", metadata: { genclass: "1", genclass_account: accountId, genclass_plan: "team", genclass_price: "genclass_team_monthly", ...meta } });
    return id;
  };

  it("a trial just started: a page that says so, with one way on (Get started with no app, else the dashboard, or the app it was bought from)", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const s = fakeStripe();
    const id = session(s, ada.account.id, "complete", { genclass_trial_days: "7" });
    setPlan(sql, ada.account.id, "team", { subscription_id: "sub_a000000001", subscription_status: "trialing", stripe_mode: "live", current_period_end: "2026-10-20T12:00:00.000Z" });
    const out = await call(env, "GET", `/account/billing/return?session_id=${id}`, {});
    expect(out.headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/account/billing/return?session_id=${id}`)}`);
    const res = await call(env, "GET", `/account/billing/return?session_id=${id}`, { cookie: ada.cookie, fetch: s.fetch });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h1>Your 7-day free trial has started</h1>");
    expect(html).toContain('Solo Dev, then $25 a month. Cancel anytime in <a href="/account/billing">Plans and billing</a>.');
    expect(html).toContain('href="/account/get-started"');
    expect(html).toContain("Set up your first app");
    expect(html).not.toContain("cowait\" role");
    expect(html).not.toContain('id="coacts" hidden');
    const shop = await createApp(env, ada.cookie, "Shop");
    expect(await text(call(env, "GET", `/account/billing/return?session_id=${id}`, { cookie: ada.cookie, fetch: s.fetch }))).toContain("Go to your dashboard");
    const fromApp = await text(call(env, "GET", `/account/billing/return?session_id=${id}&project=${shop.id}`, { cookie: ada.cookie, fetch: s.fetch }));
    expect(fromApp).toContain(`href="/account/apps/${shop.id}"`);
    expect(fromApp).toContain("Open Shop");
  });

  it("the webhook not here yet: the button waits until the account, or the app it was bought from, has the plan (2 minutes at most)", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const shop = await createApp(env, ada.cookie, "Shop");
    const s = fakeStripe();
    const id = session(s, ada.account.id, "complete", { genclass_trial_days: "7" });
    for (const [q, asks] of [["", "/api/billing"], [`&project=${shop.id}`, `/api/billing?project=${shop.id}`]] as const) {
      setPlan(sql, ada.account.id, "free", { subscription_id: null, subscription_status: null });
      const html = await text(call(env, "GET", `/account/billing/return?session_id=${id}${q}`, { cookie: ada.cookie, fetch: s.fetch }));
      expect(html).toContain("<h1>Your 7-day free trial has started</h1>");
      expect(html).toContain('<p id="cowait" role="status">Adding it to your account...</p>');
      expect(html).toContain('<div class="acts" hidden id="coacts">');
      const inline = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]!).find((x) => x.includes("coacts"))!;
      const start = () => {
        const els: Record<string, any> = { cowait: { hidden: false }, coacts: { hidden: true }, cogo: { focus() {} } };
        const t = { look: () => {}, on: true, asked: [] as string[], els };
        const get = (u: string) => (t.asked.push(u), call(env, "GET", u, { cookie: ada.cookie, origin: null }));
        new Function("document", "fetch", "setInterval", "clearInterval", inline.slice(inline.indexOf("(function(){\n  var tries")))({ getElementById: (x: string) => els[x] }, get, (f: () => void, ms: number) => (expect(ms).toBe(3000), (t.look = f), 1), () => (t.on = false));
        return t;
      };
      const settle = () => new Promise((r) => setTimeout(r, 50));
      const t = start();
      await settle();
      expect([t.asked, t.els.coacts.hidden, t.on]).toEqual([[asks], true, true]);
      setPlan(sql, ada.account.id, "team", { subscription_id: "sub_a000000001", subscription_status: "trialing", stripe_mode: "live", current_period_end: "2026-10-20T12:00:00.000Z" });
      t.look();
      await settle();
      expect([t.els.cowait.hidden, t.els.coacts.hidden, t.on]).toEqual([true, false, false]);
      // it never comes: the button all the same
      setPlan(sql, ada.account.id, "free", { subscription_id: null, subscription_status: null });
      const never = start();
      for (let n = 0; n < 40; n++) never.look();
      expect([never.els.coacts.hidden, never.on]).toEqual([false, false]);
      await settle();
    }
  });

  it("an app past the ones the plan covers: once the plan is there the button shows, it does not wait for that app", async () => {
    const { env, sql } = setup(EMBEDDED);
    const ada = await signedIn(env);
    let last = await createApp(env, ada.cookie, "App 0");
    for (let n = 1; n <= solo.limits.apps!; n++) last = await createApp(env, ada.cookie, `App ${n}`);
    const s = fakeStripe();
    const at = `/account/billing/return?session_id=${session(s, ada.account.id, "complete", { genclass_trial_days: "7" })}&project=${last.id}`;
    const open = () => text(call(env, "GET", at, { cookie: ada.cookie, fetch: s.fetch }));
    expect(await open()).toContain('<div class="acts" hidden id="coacts">');
    setPlan(sql, ada.account.id, "team", { subscription_id: "sub_a000000001", subscription_status: "trialing", stripe_mode: "live", current_period_end: "2026-10-20T12:00:00.000Z" });
    const html = await open();
    expect(html).not.toContain('id="coacts" hidden');
    expect(html).toContain('<div class="acts" id="coacts">');
    // what a page still waiting asks says so too
    const j: any = await (await call(env, "GET", `/api/billing?project=${last.id}`, { cookie: ada.cookie, origin: null })).json();
    expect(j.project).toMatchObject({ source: null, locked: "pro_apps" });
  });

  it("still open (the payment did not go through): the same checkout again, with its seats, price and offer; anything else goes where Stripe's page went back to", async () => {
    const { env } = setup(EMBEDDED);
    const ada = await signedIn(env);
    const s = fakeStripe();
    const go = async (q: string) => (await call(env, "GET", `/account/billing/return?${q}`, { cookie: ada.cookie, fetch: s.fetch })).headers.get("location");
    expect(await go(`session_id=${session(s, ada.account.id, "open", { genclass_trial_days: "14" })}&offer=abc`)).toBe("/account/billing/start?plan=solo-dev&offer=abc");
    expect(await go(`session_id=${session(s, ada.account.id, "open", { genclass_plan: "business", genclass_price: "genclass_business_yearly", genclass_seats: "9" })}`)).toBe("/account/billing/start?plan=startup&seats=9&interval=yearly");
    // paid with no trial, a switch, a page check's report: the plan page waits for the payment as before
    expect(await go(`session_id=${session(s, ada.account.id, "complete", { genclass_plan: "business", genclass_price: "genclass_business_monthly", genclass_seats: "5" })}`)).toBe("/account/billing?done=1");
    expect(await go(`session_id=${session(s, ada.account.id, "complete", { genclass_switch_from: "sub_b000000001" })}`)).toBe("/account/billing?done=1&to=team");
    const next = "/scan?url=" + encodeURIComponent("https://shop.example.com/");
    expect(await go(`session_id=${session(s, ada.account.id, "complete", { genclass_trial_days: "7", genclass_next: next })}`)).toBe(`/account/billing?done=1&next=${encodeURIComponent(next)}`);
    const shop = await createApp(env, ada.cookie, "Shop");
    expect(await go(`session_id=${session(s, ada.account.id, "complete")}&project=${shop.id}`)).toBe(`/account/billing?project=${shop.id}&done=1`);
    // expired: the plan page
    expect(await go(`session_id=${session(s, ada.account.id, "expired")}`)).toBe("/account/billing");
    // another account's session, one that is not GenClass's, a made-up or missing id: the plan page, nothing shown
    const bea = await signedIn(env, "bea@example.com");
    expect(await go(`session_id=${session(s, bea.account.id, "complete", { genclass_trial_days: "7" })}`)).toBe("/account/billing");
    const foreign = `cs_test_other0001`;
    s.sessions.set(foreign, { id: foreign, status: "complete", metadata: { genclass_account: ada.account.id, genclass_plan: "team" } });
    expect(await go(`session_id=${foreign}`)).toBe("/account/billing");
    expect(await go("session_id=cs_test_missing01")).toBe("/account/billing");
    expect(await go("session_id=../../v1/customers")).toBe("/account/billing");
    expect(await go("")).toBe("/account/billing");
    // Stripe down: the plan page that waits for the webhook
    const down = fakeStripe({ answer: () => new Response("{}", { status: 500 }) });
    expect((await call(env, "GET", `/account/billing/return?session_id=cs_test_r00001`, { cookie: ada.cookie, fetch: down.fetch })).headers.get("location")).toBe("/account/billing?done=1");
  });
});
