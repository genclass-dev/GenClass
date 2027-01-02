// GenClass for Shopify: what it asks a store's Admin API (GraphQL) about the app itself, with the store's offline token.
// Both work for every app on its own installation, without a scope; the store's products (read_products) are
// products.ts's.
//
// - shopInfo: the store's name and primary domain (for the GenClass app's name and the store links) and the app's own
//   installation id (the owner of the app metafield).
// - setRuntimeConfig: writes the app metafield `genclass.config` (type json) that the theme app embed reads in
//   Liquid (`app.metafields.genclass.config.value`): the app key, the pinned runtime and what it does. An app-owned
//   metafield needs no scope, and the store never pastes a key.
// Whether the embed is on in the live theme is read in the admin page itself (App Bridge's shopify.app.extensions(),
// which needs no scope), not here.
// Every call has a timeout, and a failure is a value (null / "unknown"), never a throw.
import { ADMIN_API_VERSION, type Fetch } from "./session.js";

const TIMEOUT_MS = 10_000;

/** The block's file name in shopify-app/extensions/genclass/blocks/ (genclass.liquid): the handle in deep links and block types. */
export const EMBED_BLOCK = "genclass";
/** The app metafield the embed reads. */
export const META_NAMESPACE = "genclass";
export const META_KEY = "config";

/** A GraphQL call: `errors`, when given, collects what went wrong (Shopify's messages, or the HTTP status). */
export type Gql = <T>(query: string, variables?: Record<string, unknown>, errors?: string[]) => Promise<T | null>;

/** A GraphQL caller for one store: the response's `data`, or null on any error (HTTP, GraphQL errors, timeout). */
export function adminGql(shop: string, access: string, f: Fetch): Gql {
  return async <T>(query: string, variables: Record<string, unknown> = {}, errors?: string[]): Promise<T | null> => {
    try {
      const r = await f(`https://${shop}/admin/api/${ADMIN_API_VERSION}/graphql.json`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "x-shopify-access-token": access },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!r.ok) {
        errors?.push(`HTTP ${r.status}`);
        return null;
      }
      const j = (await r.json()) as { data?: T; errors?: unknown };
      if (j.errors || !j.data) {
        const list = Array.isArray(j.errors) ? j.errors : [j.errors];
        for (const e of list) errors?.push(String((e as { message?: unknown } | null)?.message ?? "GraphQL error").slice(0, 300));
        return null;
      }
      return j.data;
    } catch {
      errors?.push("no answer");
      return null;
    }
  };
}

export interface ShopInfo {
  name: string;
  /** The primary domain's host (a custom domain, or the myshopify.com one). */
  domain: string | null;
  /** currentAppInstallation.id: the owner of the app metafield. */
  installation: string;
}

export async function shopInfo(gql: Gql): Promise<ShopInfo | null> {
  const d = await gql<{ shop?: { name?: string; primaryDomain?: { host?: string } | null }; currentAppInstallation?: { id?: string } }>(
    `query GenClassShop { shop { name primaryDomain { host } } currentAppInstallation { id } }`,
  );
  const id = d?.currentAppInstallation?.id;
  if (!d || typeof id !== "string") return null;
  const host = d.shop?.primaryDomain?.host;
  return {
    name: typeof d.shop?.name === "string" ? d.shop.name : "",
    domain: typeof host === "string" && /^[a-z0-9.-]{1,253}$/i.test(host) ? host.toLowerCase() : null,
    installation: id,
  };
}

/** Write the embed's configuration; true when Shopify stored it. */
export async function setRuntimeConfig(gql: Gql, installation: string, config: Record<string, unknown>): Promise<boolean> {
  const d = await gql<{ metafieldsSet?: { userErrors?: { message: string }[] } }>(
    `mutation GenClassConfig($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
    { m: [{ ownerId: installation, namespace: META_NAMESPACE, key: META_KEY, type: "json", value: JSON.stringify(config) }] },
  );
  return !!d?.metafieldsSet && !(d.metafieldsSet.userErrors ?? []).length;
}
