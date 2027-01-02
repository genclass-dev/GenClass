// Cyber Safe's automatic stack: what a project runs, found without the owner typing anything. Two sources:
//   1. the GitHub repository linked to the project (the GitHub App): lockfiles give exact package versions;
//   2. the project's public site (the host its visits come from, or the address typed on /cyber-safe): response
//      headers, the generator tag, script addresses (CDN paths and file names carry versions) and the version strings
//      React, Next.js, jQuery and Bootstrap leave in their production bundles.
// Invariants: only public pages and the repository the owner linked are read; a site address must be a public https
// host name (no IP address, no port, no local names); every fetch has a time and size cap; a source that fails adds
// nothing and never throws. Fingerprints are pure functions of the text they are given.
// Limits on a site (docs/runtime/SCANNING.md; the shared rules are packages/runtime/bin/lib/safeguards.mjs): never a
// government site, typed or reached by a redirect (redirects are followed here hop by hop, so none is ever asked; a
// home page that ends on one is dropped); only GET; at most CYBER_LIMITS.maxRequests requests a check,
// CYBER_LIMITS.concurrency at once, CYBER_LIMITS.gapMs between two starts; nothing more once the site shows strain
// (HTTP 429 or 503, Retry-After, two timeouts in a row, an answer much slower than the first), keeping what was read
// and saying so (`note`). Each limit is a Worker var (cyberLimits, defaults in CYBER_LIMITS below). A request the
// check would make to a government host (a script, or a redirect hop of one) is never asked and is counted as
// "skipped: government site" (`skipped.government`). The strain watch times each answer to its headers and takes its
// baseline from the home page's answer (script reads never set it). How often one site is read across all users is
// the CYBER_LIMIT binding's (src/cyber.ts).
import type { Component } from "./cyber.js";
import { boundedInt, GOV_MESSAGE, isGovernmentHost, limiter, pacer, SKIPPED_GOV, STOP_MESSAGE, strainWatch } from "../../packages/runtime/bin/lib/safeguards.mjs";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Cyber Safe's own requests to one site; each is a Worker var of the same name in capitals (cyberLimits). */
export const CYBER_LIMITS = {
  /** CYBER_MAX_REQUESTS: requests a check sends to the site, redirect hops included (a healthy site takes 2 to 9). */
  maxRequests: 16,
  /** CYBER_CONCURRENCY: script reads at once. */
  concurrency: 3,
  /** CYBER_GAP_MS: the least time between two starts on the site. */
  gapMs: 200,
  /** CYBER_MAX_SCRIPTS: the site's own scripts read for version strings. */
  scripts: 6,
};
export type CyberLimits = typeof CYBER_LIMITS;
/** The Worker vars that change CYBER_LIMITS (wrangler.toml [vars]; strings). */
export type CyberLimitVars = Partial<Record<"CYBER_MAX_REQUESTS" | "CYBER_CONCURRENCY" | "CYBER_GAP_MS" | "CYBER_MAX_SCRIPTS", string>>;

/** One thing found, for the "what we checked" list. */
export interface Found {
  name: string;
  version: string;
  eco: string | null;
  from: string;
}

const SEMVER = String.raw`\d+\.\d+\.\d+(?:[-+][\w.-]+)?`;
const keyOf = (eco: string | null, name: string, version: string): string => `${eco}|${name}|${version}`;
/** What each list holds already: a page or a lockfile can name tens of thousands, too many to look through for each. */
const known = new WeakMap<Found[], Set<string>>();
const add = (out: Found[], from: string, eco: string | null, name: string, version: string): void => {
  if (!name || !version) return;
  let has = known.get(out);
  if (!has) known.set(out, (has = new Set(out.map((x) => keyOf(x.eco, x.name, x.version)))));
  const k = keyOf(eco, name, version);
  if (has.has(k)) return;
  has.add(k);
  out.push({ name, version, eco, from });
};

// ----------------------------------------------------------------------------------------------------- lockfiles

/** package-lock.json, yarn.lock, pnpm-lock.yaml, requirements.txt and package.json, by file name. */
export function parseLockfile(name: string, text: string): Found[] {
  const out: Found[] = [];
  const from = name;
  if (name === "requirements.txt") {
    for (const m of text.matchAll(/^[ \t]*([A-Za-z0-9_.-]+)(?:\[[^\]\r\n\u2028\u2029]*\])?[ \t]*==[ \t]*([\w.+!-]+)/gm)) add(out, from, "PyPI", m[1]!.toLowerCase(), m[2]!);
  } else if (name === "yarn.lock") {
    let cur: string | null = null;
    for (const line of text.split(/\r?\n/)) {
      if (line && !line.startsWith(" ") && !line.startsWith("#") && line.endsWith(":")) {
        const spec = line.slice(0, -1).split(",")[0]!.trim().replace(/^"|"$/g, "");
        const at = spec.lastIndexOf("@");
        cur = at > 0 ? spec.slice(0, at) : null;
      } else if (cur) {
        const v = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line);
        if (v) {
          add(out, from, "npm", cur, v[1]!);
          cur = null;
        }
      }
    }
  } else if (name === "pnpm-lock.yaml") {
    for (const m of text.matchAll(/^ {2}['"]?\/?((?:@[^/@\s'"]+\/)?[^@\s/'"(]+)@(\d[^:('"\s]*)/gm)) add(out, from, "npm", m[1]!, m[2]!);
  } else if (name === "package-lock.json" || name === "package.json") {
    try {
      const d = JSON.parse(text) as Record<string, unknown>;
      if (d.packages && typeof d.packages === "object") {
        for (const [k, v] of Object.entries(d.packages as Record<string, { version?: string }>)) {
          if (k.includes("node_modules/") && v?.version) add(out, from, "npm", k.slice(k.lastIndexOf("node_modules/") + 13), v.version);
        }
      } else {
        for (const key of ["dependencies", "devDependencies"]) {
          for (const [n, r] of Object.entries((d[key] as Record<string, unknown>) ?? {})) {
            const v = new RegExp(`^[\\^~=v]*(${SEMVER})$`).exec(String(r ?? "").trim());
            if (v) add(out, from, "npm", n, v[1]!);
          }
        }
      }
    } catch {
      // not JSON: nothing
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- site

const CDNJS_NAME: Record<string, string> = { "twitter-bootstrap": "bootstrap", "lodash.js": "lodash", "moment.js": "moment", "angular.js": "angular", "handlebars.js": "handlebars", "underscore.js": "underscore", "vue": "vue", "dompurify": "dompurify", "Chart.js": "chart.js", "three.js": "three", "jqueryui": "jquery-ui", "jquery": "jquery" };
const GOOGLE_NAME: Record<string, string> = { jquery: "jquery", jqueryui: "jquery-ui", angularjs: "angular" };
const FILE_LIBS = "jquery|bootstrap|lodash|moment|vue|react|react-dom|angular|handlebars|underscore|dompurify|axios|chart|three";

/** Packages named by script and style addresses: CDN paths and versioned file names. */
export function fromUrls(urls: string[], from: string): Found[] {
  const out: Found[] = [];
  for (const u of urls) {
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`(?:cdn\\.jsdelivr\\.net/npm|unpkg\\.com)/((?:@[^/@]+/)?[^/@]+)@(${SEMVER})`).exec(u))) add(out, from, "npm", m[1]!, m[2]!);
    else if ((m = new RegExp(`cdnjs\\.cloudflare\\.com/ajax/libs/([^/]+)/(${SEMVER})/`).exec(u))) add(out, from, "npm", CDNJS_NAME[m[1]!] ?? m[1]!.replace(/\.js$/, "").toLowerCase(), m[2]!);
    else if ((m = new RegExp(`ajax\\.googleapis\\.com/ajax/libs/([^/]+)/(${SEMVER})/`).exec(u))) {
      if (GOOGLE_NAME[m[1]!]) add(out, from, "npm", GOOGLE_NAME[m[1]!]!, m[2]!);
    } else if ((m = new RegExp(`code\\.jquery\\.com/jquery-(${SEMVER})(?:\\.slim)?(?:\\.min)?\\.js`).exec(u))) add(out, from, "npm", "jquery", m[1]!);
    else if ((m = new RegExp(`code\\.jquery\\.com/ui/(${SEMVER})/`).exec(u))) add(out, from, "npm", "jquery-ui", m[1]!);
    else if ((m = new RegExp(`/bootstrap/(${SEMVER})/(?:js|css)/`).exec(u))) add(out, from, "npm", "bootstrap", m[1]!);
    else if ((m = new RegExp(`/(${FILE_LIBS})[.-]v?(\\d+\\.\\d+\\.\\d+)(?:\\.slim)?(?:\\.min)?\\.(?:js|css)(?:[?#]|$)`, "i").exec(u))) {
      const n = m[1]!.toLowerCase();
      add(out, from, "npm", n === "chart" ? "chart.js" : n, m[2]!);
    }
  }
  return out;
}

/** Version strings frameworks leave in their production bundles. */
export function fromScriptText(text: string, from: string): Found[] {
  const out: Found[] = [];
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`version:"(${SEMVER})",rendererPackageName:"react-dom"`).exec(text))) {
    add(out, from, "npm", "react-dom", m[1]!);
    add(out, from, "npm", "react", m[1]!);
  }
  const n = text.indexOf("window.next=");
  if (n >= 0) {
    const near = text.slice(Math.max(0, n - 300), n + 120);
    const v = new RegExp(`window\\.next=\\{version:"(${SEMVER})"`).exec(near) ?? [...near.matchAll(new RegExp(`"(1\\d\\.\\d+\\.\\d+(?:-[\\w.]+)?)"`, "g"))].pop();
    if (v) add(out, from, "npm", "next", v[1]!);
  }
  if ((m = new RegExp(`jQuery v(${SEMVER})`).exec(text) ?? new RegExp(`jquery:"(${SEMVER})"`).exec(text))) add(out, from, "npm", "jquery", m[1]!);
  if ((m = new RegExp(`Bootstrap v(${SEMVER})`).exec(text))) add(out, from, "npm", "bootstrap", m[1]!);
  return out;
}

/**
 * What the page's generator tag names, or "". One tag at a time, and at most 2,000 characters of it: the site read is
 * anyone's choice, and one pattern over the whole page went back over it for every `<meta` in it.
 */
function generatorOf(html: string): string {
  for (const [tag] of html.matchAll(/<meta\b[^>]{0,2000}/gi)) {
    if (!/(?<![\w-])name=["']generator["']/i.test(tag)) continue;
    const content = /(?<![\w-])content=["']([^"']+)["']/i.exec(tag);
    if (content) return content[1]!;
  }
  return "";
}

/** Products a site names in its headers and generator tag (no exact version check: KEV has none). */
export function fromHeadersAndHtml(headers: Headers, html: string, from: string): Found[] {
  const out: Found[] = [];
  const server = headers.get("server") ?? "";
  const powered = headers.get("x-powered-by") ?? "";
  let m: RegExpExecArray | null;
  if ((m = /Apache\/(\d[\w.]*)/i.exec(server))) add(out, from, null, "Apache HTTP Server", m[1]!);
  if ((m = /Microsoft-IIS\/(\d[\w.]*)/i.exec(server))) add(out, from, null, "Microsoft Internet Information Services", m[1]!);
  if ((m = /PHP\/(\d[\w.]*)/i.exec(powered + " " + server))) add(out, from, null, "PHP", m[1]!);
  if (/ASP\.NET/i.test(powered)) add(out, from, null, "Microsoft ASP.NET", headers.get("x-aspnet-version") ?? "?");
  const gen = generatorOf(html);
  if ((m = /WordPress\s*(\d[\w.]*)/i.exec(gen))) add(out, from, null, "WordPress", m[1]!);
  else if ((m = /Drupal\s*(\d[\w.]*)/i.exec(gen))) add(out, from, null, "Drupal Core", m[1]!);
  else if ((m = /Joomla!?\s*(\d[\w.]*)?/i.exec(gen))) add(out, from, null, "Joomla!", m[1] ?? "?");
  return out;
}

/** A public https host name, or null (no IP address, no port, no local or reserved names). */
export function publicHost(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  if (!/^https?:\/\//.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const h = u.hostname;
  if (u.port || u.username || u.password) return null;
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) return null;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|example|invalid|onion)$/.test(h)) return null;
  return h;
}

async function capped(r: Response, max: number): Promise<string> {
  const reader = r.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    parts.push(value);
    n += value.byteLength;
    if (n >= max) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  const all = new Uint8Array(Math.min(n, max));
  let o = 0;
  for (const p of parts) {
    const take = Math.min(p.byteLength, all.length - o);
    all.set(p.subarray(0, take), o);
    o += take;
    if (o >= all.length) break;
  }
  return new TextDecoder().decode(all);
}

const MAX_HOPS = 5;
const UA = "GenClass Cyber Safe (+https://genclass.dev/cyber-safe)";

/** CYBER_LIMITS with the Worker vars that are set, each kept within bounds. */
export function cyberLimits(env: CyberLimitVars = {}): CyberLimits {
  return {
    maxRequests: boundedInt(env.CYBER_MAX_REQUESTS, CYBER_LIMITS.maxRequests, 1, 60),
    concurrency: boundedInt(env.CYBER_CONCURRENCY, CYBER_LIMITS.concurrency, 1, 6),
    gapMs: boundedInt(env.CYBER_GAP_MS, CYBER_LIMITS.gapMs, 0, 10_000),
    scripts: boundedInt(env.CYBER_MAX_SCRIPTS, CYBER_LIMITS.scripts, 0, 20),
  };
}

/** What reading a site gave: what was found, and what stopped or refused it, in plain words. */
export interface SiteScan {
  found: Found[];
  /** The address typed, or where the home page's redirects ended, is a government site's: nothing was kept. */
  government: boolean;
  /** Why the check read less than usual (the site's strain, the request budget, a government site), or null. */
  note: string | null;
  /** Requests sent to the site. */
  requests: number;
  /** Requests not sent because their host (a script's, or a redirect hop's) is a government site's: SKIPPED_GOV. */
  skipped: { government: number };
}

/** How SiteScan.skipped reads in a reply: "skipped: government site (2)", or null when nothing was skipped. */
export const skippedWords = (s: { government: number } | undefined): string | null => (s && s.government > 0 ? `${SKIPPED_GOV} (${s.government})` : null);

export interface SiteScanOptions {
  limits?: CyberLimits;
  /** The pause between two starts on the site (a timer in production; tests pass one that does not wait). */
  wait?: (ms: number) => Promise<unknown>;
  now?: () => number;
}

type Got = { r: Response; text: string; url: string } | { refused: "government" | "stopped" | "budget" } | null;

/** One check's reader of one site: every request goes through its budget, pace and strain watch. */
function reader(f: Fetch, o: SiteScanOptions) {
  const lim = o.limits ?? CYBER_LIMITS;
  const now = o.now ?? (() => Date.now());
  const pace = pacer({ budget: lim.maxRequests, gapMs: lim.gapMs, now, wait: o.wait ?? ((ms: number) => new Promise((done) => setTimeout(done, ms))) });
  const strain = strainWatch();
  let spent = false;
  const skipped = { government: 0 };
  /**
   * One GET, never to a government host (counted in `skipped`); a redirect is followed by hand so its next hop is
   * checked before it is asked. `doc`: the home page's chain, whose answer is the strain watch's baseline.
   */
  const get = async (url: string, max: number, ms: number, doc = false): Promise<Got> => {
    let at = url;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      let u: URL;
      try {
        u = new URL(at);
      } catch {
        return null;
      }
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      if (isGovernmentHost(u.hostname)) {
        skipped.government++;
        return { refused: "government" };
      }
      if (strain.stopped) return { refused: "stopped" };
      if (!pace.take()) {
        spent = true;
        return { refused: "budget" };
      }
      await pace.turn(u.hostname);
      if (strain.stopped) return { refused: "stopped" };
      const t0 = now();
      let r: Response;
      try {
        r = await f(at, { headers: { "user-agent": UA, accept: "text/html,application/javascript,*/*" }, redirect: "manual", signal: AbortSignal.timeout(ms) });
      } catch (e) {
        const name = (e as { name?: string } | null)?.name;
        strain.record({ timedOut: name === "TimeoutError" || name === "AbortError" });
        return null;
      }
      // timed to the headers: the body is read below, after this
      strain.record({ status: r.status, retryAfter: r.headers.get("retry-after"), ms: now() - t0, doc });
      const next = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
      if (next) {
        await r.body?.cancel().catch(() => undefined);
        try {
          at = new URL(next, at).href;
        } catch {
          return null;
        }
        continue;
      }
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined);
        return null;
      }
      try {
        return { r, text: await capped(r, max), url: at };
      } catch {
        return null;
      }
    }
    return null;
  };
  const note = (): string | null => (strain.stopped ? STOP_MESSAGE : spent ? `Read less than usual: Cyber Safe sends at most ${lim.maxRequests} requests to a site in one check.` : null);
  return { get, note, used: () => pace.used, lim, skipped };
}

/** The addresses of a page's <script> and <link> tags, absolute. At most 8,000 characters of a tag are read. */
function addressesIn(html: string, base: URL): string[] {
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]{0,8000}/gi)) {
    const at = /(?:src|href)=["']([^"']+)["']/i.exec(tag);
    if (!at) continue;
    try {
      out.push(new URL(at[1]!.replace(/&amp;/g, "&"), base).href);
    } catch {
      // not an address
    }
  }
  return out;
}

/** Reads a public site's home page and up to `scripts` of its own scripts, within the limits above. */
export async function siteScan(f: Fetch, host: string, o: SiteScanOptions = {}): Promise<SiteScan> {
  if (isGovernmentHost(host)) return { found: [], government: true, note: GOV_MESSAGE, requests: 0, skipped: { government: 0 } };
  const rd = reader(f, o);
  const home = await rd.get(`https://${host}/`, 1_500_000, 8000, true);
  if (home && "refused" in home && home.refused === "government") return { found: [], government: true, note: GOV_MESSAGE, requests: rd.used(), skipped: rd.skipped };
  if (!home || "refused" in home) return { found: [], government: false, note: rd.note(), requests: rd.used(), skipped: rd.skipped };
  const from = host;
  const base = new URL(home.url);
  const urls = addressesIn(home.text, base);
  const out = [...fromHeadersAndHtml(home.r.headers, home.text, from), ...fromUrls(urls, from), ...fromScriptText(home.text, from)];
  const own = urls.filter((u) => u.startsWith(base.origin) && /\.js(?:[?#]|$)/.test(u));
  const rank = (u: string) => (/main|framework|app|vendor|webpack|index|jquery|bootstrap/i.test(u) ? 0 : 1);
  const pick = own.sort((a, b) => rank(a) - rank(b)).slice(0, rd.lim.scripts);
  const slot = limiter(rd.lim.concurrency);
  const texts = await Promise.all(pick.map((u) => slot(() => rd.get(u, 2_000_000, 6000))));
  for (const t of texts) if (t && !("refused" in t)) for (const x of fromScriptText(t.text, from)) add(out, x.from, x.eco, x.name, x.version);
  return { found: out, government: false, note: rd.note(), requests: rd.used(), skipped: rd.skipped };
}

/** What siteScan found on a site (its home page and up to six of its own scripts). */
export async function scanSite(f: Fetch, host: string, o: SiteScanOptions = {}): Promise<Found[]> {
  return (await siteScan(f, host, o)).found;
}

/** Found items as components for the check; products found on a site are marked so only recent exploits are shown. */
export function toComponents(found: Found[]): Component[] {
  return found.map((x) => ({ eco: x.eco, name: x.name, version: x.version === "?" ? "" : x.version, ...(x.eco ? {} : { recentOnly: true }) }));
}

// ---------------------------------------------------------------------------------------------------- repository

interface RepoClient {
  get<T = unknown>(path: string, o?: { maxBytes?: number }): Promise<T>;
}

const REPO_FILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "package.json", "requirements.txt"];

/** The lockfiles at the root of a linked repository (the first npm one found, and requirements.txt). */
export async function scanRepo(gh: RepoClient, path: string, fullName: string): Promise<Found[]> {
  const out: Found[] = [];
  let npm = false;
  for (const file of REPO_FILES) {
    if (npm && file !== "requirements.txt") continue;
    try {
      const d = (await gh.get(`${path}/contents/${file}`, { maxBytes: 3_000_000 })) as { type?: string; encoding?: string; content?: string };
      if (d?.type !== "file" || d.encoding !== "base64" || typeof d.content !== "string") continue;
      const bin = atob(d.content.replace(/\s+/g, ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const got = parseLockfile(file, new TextDecoder().decode(bytes)).map((x) => ({ ...x, from: fullName }));
      if (got.length && file !== "requirements.txt") npm = true;
      out.push(...got);
    } catch {
      // missing file, too large or GitHub refused: next file
    }
  }
  return out;
}
