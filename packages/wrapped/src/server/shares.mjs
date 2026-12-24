// The server side of Wrapped: the /wrapped/me page shell, the public share pages (/wrapped/s/<id>) and their API
// (/wrapped/api/shares). Web-standard Request/Response only, so genclass.dev's Cloudflare worker and the local dev
// server run the same code; storage is injected (R2 in production, a Map in development and tests).
//
// Invariants:
// - The server stores and serves exactly one thing per link: the public artifact after validatePublic (the same
//   whitelist the browser runs), plus two PNGs whose type, size and pixel dimensions are checked. It never receives
//   or stores anything else: no Wrapped data, no account, no IP address, no cookie.
// - The share page, its metadata and its API answer are built only from that validated artifact.
// - A link changes or disappears only with its edit token; the server keeps a SHA-256 of the token, not the token.
// - Every Wrapped page is noindex and has its own strict CSP: only this site's own scripts and styles, no third-party
//   anything, and no referrer, so the address bar of /wrapped/me never leaves the page.

import { validatePublic, describePublic } from "../core/share.mjs";
import { renderCard, insightsHtml, esc, SIZES } from "../core/cards.mjs";

const MAX_PNG = 1_500_000;
const ID_RE = /^[A-Za-z0-9]{10}$/;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export const WRAPPED_HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
};

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...WRAPPED_HEADERS, ...extra } });
const html = (body, status = 200, cache = "no-store") => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache, ...WRAPPED_HEADERS } });

function randomId(n = 10) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += ALPHABET[x % ALPHABET.length];
  return s;
}

function randomToken() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(s) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string comparison. */
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

/** Width and height of a PNG, or null when the bytes are not a PNG. */
export function pngSize(u8) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!u8 || u8.length < 33 || sig.some((v, i) => u8[i] !== v)) return null;
  if (String.fromCharCode(u8[12], u8[13], u8[14], u8[15]) !== "IHDR") return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  return { width: dv.getUint32(16), height: dv.getUint32(20) };
}

async function readPng(file, [w, h]) {
  if (!file || typeof file.arrayBuffer !== "function") return { error: "missing image" };
  if (file.size > MAX_PNG) return { error: "image too large" };
  const u8 = new Uint8Array(await file.arrayBuffer());
  const size = pngSize(u8);
  if (!size) return { error: "not a PNG" };
  // the card is drawn at its own size; allow the browser to have used a device pixel ratio of up to 2
  const k = size.width / w;
  if (![1, 2].includes(k) || size.height !== h * k) return { error: `image must be ${w}x${h}` };
  return { u8 };
}

async function parseUpload(request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("multipart/form-data")) return { error: "expected a form upload" };
  const len = Number(request.headers.get("content-length") ?? 0);
  if (len > 3_400_000) return { error: "upload too large" };
  let form;
  try {
    form = await request.formData();
  } catch {
    return { error: "could not read the upload" };
  }
  let raw;
  try {
    raw = JSON.parse(String(form.get("pub") ?? ""));
  } catch {
    return { error: "the card data is not JSON" };
  }
  const v = validatePublic(raw);
  if (!v.ok) return { error: `the card data was refused: ${v.error}` };
  const pub = v.value;
  const card = await readPng(form.get("card"), SIZES[pub.format] ?? SIZES.story);
  if (card.error) return { error: `card ${card.error}` };
  const og = await readPng(form.get("og"), SIZES.landscape);
  if (og.error) return { error: `preview ${og.error}` };
  return { pub, card: card.u8, og: og.u8 };
}

async function authorised(request, rec) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,64})$/.exec(request.headers.get("authorization") ?? "");
  return !!m && same(await sha256(m[1]), rec.tokenHash);
}

async function getRecord(store, id) {
  const r = await store.get(`s/${id}.json`);
  if (!r) return null;
  try {
    const rec = JSON.parse(typeof r.body === "string" ? r.body : new TextDecoder().decode(r.body));
    const v = validatePublic(rec.pub);
    return v.ok ? { ...rec, pub: v.value } : null;
  } catch {
    return null;
  }
}

/**
 * Answer a Wrapped request, or return null when the path is not Wrapped's (the caller serves it).
 * @param {Request} request
 * @param {{ store?: { get(key): Promise<{ body: ArrayBuffer|Uint8Array|string, type?: string }|null>, put(key, body, type): Promise<void>, delete(key): Promise<void> }, limit?: (key: string) => Promise<boolean>, assets?: string, now?: () => number }} env
 */
/* global __WRAPPED_ASSETS__ */
/** The web bundle's content hash, set by build.mjs; "" when running from source. Cache-busts /wrapped/web/*. */
export const ASSET_VERSION = typeof __WRAPPED_ASSETS__ === "string" ? __WRAPPED_ASSETS__ : "";

export async function handleWrapped(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const store = env.store;
  const now = env.now ?? Date.now;
  const v = env.assets ?? ASSET_VERSION;

  if (path === "/wrapped/me" || path === "/wrapped/me/") {
    if (method !== "GET" && method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    return html(appShell(v), 200, "public, max-age=300");
  }

  // no storage bound (a deploy without its bucket, a test): the app and downloads still work, publishing says so
  if (!store) {
    if (path.startsWith("/wrapped/api/")) return json({ error: "Publishing is not available right now. You can still download the picture." }, 503);
    if (path.startsWith("/wrapped/s/") && (method === "GET" || method === "HEAD")) return html(goneShell(v), 404);
    return null;
  }

  if (path === "/wrapped/api/shares" && method === "POST") {
    if (env.limit && !(await env.limit("publish"))) return json({ error: "Too many links at once. Try again in a minute." }, 429);
    const up = await parseUpload(request);
    if (up.error) return json({ error: up.error }, 400);
    let id = randomId();
    for (let i = 0; i < 3 && (await store.get(`s/${id}.json`)); i++) id = randomId();
    const token = randomToken();
    const t = now();
    await store.put(`s/${id}/card.png`, up.card, "image/png");
    await store.put(`s/${id}/og.png`, up.og, "image/png");
    await store.put(`s/${id}.json`, JSON.stringify({ v: 1, pub: up.pub, tokenHash: await sha256(token), created: t, updated: t }), "application/json");
    return json({ id, token, url: `${url.origin}/wrapped/s/${id}` }, 201);
  }

  const api = /^\/wrapped\/api\/shares\/([^/]+)$/.exec(path);
  if (api) {
    const id = api[1];
    if (!ID_RE.test(id)) return json({ error: "not found" }, 404);
    const rec = await getRecord(store, id);
    if (!rec) return json({ error: "not found" }, 404);
    if (method === "GET") return json({ id, pub: rec.pub, updated: rec.updated }, 200, { "cache-control": "public, max-age=60" });
    if (method === "PUT" || method === "DELETE") {
      if (!(await authorised(request, rec))) return json({ error: "this link can only be changed from the browser that published it" }, 403);
      if (method === "DELETE") {
        await store.delete(`s/${id}.json`);
        await store.delete(`s/${id}/card.png`);
        await store.delete(`s/${id}/og.png`);
        return new Response(null, { status: 204, headers: { ...WRAPPED_HEADERS, "cache-control": "no-store" } });
      }
      if (env.limit && !(await env.limit("publish"))) return json({ error: "Too many changes at once. Try again in a minute." }, 429);
      const up = await parseUpload(request);
      if (up.error) return json({ error: up.error }, 400);
      await store.put(`s/${id}/card.png`, up.card, "image/png");
      await store.put(`s/${id}/og.png`, up.og, "image/png");
      await store.put(`s/${id}.json`, JSON.stringify({ ...rec, pub: up.pub, updated: now() }), "application/json");
      return json({ id, url: `${url.origin}/wrapped/s/${id}` });
    }
    return json({ error: "method not allowed" }, 405);
  }
  if (path.startsWith("/wrapped/api/")) return json({ error: "not found" }, 404);

  const img = /^\/wrapped\/s\/([^/]+)\/(card|og)\.png$/.exec(path);
  if (img && (method === "GET" || method === "HEAD")) {
    if (!ID_RE.test(img[1])) return new Response("Not found", { status: 404 });
    const r = await store.get(`s/${img[1]}/${img[2]}.png`);
    if (!r) return new Response("Not found", { status: 404, headers: WRAPPED_HEADERS });
    return new Response(method === "HEAD" ? null : r.body, { headers: { "content-type": "image/png", "cache-control": "public, max-age=300", ...WRAPPED_HEADERS } });
  }

  const page = /^\/wrapped\/s\/([^/]+)\/?$/.exec(path);
  if (page && (method === "GET" || method === "HEAD")) {
    const id = page[1];
    const rec = ID_RE.test(id) ? await getRecord(store, id) : null;
    if (!rec) return html(goneShell(v), 404);
    return html(sharePage(id, rec, url.origin, v), 200, "public, max-age=60");
  }
  return null;
}

const head = (title, v, extra = "") => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0c0a16">
<meta name="color-scheme" content="dark">
<link rel="icon" href="/brand/icon.svg?v=11" type="image/svg+xml">
<link rel="stylesheet" href="/wrapped/web/app.css${v ? `?v=${esc(v)}` : ""}">
${extra}</head>`;

/** The /wrapped/me page: an empty shell the app fills; the data lives in the address fragment and this tab only. */
export function appShell(v = "") {
  return `${head("Your AI Wrapped | GenClass", v, `<meta name="description" content="Your year in AI, read on your own computer.">\n<script type="module" src="/wrapped/web/app.js${v ? `?v=${esc(v)}` : ""}"></script>\n`)}
<body>
<div id="wrapped-app"><noscript><p style="padding:40px;font:18px system-ui">AI Wrapped runs in your browser and needs JavaScript. Nothing you load here is uploaded.</p></noscript></div>
</body>
</html>`;
}

function goneShell(v) {
  return `${head("This Wrapped is gone | GenClass", v)}
<body><main class="drop"><p class="eyebrow">GenClass AI Wrapped</p><h1>This card is not here.</h1><p>Its owner may have taken it down, or the link is mistyped.</p><p><a class="big-btn" href="/wrapped">Make your own</a></p></main></body></html>`;
}

/** A published card's page, drawn on the server from the validated public artifact only. */
export function sharePage(id, rec, origin, v = "") {
  const pub = rec.pub;
  const d = describePublic(pub);
  const og = `${origin}/wrapped/s/${id}/og.png?v=${rec.updated}`;
  const pageUrl = `${origin}/wrapped/s/${id}`;
  const meta = `<meta name="description" content="${esc(d.text)}">
<link rel="canonical" href="${esc(pageUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="GenClass">
<meta property="og:title" content="${esc(d.title)}">
<meta property="og:description" content="${esc(d.text)}">
<meta property="og:url" content="${esc(pageUrl)}">
<meta property="og:image" content="${esc(og)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(d.title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(d.title)}">
<meta name="twitter:description" content="${esc(d.text)}">
<meta name="twitter:image" content="${esc(og)}">
<script type="module" src="/wrapped/web/share.js${v ? `?v=${esc(v)}` : ""}"></script>
`;
  // the artifact for the page's script, escaped so no string in it can close the script element
  const data = JSON.stringify(pub).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const est = pub.impact && (pub.impact.water || pub.impact.energy || pub.impact.carbon);
  return `${head(d.title, v, meta)}
<body data-share="${esc(id)}">
<header class="share-top"><a href="/wrapped">GenClass AI Wrapped</a><a class="ghost" href="/wrapped">Make your own</a></header>
<main class="share-page">
  <div class="card" id="gw-card">${renderCard(pub, pub.format)}</div>
  <div class="side">
    <h1>${esc(d.title)}</h1>
    <p>${esc(d.text)}</p>
    <div id="gw-tools"></div>
    ${insightsHtml(pub)}
    ${est ? `<p class="small">Water, electricity and carbon are estimates with ranges. <a href="/wrapped#method">How they are calculated</a>.</p>` : ""}
    <p class="next">Made by GenClass, which shows you what breaks for the people using your app. <a href="/scan?src=wrapped">Check your site free</a>.</p>
    <p class="small">The owner chose exactly what is on this card. Nothing else about their year was sent to GenClass.</p>
  </div>
</main>
<script type="application/json" id="gw-pub">${data}</script>
</body>
</html>`;
}

/** A Map-backed store with the R2-like interface handleWrapped uses (development and tests). */
export function memoryStore() {
  const m = new Map();
  return {
    map: m,
    async get(key) {
      return m.get(key) ?? null;
    },
    async put(key, body, type) {
      m.set(key, { body: typeof body === "string" ? body : body.slice ? body.slice() : body, type });
    },
    async delete(key) {
      m.delete(key);
    },
  };
}
