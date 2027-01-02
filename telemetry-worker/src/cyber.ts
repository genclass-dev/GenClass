// Cyber Safe: the patch window for a project's stack. When a fix ships, the fix shows where the bug is, and AI tools
// turn it into a working exploit in hours; Cyber Safe starts that clock for every package and product the project
// runs. Sources are public: OSV (open-source advisories, exact version matching) and CISA's Known Exploited
// Vulnerabilities catalog (exploitation confirmed). The stack is what the developer gives us (package.json,
// package-lock.json, a CycloneDX SBOM or one product per line) and what src/cyber-detect.ts finds in their linked
// repository's lockfiles and on their public site's home page and scripts; nothing is read from their visitors.
// Invariants: a pure core (parseStack, analyze) with fetch injected; never throws into the caller (feeds that fail
// give fewer findings and a `sources` note, never an error); no promise is kept between requests.
// A site is read within src/cyber-detect.ts's limits (docs/runtime/SCANNING.md): never a government site (the public
// check answers 400 with GOV_MESSAGE), each check's own request budget, pace and strain stop (the reply's `note` says
// so), and at most CYBER_LIMIT's reads of one site a minute across all users (keyed by a hash of the host without a
// leading "www."; a missing or failing binding lets the read through, as the other limiters do). A read that was cut
// short (CYBER_LIMIT used up, the site's strain, the request budget: `note` set) is answered but never saved over the
// project's report: only the stack is kept, so the saved report and its time stay, and the next read tries again.
// The public check needs no account, so its work is bounded: a body of PUBLIC_BODY_CAP at most, AUTH_LIMIT's 20 checks a
// minute per network (keyed by a hash of the address, which is not kept), names of MAX_NAME characters, and no pattern,
// here or in src/cyber-detect.ts, that goes back over what it read (test/cyber-limits.test.ts times them).
import { authenticate, fail, readJson, type C } from "./auth.js";
import { browserWrite } from "./billing.js";
import { dayKey, PROJECT_ID_RE, sha256Hex, type D1Like } from "./dashboard.js";
import { json, readCapped } from "./http.js";
import { countKeys } from "./rows.js";
import { cyberLimits, publicHost, scanRepo, siteScan, skippedWords, toComponents, type CyberLimitVars, type Found, type SiteScan } from "./cyber-detect.js";
import { GOV_MESSAGE, isGovernmentHost } from "../../packages/runtime/bin/lib/safeguards.mjs";
import { installationClient, repoPath, type Fetch as GhFetch } from "./github/api.js";
import { githubApp } from "./github/config.js";

export const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
export const OSV_BATCH = "https://api.osv.dev/v1/querybatch";
export const OSV_VULN = "https://api.osv.dev/v1/vulns/";
/** Hours from a published fix to a likely AI-built exploit (red.anthropic.com/2026/n-days: under one hour in a lab). */
export const AI_WINDOW_H = 24;
const FRESH_DAYS = 30;
const MAX_COMPONENTS = 1500;
/** Characters of a component's name and version that are kept (an npm name has at most 214). */
const MAX_NAME = 300;
const MAX_DETAILS = 60;
const PURL_ECO: Record<string, string> = { npm: "npm", pypi: "PyPI", maven: "Maven", golang: "Go", cargo: "crates.io", gem: "RubyGems", composer: "Packagist", nuget: "NuGet", hex: "Hex", pub: "Pub" };
const LINE_ECO: Record<string, string> = { ...PURL_ECO, go: "Go", crates: "crates.io", rubygems: "RubyGems", packagist: "Packagist" };

/** One thing the project runs: a package (eco set) or a product such as a VPN or a CMS (eco null). */
export interface Component {
  eco: string | null;
  name: string;
  version: string;
  /** Found on a public site without an exact version check: only exploits added in the last 180 days are shown. */
  recentOnly?: boolean;
}

export interface Finding {
  component: string;
  version: string;
  eco: string | null;
  id: string;
  cves: string[];
  title: string;
  kind: "exploited" | "patch-drop" | "known";
  severity: string;
  published: string | null;
  hours_open: number | null;
  fixed: string | null;
  ransomware: boolean;
  score: number;
  band: string;
  window: string;
  steps: string[];
  link: string;
}

export interface Report {
  checked: string;
  components: number;
  findings: Finding[];
  bands: Record<string, number>;
  sources: { osv: boolean; kev: boolean; kev_entries: number };
}

const BANDS: [number, string][] = [[80, "Act now"], [60, "Today"], [40, "This week"], [0, "Track"]];
const band = (s: number): string => BANDS.find(([t]) => s >= t)![1];

/** A pinned version from a manifest range ("^1.2.3" -> "1.2.3"); "" when the range does not pin one. */
export function pinned(v: unknown): string {
  const s = String(v ?? "").trim().replace(/^[\^~=v]+|^>=\s*/g, "");
  return /^\d+(\.\d+){0,3}([-+][\w.-]+)?$/.test(s) ? s : "";
}

function fromPurl(p: string): Component | null {
  const m = /^pkg:([a-z]+)\/(.+?)@([^?#]+)/i.exec(p);
  if (!m) return null;
  const eco = PURL_ECO[m[1]!.toLowerCase()];
  if (!eco) return null;
  let name = decodeURIComponent(m[2]!);
  if (eco === "Maven") name = name.replace("/", ":");
  return { eco, name, version: decodeURIComponent(m[3]!) };
}

/** package.json, package-lock.json, a CycloneDX SBOM, or lines ("npm:next@14.1.0", "next@14.1.0", "Fortinet FortiOS 7.4.6"). */
export function parseStack(text: string): Component[] {
  const out: Component[] = [];
  const t = text.trim();
  let data: unknown = null;
  if (t.startsWith("{")) {
    try {
      data = JSON.parse(t);
    } catch {
      data = null;
    }
  }
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (Array.isArray(d.components)) {
      for (const c of d.components as Record<string, unknown>[]) {
        const p = typeof c.purl === "string" ? fromPurl(c.purl) : null;
        if (p) out.push(p);
        else if (c.name) out.push({ eco: null, name: [c.publisher, c.name].filter(Boolean).join(" "), version: String(c.version ?? "") });
      }
    } else if (d.packages && typeof d.packages === "object") {
      for (const [k, v] of Object.entries(d.packages as Record<string, { version?: string }>)) {
        const name = k.slice(k.lastIndexOf("node_modules/") + 13);
        if (k && v?.version) out.push({ eco: "npm", name, version: v.version });
      }
    } else {
      for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const [name, range] of Object.entries((d[key] as Record<string, string>) ?? {})) {
          const version = pinned(range);
          if (version) out.push({ eco: "npm", name, version });
        }
      }
    }
  } else {
    for (const raw of t.split(/\r?\n/)) {
      const note = raw.indexOf("#");
      const line = (note < 0 ? raw : raw.slice(0, note)).trim();
      if (!line) continue;
      if (line.startsWith("pkg:")) {
        const p = fromPurl(line);
        if (p) out.push(p);
        continue;
      }
      const m = /^(?:([a-z.]+):)?(@?[\w./:-]+)[@=]=?\s*v?(\d[\w.+-]*)$/i.exec(line);
      if (m && (m[1] || !/\s/.test(line))) {
        const eco = m[1] ? LINE_ECO[m[1].toLowerCase()] : "npm";
        if (eco) out.push({ eco, name: m[2]!, version: m[3]! });
        continue;
      }
      const words = line.split(/\s+/);
      const last = words[words.length - 1]!;
      const hasVer = words.length > 1 && /^v?\d/.test(last);
      out.push({ eco: null, name: (hasVer ? words.slice(0, -1) : words).join(" "), version: hasVer ? last.replace(/^v/, "") : "" });
    }
  }
  const seen = new Set<string>();
  return out.filter((c) => {
    c.name = c.name.slice(0, MAX_NAME);
    c.version = String(c.version).slice(0, MAX_NAME);
    const k = `${c.eco}|${c.name.toLowerCase()}|${c.version}`;
    if (!c.name || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_COMPONENTS);
}

const GENERIC = new Set(["server", "and", "the", "for", "of", "enterprise", "edition", "software", "platform", "appliance", "multiple", "products", "inc", "corp", "corporation", "ltd", "group", "systems"]);
const tokens = (s: string): Set<string> => new Set((s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !GENERIC.has(w)));
const subset = (a: Set<string>, b: Set<string>): boolean => a.size > 0 && [...a].every((x) => b.has(x));

export interface KevEntry {
  cveID: string;
  vendorProject: string;
  product: string;
  vulnerabilityName?: string;
  dateAdded?: string;
  requiredAction?: string;
  knownRansomwareCampaignUse?: string;
}

/** The words a KEV entry is matched by. */
interface KevWords {
  vendor: Set<string>;
  product: Set<string>;
}
const kevWords = (k: KevEntry): KevWords => ({ vendor: tokens(k.vendorProject), product: tokens(k.product) });
/** A component's name as words. A site's own pages can name one of any length. */
const nameWords = (c: Component): Set<string> => tokens(c.name.slice(0, MAX_NAME));

/** A product line ("Fortinet FortiOS") matches a KEV entry when the vendor and the product words line up. */
export const matchesKev = (c: Component, k: KevEntry): boolean => wordsMatch(nameWords(c), kevWords(k));

function wordsMatch(all: Set<string>, { vendor, product }: KevWords): boolean {
  const vendorOk = [...vendor].some((w) => all.has(w)) || subset(product, all);
  if (!vendorOk || product.size === 0) return false;
  const rest = new Set([...all].filter((w) => !vendor.has(w)));
  if (rest.size === 0) return subset(product, all) && subset(all, new Set([...vendor, ...product]));
  return subset(product, rest) || subset(rest, product);
}

export interface OsvVuln {
  id: string;
  summary?: string;
  published?: string;
  aliases?: string[];
  database_specific?: { severity?: string };
  affected?: { package?: { name?: string; ecosystem?: string }; ranges?: { events?: Record<string, string>[] }[] }[];
}

function fixedFor(v: OsvVuln, c: Component): string | null {
  for (const a of v.affected ?? []) {
    if (a.package?.name?.toLowerCase() !== c.name.toLowerCase()) continue;
    for (const r of a.ranges ?? []) for (const e of r.events ?? []) if (e.fixed) return e.fixed;
  }
  return null;
}

const SEV: Record<string, number> = { CRITICAL: 25, HIGH: 15, MODERATE: 5, MEDIUM: 5 };

function steps(kind: Finding["kind"], c: Component, fixed: string | null, required: string | null, published: string | null): string[] {
  const s: string[] = [];
  if (required) s.push(required);
  if (c.eco) s.push(fixed ? `Upgrade ${c.name} to ${fixed} or later and deploy.` : `No fixed ${c.name} release yet: remove it, pin a safe fork, or block the affected route at your proxy.`);
  else s.push("Apply the vendor fix. If you cannot within hours, take the system off the internet or allow only known addresses.");
  s.push("If you cannot deploy within the AI window, turn off the affected feature or put a firewall rule in front of it.");
  if (kind === "exploited") s.push(`Assume it was tried on you: check logs${published ? ` since ${published.slice(0, 10)}` : ""} and rotate the secrets this system can read.`);
  s.push("Patching does not remove someone who got in first: look for new admin users, files and scheduled jobs.");
  return s;
}

/** Findings for a stack, from OSV results (per component) and the KEV catalog. Pure: same inputs, same output. */
export function analyze(components: Component[], osv: Map<number, OsvVuln[]>, kev: KevEntry[], now: Date): Finding[] {
  const kevBy = new Map(kev.map((k) => [k.cveID.toUpperCase(), k]));
  // each name and each entry is split into words once, not once per pair
  const words = components.some((c) => !c.eco) ? kev.map(kevWords) : [];
  const out: Finding[] = [];
  const nowMs = now.getTime();
  components.forEach((c, i) => {
    for (const v of osv.get(i) ?? []) {
      const cves = (v.aliases ?? []).concat(v.id).filter((x) => /^CVE-/i.test(x)).map((x) => x.toUpperCase());
      const k = cves.map((x) => kevBy.get(x)).find(Boolean) ?? null;
      const hours = v.published ? Math.max(0, (nowMs - Date.parse(v.published)) / 3.6e6) : null;
      const kind: Finding["kind"] = k ? "exploited" : hours !== null && hours <= FRESH_DAYS * 24 ? "patch-drop" : "known";
      const sev = (v.database_specific?.severity ?? "").toUpperCase();
      const ransomware = k?.knownRansomwareCampaignUse === "Known";
      let score = ({ exploited: 55, "patch-drop": 35, known: 20 } as const)[kind] + (SEV[sev] ?? 0) + (ransomware ? 10 : 0);
      if (kind === "patch-drop") score += hours! >= AI_WINDOW_H ? 10 : 5;
      score = Math.min(100, score);
      const fixed = fixedFor(v, c);
      out.push({
        component: c.name, version: c.version, eco: c.eco, id: v.id, cves: [...new Set(cves)], title: (v.summary ?? k?.vulnerabilityName ?? v.id).slice(0, 200),
        kind, severity: sev || "UNKNOWN", published: v.published ?? null, hours_open: hours === null ? null : Math.round(hours), fixed, ransomware, score, band: band(score),
        window: windowText(kind, hours), steps: steps(kind, c, fixed, k?.requiredAction ?? null, v.published ?? null), link: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
      });
    }
    if (c.eco) return;
    const all = nameWords(c);
    for (const [j, k] of kev.entries()) {
      if (!wordsMatch(all, words[j]!)) continue;
      const added = k.dateAdded ? Date.parse(`${k.dateAdded}T00:00:00Z`) : nowMs;
      if (c.recentOnly && nowMs - added > 180 * 864e5) continue;
      const hours = Math.max(0, (nowMs - added) / 3.6e6);
      const ransomware = k.knownRansomwareCampaignUse === "Known";
      // a product line without a version cannot be matched to a fixed release: recent entries rank higher, old ones are kept to check
      const score = Math.min(100, (hours <= 90 * 24 ? 80 : hours <= 365 * 24 ? 65 : 35) + (ransomware ? 10 : 0));
      out.push({
        component: c.name, version: c.version, eco: null, id: k.cveID, cves: [k.cveID], title: k.vulnerabilityName ?? k.cveID, kind: "exploited", severity: "KEV",
        published: new Date(added).toISOString(), hours_open: Math.round(hours), fixed: null, ransomware, score, band: band(score),
        window: windowText("exploited", hours), steps: steps("exploited", c, null, k.requiredAction ?? null, new Date(added).toISOString()), link: `https://nvd.nist.gov/vuln/detail/${k.cveID}`,
      });
    }
  });
  return out.sort((a, b) => b.score - a.score || (b.hours_open ?? 0) - (a.hours_open ?? 0) || a.component.localeCompare(b.component) || a.id.localeCompare(b.id));
}

function windowText(kind: Finding["kind"], hours: number | null): string {
  if (kind === "exploited") return "Exploited in the wild: a working exploit exists.";
  if (hours === null) return "Publication date unknown.";
  if (hours < AI_WINDOW_H) return `Fix published ${Math.round(hours)} h ago: about ${Math.round(AI_WINDOW_H - hours)} h before an AI-built exploit is likely.`;
  return `Fix published ${Math.round(hours / 24)} days ago: past the ${AI_WINDOW_H} h AI window, assume an exploit exists.`;
}

type Fetch = (input: string, init?: RequestInit & { cf?: Record<string, unknown> }) => Promise<Response>;

/** The KEV catalog, from Cloudflare's cache for 3 hours. [] when CISA cannot be reached. */
export async function loadKev(f: Fetch): Promise<KevEntry[]> {
  try {
    const r = await f(KEV_URL, { cf: { cacheTtl: 10800, cacheEverything: true } });
    if (!r.ok) return [];
    const d = (await r.json()) as { vulnerabilities?: KevEntry[] };
    return d.vulnerabilities ?? [];
  } catch {
    return [];
  }
}

/** OSV advisories per component index (packages with a version only). null when OSV cannot be reached. */
export async function queryOsv(f: Fetch, components: Component[]): Promise<Map<number, OsvVuln[]> | null> {
  const idx = components.map((c, i) => (c.eco && c.version ? i : -1)).filter((i) => i >= 0);
  const out = new Map<number, OsvVuln[]>();
  if (!idx.length) return out;
  try {
    const ids = new Map<number, string[]>();
    for (let s = 0; s < idx.length; s += 1000) {
      const part = idx.slice(s, s + 1000);
      const r = await f(OSV_BATCH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ queries: part.map((i) => ({ package: { name: components[i]!.name, ecosystem: components[i]!.eco }, version: components[i]!.version })) }) });
      if (!r.ok) return null;
      const d = (await r.json()) as { results?: { vulns?: { id: string }[] }[] };
      (d.results ?? []).forEach((res, j) => {
        if (res.vulns?.length) ids.set(part[j]!, res.vulns.map((v) => v.id));
      });
    }
    const unique = [...new Set([...ids.values()].flat())].slice(0, MAX_DETAILS);
    const details = new Map<string, OsvVuln>();
    for (let s = 0; s < unique.length; s += 10) {
      const got = await Promise.all(unique.slice(s, s + 10).map(async (id) => {
        const r = await f(OSV_VULN + encodeURIComponent(id), { cf: { cacheTtl: 21600, cacheEverything: true } });
        return r.ok ? ((await r.json()) as OsvVuln) : ({ id } as OsvVuln);
      }));
      for (const v of got) details.set(v.id, v);
    }
    for (const [i, list] of ids) out.set(i, list.map((id) => details.get(id) ?? { id }));
    return out;
  } catch {
    return null;
  }
}

/** The whole check: parse, look up, analyze. */
export async function check(f: Fetch, components: Component[], now: Date): Promise<Report> {
  const [osv, kev] = await Promise.all([queryOsv(f, components), loadKev(f)]);
  const findings = analyze(components, osv ?? new Map(), kev, now);
  const bands: Record<string, number> = {};
  for (const [, b] of BANDS) bands[b] = findings.filter((x) => x.band === b).length;
  return { checked: now.toISOString(), components: components.length, findings, bands, sources: { osv: osv !== null, kev: kev.length > 0, kev_entries: kev.length } };
}

// ------------------------------------------------------------------------------------------------------- routes

const STACK_CAP = 256 * 1024;
const PUBLIC_CAP = 80;
/** The public check's body: STACK_CAP of text, escaped as JSON, with room. */
const PUBLIC_BODY_CAP = 1024 * 1024;
const FRESH_MS = 6 * 3.6e6;
const KEEP_FINDINGS = 300;

interface Row {
  stack: string;
  updated?: string | null;
  report: string | null;
  report_at: string | null;
}

async function savedRow(db: D1Like, projectId: string): Promise<Row | null> {
  try {
    return await db.prepare("SELECT stack, updated, report, report_at FROM cyber_stacks WHERE project_id = ?").bind(projectId).first<Row>();
  } catch {
    try {
      const r = await db.prepare("SELECT stack FROM cyber_stacks WHERE project_id = ?").bind(projectId).first<{ stack: string }>();
      return r ? { stack: r.stack, report: null, report_at: null } : null; // before migration 0033
    } catch {
      return null; // before migration 0032
    }
  }
}

/** The host most of the project's visits come from, when it is a public name and not a government's. */
async function siteOf(db: D1Like, token: string, now: Date): Promise<string | null> {
  try {
    // a year of days, each read by the primary key (src/rows.ts): never every counter the app has
    const days = Array.from({ length: 366 }, (_, i) => dayKey(new Date(now.getTime() - i * 86_400_000)));
    const rows = await countKeys(db, "daily", token, days, ["host"]);
    for (const r of (rows.top.host ?? []).sort((a, b) => b.count - a.count).slice(0, 8)) {
      const h = publicHost(r.key);
      if (h && !isGovernmentHost(h)) return h;
    }
  } catch {
    // no counters yet
  }
  return null;
}

/** The repository linked to the project through the GitHub App, read with that installation's token. */
async function repoFound(c: C, projectId: string, f: Fetch): Promise<{ repo: string | null; found: Found[] }> {
  try {
    const cfg = githubApp(c.env);
    const row = await c.db.prepare("SELECT repo_id, installation_id, full_name FROM github_repos WHERE project_id = ? ORDER BY linked DESC LIMIT 1").bind(projectId).first<{ repo_id: number; installation_id: number; full_name: string }>();
    const path = row ? repoPath(row.full_name) : null;
    if (!row || !path) return { repo: null, found: [] };
    if (!cfg) return { repo: row.full_name, found: [] };
    const gh = installationClient(cfg, f as GhFetch, () => c.now, row.installation_id, row.repo_id, 8);
    return { repo: row.full_name, found: await scanRepo(gh, path, row.full_name) };
  } catch {
    return { repo: null, found: [] };
  }
}

/** What the routes need beyond the request: the Worker's vars and binding, and the pause between requests (tests). */
export interface CyberEnv extends CyberLimitVars {
  /** Workers Rate Limiting binding: reads of one site a minute, across all users (wrangler.toml CYBER_LIMIT). */
  CYBER_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  /** Workers Rate Limiting binding: public checks a minute from one network (wrangler.toml AUTH_LIMIT). */
  AUTH_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}
export interface CyberDeps {
  env?: CyberEnv;
  wait?: (ms: number) => Promise<unknown>;
}

const BUSY_SITE = "This site was checked many times in the last minute. Try again in a minute.";

/** CYBER_LIMIT's key for a host: the host without a leading "www.", so www.shop.example and shop.example count as one. */
export async function cyberLimitKey(host: string): Promise<string> {
  return (await sha256Hex(`cyber:site:${host.toLowerCase().replace(/^www\./, "")}`)).slice(0, 32);
}

/** Whether one more read of `host` fits CYBER_LIMIT. A missing or failing binding lets it through (best effort). */
async function siteAllowed(env: CyberEnv | undefined, host: string): Promise<boolean> {
  const lim = env?.CYBER_LIMIT;
  if (!lim) return true;
  try {
    return (await lim.limit({ key: await cyberLimitKey(host) })).success;
  } catch {
    return true;
  }
}

/** Whether one more public check from this network fits AUTH_LIMIT. Best effort, as siteAllowed. */
async function callerAllowed(env: CyberEnv | undefined, request: Request): Promise<boolean> {
  const lim = env?.AUTH_LIMIT;
  if (!lim) return true;
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  try {
    return (await lim.limit({ key: (await sha256Hex(`cyber:${ip}`)).slice(0, 32) })).success;
  } catch {
    return true;
  }
}

/** Reads a site within its limits, or says why it was not read (another user's reads of it, or a government site). */
async function readSite(f: Fetch, host: string, d: CyberDeps): Promise<SiteScan & { busy?: boolean }> {
  if (isGovernmentHost(host)) return { found: [], government: true, note: GOV_MESSAGE, requests: 0, skipped: { government: 0 } };
  if (!(await siteAllowed(d.env, host))) return { found: [], government: false, note: BUSY_SITE, requests: 0, busy: true, skipped: { government: 0 } };
  return siteScan(f as GhFetch, host, { limits: cyberLimits(d.env), wait: d.wait });
}

/** Everything Cyber Safe finds for a project, checked: the linked repository, the public site, and what the owner added. */
async function projectReport(c: C, p: { id: string; token: string }, manual: string, f: Fetch, d: CyberDeps) {
  const [repo, host] = await Promise.all([repoFound(c, p.id, f), siteOf(c.db, p.token, c.now)]);
  const read = host ? await readSite(f, host, d) : null;
  // a site whose home page ends on a government site is not named as the project's
  const site = read?.government ? null : host;
  const found = [...repo.found, ...(read?.found ?? [])];
  const comps = [...toComponents(found), ...parseStack(manual)];
  const report = await check(f, dedupe(comps), c.now);
  const skipped = skippedWords(read?.skipped);
  // a read cut short (CYBER_LIMIT, the site's strain, the budget) is not one to keep; a government site is a full answer
  const degraded = !!read && !read.government && !!read.note;
  return { report: { auto: { repo: repo.repo, site }, found: found.slice(0, 2000), ...report, findings: report.findings.slice(0, KEEP_FINDINGS), ...(read?.note ? { note: read.note } : {}), ...(skipped ? { skipped } : {}) }, degraded };
}

function dedupe(comps: Component[]): Component[] {
  const seen = new Set<string>();
  return comps.filter((x) => {
    const k = `${x.eco}|${x.name.toLowerCase()}|${x.version}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_COMPONENTS);
}

/**
 * /api/account/projects/<id>/cyber: GET gives the last check (at most 6 hours old) or runs a new one, `?refresh=1`
 * always runs one; PUT {stack} saves what the owner added and checks again. The browser with its origin check, or the
 * `genclass` command's token. /api/cyber/check: POST {site} or {stack}, no account, nothing stored (/cyber-safe).
 */
export async function routeCyber(c: C | null, request: Request, path: string, f: Fetch, d: CyberDeps = {}): Promise<Response | null> {
  if (path === "/api/cyber/check") {
    if (request.method !== "POST") return json(405, { ok: false, error: "method not allowed" });
    if (!(await callerAllowed(d.env, request))) return json(429, { ok: false, error: "too many checks from your network; try again in a minute" }, { "retry-after": "60" });
    const raw = await readCapped(request, PUBLIC_BODY_CAP);
    if (raw === null) return json(413, { ok: false, error: "that is too much to check at once; paste 256 KB at most" });
    let body: { stack?: unknown; site?: unknown };
    try {
      body = JSON.parse(new TextDecoder().decode(raw)) as { stack?: unknown; site?: unknown };
      if (!body || typeof body !== "object") throw new Error("not an object");
    } catch {
      return json(400, { ok: false, error: "send JSON: {\"site\": \"example.com\"} or {\"stack\": \"...\"}" });
    }
    const now = new Date();
    if (typeof body.site === "string" && body.site.trim()) {
      const host = publicHost(body.site);
      if (!host) return json(400, { ok: false, error: "enter a public website address, like shop.example.com" });
      const read = await readSite(f, host, d);
      if (read.government) return json(400, { ok: false, error: GOV_MESSAGE });
      if (read.busy) return json(429, { ok: false, error: BUSY_SITE }, { "retry-after": "60" });
      const report = await check(f, dedupe(toComponents(read.found)).slice(0, PUBLIC_CAP), now);
      const skipped = skippedWords(read.skipped);
      return json(200, { ok: true, auto: { repo: null, site: host }, found: read.found, ...report, ...(read.note ? { note: read.note } : {}), ...(skipped ? { skipped } : {}) });
    }
    const comps = parseStack(String(body.stack ?? "").slice(0, STACK_CAP)).slice(0, PUBLIC_CAP);
    if (!comps.length) return json(400, { ok: false, error: "enter a website address, or paste a package.json, a lockfile or an SBOM" });
    return json(200, { ok: true, ...(await check(f, comps, now)) });
  }
  const m = /^\/api\/account\/projects\/([^/]+)\/cyber$/.exec(path);
  if (!m || !c) return null;
  const id = m[1]!;
  const a = await authenticate(c);
  if (!a) return fail(401, "not signed in");
  if (!PROJECT_ID_RE.test(id)) return fail(404, "not found");
  const p = await c.db.prepare("SELECT id, token, account_id FROM projects WHERE id = ?").bind(id).first<{ id: string; token: string; account_id: string | null }>();
  if (!p || p.account_id !== a.account.id) return fail(404, "not found");
  const row = await savedRow(c.db, id);
  let manual = row?.stack ?? "";
  if (request.method === "GET" || request.method === "HEAD") {
    // fresh: checked in the last FRESH_MS, and not before the stack it should cover was last changed
    const fresh = row?.report && row.report_at && c.now.getTime() - Date.parse(row.report_at) < FRESH_MS && !(row.updated && row.updated > row.report_at) && c.url.searchParams.get("refresh") !== "1";
    if (fresh) {
      try {
        return json(200, { ok: true, stack: manual, cached: true, ...(JSON.parse(row!.report!) as object) });
      } catch {
        // a damaged copy: check again
      }
    }
  } else if (request.method === "PUT" || request.method === "POST") {
    if (a.via === "cookie") {
      const w = await browserWrite(c, "Cyber Safe can be changed");
      if (w instanceof Response) return w;
    }
    const body = await readJson(c, STACK_CAP + 1024);
    if (body instanceof Response) return body;
    manual = String(body.stack ?? "").slice(0, STACK_CAP);
  } else return fail(405, "method not allowed");
  const { report, degraded } = await projectReport(c, p, manual, f, d);
  const at = c.now.toISOString();
  const saveStack = async () => {
    try {
      await c.db.prepare("INSERT INTO cyber_stacks (project_id, stack, updated) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET stack = excluded.stack, updated = excluded.updated").bind(id, manual, at).run();
    } catch {
      // before migration 0032: checked, not kept
    }
  };
  // a read cut short keeps the saved report and its time (its site items stay): only the stack is merged in, and the
  // report is no longer fresh for it (`updated` after `report_at`), so the next read checks again
  if (degraded) await saveStack();
  else {
    try {
      await c.db.prepare("INSERT INTO cyber_stacks (project_id, stack, updated, report, report_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET stack = excluded.stack, updated = excluded.updated, report = excluded.report, report_at = excluded.report_at").bind(id, manual, at, JSON.stringify(report), at).run();
    } catch {
      await saveStack(); // before migration 0033
    }
  }
  return json(200, { ok: true, stack: manual, cached: false, ...report });
}
