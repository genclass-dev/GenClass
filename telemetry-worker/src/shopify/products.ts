// GenClass for Shopify: the store's own products, read from its Admin API (GraphQL, scope read_products), next to what
// shoppers ran into on each product's page. Home's "Your products" (src/shopify/pages.ts) shows them.
//
//   GET /shopify/api/products   { ok, access, total, products } (src/shopify/routes.ts, the store of the session token)
//
// Invariants:
// - Products are read from Shopify when the page asks and never stored: no row, no log, nothing kept here.
// - Which products: the ones shoppers opened in the last 7 days (by the handle in GenClass's page paths), then the ones
//   the store changed last. A handle from a storefront address goes to Shopify as a GraphQL variable, never as query text.
// - The counts are this store's app's own daily numbers (page loads, problems, layout issues) for the same 7 days.
//   GenClass keeps a page path with its codes as ":id", so a product whose address holds one has no count of its own:
//   its counts are null, never a zero.
// - onlineStoreUrl is not read: Shopify leaves it empty for every product while the storefront has a password (seen on a
//   development store, 2026-12-30), so it cannot say that a product is not on the online store.
// - Without the scope (a store that has not approved it yet) the answer says access: false; any other failure is null.
import { dayKey, normalizeRoute, type D1Like } from "../dashboard.js";
import type { Gql } from "./admin.js";

/** The Admin API scope the products need (shopify-app/shopify.app.toml [access_scopes] names the same one). */
export const PRODUCT_SCOPE = "read_products";

/** Whether a store's grant (shopify_shops.scopes, as Shopify answered it) lets the app read products. */
export const readsProducts = (scopes: string | null | undefined): boolean =>
  (scopes ?? "").split(/[\s,]+/).some((s) => s === PRODUCT_SCOPE || s === "write_products");

/** Products on Home at most; the newest ones read to fill it; handles looked up by name. */
export const PRODUCTS_SHOWN = 8;
const NEWEST = 12;
const BY_HANDLE = 8;

export interface StoreProduct {
  /** The product's number in the Shopify admin. */
  id: string;
  title: string;
  handle: string;
  image: string | null;
  price: { amount: string; currency: string } | null;
  /** Units left, or null when the store does not track them or it is a gift card. A store may sell on at 0. */
  stock: number | null;
  /** The last 7 days on its page; null when GenClass cannot tell this product's page from others. */
  loads: number | null;
  problems: number | null;
}

export interface StoreProducts {
  /** False: Shopify has not given the app read_products on this store yet. */
  access: boolean;
  /** The store's active products. */
  total: number | null;
  products: StoreProduct[];
}

export interface PageCounts {
  loads: number;
  problems: number;
}

/** The product handle in a storefront path (/products/x, /fr/products/x, /collections/y/products/x), or null. Pure. */
export function productHandle(route: string): string | null {
  const m = /^(?:\/[a-z]{2}(?:-[a-z0-9]{2,4})?)?(?:\/collections\/[^/]+)?\/products\/([^/?#]+)\/?$/i.exec(route);
  if (!m) return null;
  let h = m[1]!;
  try {
    h = decodeURIComponent(h);
  } catch {
    return null;
  }
  h = h.toLowerCase();
  return h === ":id" || h.length > 255 || /[\s/\\"<>]/.test(h) ? null : h;
}

/** The last 7 days on the store's product pages, by product handle. */
export async function productCounts(db: D1Like, token: string, now: Date): Promise<Map<string, PageCounts>> {
  const out = new Map<string, PageCounts>();
  const from = dayKey(new Date(now.getTime() - 6 * 86_400_000));
  const r = await db
    .prepare(
      "SELECT metric, key, SUM(count) AS n FROM daily WHERE token = ? AND day >= ? AND metric IN ('page_route', 'detect_route', 'check_issue') AND key LIKE '%/products/%' GROUP BY metric, key ORDER BY n DESC LIMIT 2000",
    )
    .bind(token, from)
    .all<{ metric: string; key: string; n: number }>();
  for (const x of r.results ?? []) {
    const key = String(x.key);
    // a layout issue's key is "kind TAB page"
    const handle = productHandle(x.metric === "check_issue" ? key.slice(key.indexOf("\t") + 1) : key);
    if (!handle) continue;
    const c = out.get(handle) ?? { loads: 0, problems: 0 };
    if (x.metric === "page_route") c.loads += Number(x.n) || 0;
    else c.problems += Number(x.n) || 0;
    out.set(handle, c);
  }
  return out;
}

const FIELDS = `fragment GenClassProduct on Product {
  id title handle status totalInventory tracksInventory isGiftCard
  featuredMedia { preview { image { url(transform: { maxWidth: 96, maxHeight: 96 }) } } }
  priceRangeV2 { minVariantPrice { amount currencyCode } }
}`;

/** The one query: the store's newest active products, how many there are, and `handles` products by name ($h0, $h1, ...). */
export function productsQuery(handles: number): string {
  const vars = Array.from({ length: handles }, (_, i) => `, $h${i}: String!`).join("");
  const named = Array.from({ length: handles }, (_, i) => `  h${i}: productByIdentifier(identifier: { handle: $h${i} }) { ...GenClassProduct }`).join("\n");
  return `query GenClassProducts($n: Int!${vars}) {
  products(first: $n, sortKey: UPDATED_AT, reverse: true, query: "status:active") { nodes { ...GenClassProduct } }
  productsCount(query: "status:active") { count }
${named}
}
${FIELDS}`;
}

interface RawProduct {
  id?: unknown;
  title?: unknown;
  handle?: unknown;
  status?: unknown;
  totalInventory?: unknown;
  tracksInventory?: unknown;
  isGiftCard?: unknown;
  featuredMedia?: { preview?: { image?: { url?: unknown } | null } | null } | null;
  priceRangeV2?: { minVariantPrice?: { amount?: unknown; currencyCode?: unknown } | null } | null;
}

function productOf(p: RawProduct | null | undefined, counts: Map<string, PageCounts>): StoreProduct | null {
  const id = /^gid:\/\/shopify\/Product\/(\d{1,20})$/.exec(String(p?.id ?? ""))?.[1];
  if (!p || !id || typeof p.title !== "string" || typeof p.handle !== "string") return null;
  // a product shoppers opened last week can be a draft or archived by now
  if (p.status !== "ACTIVE" && p.status !== "UNLISTED") return null;
  const url = p.featuredMedia?.preview?.image?.url;
  const min = p.priceRangeV2?.minVariantPrice;
  const own = productHandle(normalizeRoute(`/products/${p.handle}`) ?? "") !== null;
  const c = counts.get(p.handle.toLowerCase());
  return {
    id,
    title: p.title.slice(0, 255),
    handle: p.handle,
    image: typeof url === "string" && /^https:\/\//.test(url) ? url : null,
    price: min && /^\d+(\.\d+)?$/.test(String(min.amount)) && /^[A-Z]{3}$/.test(String(min.currencyCode)) ? { amount: String(min.amount), currency: String(min.currencyCode) } : null,
    stock: p.tracksInventory === true && p.isGiftCard !== true && typeof p.totalInventory === "number" ? p.totalInventory : null,
    loads: own ? (c?.loads ?? 0) : null,
    problems: own ? (c?.problems ?? 0) : null,
  };
}

/** The store's products for Home, the ones with problems first, then the most opened, then the newest. */
export async function storeProducts(gql: Gql, db: D1Like, token: string | null, now: Date): Promise<StoreProducts | null> {
  const counts = token ? await productCounts(db, token, now).catch(() => new Map<string, PageCounts>()) : new Map<string, PageCounts>();
  const rank = (a: PageCounts, b: PageCounts) => b.problems - a.problems || b.loads - a.loads;
  const seen = [...counts.entries()].sort((a, b) => rank(a[1], b[1])).slice(0, BY_HANDLE).map(([h]) => h);
  const variables: Record<string, unknown> = { n: NEWEST };
  seen.forEach((h, i) => (variables[`h${i}`] = h));
  const errors: string[] = [];
  const d = await gql<Record<string, unknown>>(productsQuery(seen.length), variables, errors);
  if (!d) return errors.some((e) => /access denied|read_products|access scope/i.test(e)) ? { access: false, total: null, products: [] } : null;
  const raw = [...seen.map((_, i) => d[`h${i}`]), ...(((d.products as { nodes?: unknown[] } | null)?.nodes ?? []) as unknown[])] as (RawProduct | null)[];
  const all = new Map<string, StoreProduct>();
  for (const x of raw) {
    const p = productOf(x, counts);
    if (p && !all.has(p.id)) all.set(p.id, p);
  }
  const zero = (p: StoreProduct): PageCounts => ({ loads: p.loads ?? 0, problems: p.problems ?? 0 });
  const total = (d.productsCount as { count?: unknown } | null)?.count;
  return {
    access: true,
    total: typeof total === "number" ? total : null,
    products: [...all.values()].sort((a, b) => rank(zero(a), zero(b))).slice(0, PRODUCTS_SHOWN),
  };
}
