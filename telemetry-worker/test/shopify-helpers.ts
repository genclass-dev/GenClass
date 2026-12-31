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

/** Shopify Billing as the fake has it: the store's subscriptions, and what the app asked for. */
export interface FakeBilling {
  /** What currentAppInstallation.activeSubscriptions answers. */
  active: Record<string, unknown>[];
  /** What allSubscriptions answers (earlier subscriptions, for the trial). */
  all: Record<string, unknown>[];
  /** shop.plan.partnerDevelopment */
  dev: boolean;
  /** appSubscriptionCreate's variables, in order. */
  created: Record<string, any>[];
  /** appSubscriptionCancel's ids, in order. */
  cancelled: string[];
  /** A GraphQL error for appSubscriptionCreate, as Shopify sends one. */
  refuse?: string;
}

export interface FakeShopify {
  fetch: Fetch;
  exchanges: URLSearchParams[];
  metafields: Record<string, unknown>[];
  queries: string[];
  cdn: string[];
  billing: FakeBilling;
  /** The store's products (Shopify's Product, by handle), newest first, and the variables each products query sent. */
  products: Record<string, any>[];
  asked: Record<string, any>[];
}

/** Shopify's token endpoint and Admin GraphQL, and jsDelivr for the mirror. */
export function fakeShopify(o: { expiresIn?: number; deny?: boolean; scope?: string } = {}): FakeShopify {
  const s: FakeShopify = { exchanges: [], metafields: [], queries: [], cdn: [], billing: { active: [], all: [], dev: false, created: [], cancelled: [] }, products: [], asked: [], fetch: async () => new Response("", { status: 500 }) };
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
      return new Response(JSON.stringify({ access_token: `shpat_${n}`, scope: o.scope ?? "read_products", expires_in: o.expiresIn ?? 3600, refresh_token: `shprt_${n}`, refresh_token_expires_in: 7776000 }), { status: 200 });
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
      if (b.query.includes("GenClassProducts")) {
        const vars = b.variables as Record<string, any>;
        s.asked.push(vars);
        if ((o.scope ?? "read_products") !== "read_products") return Response.json({ errors: [{ message: "Access denied for products field. Required access: `read_products` access scope.", extensions: { code: "ACCESS_DENIED" } }] });
        const named = Object.fromEntries(Object.keys(vars).filter((k) => /^h\d+$/.test(k)).map((k) => [k, s.products.find((x) => x.handle === vars[k]) ?? null]));
        const active = s.products.filter((x) => x.status === "ACTIVE");
        return Response.json({ data: { products: { nodes: active.slice(0, vars.n) }, productsCount: { count: active.length }, ...named } });
      }
      const bl = s.billing;
      const v = b.variables as Record<string, any>;
      if (b.query.includes("query GenClassPlan")) return Response.json({ data: { currentAppInstallation: { activeSubscriptions: bl.active } } });
      if (b.query.includes("GenClassTrials")) return Response.json({ data: { currentAppInstallation: { allSubscriptions: { nodes: bl.all } } } });
      if (b.query.includes("GenClassStorePlan")) return Response.json({ data: { shop: { plan: { partnerDevelopment: bl.dev } } } });
      if (b.query.includes("GenClassSubscribe")) {
        if (bl.refuse) return Response.json({ errors: [{ message: bl.refuse }] });
        bl.created.push(v);
        const id = `gid://shopify/AppSubscription/${100 + bl.created.length}`;
        return Response.json({ data: { appSubscriptionCreate: { confirmationUrl: `https://admin.shopify.com/store/acme-gear/charges/genclass/${100 + bl.created.length}/RecurringApplicationCharge/confirm`, appSubscription: { id }, userErrors: [] } } });
      }
      if (b.query.includes("GenClassCancel")) {
        bl.cancelled.push(v.id);
        bl.active = bl.active.filter((x) => x.id !== v.id);
        return Response.json({ data: { appSubscriptionCancel: { appSubscription: { id: v.id, status: "CANCELLED" }, userErrors: [] } } });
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


/** An active subscription as Shopify answers it. */
export function activeSub(name: string, o: { id?: string; yearly?: boolean; test?: boolean; trialDays?: number; createdAt?: string; currentPeriodEnd?: string | null } = {}) {
  return {
    id: o.id ?? "gid://shopify/AppSubscription/101",
    name,
    status: "ACTIVE",
    test: o.test ?? false,
    trialDays: o.trialDays ?? 0,
    createdAt: o.createdAt ?? now().toISOString(),
    currentPeriodEnd: o.currentPeriodEnd ?? null,
    lineItems: [{ plan: { pricingDetails: { __typename: "AppRecurringPricing", interval: o.yearly ? "ANNUAL" : "EVERY_30_DAYS" } } }],
  };
}

/** A product as Shopify's Admin API answers it. */
export function product(n: number, handle: string, over: Record<string, unknown> = {}) {
  return {
    id: `gid://shopify/Product/${n}`,
    title: handle.split("-").map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(" "),
    handle,
    status: "ACTIVE",
    totalInventory: 5,
    tracksInventory: true,
    onlineStoreUrl: `https://acmegear.com/products/${handle}`,
    featuredMedia: { preview: { image: { url: `https://cdn.shopify.com/s/files/1/${n}.png?v=1` } } },
    priceRangeV2: { minVariantPrice: { amount: "49.95", currencyCode: "CAD" } },
    ...over,
  };
}
