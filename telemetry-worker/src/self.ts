// GenClass on GenClass: genclass.dev's own dashboard and account pages run the GenClass runtime, as the public site
// does (genclass-site, site/build.py site_runtime), and report to GenClass's own app (the owner, 2026-12-02: "We use
// GenClass ourselves": detection, live fixes and Live Watch on the product, for every signed-in user).
//
// selfPage() is the one place it happens: handle() (src/collector.ts) passes every response through it. A page gets
// the runtime's script tag first in <head> and a Content-Security-Policy that lets that one runtime load, when all of
// these hold; anything else is returned untouched:
//   - SELF_TOKEN is set (wrangler.toml, production only: wrangler.selfhost.toml has none, so a collector you host
//     yourself adds nothing and sends nothing to GenClass);
//   - the request is a GET that answered 200 with one of this worker's own HTML pages (a nonce in its policy);
//   - the path is on WATCHED, a list of exact shapes.
//
// Invariants:
// - WATCHED is an allow-list. A page whose address is itself a secret (a private link /dashboard/<secret> or
//   /start/<secret>, a move or invite link) is never on it: Live Watch records the page's address. Neither are the
//   sign-in pages (/login, /signup, /start, /auth, the command line's approval), anything to do with paying
//   (/account/billing, where invite links are also made, the trial and plan pages), /unsubscribe, the public GitHub
//   pages, or Live Watch's own replay frame (/dashboard-frame, which runs no script at all).
// - What a watched page shows only once, or that works like a password, is under data-genclass-block in the page's own
//   markup, so a recording has an empty box there: the command line's one-time sign-in code (Get started), the agent
//   link and everything built from it (the MCP configuration and its prompt, the JSON address, the install prompt), a
//   new export key, the Sentry DSN, and the app's key wherever it is written out. test/self.test.ts lists them.
// - The policy widens by the least that works: the runtime's own version folder and onnxruntime-web's on jsDelivr
//   (a path, not the host: jsDelivr serves every npm package), wasm for the model, and the model's worker: a blob:
//   whose one line imports the runtime's worker file, and a module worker's imports are checked against worker-src
//   (without the folder there, Chrome blocks the import and the model runs on the main thread instead). The page's
//   nonce still decides every inline script.
// - The tag is `defer`, as on the site: a slow or blocked jsDelivr never holds up the dashboard. The page's own inline
//   scripts run before it, so requests they start while the page loads are not seen; everything after is.
// - Whose visit: the recorder sends without cookies, so a recording names no account. On the signed-in pages (under
//   /account, never the sample dashboard) a second, inline script (selfPair) reads the recording's id, which the
//   recorder keeps in sessionStorage, and posts it to this worker with the session cookie (POST
//   /api/account/self-watch, src/auth.ts; src/watch.ts pairRecording). That is all it sends, and only when a
//   recording exists: an opt-out, a visit from a consent region or a blocked CDN means no id and no request.
//   PRIVACY.md "GenClass on genclass.dev's own pages" says so; change the two together.
// - Visitor analytics (docs/runtime/ANALYTICS.md section 7) are on in the tag only for a visitor who may be counted
//   without asking first (selfCounts): these pages have no consent banner, and analytics keep a visit id in the browser,
//   so the page itself must not start them elsewhere. The site's worker has the same rule for the public pages
//   (genclass-site, site/src/visitor-counts.js). They name a clicked element from the page's markup and a link by its
//   path, with ids and secrets as ":id"; test/self.test.ts reads every element of the pages as they do.
// - Never throws into a response: any failure returns the page as it was.

import { consentRegion } from "./watch.js";

/** The runtime these pages load, with the script-tag file's SRI hash (`npx @genclass/runtime@<version> init --dry-run`
 * prints it) and the onnxruntime-web version that runtime depends on (its package.json). Change the three together.
 * Shopify stores have their own pin (src/shopify/store.ts SHOPIFY_RUNTIME) and do not move with this one. */
export const SELF_RUNTIME = "1.0.0";
export const SELF_RUNTIME_SRI = "sha384-kIJdjkAhW7Ph6Yglrbdl6Jh3LJAqrdqXIZvMjgOkBKxBdrLGUIDOsrHMLe9HmuSD";
export const SELF_ORT = "1.30.0";

const CDN = "https://cdn.jsdelivr.net/npm";
const RUNTIME_DIR = `${CDN}/@genclass/runtime@${SELF_RUNTIME}/`;
const ORT_DIR = `${CDN}/onnxruntime-web@${SELF_ORT}/dist/`;
/** The model's files (@genclass/runtime-model) are fetched, never run. */
const GENCLASS_DIR = `${CDN}/@genclass/`;

export interface SelfEnv {
  /** GenClass's own app key (public, `gc_` + 22 letters and digits). Unset: no page is changed. */
  SELF_TOKEN?: string;
  /** Where the runtime sends, for a collector that is not genclass.dev (`https://<worker>/v1/events`). Unset: the runtime's own default. */
  SELF_ENDPOINT?: string;
}

const TOKEN_RE = /^gc_[A-Za-z0-9]{22}$/;

/** The pages that run GenClass, by exact path shape (see the invariants above before adding one). */
export const WATCHED: readonly RegExp[] = [
  /^\/account$/, // Home, and Account settings (#settings)
  /^\/account\/get-started$/,
  /^\/account\/new$/,
  /^\/account\/apps\/[0-9a-f]{16}$/, // an app's dashboard
  /^\/account\/github$/,
  /^\/account\/report$/,
  /^\/dashboard\/sample$/, // the sample dashboard: made-up data, no sign-in
];

/** Whether the page at `path` (no trailing slash) runs GenClass. */
export const selfWatched = (path: string): boolean => WATCHED.some((re) => re.test(path));

/** The endpoint as a URL, or null when it is not an http(s) address. */
function endpointOf(env: SelfEnv): URL | null {
  const raw = (env.SELF_ENDPOINT ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** The signed-in pages, where a recording is paired with the account (never the sample dashboard, which has none). */
const SIGNED_IN = /^\/account(\/|$)/;

/**
 * Whether this visit may be counted by visitor analytics without asking first: never from a place where Live Watch
 * records nobody (consentRegion), nor from one Cloudflare does not name, a Canadian province included.
 */
export function selfCounts(request: Request): boolean {
  const cf = (request as unknown as { cf?: { country?: unknown; regionCode?: unknown } }).cf;
  if (typeof cf?.country !== "string" || !cf.country) return false;
  if (cf.country.toUpperCase() === "CA" && !(typeof cf.regionCode === "string" && cf.regionCode)) return false;
  return !consentRegion(request);
}

/** Where the recorder keeps its recording's id: the runtime's STORE_KEY (packages/runtime/src/watch/index.ts) + the app's key. */
export const WATCH_STORE = "genclass.watch.";

/**
 * Whose visit: the inline script that tells the collector which recording is the signed-in account's. It reads
 * sessionStorage[WATCH_STORE + token] (`{ r: <16 hex>, ... }`) 3, 10 and 30 seconds after the page loads and again
 * when the tab is looked at, and posts a new id once: `{ rec }`, same origin, with the session cookie.
 */
export function selfPair(nonce: string, token: string): string {
  return (
    `<script nonce="${nonce}">(function(){var k="${WATCH_STORE}${token}",sent="";` +
    `function tell(){try{var v=JSON.parse(sessionStorage.getItem(k)||"null"),r=v&&v.r;` +
    `if(typeof r!=="string"||r===sent||!/^[0-9a-f]{16}$/.test(r))return;sent=r;` +
    `fetch("/api/account/self-watch",{method:"POST",credentials:"same-origin",keepalive:true,headers:{"content-type":"application/json"},body:JSON.stringify({rec:r})})` +
    `.catch(function(){sent=""})}catch(e){}}` +
    `[3000,10000,30000].forEach(function(ms){setTimeout(tell,ms)});` +
    `document.addEventListener("visibilitychange",function(){if(!document.hidden)setTimeout(tell,3000)})})();</script>\n`
  );
}

/**
 * The script tag (and, for a collector of your own, the line that names its endpoint; with `pair`, the lines that say
 * whose visit it is; with `count`, visitor analytics on), ending in a newline.
 */
export function selfTag(nonce: string, token: string, endpoint: URL | null = null, pair = false, count = false): string {
  // JSON inside a script element: "<" written as \u003c, so the address can never close the element
  const cfg = endpoint ? `<script nonce="${nonce}">window.GENCLASS_CONFIG=${JSON.stringify({ telemetry: { endpoint: endpoint.href } }).replace(/</g, "\\u003c")}</script>\n` : "";
  return (
    `${cfg}<script nonce="${nonce}" src="${RUNTIME_DIR}dist/genclass.global.min.js" integrity="${SELF_RUNTIME_SRI}" crossorigin="anonymous" defer ` +
    `data-mode="heal" data-visual="fix" data-watch="on"${count ? ' data-analytics="on"' : ""} data-token="${token}"></script>\n` +
    (pair ? selfPair(nonce, token) : "")
  );
}

/** The page's policy with what the runtime needs added, or null when it is not one of this worker's page policies. */
export function selfPolicy(csp: string, pageOrigin: string, endpoint: URL | null = null): string | null {
  if (!/script-src 'nonce-[A-Za-z0-9_-]+'(?=;)/.test(csp) || !/connect-src 'self'(?=;)/.test(csp) || /worker-src/.test(csp)) return null;
  const elsewhere = endpoint && endpoint.origin !== pageOrigin ? ` ${endpoint.origin}` : "";
  return (
    csp
      .replace(/script-src ('nonce-[A-Za-z0-9_-]+')(?=;)/, `script-src $1 'wasm-unsafe-eval' ${RUNTIME_DIR} ${ORT_DIR}`)
      .replace(/connect-src 'self'(?=;)/, `connect-src 'self' ${GENCLASS_DIR} ${ORT_DIR}${elsewhere}`) + `; worker-src blob: ${RUNTIME_DIR}`
  );
}

const HEAD_START = '<head>\n<meta charset="utf-8">\n';

/** `res` with GenClass on the page when the rules at the top of this file hold; the page as it was otherwise. */
export async function selfPage(request: Request, env: SelfEnv, res: Response): Promise<Response> {
  // the page's text once it has been read: from then on `res` has no body left, so every way out builds a response
  let html: string | null = null;
  const page = (body: string, policy?: string): Response => {
    const out = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    out.headers.delete("content-length");
    if (policy) out.headers.set("content-security-policy", policy);
    return out;
  };
  try {
    const token = env.SELF_TOKEN;
    if (!token || !TOKEN_RE.test(token) || request.method !== "GET" || res.status !== 200) return res;
    if (!(res.headers.get("content-type") ?? "").startsWith("text/html")) return res;
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    if (!selfWatched(path)) return res;
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(csp)?.[1];
    if (!nonce) return res;
    const endpoint = endpointOf(env);
    const policy = selfPolicy(csp, url.origin, endpoint);
    if (!policy) return res;
    html = await res.text();
    const at = html.indexOf(HEAD_START);
    if (at < 0) return page(html);
    const cut = at + HEAD_START.length;
    return page(html.slice(0, cut) + selfTag(nonce, token, endpoint, SIGNED_IN.test(path), selfCounts(request)) + html.slice(cut), policy);
  } catch {
    return html === null ? res : page(html);
  }
}
