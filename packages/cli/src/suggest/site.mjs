// Facts about a live site for `genclass suggest`, measured with a handful of GET requests and three DNS lookups.
//
// Invariants:
// - Nothing here throws or rejects to the caller: every request and lookup is wrapped and timed. A failure leaves
//   that fact null, which the checks report as "unknown", never as a failure of the site.
// - Only public sites: an address that is not http or https, or whose host is localhost, a loopback or private
//   address, a single-label name, or ends in .local, .internal or .localhost, is refused before any request. The same
//   test runs on every redirect hop, so a public address cannot send the reader to a private one.
// - Never a government site (runtime/bin/lib/safeguards.mjs, docs/runtime/SCANNING.md): one is refused before any
//   request with GOV_MESSAGE; a home page whose redirects end on one is dropped with every fact; any other request to
//   one is skipped and counted (`skipped.government`).
// - Only GET, with the user agent "genclass-cli (+https://genclass.dev)". Redirects are followed by hand (at most 5
//   hops) so each hop is a fact. Every request has a timeout (default 8 s) and at most 1 MB of a body is read (of a
//   script: SCRIPT_LIMITS).
// - The home page's own scripts are read for secret keys last, once everything else is done, within SCRIPT_LIMITS and
//   the run's own limits below. Own means at the page's own address (scheme, host and port): never a script from
//   another host, never one the host puts there itself (HOST_SCRIPT), and a script's redirect to another address is
//   not followed. Of a key only its kind and the script's path are kept, never a value or a part of one. A script that
//   was not read, or not to its end, is counted, so that the check says "unknown" and never "pass".
// - Within SITE_LIMITS: at most `maxRequests` requests a run, `concurrency` at once, `gapMs` between two starts on one
//   host (`genclass suggest --max-requests --concurrency --gap-ms`, within SITE_BOUNDS). When the site shows strain
//   (HTTP 429 or 503, Retry-After, two timeouts in a row, an answer much slower than the home page's, timed to its
//   headers) nothing more is asked; the facts gathered stay and `stopped` says why in plain words. A host on this
//   machine or its network that the address test lets through (*.test) is the person's own: no gap and no strain stop,
//   the same budget.
// - The home page and its redirects come first; the other requests start once they are done, so a busy robots.txt or
//   sitemap cannot stop the run before the home page is read. Requests that do not depend on each other then run in
//   parallel, within those limits; one address is requested once per run.
// - The address given is stored without its sign-in part (user:password@) and without its fragment. Error texts
//   come from a short fixed list or are an error code, never a server's own words.

import { resolveMx as nodeResolveMx, resolveTxt as nodeResolveTxt } from "node:dns/promises";
import { boundedInt, GOV_MESSAGE, isGovernmentHost, isPrivateHost, limiter, pacer, SKIPPED_GOV, STOP_MESSAGE, strainWatch } from "../../../runtime/bin/lib/safeguards.mjs";
import { redactSecrets, shippedKeys } from "./keys.mjs";

/**
 * @typedef {Object} HomeFacts
 * @property {number} status  the status of the last hop
 * @property {string} finalUrl  the address after redirects
 * @property {number} bytes  bytes of HTML read (at most 1 MB)
 * @property {string | null} title
 * @property {boolean} defaultTitle  the title is a framework's placeholder, such as "Vite + React"
 * @property {string | null} description  the meta description
 * @property {string | null} canonical
 * @property {string | null} lang
 * @property {boolean} viewport
 * @property {string[]} h1  the text of each h1 in the HTML the server sent
 * @property {{ title: string | null, description: string | null, image: string | null }} og
 * @property {string | null} twitterCard
 * @property {boolean} jsonLd
 * @property {boolean | null} favicon  a <link rel=icon> in the page, or /favicon.ico answers 200 with a file; null
 *   when the page has no link and /favicon.ico could not be requested
 * @property {boolean} noindex  a robots meta tag or an X-Robots-Tag header says noindex
 * @property {number} textChars  visible text in <body>: scripts, styles, noscript and tags removed, whitespace collapsed
 * @property {number} scripts  script tags that hold or load JavaScript
 * @property {boolean} testStripeKey  pk_test_ appears in the HTML
 * @property {boolean} stripe  the HTML loads js.stripe.com or holds a Stripe publishable key (live or test)
 * @property {boolean} mentionsPrice  the visible text holds a currency amount, "per month" or "/mo"
 * @property {boolean} pricingLink  a link whose address or text contains "pricing" or "plans"
 * @property {string | null} generator
 * @property {boolean} hsts  the answer has a Strict-Transport-Security header
 *
 * @typedef {Object} SiteFacts
 * @property {string} url  the address measured (as given when it was refused)
 * @property {string} origin
 * @property {string} host
 * @property {boolean} reachable  the home page answered, with any status
 * @property {string | null} error  why not, in a few words
 * @property {number} elapsedMs
 * @property {{ ok: boolean | null, httpRedirects: boolean | null }} https
 *   ok: the https address answered (false: refused or a bad certificate; null: could not be told);
 *   httpRedirects: http://host ends at an https address (null: http did not answer)
 * @property {{ other: string, joined: boolean | null }} www
 *   other: the www or bare twin of the host; joined: both end at one host (null: the twin did not answer)
 * @property {HomeFacts | null} home
 * @property {{ status: number | null, html: boolean, allowsAll: boolean | null, blockedAi: string[], sitemaps: string[] }} robots
 *   html: /robots.txt answered with an HTML page, not a robots file (a single-page app's catch-all does this);
 *   allowsAll: false when "User-agent: *" is disallowed from "/"; blockedAi: the AI crawlers disallowed from "/"
 * @property {{ url: string | null, status: number | null, valid: boolean | null, urls: number | null }} sitemap
 * @property {{ status: number | null, html: boolean }} llms
 * @property {{ status: number | null }} notFound  the answer for a path that cannot exist; 200 is a "soft 404"
 * @property {{ mx: boolean | null, spf: boolean | null, dmarc: boolean | null }} dns
 *   on the host without a leading "www."; null when a lookup failed for a reason other than "no records"
 * @property {{ read: number | null, unread: number, cut: string[], pageCut: boolean, elsewhere: number, found: { kind: string, path: string | null }[] }} bundle
 *   the JavaScript the home page sends, read for secret keys. read: how many of its own scripts were read to their end
 *   (null: none was looked at, because the page did not answer with 2xx or its address leads to another site);
 *   unread: how many could not be read (no answer, an error, not a script, a body that broke off, one past the
 *   limits, one on another host of the same site); cut: the paths of the ones too large to read whole; pageCut: the
 *   page itself was not read to its end, so its list of scripts may be short; elsewhere: scripts from other sites,
 *   which are not read; found: the kind of each key and the path of its script (null: in the page's own HTML)
 * @property {number} requests  the requests this run sent to the site (DNS lookups not counted)
 * @property {string | null} stopped  why the run asked nothing more, in plain words (the site's strain or the budget)
 * @property {{ government: number }} skipped  addresses not requested because they are on a government site
 */

const USER_AGENT = "genclass-cli (+https://genclass.dev)";
const DEFAULT_TIMEOUT_MS = 8000;
/**
 * The run's own requests to the site (docs/runtime/SCANNING.md): at most `maxRequests` (a healthy site takes 10 to 16,
 * and one more for each of the home page's own scripts, at most SCRIPT_LIMITS.count),
 * `concurrency` at once, `gapMs` between two starts on one host. collectSiteFacts' `limits` option changes each.
 */
export const SITE_LIMITS = { maxRequests: 30, concurrency: 4, gapMs: 100 };
/** Each limit's flag and the bounds a value is kept within: [flag, least, most]. */
export const SITE_BOUNDS = { maxRequests: ["--max-requests", 1, 200], concurrency: ["--concurrency", 1, 16], gapMs: ["--gap-ms", 0, 60_000] };
/**
 * What is read of the home page's own scripts: at most `count` requests (a script's redirects included), `bytes` of
 * each and `total` of all together, and none is asked for once `ms` have passed since the first.
 */
export const SCRIPT_LIMITS = { count: 16, bytes: 3 * 1024 * 1024, total: 8 * 1024 * 1024, ms: 20_000 };
/** What a request the run did not send says, as `error` and in `stopped`. */
const budgetWords = (n) => `Stopped at the limit of ${n} requests to the site.`;
const MAX_BODY = 1024 * 1024;
const MAX_HOPS = 5;
const NOT_FOUND_PATH = "/genclass-check-404-b7f3k9q2x";

/** The crawlers AI assistants read sites with, as they name themselves in robots.txt. */
export const AI_CRAWLERS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "PerplexityBot", "Google-Extended", "CCBot", "Bytespider"];

const DEFAULT_TITLES = new Set(
  ["Vite + React", "Vite + React + TS", "Vite + Vue", "Vite + Vue + TS", "Vite + Svelte", "Vite + Svelte + TS", "Vite + Preact", "Vite + Solid", "Vite + Lit", "Vite App", "Create Next App", "React App", "Welcome to Nuxt!", "Nuxt", "SvelteKit", "Welcome to SvelteKit", "Astro", "Welcome to Astro", "Astro Basics", "New Remix App", "New React Router App", "Create T3 App", "v0 App", "Lovable App", "Lovable Generated Project", "Document", "Home", "Untitled", "My App", "App"].map((t) =>
    t.toLowerCase(),
  ),
);

const NAMED_ENTITIES = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", copy: "©", reg: "®", trade: "™", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", bull: "•", euro: "€", pound: "£", yen: "¥", cent: "¢" };

// One tag, where a ">" inside a quoted attribute value does not end it.
const TAG_BODY = "(?:[^>\"']|\"[^\"]*\"|'[^']*')*";
const ANY_TAG = new RegExp(`<\\/?[a-zA-Z]${TAG_BODY}>|<![^>]*>`, "g");
const tagRe = (name) => new RegExp(`<${name}\\b(${TAG_BODY})>`, "gi");

const PRICE = /[$€£¥₹]\s?\d|\d\s?[€£]|\b\d[\d.,]*\s?(?:USD|EUR|GBP|CAD|AUD)\b|\bper\s+(?:month|year|user|seat)\b|\/\s?(?:mo|month|yr|year)\b/i;

// ---- addresses -----------------------------------------------------------------------------------------------------

/**
 * Whether a host name is one a public site can live at: not localhost, not a loopback, private or link-local
 * address (IPv4 or IPv6), not a single-label name, and not under .local, .internal or .localhost.
 * @param {string} hostname  as URL.hostname gives it (IPv6 in brackets is fine)
 * @returns {boolean}
 */
export function isPublicHost(hostname) {
  let h = String(hostname ?? "").toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h.includes(":")) return publicV6(h);
  if (/^\d+(?:\.\d+){3}$/.test(h)) return publicV4(h.split(".").map(Number));
  if (/^[\d.]+$/.test(h) || /^0x/.test(h)) return false;
  if (h === "localhost" || /\.(?:localhost|local|internal)$/.test(h)) return false;
  return h.includes(".");
}

function publicV4([a, b]) {
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return a < 224;
}

function publicV6(h) {
  if (h === "::1" || h === "::") return false;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return publicV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  }
  const dotted = /^::ffff:(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (dotted) return publicV4(dotted.slice(1).map(Number));
  return !/^f[cd]/.test(h) && !/^fe[89ab]/.test(h);
}

/** The address to measure, or why it is refused. A bare host gets https:// in front. */
function normalise(input) {
  let s = typeof input === "string" ? input.trim() : "";
  if (!s) return { error: "no address given" };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    // "example.com:8080" is a host and a port; "mailto:me@example.com" or "javascript:..." is another scheme.
    if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:\/|$))/i.test(s)) return { error: "not an http or https address" };
    s = `https://${s}`;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    return { error: "not a valid address" };
  }
  u.username = "";
  u.password = "";
  u.hash = "";
  if (u.protocol !== "http:" && u.protocol !== "https:") return { error: "not an http or https address", u };
  if (!isPublicHost(u.hostname)) return { error: "not a public address: the checks are for a site on the internet", u };
  if (isGovernmentHost(u.hostname)) return { error: GOV_MESSAGE, u };
  return { u };
}

// ---- requests ------------------------------------------------------------------------------------------------------

/** A short, fixed description of a failed request: "timeout" or an error code such as ENOTFOUND. */
function errorName(e) {
  try {
    const name = e && typeof e === "object" ? String(e.name ?? "") : "";
    if (name === "AbortError" || name === "TimeoutError") return "timeout";
    const code = e && typeof e === "object" ? ((e.cause && typeof e.cause === "object" && e.cause.code) ?? e.code) : null;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{2,60}$/.test(code)) return code;
  } catch {
    /* fall through */
  }
  return "request failed";
}

function headerReader(headers) {
  return (name) => {
    try {
      if (headers && typeof headers.get === "function") {
        const v = headers.get(name);
        return v == null ? null : String(v);
      }
      if (headers && typeof headers === "object") {
        for (const key of Object.keys(headers)) if (key.toLowerCase() === name) return String(headers[key]);
      }
    } catch {
      /* no header */
    }
    return null;
  };
}

/**
 * Reads at most `max` bytes of a response's body into `part`, and takes them off `pool.left`.
 * @returns {Promise<boolean | null>}  whether the body was read to its end; null when it broke off
 */
async function readBody(res, max, part, pool) {
  const add = (bytes) => {
    const room = Math.max(0, Math.min(max - part.bytes, pool.left));
    const take = bytes.length > room ? bytes.subarray(0, room) : bytes;
    part.chunks.push(take);
    part.bytes += take.length;
    pool.left -= take.length;
    return take.length === bytes.length;
  };
  try {
    const body = res.body;
    if (body && typeof body.getReader === "function") {
      const reader = body.getReader();
      let whole = false;
      while (part.bytes < max) {
        const { done, value } = await reader.read();
        if (done) whole = true;
        if (done || (value && value.length && !add(value))) break;
      }
      try {
        Promise.resolve(reader.cancel()).catch(() => {});
      } catch {
        /* the stream is already closed */
      }
      return whole;
    }
    return typeof res.text === "function" ? add(new TextEncoder().encode(String(await res.text()))) : true;
  } catch {
    return null;
  }
}

/** The bytes read so far, as text. */
function textOfBytes(part) {
  const all = new Uint8Array(part.bytes);
  let at = 0;
  for (const chunk of part.chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder("utf-8").decode(all);
}

/**
 * One GET, never followed, never rejecting.
 * @param {{ bytes: number, left: number } | null} [script]  the read of a script: at most `bytes` of it and `left` of all
 *   scripts together. What came of a script before it broke off or its time ran out is kept; a page's is not.
 * @returns {Promise<{ ok: true, status: number, header: (name: string) => string | null, text: string, bytes: number, whole: boolean, ms: number } | { ok: false, error: string }>}
 *   whole: the body was read to its end; ms: the time to the answer's headers
 */
async function getOnce(fetchFn, url, timeoutMs, script = null) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, error: "not a valid address" };
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !isPublicHost(u.hostname)) return { ok: false, error: "not a public address" };

  const ctrl = new AbortController();
  const part = { chunks: [], bytes: 0 };
  let head = null;
  let timer = null;
  const timeout = new Promise((done) => {
    timer = setTimeout(() => {
      try {
        ctrl.abort();
      } catch {
        /* already gone */
      }
      done(script && head ? { ok: true, ...head, text: textOfBytes(part), bytes: part.bytes, whole: false } : { ok: false, error: "timeout" });
    }, timeoutMs);
  });
  const t0 = Date.now();
  const work = (async () => {
    try {
      const res = await fetchFn(url, { method: "GET", redirect: "manual", signal: ctrl.signal, headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8" } });
      // the strain watch times the answer to its headers, never its body (a large page on a slow link is not strain)
      const ms = Date.now() - t0;
      const status = Number(res && res.status);
      if (!Number.isInteger(status) || status < 100 || status > 599) return { ok: false, error: "request failed" };
      const header = headerReader(res.headers);
      if (status >= 300 && status < 400 && header("location")) {
        try {
          if (res.body && typeof res.body.cancel === "function") Promise.resolve(res.body.cancel()).catch(() => {});
        } catch {
          /* nothing to cancel */
        }
        return { ok: true, status, header, text: "", bytes: 0, whole: true, ms };
      }
      head = { status, header, ms };
      const whole = await readBody(res, script ? script.bytes : MAX_BODY, part, script ?? { left: Infinity });
      // an unreadable page is an empty one
      if (whole === null && !script) return { ok: true, ...head, text: "", bytes: 0, whole: false };
      return { ok: true, ...head, text: textOfBytes(part), bytes: part.bytes, whole: whole === true };
    } catch (e) {
      return { ok: false, error: errorName(e) };
    }
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** GET with redirects followed by hand. `chain` lists each hop; `res` is the last answer. */
async function follow(get, url) {
  const chain = [];
  let current = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const res = await get(current);
    if (!res.ok) return { ok: false, error: res.error, chain, finalUrl: current, res: null };
    chain.push({ url: current, status: res.status });
    const location = res.status >= 300 && res.status < 400 ? res.header("location") : null;
    if (!location) return { ok: true, error: null, chain, finalUrl: current, res };
    try {
      const next = new URL(location, current);
      next.hash = "";
      current = next.href;
    } catch {
      return { ok: true, error: null, chain, finalUrl: current, res };
    }
  }
  return { ok: false, error: "too many redirects", chain, finalUrl: current, res: null };
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};
/** Whether two hosts are one site's: the same name, with or without www, or one a subdomain of the other. */
const sameSite = (a, b) => {
  const [x, y] = [a, b].map((h) => h.replace(/^www\./, ""));
  return Boolean(x && y) && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`));
};
/** A script's path for an evidence line: no query (it can carry a token), nothing shaped like a key, the end kept. */
const scriptPath = (url) => {
  try {
    const path = redactSecrets(new URL(url).pathname);
    return path.length > 80 ? `...${path.slice(-77)}` : path;
  } catch {
    return "/";
  }
};

/** Whether an answer is an HTML page (by its content type or its first characters). */
function looksHtml(res) {
  const type = (res.header("content-type") || "").toLowerCase();
  return type.includes("text/html") || /^\s*(?:<!doctype html|<html[\s>])/i.test(res.text.slice(0, 500));
}

// ---- HTML ----------------------------------------------------------------------------------------------------------

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, entity) => {
    const key = entity.toLowerCase();
    if (key[0] === "#") {
      const code = key[1] === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : whole;
  });
}

const collapse = (s) => s.replace(/\s+/g, " ").trim();
const textOf = (fragment) => collapse(decodeEntities(fragment.replace(ANY_TAG, " ")));

/** The attributes of one tag, names in lower case, values with entities decoded. */
function attrs(inside) {
  /** @type {Record<string, string>} */
  const out = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of inside.matchAll(re)) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/** Remove whole elements whose content is not page text; one left open (a body cut at 1 MB) is removed to the end. */
function dropElements(html, names) {
  const closed = new RegExp(`<(${names})\\b${TAG_BODY}>[\\s\\S]*?<\\/\\1\\s*>`, "gi");
  const open = new RegExp(`<(?:${names})\\b${TAG_BODY}>[\\s\\S]*$`, "i");
  return html.replace(closed, " ").replace(open, " ");
}

function absolute(href, base) {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

/**
 * The facts one HTML page holds. Pure: no requests.
 * @param {string} html
 * @param {string} [baseUrl]  the page's address, to make relative addresses in it absolute
 * @returns {{ title: string | null, defaultTitle: boolean, description: string | null, canonical: string | null, lang: string | null, viewport: boolean, h1: string[], og: { title: string | null, description: string | null, image: string | null }, twitterCard: string | null, jsonLd: boolean, iconLink: boolean, noindex: boolean, textChars: number, scripts: number, testStripeKey: boolean, stripe: boolean, mentionsPrice: boolean, pricingLink: boolean, generator: string | null }}
 */
export function parseHtml(html, baseUrl) {
  const source = String(html ?? "");
  const doc = source.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  const plain = dropElements(doc, "script|style|noscript|template");
  const base = typeof baseUrl === "string" ? baseUrl : "";
  const value = (v) => {
    const t = typeof v === "string" ? collapse(v) : "";
    return t ? t : null;
  };

  const headEnd = plain.search(/<\/head\s*>|<body\b/i);
  const head = headEnd >= 0 ? plain.slice(0, headEnd) : plain;
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head) || /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(dropElements(plain, "svg"));
  const title = titleMatch ? value(textOf(titleMatch[1])) : null;

  const metas = [...plain.matchAll(tagRe("meta"))].map((m) => attrs(m[1]));
  const meta = (...keys) => {
    for (const key of keys) {
      for (const a of metas) {
        const name = (a.name || a.property || "").toLowerCase();
        if (name === key && value(a.content)) return value(a.content);
      }
    }
    return null;
  };
  const links = [...plain.matchAll(tagRe("link"))].map((m) => attrs(m[1]));
  const rel = (a) => (a.rel || "").toLowerCase().split(/\s+/);
  const canonical = links.find((a) => rel(a).includes("canonical") && value(a.href));
  const ogImage = meta("og:image", "og:image:url", "og:image:secure_url");

  const htmlTag = /<html\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(doc);
  const lang = htmlTag ? value(attrs(htmlTag[1]).lang) : null;

  const h1 = [];
  for (const m of plain.matchAll(new RegExp(`<h1\\b${TAG_BODY}>([\\s\\S]*?)<\\/h1\\s*>`, "gi"))) {
    if (h1.length < 20) h1.push(textOf(m[1]).slice(0, 200));
  }

  const bodyStart = /<body\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(plain);
  let body = bodyStart ? plain.slice(bodyStart.index + bodyStart[0].length) : plain.replace(/<head\b[\s\S]*?<\/head\s*>/i, " ");
  const bodyEnd = body.search(/<\/body\s*>/i);
  if (bodyEnd >= 0) body = body.slice(0, bodyEnd);
  const text = textOf(body);

  let scripts = 0;
  for (const m of doc.matchAll(tagRe("script"))) {
    const type = (attrs(m[1]).type || "").toLowerCase();
    if (!type || type === "module" || type.includes("javascript")) scripts++;
  }

  let pricingLink = false;
  for (const m of plain.matchAll(new RegExp(`<a\\b(${TAG_BODY})>([\\s\\S]*?)<\\/a\\s*>`, "gi"))) {
    if (/pricing|\bplans\b/i.test(attrs(m[1]).href || "") || /pricing|\bplans\b/i.test(textOf(m[2]))) {
      pricingLink = true;
      break;
    }
  }

  const robotsMeta = metas.filter((a) => /^(?:robots|googlebot)$/i.test(a.name || "")).map((a) => a.content || "");

  return {
    title,
    defaultTitle: title !== null && DEFAULT_TITLES.has(title.toLowerCase()),
    description: meta("description"),
    canonical: canonical ? absolute(collapse(canonical.href), base || undefined) : null,
    lang,
    viewport: meta("viewport") !== null,
    h1,
    og: { title: meta("og:title"), description: meta("og:description"), image: ogImage ? absolute(ogImage, base || undefined) : null },
    twitterCard: meta("twitter:card"),
    jsonLd: /<script\b[^>]*type\s*=\s*["']?application\/ld\+json/i.test(doc),
    iconLink: links.some((a) => rel(a).includes("icon") && value(a.href) !== null),
    noindex: robotsMeta.some((content) => /\b(?:noindex|none)\b/i.test(content)),
    textChars: text.length,
    scripts,
    testStripeKey: /(?<![A-Za-z0-9_])pk_test_[A-Za-z0-9]{6,}/.test(source),
    stripe: /js\.stripe\.com|(?<![A-Za-z0-9_])pk_(?:live|test)_[A-Za-z0-9]{6,}/.test(source),
    mentionsPrice: PRICE.test(text),
    pricingLink,
    generator: meta("generator"),
  };
}

// ---- the page's own scripts ----------------------------------------------------------------------------------------

/** What a host puts on a site's own address by itself (Cloudflare's, Vercel's and Netlify's scripts): not the site's. */
const HOST_SCRIPT = /^\/(?:cdn-cgi|_vercel|\.netlify)\//;
/** Next.js's own runtime and manifests, by name: they hold none of the app's code. */
const FRAMEWORK_SCRIPT = /\/_next\/static\/(?:chunks\/(?:webpack|framework|main|main-app|polyfills|turbopack|react-refresh)-[\w-]+\.js|[\w-]+\/_(?:buildManifest|ssgManifest|clientMiddlewareManifest)\.js)$/;
/** A Next.js route's own code, by name (webpack builds). */
const ROUTE_SCRIPT = /\/_next\/static\/chunks\/(?:app|pages)\//;
/** A script named in a Next.js page's data (self.__next_f), where each client component names its files. */
const NAMED_SCRIPT = /static\/chunks\/[^"'\\\s<>]+?\.js(?=["'\\])/g;
/** A script written in the page that loads another: import "/a.js", import x from "/a.js", import("./a.js"). */
const IMPORTED = /\bimport\s*(?:\(\s*|[\w*{}\s,$]{1,300}?\bfrom\s*)?["']((?:\.{0,2}\/|https?:\/\/)[^"'\s<>\\]+\.m?js(?:\?[^"'\s<>\\]*)?)["']/g;
/** The types of a script a browser runs (no type is one); the others hold data, which imports nothing. */
const RUNS = /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i;
const COMMENT_OR_SCRIPT = new RegExp(`<!--[\\s\\S]*?(?:-->|$)|<script\\b(${TAG_BODY})>([\\s\\S]*?)(?:<\\/script\\s*>|$)`, "gi");

/** A page's script elements, in order, and the page without them and without its comments. */
function scriptElements(html) {
  const elements = [];
  const rest = String(html ?? "").replace(COMMENT_OR_SCRIPT, (all, inside, body) => {
    if (inside !== undefined) elements.push({ a: attrs(inside), body });
    return " ";
  });
  return { elements, rest };
}

/**
 * The scripts a page loads: script tags, what an inline script imports by address, script preloads and Astro's
 * islands, each once. A `nomodule` script (old browsers load it instead) and the host's own (HOST_SCRIPT) are left out.
 * @param {string} html
 * @param {string} pageUrl  the page's address
 * @returns {{ own: string[], related: number, elsewhere: number }}  own: the ones at the page's own address, the app's
 *   own code first (on a Next.js page the route's files and the ones its data names) and the framework's last;
 *   related: how many are on another host of the same site; elsewhere: how many are on other sites
 */
export function scriptSources(html, pageUrl) {
  const out = { own: [], related: 0, elsewhere: 0 };
  const origin = originOf(pageUrl);
  if (!origin) return out;
  const { elements, rest: doc } = scriptElements(html);
  const baseTag = tagRe("base").exec(doc);
  const base = absolute((baseTag && attrs(baseTag[1]).href) || pageUrl, pageUrl);
  const seen = new Set();
  const add = (src) => {
    const address = src && src.trim() ? absolute(src.trim(), base).replace(/#.*$/, "") : "";
    if (!/^https?:\/\//i.test(address) || seen.has(address)) return;
    seen.add(address);
    if (originOf(address) === origin) {
      if (!HOST_SCRIPT.test(new URL(address).pathname)) out.own.push(address);
    } else if (sameSite(hostOf(address), hostOf(pageUrl))) out.related++;
    else out.elsewhere++;
  };
  const named = new Set();
  for (const { a, body } of elements) {
    if ("nomodule" in a) continue;
    if (a.src || a["data-src"]) add(a.src || a["data-src"]);
    else if (body.includes("__next_f")) for (const [file] of body.matchAll(NAMED_SCRIPT)) named.add(file);
    else if (RUNS.test((a.type || "").trim())) for (const m of body.matchAll(IMPORTED)) add(m[1]);
  }
  for (const m of doc.matchAll(tagRe("link"))) {
    const a = attrs(m[1]);
    const rel = (a.rel || "").toLowerCase().split(/\s+/);
    if (rel.includes("modulepreload") || (rel.includes("preload") && (a.as || "").toLowerCase() === "script")) add(a.href);
  }
  for (const m of doc.matchAll(tagRe("astro-island"))) {
    const a = attrs(m[1]);
    add(a["component-url"]);
    add(a["renderer-url"]);
  }
  const rank = (address) => {
    const path = new URL(address).pathname;
    if (ROUTE_SCRIPT.test(path) || [...named].some((file) => path.endsWith(`/${file}`))) return 0;
    return FRAMEWORK_SCRIPT.test(path) ? 2 : 1;
  };
  out.own = out.own.map((address) => ({ address, r: rank(address) })).sort((x, y) => x.r - y.r).map((x) => x.address);
  return out;
}

/** The JavaScript written in a page's own HTML, and the data in its script tags. */
const inlineScripts = (html) => scriptElements(html).elements.map((e) => e.body).join("\n");

// ---- robots.txt ----------------------------------------------------------------------------------------------------

/**
 * Parse robots.txt into its groups. A group is one or more User-agent lines in a row and the Allow and Disallow
 * lines after them; a User-agent line after a rule starts a new group. Other lines (Sitemap, Crawl-delay) do not
 * end a group. Agent names are kept in lower case.
 * @param {string} text
 * @returns {{ groups: { agents: string[], rules: { allow: boolean, path: string }[] }[], sitemaps: string[] }}
 */
export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let naming = false;
  for (const raw of String(text ?? "").replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const hash = raw.indexOf("#");
    const line = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || !naming) {
        current = { agents: [], rules: [] };
        groups.push(current);
        naming = true;
      }
      if (value) current.agents.push(value.toLowerCase());
    } else if (key === "allow" || key === "disallow") {
      naming = false;
      if (current) current.rules.push({ allow: key === "allow", path: value });
    } else if (key === "sitemap" && value) {
      sitemaps.push(value);
    }
  }
  return { groups, sitemaps };
}

const coversEverything = (path) => path === "/" || path === "/*" || path === "*";

/**
 * Whether a parsed robots.txt keeps a crawler out of the whole site. The groups that name the crawler decide; only
 * when none does, the "*" groups do. A crawler is kept out when its groups hold "Disallow: /" and no "Allow: /".
 * An empty "Disallow:" allows everything.
 * @param {{ groups: { agents: string[], rules: { allow: boolean, path: string }[] }[] }} robots  from parseRobots
 * @param {string} agent  the crawler's name, such as "GPTBot", or "*"
 * @returns {boolean}
 */
export function robotsBlocks(robots, agent) {
  const name = String(agent).toLowerCase();
  const groups = robots && Array.isArray(robots.groups) ? robots.groups : [];
  const token = (a) => a.replace(/[^a-z0-9_-].*$/, "");
  const named = name === "*" ? [] : groups.filter((g) => g.agents.some((a) => token(a) === name));
  const use = named.length ? named : groups.filter((g) => g.agents.includes("*"));
  let blocked = false;
  let allowed = false;
  for (const group of use) {
    for (const rule of group.rules) {
      if (!coversEverything(rule.path)) continue;
      if (rule.allow) allowed = true;
      else blocked = true;
    }
  }
  return blocked && !allowed;
}

// ---- DNS -----------------------------------------------------------------------------------------------------------

/** records, or [] when the name has none, or null when the lookup failed or timed out. */
async function lookup(fn, host, timeoutMs) {
  let timer = null;
  const timeout = new Promise((done) => {
    timer = setTimeout(() => done(null), timeoutMs);
  });
  const work = (async () => {
    try {
      const records = await fn(host);
      return Array.isArray(records) ? records : [];
    } catch (e) {
      const code = e && typeof e === "object" ? e.code : null;
      return code === "ENODATA" || code === "ENOTFOUND" ? [] : null;
    }
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

const txtStartsWith = (records, prefix) => records.some((chunks) => (Array.isArray(chunks) ? chunks.join("") : String(chunks)).trim().toLowerCase().startsWith(prefix));

// ---- the facts -----------------------------------------------------------------------------------------------------

/**
 * SiteFacts for a site nothing is known about: not reachable, every measured fact null. `collectSiteFacts` starts
 * from this, and tests can start from it to build facts by hand.
 * @param {string} [url]
 * @returns {SiteFacts}
 */
export function emptySiteFacts(url) {
  let origin = "";
  let host = "";
  let href = typeof url === "string" ? url : "";
  try {
    const u = new URL(href);
    u.username = "";
    u.password = "";
    u.hash = "";
    href = u.href;
    origin = u.origin === "null" ? "" : u.origin;
    host = u.hostname.toLowerCase();
  } catch {
    /* not an address: keep what was given */
  }
  return {
    url: href,
    origin,
    host,
    reachable: false,
    error: null,
    elapsedMs: 0,
    https: { ok: null, httpRedirects: null },
    www: { other: "", joined: null },
    home: null,
    robots: { status: null, html: false, allowsAll: null, blockedAi: [], sitemaps: [] },
    sitemap: { url: null, status: null, valid: null, urls: null },
    llms: { status: null, html: false },
    notFound: { status: null },
    dns: { mx: null, spf: null, dmarc: null },
    bundle: { read: null, unread: 0, cut: [], pageCut: false, elsewhere: 0, found: [] },
    requests: 0,
    stopped: null,
    skipped: { government: 0 },
  };
}

/**
 * Measure a live site: its home page, its https and www redirects, robots.txt, the sitemap, llms.txt, the answer for
 * a missing page, the mail records of its domain, and the secret keys in the home page's own scripts. Never rejects.
 * @param {string} url  the production address (https://example.com); a bare host is read as https://
 * @param {{ fetchFn?: typeof fetch, dns?: { resolveMx(host: string): Promise<any[]>, resolveTxt(host: string): Promise<string[][]> }, timeoutMs?: number, now?: () => number, limits?: Partial<typeof SITE_LIMITS>, wait?: (ms: number) => Promise<unknown> }} [opts]
 *   limits: SITE_LIMITS, each changed; wait: the pause between two starts on one host (a timer; tests pass their own)
 * @returns {Promise<SiteFacts>}
 */
export async function collectSiteFacts(url, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const clock = () => {
    try {
      const t = typeof o.now === "function" ? o.now() : Date.now();
      return Number.isFinite(t) ? t : 0;
    } catch {
      return 0;
    }
  };
  const started = clock();
  const target = normalise(url);
  const facts = emptySiteFacts(target.u ? target.u.href : typeof url === "string" ? url.trim().slice(0, 300).replace(/\/\/[^/@\s]*@/, "//") : "");
  if (target.error || !target.u) {
    facts.error = target.error || "not a valid address";
    return facts;
  }
  try {
    await measure(facts, target.u, o);
  } catch {
    if (!facts.reachable && !facts.error) facts.error = "request failed";
  }
  facts.elapsedMs = Math.max(0, Math.round(clock() - started));
  return facts;
}

async function measure(facts, u, o) {
  const fetchFn = typeof o.fetchFn === "function" ? o.fetchFn : typeof fetch === "function" ? fetch : null;
  const timeoutMs = typeof o.timeoutMs === "number" && o.timeoutMs > 0 ? o.timeoutMs : DEFAULT_TIMEOUT_MS;
  if (!fetchFn) {
    facts.error = "no fetch in this Node version";
    return;
  }
  const lim = limitsOf(o.limits);
  // a *.test name (the address test refuses the other private ones): the person's own, so no gap and no strain stop
  const local = isPrivateHost(u.hostname);
  const pace = pacer({ budget: lim.maxRequests, gapMs: local ? 0 : lim.gapMs, now: () => Date.now(), wait: typeof o.wait === "function" ? o.wait : (ms) => new Promise((done) => setTimeout(done, ms)) });
  const slot = limiter(lim.concurrency);
  const strain = strainWatch();
  let spent = false;
  // the home page's redirects ended on a government site: nothing more is asked and nothing read is kept
  let govHome = false;
  /**
   * One request within the limits: never to a government host, nothing after strain or past the budget. `doc`: the home
   * page's. `script`: a script's (getOnce), which also keeps SCRIPT_LIMITS and does not say that the budget ran out.
   */
  const paced = (address, doc, script = null) => {
    const target = hostOf(address);
    if (isGovernmentHost(target)) {
      facts.skipped.government++;
      return Promise.resolve({ ok: false, error: SKIPPED_GOV });
    }
    return slot(async () => {
      if (strain.stopped || govHome) return { ok: false, error: STOP_MESSAGE };
      if (script && (script.left <= 0 || Date.now() > script.until)) return { ok: false, error: "past the limits for scripts" };
      if (!pace.take()) {
        if (!script) spent = true;
        return { ok: false, error: budgetWords(lim.maxRequests) };
      }
      await pace.turn(target);
      if (strain.stopped || govHome) return { ok: false, error: STOP_MESSAGE };
      const r = await getOnce(fetchFn, address, timeoutMs, script);
      facts.requests = pace.used;
      if (!local) strain.record(r.ok ? { status: r.status, retryAfter: r.header("retry-after"), ms: r.ms, doc } : { timedOut: r.error === "timeout" });
      return r;
    });
  };
  const pending = new Map();
  /** One request per address per run. */
  const get = (address, doc = false) => {
    let p = pending.get(address);
    if (!p) {
      p = paced(address, doc);
      pending.set(address, p);
    }
    return p;
  };

  const host = u.hostname.toLowerCase();
  const origin = u.origin;
  const isIp = /^\d+(?:\.\d+){3}$/.test(host) || host.includes(":");
  const port = u.port ? `:${u.port}` : "";
  const secure = u.protocol === "https:";
  const httpsUrl = `https://${host}${secure ? port : ""}/`;
  const httpUrl = `http://${host}${secure ? "" : port}/`;
  const twinHost = isIp ? "" : host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  facts.www.other = twinHost;

  const home = follow((address) => get(address, true), u.href);
  // the home page and its redirects first: what else is asked starts once they are done, and not at all when they
  // ended on a government site (set here, before any other request is made)
  const first = await home;
  govHome = (!first.ok || !first.res) && first.error === SKIPPED_GOV;

  const homeTask = home.then(async (r) => {
    if (!r.ok || !r.res) {
      facts.error = r.error || "request failed";
      return;
    }
    facts.reachable = true;
    const page = parseHtml(r.res.text, r.finalUrl);
    const { iconLink, ...rest } = page;
    let favicon = iconLink ? true : null;
    if (!iconLink) {
      const icon = await follow(get, `${origin}/favicon.ico`);
      if (icon.ok && icon.res) favicon = icon.res.status === 200 && icon.res.bytes > 0 && !looksHtml(icon.res);
    }
    facts.home = {
      status: r.res.status,
      finalUrl: r.finalUrl,
      bytes: r.res.bytes,
      ...rest,
      favicon,
      noindex: page.noindex || /\b(?:noindex|none)\b/i.test(r.res.header("x-robots-tag") || ""),
      hsts: Boolean(r.res.header("strict-transport-security")),
    };
  });

  const httpsTask = get(httpsUrl).then((r) => {
    facts.https.ok = r.ok ? true : /^(?:ECONNREFUSED|CERT_|ERR_TLS|ERR_SSL|EPROTO|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|UNABLE_TO_|HOSTNAME_MISMATCH)/.test(r.error) ? false : null;
  });

  const httpTask = follow(get, httpUrl).then((r) => {
    facts.https.httpRedirects = r.ok ? r.chain.length > 1 && r.finalUrl.startsWith("https://") : null;
  });

  const twinTask = !twinHost
    ? Promise.resolve()
    : Promise.all([follow(get, `${u.protocol}//${twinHost}${port}/`), home]).then(([twin, mine]) => {
        if (!twin.ok || !mine.ok) return;
        facts.www.joined = hostOf(twin.finalUrl) === hostOf(mine.finalUrl);
      });

  const robotsTask = follow(get, `${origin}/robots.txt`).then(async (r) => {
    if (r.ok && r.res) {
      const status = r.res.status;
      facts.robots.status = status;
      if (status === 200) {
        facts.robots.html = looksHtml(r.res);
        const parsed = facts.robots.html ? { groups: [], sitemaps: [] } : parseRobots(r.res.text);
        facts.robots.allowsAll = !robotsBlocks(parsed, "*");
        facts.robots.blockedAi = AI_CRAWLERS.filter((name) => robotsBlocks(parsed, name));
        const sitemaps = [];
        for (const s of parsed.sitemaps) {
          try {
            const address = new URL(s, origin);
            if ((address.protocol === "http:" || address.protocol === "https:") && sitemaps.length < 20) sitemaps.push(address.href);
          } catch {
            /* not an address */
          }
        }
        facts.robots.sitemaps = sitemaps;
      } else if (status >= 400 && status < 500 && status !== 429) {
        // No robots.txt: crawlers read that as "everything is allowed".
        facts.robots.allowsAll = true;
      }
    }
    const address = facts.robots.sitemaps[0] || `${origin}/sitemap.xml`;
    facts.sitemap.url = address;
    const s = await follow(get, address);
    if (!s.ok || !s.res) return;
    facts.sitemap.status = s.res.status;
    if (s.res.status !== 200 || /\.gz(?:$|\?)/i.test(s.finalUrl)) return;
    const valid = /<(?:urlset|sitemapindex)[\s>]/i.test(s.res.text);
    facts.sitemap.valid = valid;
    facts.sitemap.urls = valid ? (s.res.text.match(/<loc[\s>]/gi) || []).length : null;
  });

  const llmsTask = follow(get, `${origin}/llms.txt`).then((r) => {
    if (!r.ok || !r.res) return;
    facts.llms.status = r.res.status;
    facts.llms.html = r.res.status === 200 && looksHtml(r.res);
  });

  const missingTask = follow(get, `${origin}${NOT_FOUND_PATH}`).then((r) => {
    if (r.ok && r.res) facts.notFound.status = r.res.status;
  });

  const dns = o.dns && typeof o.dns === "object" ? o.dns : { resolveMx: nodeResolveMx, resolveTxt: nodeResolveTxt };
  const mailHost = host.replace(/^www\./, "");
  const dnsTask = isIp
    ? Promise.resolve()
    : Promise.all([lookup((h) => dns.resolveMx(h), mailHost, timeoutMs), lookup((h) => dns.resolveTxt(h), mailHost, timeoutMs), lookup((h) => dns.resolveTxt(h), `_dmarc.${mailHost}`, timeoutMs)]).then(([mx, txt, dmarc]) => {
        // A single MX record of "." says the domain takes no mail.
        facts.dns.mx = mx === null ? null : mx.some((r) => r && typeof r.exchange === "string" && r.exchange !== "" && r.exchange !== ".");
        facts.dns.spf = txt === null ? null : txtStartsWith(txt, "v=spf1");
        facts.dns.dmarc = dmarc === null ? null : txtStartsWith(dmarc, "v=dmarc1");
      });

  const settled = await Promise.allSettled([homeTask, httpsTask, httpTask, twinTask, robotsTask, llmsTask, missingTask, dnsTask]);
  if (govHome) {
    Object.assign(facts, emptySiteFacts(facts.url), { error: GOV_MESSAGE, requests: facts.requests, skipped: facts.skipped });
    return;
  }
  if (first.ok && first.res && facts.home) await readScripts(facts, first, (address, script) => paced(address, false, script)).catch(() => {});
  if (!facts.reachable && !facts.error) facts.error = settled.some((s) => s.status === "rejected") ? "request failed" : "no answer";
  if (facts.reachable) facts.error = null;
  if (strain.stopped) facts.stopped = STOP_MESSAGE;
  else if (spent) facts.stopped = budgetWords(lim.maxRequests);
}

/**
 * Reads the home page's own scripts for secret keys into `facts.bundle` (never a value: keys.mjs shippedKeys).
 * @param {SiteFacts} facts
 * @param {{ finalUrl: string, res: any }} page  the home page's answer
 * @param {(address: string, script: object) => Promise<any>} ask  one request within the run's limits
 */
async function readScripts(facts, page, ask) {
  const status = page.res.status;
  // an address that leads to another site: its scripts are other people's
  if (status < 200 || status > 299 || !sameSite(hostOf(page.finalUrl), facts.host)) return;
  const origin = originOf(page.finalUrl);
  const sources = scriptSources(page.res.text, page.finalUrl);
  let requests = 0;
  const limits = { bytes: SCRIPT_LIMITS.bytes, left: SCRIPT_LIMITS.total, until: Date.now() + SCRIPT_LIMITS.ms };
  /** The script's answer, redirects followed on the page's own address only, or null when no script came. */
  const read = async (address) => {
    let at = address;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (++requests > SCRIPT_LIMITS.count) return null;
      const r = await ask(at, limits);
      const location = r.ok && r.status >= 300 && r.status < 400 ? r.header("location") : null;
      // a page in a script's place (an app that answers every address with its HTML) is no script
      if (!location) return r.ok && r.status === 200 && !/^\s*</.test(r.text) ? r : null;
      at = absolute(location, at);
      if (originOf(at) !== origin) return null;
    }
    return null;
  };
  const answers = await Promise.all(sources.own.map(read));
  const found = shippedKeys(inlineScripts(page.res.text)).map((kind) => ({ kind, path: null }));
  const cut = [];
  let whole = 0;
  let unread = sources.related;
  answers.forEach((r, i) => {
    if (r) for (const kind of shippedKeys(r.text)) found.push({ kind, path: scriptPath(sources.own[i]) });
    if (r && r.whole) whole++;
    else if (r && r.bytes >= SCRIPT_LIMITS.bytes) cut.push(scriptPath(sources.own[i]));
    else unread++;
  });
  facts.bundle = { read: whole, unread, cut, pageCut: !page.res.whole, elsewhere: sources.elsewhere, found };
}

/** SITE_LIMITS with the ones given, each kept within sane bounds. */
function limitsOf(given) {
  const g = given && typeof given === "object" ? given : {};
  const b = SITE_BOUNDS;
  return {
    maxRequests: boundedInt(g.maxRequests, SITE_LIMITS.maxRequests, b.maxRequests[1], b.maxRequests[2]),
    concurrency: boundedInt(g.concurrency, SITE_LIMITS.concurrency, b.concurrency[1], b.concurrency[2]),
    gapMs: boundedInt(g.gapMs, SITE_LIMITS.gapMs, b.gapMs[1], b.gapMs[2]),
  };
}
