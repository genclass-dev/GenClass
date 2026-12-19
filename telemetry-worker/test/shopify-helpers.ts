// Shared by the GenClass for Shopify tests: the app's settings, Shopify's session tokens, and a fake Shopify (token
// exchange, Admin GraphQL, jsDelivr for the mirror) answering from here.
import { expect } from "vitest";
import { signSessionToken } from "../src/shopify/session.js";
import { call, now, type Fetch } from "./account-helpers.js";

export const KEY = "shpk_test_client_id_0001";
export const SECRET = "shpss_test_secret_0001";
export const SHOP = "acme-gear.myshopify.com";
export const INTEGRATIONS_KEY = Buffer.alloc(32, 7).toString("base64");
export const APP = { SHOPIFY_API_KEY: KEY, SHOPIFY_API_SECRET: SECRET, INTEGRATIONS_KEY };

export function claims(shop = SHOP, over: Record<string, unknown> = {}) {
  const t = Math.floor(now().getTime() / 1000);
  return { iss: `https://${shop}/admin`, dest: `https://${shop}`, aud: KEY, sub: "42", exp: t + 60, nbf: t - 1, iat: t - 1, jti: "j1", sid: "s1", ...over };
}
export const tokenFor = (shop = SHOP, over: Record<string, unknown> = {}, secret = SECRET) => signSessionToken(claims(shop, over), secret);

export interface FakeShopify {
  fetch: Fetch;
  exchanges: URLSearchParams[];
  metafields: Record<string, unknown>[];
  queries: string[];
  cdn: string[];
}

/** Shopify's token endpoint and Admin GraphQL, and jsDelivr for the mirror. */
export function fakeShopify(o: { expiresIn?: number; deny?: boolean } = {}): FakeShopify {
  const s: FakeShopify = { exchanges: [], metafields: [], queries: [], cdn: [], fetch: async () => new Response("", { status: 500 }) };
  let n = 0;
  s.fetch = async (input: string, init?: RequestInit) => {
    const u = new URL(input);
    if (u.hostname === "cdn.jsdelivr.net") {
      s.cdn.push(u.pathname);
      return new Response("console.log('genclass')", { status: 200, headers: { "content-type": "application/javascript; charset=utf-8" } });
    }
    if (u.pathname === "/admin/oauth/access_token") {
      expect(init?.headers).toMatchObject({ "content-type": "application/x-www-form-urlencoded" });
      const p = new URLSearchParams(String(init?.body));
      s.exchanges.push(p);
      if (o.deny) return new Response(JSON.stringify({ error: "invalid_subject_token" }), { status: 400 });
      n++;
      return new Response(JSON.stringify({ access_token: `shpat_${n}`, scope: "", expires_in: o.expiresIn ?? 3600, refresh_token: `shprt_${n}`, refresh_token_expires_in: 7776000 }), { status: 200 });
    }
    if (u.pathname === "/admin/api/2026-10/graphql.json") {
      expect((init?.headers as Record<string, string>)["x-shopify-access-token"]).toMatch(/^shpat_/);
      const b = JSON.parse(String(init?.body)) as { query: string; variables: { m?: { value: string }[] } };
      s.queries.push(b.query);
      if (b.query.includes("GenClassShop")) {
        return Response.json({ data: { shop: { name: "Acme Gear", primaryDomain: { host: "acmegear.com" } }, currentAppInstallation: { id: "gid://shopify/AppInstallation/9" } } });
      }
      if (b.query.includes("GenClassConfig")) {
        s.metafields.push(JSON.parse(b.variables.m![0]!.value));
        return Response.json({ data: { metafieldsSet: { userErrors: [] } } });
      }
    }
    return new Response("unexpected", { status: 500 });
  };
  return s;
}

export async function open(env: any, sh: FakeShopify, path = "/shopify", shop = SHOP, token?: string) {
  const t = token ?? (await tokenFor(shop));
  return call(env, "GET", `${path}?embedded=1&shop=${shop}&host=YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvYWNtZQ&id_token=${encodeURIComponent(t)}`, { fetch: sh.fetch, origin: null });
}

export async function api(env: any, sh: FakeShopify, method: string, path: string, body?: unknown, shop = SHOP) {
  return call(env, method, path, { bearer: await tokenFor(shop), body, fetch: sh.fetch, origin: null });
}

