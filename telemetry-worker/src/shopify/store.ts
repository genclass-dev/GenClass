// GenClass for Shopify: the shopify_shops rows (migration 0042) and the store's runtime settings.
//
// - A store has one GenClass app for good: a reinstall finds the same row and keeps the app, its key and its history.
// - Uninstalling drops the Admin API tokens at once (the row stays, so a reinstall is the same app); Shopify's
//   shop/redact, 48 hours later, also drops the sealed dashboard link and the store's name and domain.
// - The settings are what the storefront runs: the mode, measured visual checks, recordings, interaction analytics
//   and whether recordings hide all text. The runtime is pinned here (SHOPIFY_RUNTIME), apart from the version
//   genclass.dev's own pages and the setup use: stores run in heal by default, on their order buttons, so a store gets
//   a new runtime only when this pin is moved, never because src/self.ts or src/pages.ts moved. A store whose
//   metafield names an older pin is rewritten the next time anyone opens the app.
import type { D1Like } from "../dashboard.js";

export interface ShopRow {
  shop: string;
  token: string;
  link: string;
  access: string | null;
  access_expires: string | null;
  refresh: string | null;
  refresh_expires: string | null;
  scopes: string | null;
  name: string | null;
  domain: string | null;
  settings: string;
  pushed: string | null;
  connect_hash: string | null;
  connect_expires: string | null;
  installed: string;
  uninstalled: string | null;
  updated: string;
}

export type Mode = "observe" | "guard" | "heal";

export interface Settings {
  /** observe: report only; guard: prevent the problems it is sure of; heal: guard, plus retry and roll back. */
  mode: Mode;
  /** Measured visual checks (layout that breaks on a phone, text cut off), fixed on the page outside observe. */
  visual: boolean;
  /** Recordings and Live Watch, once the shopper allows analytics. */
  watch: boolean;
  /** Interaction analytics (visitors, funnels, clicks, heatmaps), once the shopper allows analytics. */
  analytics: boolean;
  /** Recordings show every text as dots. */
  mask: boolean;
}

/** What a new store starts with: what genclass.dev runs on its own pages, and what Get started's command installs. */
export const DEFAULT_SETTINGS: Settings = { mode: "heal", visual: true, watch: true, analytics: true, mask: false };

const MODES: readonly Mode[] = ["observe", "guard", "heal"];

/** Settings from stored or sent JSON, anything unknown or missing at its default. */
export function readSettings(v: unknown): Settings {
  let o: Record<string, unknown> = {};
  if (typeof v === "string") {
    try {
      const p: unknown = JSON.parse(v);
      if (p && typeof p === "object" && !Array.isArray(p)) o = p as Record<string, unknown>;
    } catch {
      o = {};
    }
  } else if (v && typeof v === "object" && !Array.isArray(v)) o = v as Record<string, unknown>;
  const bool = (k: keyof Settings): boolean => (typeof o[k] === "boolean" ? (o[k] as boolean) : (DEFAULT_SETTINGS[k] as boolean));
  return {
    mode: MODES.includes(o.mode as Mode) ? (o.mode as Mode) : DEFAULT_SETTINGS.mode,
    visual: bool("visual"),
    watch: bool("watch"),
    analytics: bool("analytics"),
    mask: bool("mask"),
  };
}

/**
 * The runtime every Shopify store runs: the app's stores (runtimeConfig) and the two theme lines (src/connect-ways.ts
 * shopifyLines). With it the SRI hash of its script-tag file (`npx @genclass/runtime@<version> init --dry-run` prints
 * it) and the onnxruntime-web version it depends on (its package.json). Change the three together, only when the
 * owner has said yes to stores moving, and add the version they replace to routes.ts EARLIER_RUNTIMES.
 * 0.3.5, not 1.0.0 (2026-12-27): 1.0.0 decides with a new model, and it runs on genclass.dev's own pages first.
 */
export const SHOPIFY_RUNTIME = "0.3.5";
export const SHOPIFY_RUNTIME_SRI = "sha384-DqO9wfIdtvb+eIqZRDNTIiOlW0JSGyB2+A6hHDBqnjU4syuIQP67LT1Aq9gmxWzM";
export const SHOPIFY_ORT = "1.30.0";

/** The model files the runtime asks for (packages/runtime/src/model/host.ts DEFAULT_MODEL_BASE_URL's version). */
export const SHOPIFY_MODEL = "0.2.0";

/** What a store's metafield was written for: a new runtime, model or shape of the config rewrites it on the next open. */
export const CONFIG_PIN = `${SHOPIFY_RUNTIME}+${SHOPIFY_MODEL}+c1`;

/**
 * Where a storefront loads the runtime from: this collector's own mirror of the pinned packages (routes.ts
 * shopifyCdn), so the app declares one origin in shopify.app.toml [network_access] (Shopify refuses shared hosts such
 * as jsDelivr there). The files are jsDelivr's, byte for byte, so the SRI hash is the one of the file on npm.
 */
export const cdnBase = (origin: string): string => `${origin}/shopify/cdn/npm`;

/**
 * The app metafield's value (shopify-app/extensions/genclass/blocks/genclass.liquid reads it): the key, the pinned
 * script with its SRI hash, where its wasm and model come from, the data attributes, and the collector's endpoint
 * when it is not genclass.dev.
 */
export function runtimeConfig(token: string, s: Settings, origin: string): Record<string, unknown> {
  const cdn = cdnBase(origin);
  return {
    v: 1,
    token,
    src: `${cdn}/@genclass/runtime@${SHOPIFY_RUNTIME}/dist/genclass.global.min.js`,
    sri: SHOPIFY_RUNTIME_SRI,
    ort: `${cdn}/onnxruntime-web@${SHOPIFY_ORT}/dist/`,
    model: `${cdn}/@genclass/runtime-model@${SHOPIFY_MODEL}/files/`,
    runtime: SHOPIFY_RUNTIME,
    mode: s.mode,
    // visual fixes need guard or heal; in observe the checks only report
    visual: s.visual ? (s.mode === "observe" ? "on" : "fix") : "off",
    watch: s.watch ? "on" : "off",
    analytics: s.analytics ? "on" : "off",
    mask: s.mask ? "on" : "off",
    ...(origin === "https://genclass.dev" ? {} : { endpoint: `${origin}/api/v1/events` }),
  };
}

const COLUMNS = "shop, token, link, access, access_expires, refresh, refresh_expires, scopes, name, domain, settings, pushed, connect_hash, connect_expires, installed, uninstalled, updated";

export function getShop(db: D1Like, shop: string): Promise<ShopRow | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM shopify_shops WHERE shop = ?`).bind(shop).first<ShopRow>();
}

export function shopByToken(db: D1Like, token: string): Promise<ShopRow | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM shopify_shops WHERE token = ?`).bind(token).first<ShopRow>();
}

export async function insertShop(db: D1Like, r: Pick<ShopRow, "shop" | "token" | "link" | "name" | "domain" | "settings" | "installed">): Promise<void> {
  await db
    .prepare("INSERT INTO shopify_shops (shop, token, link, name, domain, settings, installed, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(r.shop, r.token, r.link, r.name, r.domain, r.settings, r.installed, r.installed)
    .run();
}

export async function saveAccess(
  db: D1Like,
  shop: string,
  g: { access: string; accessExpires: string | null; refresh: string | null; refreshExpires: string | null; scopes: string },
  now: Date,
): Promise<void> {
  await db
    .prepare("UPDATE shopify_shops SET access = ?, access_expires = ?, refresh = ?, refresh_expires = ?, scopes = ?, uninstalled = NULL, updated = ? WHERE shop = ?")
    .bind(g.access, g.accessExpires, g.refresh, g.refreshExpires, g.scopes, now.toISOString(), shop)
    .run();
}

export async function saveDetails(db: D1Like, shop: string, d: { name?: string | null; domain?: string | null; pushed?: string | null }, now: Date): Promise<void> {
  await db
    .prepare("UPDATE shopify_shops SET name = COALESCE(?, name), domain = COALESCE(?, domain), pushed = COALESCE(?, pushed), updated = ? WHERE shop = ?")
    .bind(d.name ?? null, d.domain ?? null, d.pushed ?? null, now.toISOString(), shop)
    .run();
}

export async function saveSettings(db: D1Like, shop: string, s: Settings, now: Date): Promise<void> {
  await db.prepare("UPDATE shopify_shops SET settings = ?, pushed = NULL, updated = ? WHERE shop = ?").bind(JSON.stringify(s), now.toISOString(), shop).run();
}

/** app/uninstalled: the tokens go at once; the app and its data stay for a reinstall. */
export async function markUninstalled(db: D1Like, shop: string, now: Date): Promise<void> {
  await db
    .prepare("UPDATE shopify_shops SET access = NULL, access_expires = NULL, refresh = NULL, refresh_expires = NULL, connect_hash = NULL, connect_expires = NULL, pushed = NULL, uninstalled = COALESCE(uninstalled, ?), updated = ? WHERE shop = ?")
    .bind(now.toISOString(), now.toISOString(), shop)
    .run();
}

/**
 * shop/redact (48 hours after an uninstall): what this table holds about the store goes. The GenClass app is left as
 * an ordinary app; routes.ts deletes its data too when no GenClass account holds it.
 */
export async function forgetShop(db: D1Like, shop: string): Promise<void> {
  await db.prepare("DELETE FROM shopify_shops WHERE shop = ?").bind(shop).run();
}

export async function setConnectCode(db: D1Like, shop: string, hash: string, expires: string, now: Date): Promise<void> {
  await db.prepare("UPDATE shopify_shops SET connect_hash = ?, connect_expires = ?, updated = ? WHERE shop = ?").bind(hash, expires, now.toISOString(), shop).run();
}

export function shopByConnect(db: D1Like, hash: string): Promise<ShopRow | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM shopify_shops WHERE connect_hash = ?`).bind(hash).first<ShopRow>();
}

export async function clearConnect(db: D1Like, shop: string): Promise<void> {
  await db.prepare("UPDATE shopify_shops SET connect_hash = NULL, connect_expires = NULL WHERE shop = ?").bind(shop).run();
}
