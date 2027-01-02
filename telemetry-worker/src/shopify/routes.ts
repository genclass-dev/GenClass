// GenClass for Shopify: the app's routes on the collector (shopify-app/ holds its Shopify side: shopify.app.toml and
// the theme app embed). Docs: shopify-app/README.md.
//
// The one-click path a merchant takes: install from Shopify (managed install: the scopes are in shopify.app.toml) ->
// the admin opens /shopify with a session token -> the first open exchanges it for the store's Admin API token, makes
// the store's GenClass app (an ordinary app with a private dashboard link, no account) and writes the app metafield
// the theme embed reads -> "Turn on" opens the theme editor with the embed switched on -> the first visit arrives.
//
// Routes (all under genclass.dev/shopify*):
//   GET  /shopify, /shopify/live, /shopify/dashboard, /shopify/settings, /shopify/plan
//                                                           the embedded pages (a session token in the query)
//   GET  /shopify/bounce                                    App Bridge's page that comes back with a session token
//   GET  /shopify/api/state      PUT /shopify/api/settings  POST /shopify/api/security
//   GET  /shopify/api/products   the store's products from Shopify, with what shoppers met on each (src/shopify/products.ts)
//   GET|POST /shopify/api/cluks  GET /shopify/api/cluks/insights (Cluks for the store, src/shopify/cluks.ts)
//   GET|POST /shopify/api/plan   the store's plan, charged through Shopify Billing (src/shopify/billing.ts); 404 unless SHOPIFY_PLANS = "on"
//   POST /shopify/api/offer      accept the store's own offer (Shopify's approval page) or cancel its Custom plan
//                                                           (Authorization: Bearer <session token>)
//   POST /shopify/webhooks       app/uninstalled, app_subscriptions/update and the three compliance topics (HMAC)
//
// Invariants:
// - The store is always the session token's `dest` (or the webhook's signed body and header), never the query alone.
// - The store's dashboard is GenClass's own private-link dashboard, framed in the admin only for the store that owns
//   it (shopifyFrame: frame-ancestors names that store and admin.shopify.com; nothing else changes on it).
// - Nothing in the app leads to GenClass's own site, accounts or plans, where paying goes through Stripe: an App Store
//   app charges only through Shopify Billing (App Store requirements 1.2.1 and 1.2.2; Shopify's review of 2026-12-21).
//   The framed dashboard is GenClass's own page, so shopifyFrame takes those links out of it. The app once offered to
//   add the store to a GenClass account; that was the way there, and it is gone. A store whose app joined an account
//   before then keeps both.
// - Uninstalling drops the Admin API token at once; the app and its data stay for a reinstall until shop/redact,
//   which deletes them when no GenClass account holds the app (an app added to an account is the account's).
// - Nothing here changes what the runtime does on a page: it writes the settings the store chose to the metafield.
import type { Env, HandleOptions } from "../collector.js";
import { authConfig } from "../auth.js";
import { createProject, forgetToken, PROJECT_COLUMNS, projectBySecret, randomBase62, sanitizeName, type D1Like, type Project } from "../dashboard.js";
import { forgetExports } from "../export.js";
import { esc } from "../escape.js";
import { securityHeaders } from "../pages.js";
import { unlinkProject } from "../github/store.js";
import { overBudget } from "../billing.js";
import { json, readCapped } from "../http.js";
import { routeCyber } from "../cyber.js";
import { forgetPlatform } from "../platform/lifecycle.js";
import { forgetRecordings } from "../watch.js";
import { forgetMilestones } from "../milestones.js";
import { adminGql, setRuntimeConfig, shopInfo, type Gql } from "./admin.js";
import { billingJson, cancelPlan, clearPlan, customPlan, devStore, FREE_BILLING, planList, plansOn, readOffer, startPlan, storeDeal, STORE_PLANS, storedPlan, storePlanById, syncStorePlan, testShop, trialLeft, type Interval, type StoreBilling } from "./billing.js";
import { routeStoreCluks } from "./cluks.js";
import { appPage, bouncePage, errorPage, landingPage, tokenPage, type AppView } from "./pages.js";
import { readsProducts, storeProducts } from "./products.js";
import { cleanShop, exchangeToken, refreshAccess, seal, shopifyApp, storeHandle, unseal, verifySessionToken, verifyWebhook, type AccessGrant, type Fetch, type ShopifyApp } from "./session.js";
import {
  DEFAULT_SETTINGS,
  forgetShop,
  getShop,
  insertShop,
  markUninstalled,
  readSettings,
  runtimeConfig,
  saveAccess,
  SHOPIFY_MODEL,
  SHOPIFY_ORT,
  SHOPIFY_RUNTIME,
  CONFIG_PIN,
  saveDetails,
  saveSettings,
  shopByToken,
  type Settings,
  type ShopRow,
} from "./store.js";

const WEBHOOK_MAX = 256 * 1024;

/** Whether `path` is one of this module's routes. */
export const shopifyPath = (path: string): boolean => path === "/shopify" || path.startsWith("/shopify/");

function nonceOf(): string {
  return randomBase62(22);
}

/** The headers of a page Shopify's admin frames: its CSP names this store and admin.shopify.com as the only framers. */
function embeddedHeaders(nonce: string, shop: string | null): Record<string, string> {
  const ancestors = shop ? `https://${shop} https://admin.shopify.com` : "https://admin.shopify.com";
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-robots-tag": "noindex, nofollow",
    "x-content-type-options": "nosniff",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
    "content-security-policy":
      `default-src 'self'; script-src 'nonce-${nonce}' https://cdn.shopify.com; style-src 'self' 'unsafe-inline' https://cdn.shopify.com; ` +
      `font-src 'self' data: https://cdn.shopify.com https://fonts.shopifycdn.com; img-src 'self' data: https:; ` +
      `connect-src 'self' https://*.shopify.com https://*.shopifycloud.com https://*.shopifysvc.com; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors ${ancestors}`,
  };
}

function page(status: number, body: string, nonce: string, shop: string | null): Response {
  return new Response(body, { status, headers: embeddedHeaders(nonce, shop) });
}

function topPage(status: number, body: string, nonce: string): Response {
  return new Response(body, { status, headers: securityHeaders(nonce, {}, { account: true }) });
}

/** Where the app opens inside the store's admin. */
export const adminAppUrl = (shop: string, app: ShopifyApp): string => `https://admin.shopify.com/store/${storeHandle(shop)}/apps/${app.handle}`;

/** The theme editor with the GenClass embed switched on (the merchant presses Save). */
export const activateUrl = (shop: string, app: ShopifyApp): string =>
  `https://${shop}/admin/themes/current/editor?context=apps&activateAppId=${encodeURIComponent(app.key)}/genclass`;


interface Store {
  row: ShopRow;
  settings: Settings;
  /** The Admin API, or null when no token works (uninstalled, or Shopify said no). */
  gql: Gql | null;
  project: Project | null;
  /** The private dashboard secret, or null when the link no longer opens the app (the owner made a new one). */
  secret: string | null;
}

/** The store's Admin API token, refreshed when it ran out; null when there is none that works. */
async function accessFor(env: Env, db: D1Like, app: ShopifyApp, row: ShopRow, f: Fetch, now: Date): Promise<string | null> {
  const access = await unseal(env, row.shop, "access", row.access);
  if (!access) return null;
  const expires = row.access_expires ? Date.parse(row.access_expires) : null;
  if (expires === null || expires - 60_000 > now.getTime()) return access;
  const refresh = await unseal(env, row.shop, "refresh", row.refresh);
  if (!refresh || (row.refresh_expires && Date.parse(row.refresh_expires) <= now.getTime())) return null;
  const g = await refreshAccess(row.shop, refresh, app, f, now);
  if (!g) return null;
  await storeGrant(env, db, row.shop, g, now);
  return g.access;
}

async function storeGrant(env: Env, db: D1Like, shop: string, g: AccessGrant, now: Date): Promise<void> {
  await saveAccess(
    db,
    shop,
    { access: await seal(env, shop, "access", g.access), accessExpires: g.accessExpires, refresh: g.refresh ? await seal(env, shop, "refresh", g.refresh) : null, refreshExpires: g.refreshExpires, scopes: g.scopes },
    now,
  );
}

async function projectOf(db: D1Like, token: string): Promise<Project | null> {
  return db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE token = ?`).bind(token).first<Project>();
}

/** Write the embed's configuration when it is not current (a new store, new settings, a new runtime pin). */
async function pushConfig(env: Env, db: D1Like, s: Store, now: Date, force = false): Promise<boolean> {
  if (!s.gql) return false;
  if (!force && s.row.pushed === CONFIG_PIN) return true;
  const info = await shopInfo(s.gql);
  if (!info) return false;
  const ok = await setRuntimeConfig(s.gql, info.installation, runtimeConfig(s.row.token, s.settings, authConfig(env).origin));
  await saveDetails(db, s.row.shop, { name: info.name || null, domain: info.domain, pushed: ok ? CONFIG_PIN : null }, now);
  if (ok) s.row.pushed = CONFIG_PIN;
  if (info.name) s.row.name = info.name;
  if (info.domain) s.row.domain = info.domain;
  return ok;
}

/**
 * The store behind a checked session token, made on its first open: the Admin API token (token exchange), the
 * store's GenClass app and its row, and the embed's configuration. A string is what went wrong, for the page.
 * A store whose token was given before the app read products gets a new one, with what it has approved since.
 */
async function ensureStore(env: Env, db: D1Like, app: ShopifyApp, shop: string, idToken: string, f: Fetch, now: Date): Promise<Store | string> {
  let row = await getShop(db, shop);
  let access = row && readsProducts(row.scopes) ? await accessFor(env, db, app, row, f, now) : null;
  let grant: AccessGrant | null = null;
  if (!access) {
    grant = await exchangeToken(shop, idToken, app, f, now);
    access = grant ? grant.access : row ? await accessFor(env, db, app, row, f, now) : null;
    if (!access) return "Shopify did not let GenClass into this store just now. Reload the page; if it keeps happening, reinstall the app.";
  }
  const gql = adminGql(shop, access, f);
  try {
    if (!row) {
      const info = await shopInfo(gql);
      const p = await createProject(db, sanitizeName(info?.name || storeHandle(shop)), now);
      try {
        await insertShop(db, {
          shop,
          token: p.token,
          link: await seal(env, shop, "link", p.secret),
          name: info?.name || null,
          domain: info?.domain ?? null,
          settings: JSON.stringify(DEFAULT_SETTINGS),
          installed: now.toISOString(),
        });
      } catch {
        // another first open made the row a moment earlier: keep that one, and the app made here goes
        await db.prepare("DELETE FROM projects WHERE token = ? AND account_id IS NULL").bind(p.token).run();
        forgetToken(p.token);
      }
      row = await getShop(db, shop);
      if (!row) return "GenClass could not save this store. Reload the page.";
    }
    if (grant) await storeGrant(env, db, shop, grant, now);
  } catch {
    return "GenClass for Shopify is not set up on this server (its encryption key is missing).";
  }
  return storeOf(env, db, row, gql);
}

async function storeOf(env: Env, db: D1Like, row: ShopRow, gql: Gql | null): Promise<Store> {
  const secret = await unseal(env, row.shop, "link", row.link);
  const project = await projectOf(db, row.token);
  // the link opens this app only while its hash is the app's (an owner who made a new agent link replaced it)
  const linked = secret ? await projectBySecret(db, secret) : null;
  return { row, settings: readSettings(row.settings), gql, project, secret: linked && linked.token === row.token ? secret : null };
}

/** The store of an API call (Authorization: Bearer <session token>), or the error response. */
async function apiStore(request: Request, env: Env, db: D1Like, app: ShopifyApp, f: Fetch, now: Date): Promise<Store | Response> {
  const auth = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  const s = m ? await verifySessionToken(m[1], app, now) : null;
  if (!s) return json(401, { ok: false, error: "session expired; reload the page" }, { "x-shopify-retry-invalid-session-request": "1" });
  const row = await getShop(db, s.shop);
  if (!row || row.uninstalled) return json(401, { ok: false, error: "open GenClass from your Shopify admin first" });
  const access = await accessFor(env, db, app, row, f, now);
  return storeOf(env, db, row, access ? adminGql(row.shop, access, f) : null);
}

/** The admin's query for links inside the app: what App Bridge and the bounce need, never the token or the HMAC. */
function keptQuery(q: URLSearchParams, shop: string): string {
  const out = new URLSearchParams();
  out.set("shop", shop);
  for (const k of ["host", "locale"]) {
    const v = q.get(k);
    if (v && v.length <= 200 && /^[A-Za-z0-9=_.-]+$/.test(v)) out.set(k, v);
  }
  out.set("embedded", "1");
  return `?${out.toString()}`;
}

function viewOf(s: Store, env: Env, app: ShopifyApp, kind: AppView["kind"], idToken: string, query: string): AppView {
  const origin = authConfig(env).origin;
  return {
    kind,
    apiKey: app.key,
    shop: s.row.shop,
    name: s.row.name || storeHandle(s.row.shop),
    domain: s.row.domain || s.row.shop,
    token: s.row.token,
    secret: s.secret,
    firstEvent: s.project?.first_event ?? null,
    lastEvent: s.project?.last_event ?? null,
    settings: s.settings,
    activateUrl: activateUrl(s.row.shop, app),
    plans: plansOn(env),
    origin,
    idToken,
    query,
  };
}

/** The app's pages inside the admin and what each one is. */
const PAGES: Record<string, AppView["kind"] | undefined> = {
  "/shopify": "home",
  "/shopify/live": "live",
  "/shopify/dashboard": "dashboard",
  "/shopify/settings": "settings",
  "/shopify/plan": "plan",
};

/**
 * POST /shopify/api/offer {action}: "accept" asks Shopify for the store's Custom plan at the price GenClass offered it
 * (shopify_shops.offer_cents, billing.ts readOffer) and answers with Shopify's approval page; "cancel" ends the Custom
 * plan now (Free again). Works whether or not plans are on sale (SHOPIFY_PLANS): the offer is this store's alone.
 */
async function offerAction(request: Request, env: Env, db: D1Like, app: ShopifyApp, s: Store, now: Date): Promise<Response> {
  const raw = await readCapped(request, 1024);
  let action: unknown = null;
  try {
    const v: unknown = raw ? JSON.parse(new TextDecoder().decode(raw)) : null;
    action = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>).action : null;
  } catch {
    action = null;
  }
  if (action !== "accept" && action !== "cancel") return json(400, { ok: false, error: "accept or cancel" });
  if (!s.gql || !s.project) return json(503, { ok: false, error: "Shopify did not let GenClass in just now. Reload the page." });
  if (await overBudget(env.AUTH_LIMIT, "shopify-plan", s.row.shop)) return json(429, { ok: false, error: "too many tries in a minute; try again in a moment" }, { "retry-after": "60" });
  const cur = await syncStorePlan(db, s.gql, s.project.token, now);
  if (!cur) return json(502, { ok: false, error: "Shopify did not answer. Try again in a moment." });
  if (action === "cancel") {
    if (cur.plan.id !== "custom" || !cur.id) return json(200, { ok: true, url: null, ...billingJson(cur) });
    const err = await cancelPlan(s.gql, cur.id);
    if (err) return json(502, { ok: false, error: err });
    const after = (await syncStorePlan(db, s.gql, s.project.token, now)) ?? FREE_BILLING;
    return json(200, { ok: true, url: null, ...billingJson(after) });
  }
  const offer = await readOffer(db, s.row.shop);
  if (!offer) return json(404, { ok: false, error: "There is no offer for this store." });
  if (cur.plan.id === "custom") return json(200, { ok: true, url: null, ...billingJson(cur) });
  const test = testShop(env.SHOPIFY_TEST_SHOPS, s.row.shop) || (await devStore(s.gql));
  const r = await startPlan(s.gql, { plan: customPlan(offer.cents, offer.days), interval: "monthly", returnUrl: `${adminAppUrl(s.row.shop, app)}/shopify`, test, trialDays: offer.days });
  if ("error" in r) return json(502, { ok: false, error: r.error });
  return json(200, { ok: true, url: r.url, test });
}

/**
 * POST /shopify/api/plan {plan, interval}: Free ends the store's subscription now; a paid plan asks Shopify for one
 * and answers with the page the owner approves it on (the page opens it in the whole window). Choosing what the store
 * already has changes nothing.
 */
async function choosePlan(request: Request, env: Env, db: D1Like, app: ShopifyApp, s: Store, now: Date): Promise<Response> {
  const raw = await readCapped(request, 1024);
  let body: Record<string, unknown> | null = null;
  try {
    const v: unknown = raw ? JSON.parse(new TextDecoder().decode(raw)) : null;
    body = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  const plan = storePlanById(body?.plan);
  if (!plan) return json(400, { ok: false, error: "choose free, grow or scale" });
  const interval: Interval = body?.interval === "yearly" && plan.yearly ? "yearly" : "monthly";
  if (!s.gql || !s.project) return json(503, { ok: false, error: "Shopify did not let GenClass in just now. Reload the page." });
  if (await overBudget(env.AUTH_LIMIT, "shopify-plan", s.row.shop)) return json(429, { ok: false, error: "too many tries in a minute; try again in a moment" }, { "retry-after": "60" });
  const cur = await syncStorePlan(db, s.gql, s.project.token, now);
  if (!cur) return json(502, { ok: false, error: "Shopify did not answer. Try again in a moment." });
  if (cur.plan.id === plan.id && (plan.id === "free" || cur.interval === interval)) return json(200, { ok: true, url: null, ...billingJson(cur) });
  if (plan.id === "free") {
    const err = cur.id ? await cancelPlan(s.gql, cur.id) : null;
    if (err) return json(502, { ok: false, error: err });
    const after = (await syncStorePlan(db, s.gql, s.project.token, now)) ?? FREE_BILLING;
    return json(200, { ok: true, url: null, ...billingJson(after) });
  }
  const test = testShop(env.SHOPIFY_TEST_SHOPS, s.row.shop) || (await devStore(s.gql));
  const r = await startPlan(s.gql, { plan, interval, returnUrl: `${adminAppUrl(s.row.shop, app)}/shopify/plan`, test, trialDays: await trialLeft(s.gql, plan, now) });
  if ("error" in r) return json(502, { ok: false, error: r.error });
  return json(200, { ok: true, url: r.url, test });
}

/** GET /shopify and the app's other pages (PAGES). */
async function embedded(kind: AppView["kind"], request: Request, url: URL, env: Env, db: D1Like, app: ShopifyApp, f: Fetch, now: Date): Promise<Response> {
  const nonce = nonceOf();
  const q = url.searchParams;
  const shopQ = cleanShop(q.get("shop"));
  const idToken = q.get("id_token");
  const session = idToken ? await verifySessionToken(idToken, app, now) : null;
  if (!session || !idToken) {
    const framed = request.headers.get("sec-fetch-dest") === "iframe";
    // App Bridge's own reload (a ?shopify-reload link) fetches the page with the token in a header and writes the
    // answer into its page, whose script nonce is not this page's: so the answer only sends the frame on, token in
    // the query, where the page loads as itself
    const bearer = /^Bearer\s+([A-Za-z0-9_.-]{20,4096})$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
    if (bearer && request.headers.get("x-shopify-bounce") === "1") {
      const ok = await verifySessionToken(bearer, app, now);
      if (ok) {
        const to = new URLSearchParams(q);
        to.delete("shopify-reload");
        to.set("id_token", bearer);
        return page(200, `<!doctype html><meta http-equiv="refresh" content="0;url=${esc(`${url.pathname}?${to.toString()}`)}">`, nonce, ok.shop);
      }
    }
    // opened outside the admin (an install link, a bookmark): into the admin, where Shopify signs the request
    if (shopQ && q.get("embedded") !== "1" && !framed) return new Response(null, { status: 302, headers: { location: adminAppUrl(shopQ, app), "cache-control": "no-store" } });
    // in the admin without a token (a title bar button, a reload of the frame): this page asks App Bridge for one and
    // opens again with it, looking like the page it becomes
    if (shopQ || framed) return page(200, tokenPage(nonce, app.key, kind), nonce, shopQ);
    const listing = (env.SHOPIFY_LISTING_URL ?? "").trim();
    return topPage(200, landingPage(nonce, { installUrl: /^https:\/\/apps\.shopify\.com\/[a-z0-9-]+$/.test(listing) ? listing : null, ready: true }), nonce);
  }
  const s = await ensureStore(env, db, app, session.shop, idToken, f, now);
  if (typeof s === "string") return page(500, errorPage(nonce, app.key, s), nonce, session.shop);
  // the embed's configuration, before the merchant turns the embed on (a new store, or a new runtime pin)
  await pushConfig(env, db, s, now).catch(() => false);
  const v = viewOf(s, env, app, kind, idToken, keptQuery(q, session.shop));
  // the Plan page shows what Shopify says now (back from approving a charge, or after a change in Shopify)
  // without plans on sale (SHOPIFY_PLANS) /shopify/plan is Home: the app is free and shows no price
  if (kind === "plan" && v.plans) {
    const b: StoreBilling | null = s.gql && s.project ? await syncStorePlan(db, s.gql, s.project.token, now).catch(() => null) : null;
    v.billing = b ?? FREE_BILLING;
    v.billingKnown = !!b;
    v.returned = q.has("charge_id");
    v.trialLeft = s.gql ? await trialLeft(s.gql, STORE_PLANS[1]!, now).catch(() => 0) : 0;
  } else if (kind === "home") {
    // back from Shopify's approval page for the store's own offer: what Shopify says now
    if (q.has("charge_id") && s.gql && s.project) await syncStorePlan(db, s.gql, s.project.token, now).catch(() => null);
    v.returned = q.has("charge_id");
    v.deal = await storeDeal(db, s.row.shop, s.row.token, now).catch(() => undefined);
    if (v.plans) v.storePlan = await storedPlan(db, s.row.token).catch(() => undefined);
  }
  return page(200, appPage(nonce, v), nonce, session.shop);
}

/** Every route of the Shopify app, or null when `path` is not one of them. */
export async function routeShopify(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  if (!shopifyPath(path)) return null;
  const app = shopifyApp(env);
  const m = request.method;
  const now = (opts.now ?? (() => new Date()))();
  const f: Fetch = opts.fetch ?? ((u, i) => fetch(u, i));
  const db = env.DB;
  // the runtime's files for storefronts: needed by every store, whatever this collector's Shopify settings
  if (path.startsWith("/shopify/cdn/") && (!app || !db)) return m === "GET" || m === "HEAD" ? shopifyCdn(request, path, f) : json(405, { ok: false, error: "method not allowed" });
  if (!app || !db) {
    if (path.startsWith("/shopify/api/") || path === "/shopify/webhooks") return json(503, { ok: false, error: "GenClass for Shopify is not set up on this server" });
    const nonce = nonceOf();
    return topPage(503, landingPage(nonce, { installUrl: null, ready: false }), nonce);
  }

  if (path.startsWith("/shopify/cdn/")) {
    if (m !== "GET" && m !== "HEAD") return json(405, { ok: false, error: "method not allowed" });
    return shopifyCdn(request, path, f);
  }

  if (path === "/shopify/webhooks") {
    if (m !== "POST") return json(405, { ok: false, error: "method not allowed" });
    return webhook(request, env, db, app, f, now);
  }

  const kind = PAGES[path];
  if (kind) {
    if (m !== "GET" && m !== "HEAD") return json(405, { ok: false, error: "method not allowed" });
    return embedded(kind, request, url, env, db, app, f, now);
  }

  // the redirect URL shopify.app.toml must name; managed install never sends anyone here, so it opens the app
  if (path === "/shopify/auth/callback") {
    const shop = cleanShop(url.searchParams.get("shop"));
    return new Response(null, { status: 302, headers: { location: shop ? adminAppUrl(shop, app) : "/shopify", "cache-control": "no-store" } });
  }

  if (path === "/shopify/bounce") {
    const nonce = nonceOf();
    return page(200, bouncePage(nonce, app.key), nonce, cleanShop(url.searchParams.get("shop")));
  }

  if (path.startsWith("/shopify/api/")) {
    const s = await apiStore(request, env, db, app, f, now);
    if (s instanceof Response) return s;
    if (path === "/shopify/api/state") {
      if (m !== "GET") return json(405, { ok: false, error: "method not allowed" });
      if (s.row.pushed !== CONFIG_PIN) await pushConfig(env, db, s, now).catch(() => false);
      return json(200, {
        ok: true,
        firstEvent: s.project?.first_event ?? null,
        lastEvent: s.project?.last_event ?? null,
        name: s.row.name || storeHandle(s.row.shop),
        domain: s.row.domain || s.row.shop,
        linked: !!s.secret,
      });
    }
    if (path === "/shopify/api/settings") {
      if (m !== "PUT") return json(405, { ok: false, error: "method not allowed" });
      const raw = await readCapped(request, 2048);
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(new TextDecoder().decode(raw)) : null;
      } catch {
        body = null;
      }
      if (!body || typeof body !== "object") return json(400, { ok: false, error: "send the settings as JSON" });
      const next = readSettings({ ...s.settings, ...(body as Record<string, unknown>) });
      await saveSettings(db, s.row.shop, next, now);
      s.settings = next;
      s.row.pushed = null;
      const pushed = await pushConfig(env, db, s, now, true).catch(() => false);
      return json(200, { ok: true, settings: next, pushed });
    }
    if (path === "/shopify/api/products") {
      if (m !== "GET") return json(405, { ok: false, error: "method not allowed" });
      const r = s.gql ? await storeProducts(s.gql, db, s.project?.token ?? null, now) : null;
      return r ? json(200, { ok: true, ...r }, { "cache-control": "no-store" }) : json(502, { ok: false, error: "Shopify did not answer. Try again in a moment." });
    }
    if (path === "/shopify/api/offer") {
      if (m !== "POST") return json(405, { ok: false, error: "method not allowed" });
      return offerAction(request, env, db, app, s, now);
    }
    if (path === "/shopify/api/plan") {
      if (!plansOn(env)) return json(404, { ok: false, error: "GenClass for Shopify is free: there is no plan to choose" });
      if (m === "GET") {
        const b = s.gql && s.project ? await syncStorePlan(db, s.gql, s.project.token, now) : null;
        return json(200, { ok: true, ...billingJson(b ?? FREE_BILLING), synced: !!b, plans: planList() });
      }
      if (m !== "POST") return json(405, { ok: false, error: "method not allowed" });
      return choosePlan(request, env, db, app, s, now);
    }
    if (path === "/shopify/api/security") {
      if (m !== "POST") return json(405, { ok: false, error: "method not allowed" });
      // the public check (src/cyber.ts) on the store's own address: what its pages show about its software
      const site = s.row.domain || s.row.shop;
      const req = new Request(`${authConfig(env).origin}/api/cyber/check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site }) });
      const r = await routeCyber(null, req, "/api/cyber/check", (u, i) => f(u, i as RequestInit));
      return r ?? json(502, { ok: false, error: "the check did not answer" });
    }
    // Cluks for this store (src/shopify/cluks.ts): questions, and the suggestions from its recordings
    const ck = await routeStoreCluks(request, url, path, env, db, s, f, now, opts.waitUntil);
    if (ck) return ck;
    return json(404, { ok: false, error: "not found" });
  }

  return null;
}

// --------------------------------------------------------------------------------------------- the runtime's files

/**
 * Runtimes that runtimeConfig named before SHOPIFY_RUNTIME. A store's theme goes on asking for the one its metafield names
 * until somebody opens the app there or saves its settings (pushConfig), which can be months, and GenClass is off on a
 * store whose version is not served. So a version is added here when SHOPIFY_RUNTIME moves on, and not taken out while a
 * store's `pushed` (shopify_shops) still names it.
 */
export const EARLIER_RUNTIMES: readonly string[] = ["0.3.0", "0.3.3", "0.3.4", "0.3.5"];

/** The packages and versions the mirror serves, and nothing else: what runtimeConfig names, or named before. */
const MIRRORED: readonly string[] = [
  ...[SHOPIFY_RUNTIME, ...EARLIER_RUNTIMES].map((v) => `@genclass/runtime@${v}/dist/`),
  `@genclass/runtime-model@${SHOPIFY_MODEL}/files/`,
  `onnxruntime-web@${SHOPIFY_ORT}/dist/`,
];
const JSDELIVR = "https://cdn.jsdelivr.net/npm/";

/**
 * GET /shopify/cdn/npm/<package>@<version>/<file>: the pinned runtime, model and onnxruntime-web files, fetched from
 * jsDelivr and cached at the edge. Only the MIRRORED prefixes, only plain file names; the bytes are passed on
 * unchanged (the script tag's SRI hash checks the main file in the shopper's browser). CORS is open: storefronts on
 * any domain load these with dynamic import() and fetch().
 */
async function shopifyCdn(request: Request, path: string, f: Fetch): Promise<Response> {
  const rest = path.slice("/shopify/cdn/npm/".length);
  if (!path.startsWith("/shopify/cdn/npm/") || rest.length > 200 || !/^[A-Za-z0-9@._/-]+$/.test(rest) || rest.includes("..") || rest.includes("//") || !MIRRORED.some((p) => rest.startsWith(p) && rest.length > p.length)) {
    return json(404, { ok: false, error: "not found" }, { "access-control-allow-origin": "*" });
  }
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const key = new Request(`https://genclass.dev/shopify/cdn/npm/${rest}`, { method: "GET" });
  const hit = cache ? await cache.match(key).catch(() => undefined) : undefined;
  if (hit) return request.method === "HEAD" ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
  let up: Response;
  try {
    up = await f(`${JSDELIVR}${rest}`, { signal: AbortSignal.timeout(15_000) });
  } catch {
    return json(502, { ok: false, error: "the file could not be fetched" }, { "access-control-allow-origin": "*", "retry-after": "10" });
  }
  if (up.status !== 200) return json(up.status === 404 ? 404 : 502, { ok: false, error: "not found" }, { "access-control-allow-origin": "*" });
  const type = up.headers.get("content-type") ?? (rest.endsWith(".wasm") ? "application/wasm" : rest.endsWith(".js") || rest.endsWith(".mjs") ? "application/javascript; charset=utf-8" : "application/octet-stream");
  const res = new Response(await up.arrayBuffer(), {
    status: 200,
    headers: {
      "content-type": type,
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
    },
  });
  if (cache) await cache.put(key, res.clone()).catch(() => undefined);
  return request.method === "HEAD" ? new Response(null, { status: 200, headers: res.headers }) : res;
}

// --------------------------------------------------------------------------------------------- webhooks

async function webhook(request: Request, env: Env, db: D1Like, app: ShopifyApp, f: Fetch, now: Date): Promise<Response> {
  const raw = await readCapped(request, WEBHOOK_MAX);
  if (raw === null) return json(413, { ok: false, error: "body too large" });
  if (!(await verifyWebhook(raw, request.headers.get("x-shopify-hmac-sha256"), app))) return json(401, { ok: false, error: "bad signature" });
  const topic = (request.headers.get("x-shopify-topic") ?? "").toLowerCase();
  let body: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(raw));
    if (!v || typeof v !== "object" || Array.isArray(v)) return json(401, { ok: false, error: "not a webhook" });
    body = v as Record<string, unknown>;
  } catch {
    return json(401, { ok: false, error: "not a webhook" });
  }
  const shop = cleanShop(request.headers.get("x-shopify-shop-domain")) ?? cleanShop(body.shop_domain) ?? cleanShop(body.myshopify_domain);
  if (!shop) return json(200, { ok: true });
  if (topic === "app/uninstalled") {
    await markUninstalled(db, shop, now);
    // Shopify cancels the store's subscription when the app goes: its app is on Free again
    const row = await getShop(db, shop);
    if (row) await clearPlan(db, row.token);
  } else if (topic === "app_subscriptions/update") {
    // the store's plan changed in Shopify (approved, cancelled, declined, frozen): ask Shopify what it is now
    const row = await getShop(db, shop);
    const access = row && !row.uninstalled ? await accessFor(env, db, app, row, f, now).catch(() => null) : null;
    if (row && access) await syncStorePlan(db, adminGql(shop, access, f), row.token, now).catch(() => null);
    else if (row) {
      // no way into the store's Admin API: an end of the subscription the store's app has is enough to go by
      const sub = (body.app_subscription ?? {}) as { status?: unknown; admin_graphql_api_id?: unknown };
      const st = String(sub.status ?? "").toUpperCase();
      if (typeof sub.admin_graphql_api_id === "string" && ["CANCELLED", "DECLINED", "EXPIRED", "FROZEN"].includes(st)) await clearPlan(db, row.token, sub.admin_graphql_api_id);
    }
  } else if (topic === "shop/redact") {
    await redactShop(env, db, shop);
  }
  // customers/data_request and customers/redact: GenClass keeps nothing keyed to a Shopify customer (recordings carry
  // no customer id, and e-mail addresses and long digit runs in them are dots), so there is nothing to send or delete.
  return json(200, { ok: true });
}

/** shop/redact: the store's row, and its GenClass app with everything kept for it when no GenClass account holds it. */
async function redactShop(env: Env, db: D1Like, shop: string): Promise<void> {
  // what the store asked Cluks and had made from its recordings, counted by day under the store's name
  await db.prepare("DELETE FROM suggest_usage WHERE account_id IN (?, ?)").bind(`cluks:shop:${shop}`, `insights:shop:${shop}`).run().catch(() => undefined);
  const row = await getShop(db, shop);
  if (!row) return;
  const p = await projectOf(db, row.token);
  if (p && !p.account_id) {
    await db.batch([
      ...["daily", "hourly", "recent", "sessions", "visits", "agent_reports", "agent_log"].map((t) => db.prepare(`DELETE FROM ${t} WHERE token = ?`).bind(p.token)),
      db.prepare("DELETE FROM projects WHERE token = ? AND account_id IS NULL").bind(p.token),
    ]);
    await db.prepare("DELETE FROM app_keys WHERE ?1 IN (project_token, token)").bind(p.token).run().catch(() => undefined);
    await db.prepare("DELETE FROM suggest_usage WHERE account_id IN (?, ?, ?)").bind(...["run", "wait", "tries"].map((x) => `insights-${x}:${p.token}`)).run().catch(() => undefined);
    await db.prepare("DELETE FROM errors WHERE token = ?").bind(p.token).run().catch(() => undefined);
    if (p.id) {
      await db.prepare("DELETE FROM integrations WHERE project_id = ?").bind(p.id).run().catch(() => undefined);
      await db.prepare("DELETE FROM forward_log WHERE project_id = ?").bind(p.id).run().catch(() => undefined);
      await db.prepare("DELETE FROM project_moves WHERE project_id = ?").bind(p.id).run().catch(() => undefined);
      await forgetMilestones(db, p.id);
      await unlinkProject(db, p.id).catch(() => undefined);
    }
    await forgetRecordings(db, env.BUCKET, [p.token]).catch(() => undefined);
    // errors, traces, logs, metrics, page speed, releases, jobs and source maps (src/platform/lifecycle.ts)
    await forgetPlatform(db, env.BUCKET, [p.token]);
    forgetToken(p.token);
    await forgetExports(db, env.BUCKET, [p.token]).catch(() => undefined);
  }
  await forgetShop(db, shop);
}

// --------------------------------------------------------------------------------------------- the framed dashboard

/**
 * GenClass's own site, wherever the dashboard links to it: the site, accounts, signing in, the sample, and where its
 * code and community are. Its pages sell GenClass's plans through Stripe, so inside Shopify none of them is reachable
 * (App Store requirement 1.2.1): FRAMED_CSS hides the links and FRAMED_JS refuses a click on one.
 */
export const OUTSIDE: readonly string[] = [
  'a[href^="https://genclass.dev"]',
  'a[href*="/account/billing"]',
  'a[href^="/account"]',
  'a[href^="/login"]',
  'a[href^="/signup"]',
  'a[href^="/start"]',
  'a[href^="/dashboard/sample"]',
  'a[href^="https://discord.gg"]',
  'a[href^="https://github.com/genclass-dev"]',
];
/**
 * The script added to a framed dashboard: a link to GenClass's own site does nothing (this app's own dashboard and its
 * exports are not that), and anything else that leaves the dashboard opens in a new tab, not in the frame. What would
 * open the dashboard's install commands goes where a store does it: the theme editor with the embed on
 * (data-shop="activate", and any of them before the first visit), else the app's Settings.
 */
const FRAMED_JS =
  `document.addEventListener("click",function(e){var c=e.target&&e.target.closest?e.target.closest('[data-shop],[data-open="m-connect"],#lw-setup'):null;` +
  `if(c){e.preventDefault();e.stopImmediatePropagation();var k=c.getAttribute("data-shop");try{if(parent!==window){` +
  `if(k==="activate"||(!k&&!parent.CFG.firstEvent))parent.open(parent.CFG.activateUrl,"_top");else parent.gcGo("/shopify/settings"+parent.CFG.query)}}catch(x){}return}` +
  `var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;` +
  `var h=a.getAttribute("href")||"";if(h.charAt(0)==="#")return;var u;try{u=new URL(a.href,location.href)}catch(x){return}` +
  `var own=u.origin===location.origin||/(^|\\.)genclass\\.(dev|ai)$/.test(u.hostname),here=u.pathname===location.pathname||u.pathname.indexOf("/api/projects/")===0;` +
  `if((own&&!here)||u.hostname==="discord.gg"||/^https:\\/\\/github\\.com\\/genclass-dev/i.test(u.href)){e.preventDefault();e.stopImmediatePropagation();return}` +
  `if(a.target||(own&&u.pathname===location.pathname))return;a.target="_blank";a.rel="noopener"},true);`;
/**
 * A store owner sees a Shopify app, never the tools GenClass has for people who write code (the owner, 2026-12-30):
 * prompts for a coding agent (data-agent), MCP, Closed loop, API keys, install commands, and the tour, which walks
 * through them. The theme embed is the install and Cluks says every fix the way Shopify's admin does it. The
 * platform's views (.pf-view, src/platform/ui.ts: traces, logs, source maps, Sentry) are for developers too.
 */
export const CODE_ONLY: readonly string[] = [
  "[data-agent]",
  "[data-tour-start]",
  ".ov-meta>#status+span",
  ...["mcp", "loop", "keys", "connect"].flatMap((id) => [`a[href="#${id}"]`, `#${id}`]),
  "#getc",
  "#hconnect",
  "#m-connect",
  ".hm-fixbar",
  ".pf-view",
];
/**
 * What a store has no use for inside Shopify: CODE_ONLY, the lock on the private link (it would lock the store out of
 * its own dashboard here), the link's plan badge, the dashboard's own Sign in and "Add to an account", every link in
 * OUTSIDE, and the banners that name GenClass's own plans (what a plan leaves out: pages.ts #prolock and #ixlock,
 * watch-ui.ts .lw-lock and its note).
 */
const FRAMED_CSS =
  `${CODE_ONLY.join(",")},.sb-in,.sb-ws,#hprotect,.sb-help hr,#prolock,#ixlock,.lw-lock,${OUTSIDE.join(",")}{display:none!important}` +
  // apart: a browser without :has() drops the whole rule
  `.uh:has(+#getc),li:has(>a[href="#mcp"]),li:has(>a[href="#loop"]),li:has(>a[href="#keys"]),.rc-note:not(.warn):has(a[href*="/account/billing"]),.keyrow:has(a[href^="/login"]){display:none!important}`;

/**
 * The dashboard of a store with no visit yet, and its Visitors view before the first count: the Shopify setup in place
 * of the general one (src/connect-ways.ts: a coding agent, a terminal, a script tag), in the same card. The dashboard's
 * script shows and hides both boxes by their ids and writes into #wz-wt and #ixold.
 */
export function shopSetup(html: string, domain: string): string {
  const at = html.indexOf('<section id="nodata"'), end = html.indexOf('<div id="content"');
  if (at >= 0 && end > at) {
    const open = /^<section id="nodata"[^>]*>/.exec(html.slice(at, end))?.[0] ?? '<section id="nodata">';
    const rail = ["Install GenClass", "Turn it on", "See your first visit"]
      .map((t, i) => `<li class="${["done", "now", "todo"][i]}"${i === 1 ? ' aria-current="step"' : ""}><span class="wz-n" aria-hidden="true">${i ? i + 1 : "\u2714"}</span><span>${t}</span></li>`)
      .join("");
    html =
      html.slice(0, at) +
      `${open}<ol class="wz-rail gl pill" aria-label="Setup">${rail}</ol>
<section class="wz gl" aria-labelledby="wz-h"><h2 id="wz-h">Turn on GenClass in your theme</h2>
<div class="wz-panel"><p>One click opens your theme editor with GenClass switched on. Press Save there, then open your store once.</p>
<p class="shop-go"><button class="wz-go gl-btn" type="button" data-shop="activate">Turn on GenClass</button><a href="https://${esc(domain)}/" target="_blank" rel="noopener">Open your store</a></p></div></section>
<section class="wz wz-wait gl" id="wz-wait" aria-labelledby="wz-wh"><span class="wz-spin" aria-hidden="true"></span><div><h2 id="wz-wh">Waiting for the first visit</h2><p id="wz-wt" role="status">This page fills in by itself once your store is opened.</p><p>Not working? Email <a href="mailto:support@genclass.dev">support@genclass.dev</a>.</p></div></section>
</section>
` +
      html.slice(end);
  }
  return html
    .replace("Add GenClass and this page fills in by itself. It takes about a minute.", "Turn on GenClass and this page fills in by itself. It takes about a minute.")
    .replace(
      /(<div id="ixsetup" class="hidden">)[\s\S]*?<p class="fine" id="ixver">[\s\S]*?<\/p><\/div>/,
      `$1<p>No visitors counted yet. Counting starts once a shopper allows analytics in your store's cookie banner.</p><p class="mt-l"><button class="btn" type="button" data-shop="settings">Visitor settings</button></p><span id="ixold" hidden></span></div>`,
    );
}
/** The setup card's own row of buttons. */
const SHOP_CSS = `.shop-go{display:flex;flex-wrap:wrap;align-items:center;gap:18px;margin-top:16px}.shop-go a{color:inherit}`;
/** The framed dashboard's own links that stay: the logo is the overview, and Help writes to GenClass. */
const framedLinks = (html: string): string => html.replaceAll('href="https://genclass.dev/"', 'href="#top"').replaceAll('href="https://genclass.dev/help"', 'href="mailto:support@genclass.dev"');
/** The Live view's frame (focus=watch): only the watch views, filling the frame, without the dashboard's rail and bar. */
const FOCUS_CSS =
  `.sb-rail,.sb-top,.sb-pm,.skip,.sb-burger{display:none!important}.sb-shell,.sb-col,.sb-body{display:block!important;min-height:0!important}` +
  `main.wrap{max-width:none!important;margin:0!important;padding:12px 14px 0!important}.phead,.tour-pop,.tour-spot{display:none!important}` +
  `.lw-top{margin-top:0!important}.lw-void{height:calc(100vh - 72px)!important;min-height:320px!important}`;

/**
 * /dashboard/<secret>?embed=shopify for the store that owns the app: framable by that store's admin (and GenClass's
 * own /shopify/dashboard, which frames it), without its links to GenClass's own site (OUTSIDE). /dashboard-frame (the empty
 * document recordings are rebuilt in) may then sit under the admin too. Any other response is returned as it is.
 */
export async function shopifyFrame(request: Request, env: Env, res: Response): Promise<Response> {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    if (path === "/dashboard-frame") {
      const csp = res.headers.get("content-security-policy");
      if (!csp || !/frame-ancestors 'self'$/.test(csp)) return res;
      const h = new Headers(res.headers);
      h.set("content-security-policy", csp.replace(/frame-ancestors 'self'$/, "frame-ancestors 'self' https://admin.shopify.com https://*.myshopify.com"));
      return new Response(res.body, { status: res.status, headers: h });
    }
    if (url.searchParams.get("embed") !== "shopify" || !env.DB) return res;
    const m = /^\/dashboard\/([A-Za-z0-9]{32})$/.exec(path);
    if (!m || res.status !== 200 || !(res.headers.get("content-type") ?? "").startsWith("text/html")) return res;
    const p = await projectBySecret(env.DB, m[1]!);
    const row = p ? await shopByToken(env.DB, p.token) : null;
    if (!row || row.uninstalled) return res;
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(csp)?.[1];
    if (!nonce || !/frame-ancestors 'none'/.test(csp)) return res;
    const h = new Headers(res.headers);
    h.delete("x-frame-options");
    h.set("content-security-policy", csp.replace(/frame-ancestors 'none'/, `frame-ancestors 'self' https://${row.shop} https://admin.shopify.com`));
    // the app's Home is the store's welcome: the dashboard's tour waits for Help instead of opening over it
    const html = framedLinks(shopSetup((await res.text()).replace(/ data-tour-auto="[^"]*"/, ""), row.domain ?? row.shop));
    const focus = url.searchParams.get("focus") === "watch" ? FOCUS_CSS : "";
    const add = `<style nonce="${nonce}">${FRAMED_CSS}${SHOP_CSS}${focus}</style><script nonce="${nonce}">${FRAMED_JS}</script>`;
    const out = html.includes("</body>") ? html.replace("</body>", `${add}</body>`) : html + add;
    return new Response(out, { status: res.status, headers: h });
  } catch {
    return res;
  }
}

// helpers the tests use
export { runtimeConfig, readSettings };
