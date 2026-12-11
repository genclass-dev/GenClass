// Cyber Safe's automatic stack: what a project runs, found without the owner typing anything. Two sources:
//   1. the GitHub repository linked to the project (the GitHub App): lockfiles give exact package versions;
//   2. the project's public site (the host its visits come from, or the address typed on /cyber-safe): response
//      headers, the generator tag, script addresses (CDN paths and file names carry versions) and the version strings
//      React, Next.js, jQuery and Bootstrap leave in their production bundles.
// Invariants: only public pages and the repository the owner linked are read; a site address must be a public https
// host name (no IP address, no port, no local names); every fetch has a time and size cap; a source that fails adds
// nothing and never throws. Fingerprints are pure functions of the text they are given.
import type { Component } from "./cyber.js";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** One thing found, for the "what we checked" list. */
export interface Found {
  name: string;
  version: string;
  eco: string | null;
  from: string;
}

const SEMVER = String.raw`\d+\.\d+\.\d+(?:[-+][\w.-]+)?`;
const add = (out: Found[], from: string, eco: string | null, name: string, version: string): void => {
  if (name && version && !out.some((x) => x.eco === eco && x.name === name && x.version === version)) out.push({ name, version, eco, from });
};

// ----------------------------------------------------------------------------------------------------- lockfiles

/** package-lock.json, yarn.lock, pnpm-lock.yaml, requirements.txt and package.json, by file name. */
export function parseLockfile(name: string, text: string): Found[] {
  const out: Found[] = [];
  const from = name;
  if (name === "requirements.txt") {
    for (const m of text.matchAll(/^\s*([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*==\s*([\w.+!-]+)/gm)) add(out, from, "PyPI", m[1]!.toLowerCase(), m[2]!);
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
  const gen = /<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ?? /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']generator["']/i.exec(html)?.[1] ?? "";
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

const get = async (f: Fetch, url: string, max: number, ms: number): Promise<{ r: Response; text: string } | null> => {
  try {
    const r = await f(url, { headers: { "user-agent": "GenClass Cyber Safe (+https://genclass.dev/cyber-safe)", accept: "text/html,application/javascript,*/*" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    return { r, text: await capped(r, max) };
  } catch {
    return null;
  }
};

/** Reads a public site's home page and up to six of its own scripts. */
export async function scanSite(f: Fetch, host: string): Promise<Found[]> {
  const home = await get(f, `https://${host}/`, 1_500_000, 8000);
  if (!home) return [];
  const from = host;
  const base = new URL(home.r.url || `https://${host}/`);
  const urls = [...home.text.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)=["']([^"']+)["']/gi)].map((m) => {
    try {
      return new URL(m[1]!.replace(/&amp;/g, "&"), base).href;
    } catch {
      return "";
    }
  }).filter(Boolean);
  const out = [...fromHeadersAndHtml(home.r.headers, home.text, from), ...fromUrls(urls, from), ...fromScriptText(home.text, from)];
  const own = urls.filter((u) => u.startsWith(base.origin) && /\.js(?:[?#]|$)/.test(u));
  const rank = (u: string) => (/main|framework|app|vendor|webpack|index|jquery|bootstrap/i.test(u) ? 0 : 1);
  const pick = own.sort((a, b) => rank(a) - rank(b)).slice(0, 6);
  const texts = await Promise.all(pick.map((u) => get(f, u, 2_000_000, 6000)));
  for (const t of texts) if (t) for (const x of fromScriptText(t.text, from)) add(out, x.from, x.eco, x.name, x.version);
  return out;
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
