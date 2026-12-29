// Where a new account came from (migration 0041; the owner, 2026-12-08): genclass.dev's admin page counts, per link
// or linking site, how many people signed up, connected an app and were still sending data 14 days later.
//
// Two values, both optional:
// - a tag: ?src=<tag> on the address of a page (or the standard utm_source; src wins), lower-cased, TAG_RE or dropped;
// - a host: the host name of the site that linked to genclass.dev, lower-cased, HOST_RE and a dot, never an IP
//   address (IP_END_RE: we keep no IP address, a linking page's included), or dropped. It
//   comes as ?from=<host> (a page's script reads it from document.referrer and adds it to its links that lead to a
//   sign-up) or, when the address has no from, from the request's own Referer header (a link on another site straight
//   to /signup). Never one of GenClass's own hosts (refererHost).
//
// Invariants:
// - On the server the values are read from a request on the entry pages (/signup, /login, /start), on the requests
//   those pages make, and where a signed-out visitor is sent on to an entry page (auth.ts entryRedirect: the account
//   pages, /account/billing with a plan picked on the site, /dashboard), and carried to the request that makes the
//   account: in the pages' links and JSON bodies, and in the single-use `challenges` row a passkey, Google or GitHub
//   sign-up already keeps (the GitHub App's Continue with GitHub too). No cookie is set for it.
// - In the browser, every page this worker serves to a signed-out visitor runs SOURCE_JS, one definition: the same
//   rule as the public site's script (genclass-site, public/app.js "gc-src"), kept under the same sessionStorage key
//   in the same shape, because both run under genclass.dev in the same tab.
// - Written once, by recordSource, right after the account's row is made and for that row only: never for an account
//   that already exists, never changed afterwards (the UPDATE names the new id and fills empty columns only).
// - A request with Sec-GPC: 1 gives nothing (querySource, bodySource) and stores nothing (recordSource), "cli" too.
//   In the browser, Global Privacy Control or telemetry turned off keeps nothing and adds nothing (SOURCE_JS).
// - A return from Google or GitHub is not a visit from a linking site: there (an address with ?error=, a page under
//   /auth/ or /github/callback) neither the Referer header nor document.referrer is used.
// - A sign-up the genclass command started (its `next` is the device page) with no tag stores the tag "cli".
// - Never shown to the account or to anyone else: no page, API answer, report or export reads these columns. Only
//   genclass.dev's admin page does (the site worker, read-only). Deleted with the account's row.
// - The write is its own statement and its failure is swallowed: a database without migration 0041 still makes
//   accounts, and keeps no source until the migration is applied.

import type { D1Like } from "./dashboard.js";

/** A tag: lower case, 1 to 40 characters, a letter or a digit first. */
export const TAG_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
/** A host name: lower case, at most 80 characters, a letter or a digit at both ends. It must also contain a dot. */
export const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/;
/**
 * A host that ends in a number is an IP address, not a site's name (the URL standard's own test: a last label of
 * digits, or 0x and hex digits). Never kept: PRIVACY.md says no IP address is stored, and a page on someone's own
 * network (192.168.1.20) is no linking site.
 */
export const IP_END_RE = /\.(?:\d+|0x[0-9a-f]*)$/;
/** The tag of a sign-up the genclass command started, when the flow carried no tag of its own. */
export const CLI_TAG = "cli";

/** What a sign-up carries to the request that makes its account: a tag and a host, each validated or null. */
export interface SignupSource {
  src: string | null;
  from: string | null;
}

/** Neither value. */
export const NO_SOURCE: SignupSource = Object.freeze({ src: null, from: null });

/** A tag, lower-cased, when it matches TAG_RE; else null. */
export function sourceTag(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const s = v.toLowerCase();
  return TAG_RE.test(s) ? s : null;
}

/** A host name, lower-cased, when it matches HOST_RE, contains a dot and is no IP address (IP_END_RE); else null. */
export function sourceHost(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 80) return null;
  const s = v.toLowerCase();
  return HOST_RE.test(s) && s.includes(".") && !IP_END_RE.test(s) ? s : null;
}

/** The browser sent Global Privacy Control (Sec-GPC: 1). */
export const gpc = (req: Request): boolean => (req.headers.get("sec-gpc") ?? "").trim() === "1";

/** The two values of anything that held them (a JSON body, a stored row's data), each validated again. */
export function cleanSource(v: { src?: unknown; from?: unknown } | null | undefined): SignupSource {
  return { src: sourceTag(v?.src), from: sourceHost(v?.from) };
}

/** GenClass's own hosts: genclass.dev and every name under it. A page there is never "the site that linked to us". */
const OWN_HOST_RE = /(^|\.)genclass\.dev$/;

/**
 * The host of the request's Referer header when it names another site: an http(s) address whose host passes the host
 * rule and is not one of GenClass's own (genclass.dev, www.genclass.dev, any name under it, and the host this request
 * itself came to: localhost, a workers.dev name, a collector you host yourself). Else null.
 */
export function refererHost(req: Request): string | null {
  const raw = req.headers.get("referer");
  if (!raw || raw.length > 2048) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = sourceHost(u.hostname);
    if (!host || OWN_HOST_RE.test(host) || host === new URL(req.url).hostname.toLowerCase()) return null;
    return host;
  } catch {
    return null;
  }
}

/**
 * The values a request to a page carries: `src` (else `utm_source`) and `from` on its address and, when the address
 * has no `from`, the host of its Referer header (refererHost). An invalid `src` or `from` is dropped and nothing
 * stands in for it. An address with `error` is a return from Google or GitHub (/login?error=...), whose Referer is the
 * provider: it is not used. Nothing under Global Privacy Control.
 */
export function querySource(req: Request, q: URLSearchParams): SignupSource {
  if (gpc(req)) return NO_SOURCE;
  return cleanSource({ src: q.get("src") || q.get("utm_source"), from: q.get("from") || (q.has("error") ? null : refererHost(req)) });
}

/** The values a page sent on in a JSON body (`src`, `from`). Nothing under Global Privacy Control. */
export function bodySource(req: Request, body: Record<string, unknown>): SignupSource {
  return gpc(req) ? NO_SOURCE : cleanSource(body);
}

/** The values as query parameters for a link (`src=<tag>&from=<host>`, only the ones there are); "" for none. */
export function sourceParams(s: SignupSource | null | undefined): string {
  const out = new URLSearchParams();
  if (s?.src) out.set("src", s.src);
  if (s?.from) out.set("from", s.from);
  return out.toString();
}

/** The values as fields of an object that goes on (a page's JSON settings, a stored row's data): only the ones there are. */
export function sourceFields(s: SignupSource | null | undefined): { src?: string; from?: string } {
  return { ...(s?.src ? { src: s.src } : {}), ...(s?.from ? { from: s.from } : {}) };
}

/** sourceParams for an href in a page: the separator escaped (the values hold only a-z, 0-9, ".", "_" and "-"). */
export const sourceHref = (s: SignupSource | null | undefined): string => sourceParams(s).replace(/&/g, "&amp;");

/**
 * `to` (a path of this server, with or without a query, no fragment) with the values added as `src=` and `from=`;
 * `to` itself when there are none. For a redirect's Location; in a page, escape it like any address.
 */
export function withSource(to: string, s: SignupSource | null | undefined): string {
  const params = sourceParams(s);
  return params ? `${to}${to.includes("?") ? "&" : "?"}${params}` : to;
}

/**
 * The browser side, one definition for every page this worker serves to a signed-out visitor (pages.ts shell,
 * studio.ts studioPage without an account, cyber-ui.ts cyberPublicPage); it runs first in the page's own inline
 * script, under the page's nonce. The same rule as the public site's script, on the same sessionStorage key:
 * - the tab keeps {"t": tag or null, "h": host or null} under "gc.src". A value that is set is never replaced in the
 *   tab; a null is filled by the first page view that has a value: the tag from the address (?src=, else
 *   ?utm_source=), the host from the address (?from=, which a redirect of this server or another page's script put
 *   there) or else from document.referrer (http(s), not this host, not genclass.dev or a name under it), never an
 *   IP address;
 * - a return from Google or GitHub (an address with ?error=, a page under /auth/ or /github/callback) has the
 *   provider as the page before: document.referrer is not used there;
 * - then every link whose path is /signup, /start, /login or /account/billing, and this server's own sign-up starts
 *   (/auth/google, /auth/github, /github/connect), gets src= and from= (the ones there are, never over a parameter
 *   the link already has) added after its own query, its fragment kept; a pressed link is done again, for links a
 *   page's script writes later;
 * - with Global Privacy Control on, or telemetry turned off (localStorage "genclass.telemetry" is "off"), nothing is
 *   kept (what the tab held is removed) and nothing is added;
 * - no cookie, no request. `window.gcCame` is what the tab keeps ({ t, h }), for the sign-up page's own script.
 * Never throws into the page.
 */
export const SOURCE_JS = `
(function(){
  try {
    var KEY = "gc.src", TAG = ${TAG_RE}, HOST = ${HOST_RE}, IP = ${IP_END_RE}, OWN = ${OWN_HOST_RE};
    var LEADS = /^\\/(signup|start|login|account\\/billing|auth\\/google|auth\\/github|github\\/connect)\\/?$/;
    var tagOf = function(v){ v = String(v || "").toLowerCase(); return TAG.test(v) ? v : null; };
    var hostOf = function(v){ v = String(v || "").toLowerCase(); return HOST.test(v) && v.indexOf(".") >= 0 && !IP.test(v) ? v : null; };
    var off = navigator.globalPrivacyControl === true;
    try { off = off || localStorage.getItem("genclass.telemetry") === "off"; } catch (e) {}
    if (off) { try { sessionStorage.removeItem(KEY); } catch (e) {} return; }
    var kept = null, fresh = false, v;
    try { var s = JSON.parse(sessionStorage.getItem(KEY)); if (s && typeof s === "object") kept = { t: tagOf(s.t), h: hostOf(s.h) }; } catch (e) {}
    if (!kept) { kept = { t: null, h: null }; fresh = true; }
    var q = new URLSearchParams(location.search);
    if (!kept.t && (v = tagOf(q.get("src") || q.get("utm_source")))) { kept.t = v; fresh = true; }
    if (!kept.h) {
      v = hostOf(q.get("from"));
      if (!v && !q.has("error") && !/^\\/(auth\\/|github\\/callback)/.test(location.pathname)) {
        try {
          var r = new URL(document.referrer);
          if (/^https?:$/.test(r.protocol) && r.hostname !== location.hostname && !OWN.test(r.hostname)) v = hostOf(r.hostname);
        } catch (e) {}
      }
      if (v) { kept.h = v; fresh = true; }
    }
    if (fresh) try { sessionStorage.setItem(KEY, JSON.stringify(kept)); } catch (e) {}
    window.gcCame = kept;
    if (!kept.t && !kept.h) return;
    var tag = function(a){
      try {
        var raw = a.getAttribute("href");
        // a link to a place on this page ("#main") leads nowhere else, whatever this page's own path is
        if (!raw || raw.charAt(0) === "#") return;
        var u = new URL(raw, location.href);
        if ((u.hostname !== location.hostname && u.hostname !== "genclass.dev") || !LEADS.test(u.pathname)) return;
        var add = "";
        if (kept.t && !u.searchParams.has("src")) add += "&src=" + kept.t;
        if (kept.h && !u.searchParams.has("from")) add += "&from=" + kept.h;
        if (!add) return;
        // added to the text of the query, so what the link already carries stays as it was written
        u.search = u.search ? u.search + add : "?" + add.slice(1);
        a.setAttribute("href", /^\\/(?!\\/)/.test(raw) ? u.pathname + u.search + u.hash : u.href);
      } catch (e) {}
    };
    var all = document.querySelectorAll("a[href]");
    for (var i = 0; i < all.length; i++) tag(all[i]);
    var pressed = function(e){ var a = e.target && e.target.closest && e.target.closest("a[href]"); if (a) tag(a); };
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("click", pressed, true);
  } catch (e) {}
})();`;

/** A sign-in the genclass command started: it goes on to the device page (GET /login/device?code=...). */
export const fromCli = (next: string | null | undefined): boolean => !!next && /^\/login\/device(?:\?|$)/.test(next);

/**
 * Keep where the account just made came from. Call it once, right after the account's row is inserted, with the
 * request that made it. `cli`: the sign-up began from the command line, so it is "cli" when it has no tag. Stores
 * nothing for a request with Sec-GPC: 1, or when there is nothing to store. Never throws.
 */
export async function recordSource(db: D1Like, req: Request, accountId: string, s: SignupSource | null | undefined, cli = false): Promise<void> {
  if (gpc(req)) return;
  const { src, from } = cleanSource(s);
  const tag = src ?? (cli ? CLI_TAG : null);
  if (!tag && !from) return;
  try {
    await db.prepare("UPDATE accounts SET source = ?, source_host = ? WHERE id = ? AND source IS NULL AND source_host IS NULL").bind(tag, from, accountId).run();
  } catch {
    /* a database without migration 0041: the account is made, no source is kept */
  }
}
