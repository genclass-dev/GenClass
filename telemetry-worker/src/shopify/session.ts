// GenClass for Shopify: who is asking, checked the way Shopify signs it. Owner: the collector.
//
// - An embedded page or API call carries a session token (Shopify's id_token, an HS256 JWT signed with the app's client
//   secret, a minute long). verifySessionToken checks the signature, the audience (our client id), the times (10 s of
//   leeway, as Shopify's library) and that `dest` is https://<store>.myshopify.com and `iss` exactly its /admin; the
//   store comes from `dest`, never from the query.
// - A webhook carries X-Shopify-Hmac-Sha256 (base64 HMAC-SHA256 of the raw body with the client secret).
// - The Admin API token comes from token exchange (the session token in, an offline token out; no OAuth redirect),
//   always an expiring offline token (App Store requirement 3.1.2: an hour, with a 90-day refresh token) and
//   refreshed with its refresh token when it runs out.
// - What is secret is sealed with INTEGRATIONS_KEY (AES-GCM), bound to the store and to what it is, so a sealed value
//   copied to another row or column does not open.
// Never throws to the caller for a bad token or a bad signature: null / false.
import type { Env } from "../collector.js";
import { integrationsKey } from "../forward.js";
import { b64url, equalBytes, fromB64url } from "../webauthn.js";

/** The Admin API version every call names (and the webhooks' api_version in shopify-app/shopify.app.toml). */
export const ADMIN_API_VERSION = "2026-10";
/** Shopify's session tokens: clock leeway each way (Shopify's own library allows 10 s). */
const LEEWAY_S = 10;
const SHOP_RE = /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/;

export interface ShopifyEnv {
  /** The app's client id (Partner Dashboard > the app > Client credentials). Public: a var in wrangler.toml. */
  SHOPIFY_API_KEY?: string;
  /** The app's client secret (a Worker secret). Without it, or without the key, every /shopify route says it is not set up. */
  SHOPIFY_API_SECRET?: string;
  /** The app's handle, as in admin.shopify.com/store/<store>/apps/<handle> and its theme blocks' type (default "genclass"). */
  SHOPIFY_APP_HANDLE?: string;
  /** The app's Shopify App Store page, once it is listed (genclass.dev/shopify links to it); unset: no install link. */
  SHOPIFY_LISTING_URL?: string;
  /**
   * Stores whose plan charges are Shopify test charges, no money moving (src/shopify/billing.ts): their myshopify.com
   * hosts, comma separated, or "*" for every store. Development stores always get test charges.
   */
  SHOPIFY_TEST_SHOPS?: string;
  /**
   * "on" sells the store plans (src/shopify/billing.ts) in the app: its Plan page, Home's plan card and Cluks's prices.
   * Unset (the default since 2026-12-19): GenClass for Shopify is free and shows no price; a store already on a plan
   * keeps it as Shopify bills it.
   */
  SHOPIFY_PLANS?: string;
}

export interface ShopifyApp {
  key: string;
  secret: string;
  handle: string;
}

/** The app's credentials, or null when it is not set up on this collector. */
export function shopifyApp(env: ShopifyEnv): ShopifyApp | null {
  const key = (env.SHOPIFY_API_KEY ?? "").trim();
  const secret = (env.SHOPIFY_API_SECRET ?? "").trim();
  if (!key || !secret) return null;
  const handle = (env.SHOPIFY_APP_HANDLE ?? "").trim().toLowerCase();
  return { key, secret, handle: /^[a-z0-9][a-z0-9-]{0,60}$/.test(handle) ? handle : "genclass" };
}

/** A store's myshopify.com host in lower case, or null for anything else (a custom domain, a path, a port). */
export function cleanShop(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 80) return null;
  const s = v.trim().toLowerCase();
  return SHOP_RE.test(s) ? s : null;
}

/** The store's name in admin URLs: "acme" for acme.myshopify.com. */
export const storeHandle = (shop: string): string => shop.replace(/\.myshopify\.com$/, "");

const keys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
  let k = keys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, k);
  }
  return k;
}

function jsonPart(s: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(fromB64url(s)));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface Session {
  /** The store, from the token's `dest`. */
  shop: string;
  /** The staff member (Shopify user id), when the token names one. */
  user: string | null;
}

/** A checked session token, or null (bad shape, signature, audience, time or store). */
export async function verifySessionToken(token: unknown, app: ShopifyApp, now: Date): Promise<Session | null> {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  const header = jsonPart(h);
  if (!header || header.alg !== "HS256") return null;
  let sig: Uint8Array;
  try {
    sig = fromB64url(s);
  } catch {
    return null;
  }
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(app.secret), sig as BufferSource, new TextEncoder().encode(`${h}.${p}`) as BufferSource);
  if (!ok) return null;
  const c = jsonPart(p);
  if (!c) return null;
  const t = now.getTime() / 1000;
  if (typeof c.exp !== "number" || c.exp + LEEWAY_S < t) return null;
  if (typeof c.nbf === "number" && c.nbf - LEEWAY_S > t) return null;
  const aud = c.aud;
  if (!(aud === app.key || (Array.isArray(aud) && aud.includes(app.key)))) return null;
  let shop: string | null = null;
  try {
    const d = new URL(String(c.dest));
    if (d.protocol === "https:" && !d.port && (d.pathname === "/" || d.pathname === "")) shop = cleanShop(d.hostname);
  } catch {
    shop = null;
  }
  if (!shop) return null;
  // the admin that issued it is the same store's
  if (c.iss !== `https://${shop}/admin`) return null;
  return { shop, user: typeof c.sub === "string" && /^[0-9]{1,24}$/.test(c.sub) ? c.sub : null };
}

/** Whether a webhook's X-Shopify-Hmac-Sha256 header signs these exact bytes. */
export async function verifyWebhook(raw: Uint8Array, header: string | null, app: ShopifyApp): Promise<boolean> {
  if (!header || header.length > 100) return false;
  let given: Uint8Array;
  try {
    given = fromB64url(header.trim().replace(/\+/g, "-").replace(/\//g, "_"));
  } catch {
    return false;
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(app.secret), raw as BufferSource));
  return equalBytes(mac, given);
}

/** A session token for tests and local checks: the same shape Shopify signs. */
export async function signSessionToken(claims: Record<string, unknown>, secret: string): Promise<string> {
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const h = enc({ alg: "HS256", typ: "JWT" });
  const p = enc(claims);
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(`${h}.${p}`) as BufferSource);
  return `${h}.${p}.${b64url(sig)}`;
}

// --------------------------------------------------------------------------------------------- Admin API tokens

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface AccessGrant {
  access: string;
  /** ISO time it stops working, or null when it does not expire. */
  accessExpires: string | null;
  refresh: string | null;
  refreshExpires: string | null;
  scopes: string;
}

const TIMEOUT_MS = 10_000;

function grantOf(j: Record<string, unknown>, now: Date): AccessGrant | null {
  if (typeof j.access_token !== "string" || !j.access_token || j.access_token.length > 512) return null;
  const at = (s: unknown): string | null => (typeof s === "number" && s > 0 ? new Date(now.getTime() + s * 1000).toISOString() : null);
  return {
    access: j.access_token,
    accessExpires: at(j.expires_in),
    refresh: typeof j.refresh_token === "string" && j.refresh_token.length <= 512 ? j.refresh_token : null,
    refreshExpires: at(j.refresh_token_expires_in),
    scopes: typeof j.scope === "string" ? j.scope.slice(0, 500) : "",
  };
}

async function tokenCall(shop: string, body: Record<string, string>, f: Fetch, now: Date): Promise<AccessGrant | null> {
  try {
    const r = await f(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) return null;
    return grantOf((await r.json()) as Record<string, unknown>, now);
  } catch {
    return null;
  }
}

/** Token exchange: the store's offline Admin API token for a checked session token (asked for as an expiring one). */
export function exchangeToken(shop: string, idToken: string, app: ShopifyApp, f: Fetch, now: Date): Promise<AccessGrant | null> {
  return tokenCall(
    shop,
    {
      client_id: app.key,
      client_secret: app.secret,
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: idToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1",
    },
    f,
    now,
  );
}

/** A new expiring offline token from its refresh token. */
export function refreshAccess(shop: string, refresh: string, app: ShopifyApp, f: Fetch, now: Date): Promise<AccessGrant | null> {
  return tokenCall(shop, { client_id: app.key, client_secret: app.secret, grant_type: "refresh_token", refresh_token: refresh }, f, now);
}

// --------------------------------------------------------------------------------------------- sealing

export type SealKind = "link" | "access" | "refresh";
const aad = (shop: string, kind: SealKind): Uint8Array => new TextEncoder().encode(`genclass-shopify:${shop}:${kind}`);

/** "v1.<iv>.<ciphertext>" (base64url). Throws when INTEGRATIONS_KEY is missing. */
export async function seal(env: Env, shop: string, kind: SealKind, value: string): Promise<string> {
  const key = await integrationsKey(env);
  if (!key) throw new Error("INTEGRATIONS_KEY is not set");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(shop, kind) as BufferSource }, key, new TextEncoder().encode(value));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

/** The sealed value, or null (no key, another key, another store or kind, tampered). */
export async function unseal(env: Env, shop: string, kind: SealKind, sealed: string | null | undefined): Promise<string | null> {
  const key = await integrationsKey(env);
  const m = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)$/.exec(sealed ?? "");
  if (!key || !m) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(m[1]) as BufferSource, additionalData: aad(shop, kind) as BufferSource }, key, fromB64url(m[2]) as BufferSource);
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}
