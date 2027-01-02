// Cyber Safe's engine: from what a project installs to what to fix first. The `genclass cyber` command
// (packages/cli/src/cyber/) runs this file; it is kept here so that the collector's own look-up can share it.
//
// Sources, all public and asked live: OSV (every advisory for the exact version installed, malicious packages
// included), CISA's catalog of flaws used in real attacks (KEV), FIRST's EPSS (how likely a flaw is to be used in the
// next 30 days), and the registries (npm, deps.dev) for the releases there are.
//
// Invariants:
// - A pure core (findings, byPackage, exposures) with fetch injected everywhere else. Nothing here throws into the
//   caller: a source that fails is named in the result, and a check that could not read OSV is never "all clear".
// - Nothing is left out in silence: an advisory whose text could not be read is counted (`unread`).
// - A version to go to is the fix of the range the installed version is in, never an older line's (the first fix an
//   advisory lists can be five majors back), and it is asked about again before it is recommended.
// - What is sent: package names and versions to OSV, CVE ids to FIRST, package names to the registries. Never the
//   project's name, its address, its code or who asks.

export const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
export const OSV_BATCH = "https://api.osv.dev/v1/querybatch";
export const OSV_QUERY = "https://api.osv.dev/v1/query";
export const OSV_VULN = "https://api.osv.dev/v1/vulns/";
export const EPSS_URL = "https://api.first.org/data/v1/epss";
export const NPM_TAGS = "https://registry.npmjs.org/-/package/";
const NPM_ONE = "https://registry.npmjs.org/";
export const DEPS_DEV = "https://api.deps.dev/v3/systems/";
/** Hours from a published fix to a likely AI-built exploit (red.anthropic.com/2026/n-days: under one hour in a lab). */
export const AI_WINDOW_H = 24;
/** A fix this new is a fresh one: the change that shows the hole is still news. */
export const FRESH_DAYS = 30;
/** Advisories read in full in one check; what is past it is counted, never dropped in silence. */
export const MAX_ADVISORIES = 600;

export const BANDS = [[80, "Act now"], [60, "Today"], [40, "This week"], [0, "Track"]];
export const band = (s) => BANDS.find(([t]) => s >= t)[1];

/** `n` at a time over a list, in order. */
export async function pool(list, n, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  }));
  return out;
}

// ------------------------------------------------------------------------------------------------------ versions

function split(v) {
  const m = /^[v=\s]*(\d+(?:\.\d+)*)(.*)$/i.exec(String(v ?? "").trim());
  if (!m) return null;
  const rest = m[2].replace(/\+.*$/, "");
  // "" and the words Java adds to a release are the release; ".post1" comes after it; anything else before it
  const kind = !rest || /^[.-]?(?:final|release|ga|jre\d*|android)$/i.test(rest) ? 0 : /^[.-]?post/i.test(rest) ? 1 : -1;
  return { nums: m[1].split(".").map(Number), kind, pre: kind ? rest.toLowerCase().match(/\d+|[a-z]+/g) ?? [] : [] };
}

/** Which of two versions is newer: below 0 when `a` is older, above 0 when it is newer, 0 the same or unreadable. */
export function compareVersions(a, b) {
  const x = split(a);
  const y = split(b);
  if (!x || !y) return 0;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (x.kind !== y.kind) return x.kind - y.kind;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const np = /^\d/.test(p);
    const nq = /^\d/.test(q);
    if (np && nq) return Number(p) - Number(q);
    if (np !== nq) return np ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** How far a version is from another: "major", "minor", "patch", or null when it is not newer. */
export function jump(from, to) {
  if (!to || compareVersions(to, from) <= 0) return null;
  const a = split(from).nums;
  const b = split(to).nums;
  // (below 1.0 a new minor version may break as a major one does, and no caret range lets it in)
  return (a[0] ?? 0) !== (b[0] ?? 0) || (!(a[0] ?? 0) && (a[1] ?? 0) !== (b[1] ?? 0)) ? "major" : (a[1] ?? 0) !== (b[1] ?? 0) ? "minor" : "patch";
}

/**
 * Whether a range of npm's lets a version in ("^1.2.0", "~1.2", "8.4.31", ">=2 <4 || 5.x"), or null when it cannot be
 * told: an address, a tag, a sentence.
 */
export function allows(range, version) {
  const r = String(range ?? "").trim();
  if (r.length > 300 || !split(version)) return null;
  const out = r.replace(/(\d\S*)\s+-\s+(\d\S*)/g, ">=$1 <=$2").replace(/([<>=~^])\s+/g, "$1").split("||").map((part) => {
    let ok = true;
    for (const t of part.trim().split(/\s+/)) {
      if (!t || /^[*xX]$/.test(t)) continue;
      const m = /^(\^|~>?|>=?|<=?|=)?v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-[\w.-]+)?(?:\+\S*)?$/.exec(t);
      if (!m) return null;
      const n = [m[2], m[3], m[4]].filter((x) => x !== undefined && !/^[xX*]$/.test(x)).map(Number);
      const low = [n[0], n[1] ?? 0, n[2] ?? 0].join(".") + (m[5] ?? "");
      // the first version after what the shape lets in: 1.2 up to 1.3.0, ^0.2.3 up to 0.3.0
      const up = (i) => n.slice(0, i + 1).map((x, k) => (k === i ? x + 1 : x)).concat([0, 0, 0]).slice(0, 3).join(".");
      const at = (v) => compareVersions(version, v);
      const op = m[1] ?? "=";
      if (op === ">=") ok &&= at(low) >= 0;
      else if (op === ">") ok &&= n.length < 3 ? at(up(n.length - 1)) >= 0 : at(low) > 0;
      else if (op === "<") ok &&= at(low) < 0;
      else if (op === "<=") ok &&= n.length < 3 ? at(up(n.length - 1)) < 0 : at(low) <= 0;
      else if (op === "=") ok &&= n.length < 3 ? at(low) >= 0 && at(up(n.length - 1)) < 0 : at(low) === 0;
      else if (op === "^") ok &&= at(low) >= 0 && at(up(Math.min(n.length - 1, Math.max(0, n.findIndex((x) => x > 0) < 0 ? n.length - 1 : n.findIndex((x) => x > 0))))) < 0;
      else ok &&= at(low) >= 0 && at(up(Math.min(1, n.length - 1))) < 0;
    }
    return ok;
  });
  return out.includes(true) ? true : out.includes(null) ? null : false;
}

const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
/** PyPI takes python_jose, python.jose and python-jose for one package. */
const sameName = (a, b, eco) => same(a, b) || (eco === "PyPI" && same(String(a).replace(/[-_.]+/g, "-"), String(b).replace(/[-_.]+/g, "-")));
/** A version a source names: it ends up on a screen and in an agent's words, so a sentence or a command is none. */
const isVersion = (v) => typeof v === "string" && v.length <= 80 && /^v?\d[\w.+~!-]*$/.test(v);
const arr = (x) => (Array.isArray(x) ? x : []);

/** The version ranges an advisory names for a package: [{ from, fixed, last }]; `fixed` null when nothing fixes it. */
export function rangesFor(v, c) {
  const out = [];
  for (const a of arr(v.affected)) {
    if (!sameName(a?.package?.name, c.name, c.eco) || (a.package?.ecosystem && c.eco && !same(String(a.package.ecosystem).split(":")[0], c.eco))) continue;
    for (const r of arr(a.ranges)) {
      if (!r || r.type === "GIT") continue;
      let open = null;
      for (const e of arr(r.events)) {
        if (!e) continue;
        if (e.introduced !== undefined) open = { from: e.introduced, fixed: null, last: null };
        else if (e.fixed !== undefined || e.last_affected !== undefined) {
          out.push({ ...(open ?? { from: "0", last: null }), fixed: isVersion(e.fixed) ? e.fixed : null, last: e.last_affected ?? null });
          open = null;
        }
      }
      if (open) out.push(open);
    }
  }
  return out;
}

/** The version that fixes an advisory for the installed one: from the range it is in, else the nearest newer fix. */
export function fixFor(v, c) {
  const list = rangesFor(v, c);
  const own = list.find((r) => compareVersions(c.version, r.from) >= 0 && (r.fixed ? compareVersions(c.version, r.fixed) < 0 : r.last ? compareVersions(c.version, r.last) <= 0 : true));
  if (own?.fixed) return own.fixed;
  // the range it is in has no fix of its own: the nearest newer line that does
  return list.map((r) => r.fixed).filter((x) => x && compareVersions(x, c.version) > 0).sort(compareVersions)[0] ?? null;
}

// ---------------------------------------------------------------------------------------------------- advisories

const SEV = { CRITICAL: 25, HIGH: 15, MODERATE: 5, MEDIUM: 5 };
const SEV_ORDER = ["CRITICAL", "HIGH", "MODERATE", "LOW", "UNKNOWN"];

/** CVSS 3 base score from its vector (FIRST's formula), or null. */
export function cvss3(vector) {
  const m = Object.fromEntries(String(vector ?? "").split("/").map((p) => p.split(":")));
  if (!/^3/.test(m.CVSS ?? "")) return null;
  const changed = m.S === "C";
  const av = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[m.AV];
  const ac = { L: 0.77, H: 0.44 }[m.AC];
  const pr = { N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 }[m.PR];
  const ui = { N: 0.85, R: 0.62 }[m.UI];
  const cia = [m.C, m.I, m.A].map((x) => ({ H: 0.56, L: 0.22, N: 0 })[x]);
  if ([av, ac, pr, ui, ...cia].some((x) => x === undefined)) return null;
  const iss = 1 - cia.reduce((p, x) => p * (1 - x), 1);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const raw = Math.min(10, (changed ? 1.08 : 1) * (impact + 8.22 * av * ac * pr * ui));
  return Math.ceil(Math.round(raw * 1e5) / 1e4) / 10;
}

function severityOf(v) {
  const s = String(v.database_specific?.severity ?? "").toUpperCase();
  if (SEV_ORDER.includes(s)) return s;
  if (s === "MEDIUM") return "MODERATE";
  for (const x of v.severity ?? []) {
    const n = cvss3(x.score);
    if (n !== null) return n >= 9 ? "CRITICAL" : n >= 7 ? "HIGH" : n >= 4 ? "MODERATE" : "LOW";
  }
  return "UNKNOWN";
}

/** Whether anyone on the internet can use it with no sign-in and nobody clicking (CVSS 3 or 4), or null: not said. */
function openToAll(v) {
  for (const x of v.severity ?? []) {
    const m = Object.fromEntries(String(x.score ?? "").split("/").map((p) => p.split(":")));
    if (m.AV) return m.AV === "N" && m.PR === "N" && m.UI === "N";
  }
  return null;
}

const isMalware = (v) => /^MAL-/.test(v.id) || (v.aliases ?? []).some((a) => /^MAL-/.test(a)) || (v.database_specific?.cwe_ids ?? []).includes("CWE-506");

/** The advisory's own words on when it applies: its Impact section (or its first paragraph), as plain text. */
export function impactOf(v, max = 320) {
  const d = String(v.details ?? "");
  if (!d) return null;
  const sec = /^#{1,4}\s*(?:impact|am i affected\??|who is (?:affected|impacted)\??)\s*$([\s\S]*?)(?=^#{1,4}\s|(?![\s\S]))/im.exec(d)?.[1] ?? d.replace(/^#{1,4}.*$/gm, "");
  const t = sec.replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`>]+/g, "").replace(/^[ \t]*-\s*/gm, "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

/** Advisories that name one flaw under several ids, as one: GitHub's entry first, with every id of the others. */
function merged(vulns) {
  const out = [];
  for (const v of vulns) {
    if (v.withdrawn) continue;
    const ids = new Set([v.id, ...(v.aliases ?? [])]);
    const had = out.find((o) => [...ids].some((x) => o.ids.has(x)));
    if (!had) out.push({ v, ids, all: [v] });
    else {
      for (const x of ids) had.ids.add(x);
      had.all.push(v);
      if (/^GHSA-/.test(v.id) && !/^GHSA-/.test(had.v.id)) had.v = v;
    }
  }
  return out;
}

const cvesIn = (ids) => [...new Set([...ids].filter((x) => /^CVE-/i.test(x)).map((x) => x.toUpperCase()))];
/** The same, and where an advisory names no CVE of its own, the ones its links to NVD name (Next.js's React2Shell). */
const cvesOf = (ids, all) => {
  const own = cvesIn(ids);
  return own.length ? own : cvesIn(all.flatMap((v) => arr(v.references).map((x) => /^https:\/\/nvd\.nist\.gov\/vuln\/detail\/(CVE-\d{4}-\d{4,})$/i.exec(String(x?.url ?? ""))?.[1] ?? "")));
};
/** A notice that says a package is no longer looked after, or something about it, is no flaw. */
const notice = (v, name) => {
  const mine = arr(v.affected).filter((a) => !a?.package?.name || same(a.package.name, name));
  return mine.length > 0 && mine.every((a) => /^(?:unmaintained|notice)$/.test(a?.database_specific?.informational ?? ""));
};

function windowText(kind, hours) {
  if (kind === "malware") return "Malicious code, published to steal from the machines that install it.";
  if (kind === "exploited") return "Exploited in the wild: a working exploit exists.";
  if (hours === null) return "Publication date unknown.";
  if (hours < AI_WINDOW_H) return `Fix published ${Math.round(hours)} h ago: about ${Math.round(AI_WINDOW_H - hours)} h before an AI-built exploit is likely.`;
  return `Fix published ${Math.round(hours / 24)} days ago: past the ${AI_WINDOW_H} h AI window, assume an exploit exists.`;
}

function stepsFor(kind, c, fixed, required, published) {
  const s = [];
  if (c.eco === "GitHub Actions") {
    s.push(fixed ? `Use ${c.name} at ${fixed} or later, pinned to its full commit: @<40 characters> # v${fixed}.` : `Take ${c.name} out of the workflow: no release of it is fixed.`);
    if (kind === "exploited") s.push("If the workflow ran while the action was taken over, treat every secret it could read as stolen, and replace it.");
    return s;
  }
  if (kind === "malware") {
    s.push(`Remove ${c.name} ${c.version} now: delete node_modules, take that version out of the lockfile, and install again with your package manager's --ignore-scripts.`);
    s.push("Treat every secret on each machine that installed it (computers, CI, servers) as stolen, and replace it.");
    s.push("Look for what you do not know: new repositories, workflows, published packages, access tokens and sign-ins.");
    return s;
  }
  // (CISA's own order to the agencies says nothing more than the upgrade does, where there is one)
  if (required && !(c.eco && fixed)) s.push(required);
  if (c.eco) s.push(!fixed ? `No fixed ${c.name} release yet: remove it, pin a safe fork, or block the affected route at your proxy.` : c.via ? (jump(c.version, fixed) === "major" ? `${c.via} brings ${c.name} in, and its range may stop before ${fixed}: upgrade ${c.via} first. If that is not enough, set ${c.name} to ${fixed} in your package manager's overrides, run your tests, and deploy.` : `Upgrade ${c.name} to ${fixed} or later (${c.via} brings it in) and deploy.`) : `Upgrade ${c.name} to ${fixed} or later and deploy.`);
  else s.push("Apply the vendor fix. If you cannot within hours, take the system off the internet or allow only known addresses.");
  if (c.dev) {
    s.push("Only your developer tools use it: your visitors cannot reach it. Do not open the dev server to the network until it is upgraded.");
    return s;
  }
  s.push("If you cannot deploy today, turn off the affected feature or put a firewall rule in front of it.");
  if (kind === "exploited") s.push(`Assume it was tried on you: check logs${published ? ` since ${published.slice(0, 10)}` : ""} and rotate the secrets this system can read.`);
  s.push("Patching does not remove someone who got in first: look for new admin users, files and scheduled jobs.");
  return s;
}

/**
 * One finding per flaw and installed version, worst first. Pure: the same inputs give the same answer.
 * @param {object[]} components  what is installed: { eco, name, version, dev?, direct?, via? }
 * @param {Map<number, object[]>} osv  OSV's advisories by the component's index
 * @param {object[]} kev  CISA's catalog
 * @param {Date} now
 * @param {Map<string, number>} [epss]  CVE id to the chance of an attack in the next 30 days
 * @param {Map<string, { exploit: string | null, automatable: boolean | null }>} [facts]  CVE id to whether a working
 *        exploit is out (src/cyber-exploits.mjs exploitFacts)
 */
export function packageFindings(components, osv, kev, now, epss = new Map(), facts = new Map()) {
  const kevBy = new Map(kev.map((k) => [String(k.cveID).toUpperCase(), k]));
  const nowMs = now.getTime();
  const out = [];
  components.forEach((c, i) => {
    for (const { v, ids, all } of merged(osv.get(i) ?? [])) {
      const cves = cvesOf(ids, all);
      const k = cves.map((x) => kevBy.get(x)).find(Boolean) ?? null;
      const published = v.published ?? all.map((x) => x.published).find(Boolean) ?? null;
      const hours = published ? Math.max(0, (nowMs - Date.parse(published)) / 3.6e6) : null;
      // (an action's tag was put back after an attack: its flaw is told as one that was used, and it has a fix)
      const shown = cves.map((x) => facts.get(x)).filter(Boolean);
      const active = shown.some((x) => x.exploit === "active");
      const kind = all.some(isMalware) && c.eco !== "GitHub Actions" ? "malware" : k || active ? "exploited" : hours !== null && hours <= FRESH_DAYS * 24 ? "patch-drop" : "known";
      const severity = all.map(severityOf).sort((a, b) => SEV_ORDER.indexOf(a) - SEV_ORDER.indexOf(b))[0];
      const ransomware = k?.knownRansomwareCampaignUse === "Known";
      const chance = Math.max(0, ...cves.map((x) => epss.get(x) ?? 0));
      const grave = severity === "CRITICAL" || severity === "HIGH";
      let score = { malware: 100, exploited: 55, "patch-drop": 35, known: 30 }[kind] + (SEV[severity] ?? 0) + (ransomware ? 10 : 0);
      if (kind === "patch-drop") score += hours >= AI_WINDOW_H ? 10 : 5;
      // its text did not come: how grave it is, is not known, which is no reason to let it wait
      const unread = kind === "known" && all.every((x) => x.unread);
      if (unread) score = 50;
      // an older fix has been public longer, not shorter: a grave flaw stays urgent until it is upgraded
      if (kind === "known" && grave) score += 10;
      if (kind !== "malware") {
        score += chance >= 0.5 ? 10 : chance >= 0.1 ? 5 : 0;
        // somebody showed how to use it: nobody has to work it out any more
        const out = kind !== "exploited" && shown.some((x) => x.exploit === "public");
        if (out) score += grave ? 10 : 5;
        // the project's own code calls what it names itself
        if (c.direct && c.dev !== true && grave) score += 5;
        // anyone on the internet, with no sign-in and nobody clicking, in something the project uses itself: only this
        // lifts a critical flaw to the top (what another package brings in is often never called)
        if (severity === "CRITICAL" && c.dev !== true && c.direct !== false && openToAll(v)) score += 10;
        // developer tools are not on the internet: still a hole on the developer's machine, never a visitor's, so they
        // stay under a critical flaw of the app itself, one used in real attacks included
        if (c.dev === true) score = Math.min(64, score - (kind === "exploited" ? 10 : 25));
      }
      score = Math.max(0, Math.min(100, score));
      const fixed = kind === "malware" ? null : fixFor(v, c) ?? all.map((x) => fixFor(x, c)).find(Boolean) ?? null;
      out.push({
        component: c.name, version: c.version, eco: c.eco, id: v.id, ids: [...ids], cves, title: String(v.summary ?? all.map((x) => x.summary).find(Boolean) ?? k?.vulnerabilityName ?? v.id).slice(0, 200),
        kind, severity, published, hours_open: hours === null ? null : Math.round(hours), fixed, ransomware, score, band: band(score),
        window: windowText(kind, hours), steps: stepsFor(kind, c, fixed, k?.requiredAction ?? null, published), ...(k?.requiredAction ? { required: k.requiredAction } : {}), link: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
        ...(c.dev === undefined ? {} : { dev: c.dev }), ...(c.direct === undefined ? {} : { direct: c.direct }), ...(c.via ? { via: c.via } : {}),
        ...(chance ? { epss: chance } : {}), ...(active ? { exploit: "active" } : shown.some((x) => x.exploit === "public") ? { exploit: "public" } : {}), ...(k?.dateAdded ? { exploited_since: k.dateAdded } : {}), ...(openToAll(v) === null ? {} : { open: openToAll(v) }), ...(impactOf(v) ? { impact: impactOf(v) } : {}), ...(unread ? { unread } : {}),
      });
    }
  });
  return out.sort(worstFirst);
}

/** The order findings are shown in: score, production before tools, the longest open, then by name. */
export const worstFirst = (a, b) => b.score - a.score || Number(!!a.dev) - Number(!!b.dev) || (b.hours_open ?? 0) - (a.hours_open ?? 0) || a.component.localeCompare(b.component) || a.id.localeCompare(b.id);

const keyOf = (x) => `${x.eco}|${x.name ?? x.component}|${x.version}`;

/**
 * The findings of a package together, since one upgrade ends them all: what to go to, how far it is, and what is left.
 * `targets`: from chooseTargets (the version asked about again); without it the highest fix the advisories name.
 * A flaw that `to` does not end says `stays`, one with no fix at all `unfixed`; `own`: what `to` has that this one has
 * not; `latest_ends`: how many the newest release ends, where that was asked.
 */
export function byPackage(findings, targets = new Map()) {
  const by = new Map();
  for (const f of findings) {
    if (!f.eco) continue;
    const k = keyOf(f);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(f);
  }
  return [...by.entries()].map(([k, list]) => {
    const f = list[0];
    const t = targets.get(k) ?? { to: neededFor(list), left: list.filter((x) => !x.fixed).length, stays: list.filter((x) => !x.fixed).map((x) => x.id) };
    const to = f.kind === "malware" ? null : t.to;
    const stays = new Set(to ? t.stays : []);
    const counts = Object.fromEntries(SEV_ORDER.map((s) => [s.toLowerCase(), list.filter((x) => x.severity === s).length]).filter(([, n]) => n));
    return {
      name: f.component, version: f.version, eco: f.eco, to, ...(to ? { jump: jump(f.version, to) } : {}), ...(t.latest ? { latest: t.latest } : {}), left: t.left ?? 0, ...(to && t.ends !== undefined && t.ends < list.length ? { ends: t.ends } : {}), ...(to && t.own?.length ? { own: t.own } : {}), ...(t.latest && t.latest_ends !== undefined ? { latest_ends: t.latest_ends } : {}), ...(to && t.sure === false ? { unsure: true } : {}), ...(list.every((x) => x.unread) ? { unread: true } : {}),
      ...(f.dev === undefined ? {} : { dev: f.dev }), ...(f.direct === undefined ? {} : { direct: f.direct }), ...(f.via ? { via: f.via } : {}),
      kind: f.kind, score: f.score, band: f.band, window: f.window, counts,
      flaws: list.map((x) => ({ id: x.id, cves: x.cves, title: x.title, severity: x.severity, kind: x.kind, link: x.link, published: x.published, ...(stays.has(x.id) ? { stays: true } : {}), ...(x.fixed ? {} : { unfixed: true }), ...(x.open === undefined ? {} : { open: x.open }), ...(x.impact ? { impact: x.impact } : {}), ...(x.epss ? { epss: x.epss } : {}), ...(x.exploit ? { exploit: x.exploit } : {}) })),
      // the version that ends all of them, not the first flaw's own
      steps: stepsFor(f.kind, { name: f.component, version: f.version, eco: f.eco, via: f.via, dev: f.dev }, f.eco === "GitHub Actions" ? f.fixed ?? to : to, f.required ?? null, f.published),
    };
  });
}

/** The lowest version that is past every fix a package's findings name, or null when none has one. */
const neededFor = (list) => list.map((x) => x.fixed).filter(Boolean).sort(compareVersions).at(-1) ?? null;

// ------------------------------------------------------------------------------------------------------- history

const DAY = 864e5;

/**
 * What the project has already run: malicious packages it ever installed, flaws it carried while attackers were using
 * them, and grave ones it kept after their fix was out. Pure.
 * @param {{eco: string, name: string, version: string, first: string, last: string | null, dev?: boolean}[]} past
 *        every version its lockfile ever held, and from when to when (`last` null: still there)
 */
export function exposures(past, osv, kev, now) {
  const out = [];
  for (const f of packageFindings(past, osv, kev, now)) {
    const p = past.find((x) => x.name === f.component && x.version === f.version && x.eco === f.eco);
    if (!p) continue;
    // whole days only: a time that is told is never longer than it was (it may have gone and come back: `spans`)
    const spans = (p.spans ?? [[p.first, p.last]]).map(([a, b]) => [Date.parse(a), b ? Date.parse(b) : now.getTime()]);
    const since = (iso) => (iso ? Math.max(0, Math.floor(spans.reduce((n, [a, b]) => n + Math.max(0, b - Math.max(a, Date.parse(iso))), 0) / DAY)) : 0);
    const base = { name: p.name, version: p.version, eco: p.eco, id: f.id, cves: f.cves, title: f.title, severity: f.severity, link: f.link, first: p.first, last: p.last, ...(p.dev === undefined ? {} : { dev: p.dev }) };
    // malicious code runs as it is installed, so when the advisory came out changes nothing
    if (f.kind === "malware") out.push({ ...base, what: "malware", days: since(p.first) });
    else if (f.kind === "exploited" && (since(f.exploited_since) > 0 || since(f.published) > 0)) out.push({ ...base, what: "exploited", days: Math.max(since(f.exploited_since), since(f.published)), since: f.exploited_since ?? f.published });
    else if (p.last && !p.dev && f.severity === "CRITICAL" && f.fixed && since(f.published) > 0) out.push({ ...base, what: "open", days: since(f.published), since: f.published });
  }
  const order = { malware: 0, exploited: 1, open: 2 };
  return out.sort((a, b) => order[a.what] - order[b.what] || Number(!!a.dev) - Number(!!b.dev) || b.days - a.days || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------------------------------------------- sources

const cached = (s) => ({ cf: { cacheTtl: s, cacheEverything: true } });

/** CISA's catalog and its date; { ok: false } when it cannot be read. */
export async function kevCatalog(f) {
  try {
    const r = await f(KEV_URL, cached(10_800));
    if (!r.ok) return { ok: false, entries: [], date: null };
    const d = await r.json();
    const entries = arr(d?.vulnerabilities).filter((k) => typeof k?.cveID === "string");
    return { ok: entries.length > 0, entries, date: typeof d.dateReleased === "string" ? d.dateReleased : null };
  } catch {
    return { ok: false, entries: [], date: null };
  }
}

async function idsOf(f, components, idx) {
  const ids = new Map();
  let ask = idx.map((i) => ({ i, token: null }));
  // OSV answers a package with many advisories a page at a time
  for (let page = 0; ask.length && page < 8; page++) {
    const more = [];
    const parts = [];
    for (let s = 0; s < ask.length; s += 1000) parts.push(ask.slice(s, s + 1000));
    const whole = await pool(parts, 4, async (part) => {
      const queries = part.map(({ i, token }) => ({ package: { name: components[i].name, ecosystem: components[i].eco }, version: components[i].version, ...(token ? { page_token: token } : {}) }));
      const r = await f(OSV_BATCH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ queries }) });
      if (!r.ok) return false;
      const d = await r.json();
      // one answer for each package, or none of them counts: a missing one would read as "no flaw"
      if (arr(d?.results).length !== part.length || d.results.some((x) => !x || typeof x !== "object")) return false;
      d.results.forEach((res, j) => {
        if (res?.vulns?.length) ids.set(part[j].i, [...(ids.get(part[j].i) ?? []), ...res.vulns.map((v) => String(v?.id))]);
        if (res?.next_page_token) more.push({ i: part[j].i, token: res.next_page_token });
      });
      return true;
    });
    if (whole.includes(false)) return null;
    ask = more;
  }
  return ask.length ? null : ids;
}

/** Whether OSV names a malicious package among these. */
const hasMalware = (ids) => (ids ?? []).some((id) => /^MAL-/.test(id));
/** An advisory in the shape the rest reads: one odd record must not cost the answers about every other package. */
const sound = (v, id) => v?.id === id && [v.affected, v.aliases, v.severity].every((x) => x === undefined || x === null || Array.isArray(x)) && (v.published === undefined || typeof v.published === "string");

/**
 * OSV's advisories for what is installed: { osv: Map(index -> advisories), total, unread }, or null when OSV cannot
 * be reached. An advisory whose text could not be read stays in the list by its id and is counted in `unread`.
 */
export async function advisories(f, components, max = MAX_ADVISORIES) {
  const idx = components.map((c, i) => (c.eco && c.version ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return { osv: new Map(), total: 0, unread: 0 };
  try {
    const ids = await idsOf(f, components, idx);
    if (!ids) return null;
    // what production runs first: only so many texts are read
    const unique = [...new Set([...ids].sort((a, b) => Number(components[a[0]].dev === true) - Number(components[b[0]].dev === true)).flatMap(([, l]) => l))];
    const text = new Map();
    await pool(unique.slice(0, max), 24, async (id) => {
      for (let go = 0; go < 2 && !text.has(id); go++) {
        try {
          const r = await f(OSV_VULN + encodeURIComponent(id), cached(21_600));
          const v = r.ok ? await r.json() : null;
          if (sound(v, id)) text.set(id, v);
          else if (r.status < 500 && r.status !== 429) return;
        } catch {
          /* once more */
        }
      }
    });
    const osv = new Map();
    for (const [i, list] of ids) osv.set(i, list.map((id) => text.get(id) ?? { id, unread: true }));
    return { osv, total: unique.length, unread: unique.length - text.size };
  } catch {
    return null;
  }
}

/** FIRST's chance of an attack in the next 30 days, by CVE id: { ok, by: Map, date }. */
export async function exploitChances(f, cves) {
  const by = new Map();
  const list = [...new Set(cves)];
  if (!list.length) return { ok: true, by, date: null };
  let ok = true;
  let date = null;
  for (let i = 0; i < list.length; i += 80) {
    try {
      const r = await f(`${EPSS_URL}?limit=100&cve=${list.slice(i, i + 80).join(",")}`, cached(21_600));
      const d = r.ok ? await r.json() : null;
      if (!Array.isArray(d?.data)) ok = false;
      for (const x of d?.data ?? []) {
        by.set(String(x.cve).toUpperCase(), Number(x.epss) || 0);
        date = x.date ?? date;
      }
    } catch {
      ok = false;
    }
  }
  return { ok, by, date };
}

const DEPS_SYSTEM = { npm: "npm", PyPI: "pypi", Maven: "maven", Go: "go", "crates.io": "cargo", RubyGems: "rubygems", NuGet: "nuget" };

/** A package's newest release: { version, at } (`at`: when it was published, when the registry says so), or null. */
export async function latestOf(f, eco, name) {
  try {
    if (eco === "npm") {
      const r = await f(`${NPM_TAGS}${encodeURIComponent(name)}/dist-tags`, cached(3600));
      const v = r.ok ? (await r.json()).latest : null;
      return isVersion(v) ? { version: v, at: null } : null;
    }
    const sys = DEPS_SYSTEM[eco];
    if (!sys) return null;
    const r = await f(`${DEPS_DEV}${sys}/packages/${encodeURIComponent(name)}`, cached(3600));
    const x = r.ok ? ((await r.json()).versions ?? []).find((v) => v.isDefault) : null;
    const v = String(x?.versionKey?.version ?? "").replace(/^v/, "");
    return isVersion(v) ? { version: v, at: x.publishedAt ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * Every published release of a package, oldest first: [{ version, at, gone }] (`gone`: its author withdrew it), or null
 * when the list cannot be read.
 */
export async function releasesOf(f, eco, name) {
  const sys = DEPS_SYSTEM[eco];
  if (!sys) return null;
  try {
    const r = await f(`${DEPS_DEV}${sys}/packages/${encodeURIComponent(name)}`, cached(3600));
    const list = r.ok ? arr((await r.json())?.versions).map((v) => ({ version: String(v?.versionKey?.version ?? "").replace(/^v/, ""), at: v?.publishedAt ?? null, gone: v?.isDeprecated === true })).filter((v) => isVersion(v.version)) : [];
    return list.length ? list.sort((a, b) => compareVersions(a.version, b.version)) : null;
  } catch {
    return null;
  }
}

/** Whether npm's registry itself has this release, and not as a withdrawn one (a fix of the last hour is there first). */
async function onNpm(f, name, version) {
  try {
    const r = await f(`${NPM_ONE}${name.replace("/", "%2f")}/${encodeURIComponent(version)}`, cached(600));
    const d = r.ok ? await r.json() : null;
    return d?.version === version && !d.deprecated;
  } catch {
    return false;
  }
}

/** When a release was published (deps.dev), or null. */
export async function publishedAt(f, eco, name, version) {
  const sys = DEPS_SYSTEM[eco];
  if (!sys) return null;
  try {
    const r = await f(`${DEPS_DEV}${sys}/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`, cached(86_400));
    return r.ok ? ((await r.json()).publishedAt ?? null) : null;
  } catch {
    return null;
  }
}

/** How many packages the next clean version is looked for step by step, and in how many steps. */
const CLIMB = { packages: 60, steps: 3 };
/** How many releases of one package OSV is asked about: the next ones, then the ends of each later line. */
const NEAR = 12;
const FAR = 40;
const isPre = (v) => (split(v)?.pre.length ?? 0) > 0;

/**
 * The releases a package could go to, lowest first, or null when what was published is not known. Never a preview, one
 * its author withdrew (unless all are), or one that was only announced.
 */
async function wayUp(f, p) {
  const all = await releasesOf(f, p.eco, p.name);
  if (!all) return null;
  const above = all.filter((x) => compareVersions(x.version, p.version) > 0 && (isPre(p.version) || !isPre(x.version)));
  const kept = above.filter((x) => !x.gone);
  // (the list can be some hours behind the registry)
  const past = (x) => !p.need || compareVersions(x.version, p.need) >= 0;
  if (!kept.some(past) && p.eco === "npm") for (const v of [p.need, p.newer]) if (v && !all.some((x) => x.version === v) && (await onNpm(f, p.name, v))) return [v];
  const list = (kept.length ? kept : above.slice(-1)).map((x) => x.version);
  const line = (v) => split(v).nums.slice(0, 2).join(".");
  const ends = list.filter((v, i) => i === list.length - 1 || line(v) !== line(list[i + 1]) || line(v) !== line(list[i - 1] ?? "0"));
  return [...new Set([...list.slice(0, NEAR), ...list.filter((version) => past({ version })).slice(0, NEAR), ...ends.slice(0, FAR), ...list.slice(-1)])].sort(compareVersions);
}

/**
 * Where each vulnerable package should go: the lowest published release past every fix that OSV has nothing on; else the
 * one with the fewest flaws left, when it ends at least one. Never one that is malicious, withdrawn or a preview.
 * Map(key -> { to, left, ends, stays, own, latest, latest_ends, sure }); `stays`: the ids of the flaws `to` does not end,
 * `own`: [{ id, title, severity }] of those only `to` has, `latest_ends`: how many the newest release ends. `sure` false when the registry's own list of releases could not be read:
 * then the version is the one the advisories name, a few steps on where that has a flaw of its own, or the newest.
 * `asked` on the map is false when OSV did not answer about them.
 */
export async function chooseTargets(f, findings, latest) {
  const by = new Map();
  for (const x of findings) if (x.eco && x.kind !== "malware") by.set(keyOf(x), [...(by.get(keyOf(x)) ?? []), x]);
  const plan = [...by.entries()].map(([key, list]) => {
    const { component: name, eco, version } = list[0];
    const top = latest.get(`${eco}|${name}`)?.version ?? null;
    return { key, list, need: neededFor(list), newer: top && compareVersions(top, version) > 0 ? top : null, name, eco, version, unfixed: list.filter((x) => !x.fixed).map((x) => x.id) };
  });
  await pool(plan, 24, async (p) => {
    const up = await wayUp(f, p);
    p.sure = up !== null;
    p.tries = up ?? [...new Set([p.need, p.newer].filter(Boolean))];
  });
  const asks = plan.flatMap((p) => p.tries.map((version) => ({ eco: p.eco, name: p.name, version, p })));
  let ids = null;
  try {
    ids = asks.length ? await idsOf(f, asks, asks.map((_, i) => i)) : new Map();
  } catch {
    ids = null;
  }
  for (const p of plan) p.on = new Map();
  asks.forEach((a, i) => a.p.on.set(a.version, ids?.get(i) ?? []));
  /** How many flaws a release has, and how many of the installed one's it ends (one flaw can have several ids). */
  const rate = (p, to, on) => {
    const stay = p.list.filter((x) => on.some((id) => (x.ids ?? [x.id]).includes(id)));
    const known = new Set(p.list.flatMap((x) => x.ids ?? [x.id]));
    const fresh = new Set(on.filter((id) => !known.has(id))).size;
    return { to, left: stay.length + fresh, ends: p.list.length - stay.length, stays: stay.map((x) => x.id), fresh };
  };
  // (what could not be asked about is not recommended, the version the advisories themselves name aside)
  for (const p of plan) p.rated = (ids ? p.tries : [p.need].filter((v) => v && p.tries.includes(v))).filter((v) => !hasMalware(p.on.get(v))).map((v) => (ids ? rate(p, v, p.on.get(v)) : { to: v, left: p.unfixed.length, ends: p.list.length - p.unfixed.length, stays: p.unfixed }));
  // the lowest version past the fixes known here has a flaw of its own: on to where that one ends
  let climb = ids ? plan.filter((p) => !p.sure && p.need && p.rated.find((x) => x.to === p.need)?.left > 0).slice(0, CLIMB.packages).map((p) => ({ p, at: p.need })) : [];
  for (let step = 0; climb.length && step < CLIMB.steps; step++) {
    const here = climb.map(({ p, at }) => ({ eco: p.eco, name: p.name, version: at }));
    const known = await advisories(f, here);
    if (!known) break;
    const next = climb.flatMap(({ p, at }, i) => {
      const fixes = (known.osv.get(i) ?? []).map((v) => fixFor(v, here[i]));
      const to = fixes.length && fixes.every(Boolean) ? fixes.sort(compareVersions).at(-1) : null;
      return to && compareVersions(to, at) > 0 && !(p.newer && compareVersions(to, p.newer) >= 0) ? [{ p, at: to }] : [];
    });
    let still = null;
    try {
      still = next.length ? await idsOf(f, next.map(({ p, at }) => ({ eco: p.eco, name: p.name, version: at })), next.map((_, i) => i)) : null;
    } catch {
      still = null;
    }
    if (!still) break;
    next.forEach(({ p, at }, i) => hasMalware(still.get(i)) || p.rated.splice(-1, 0, rate(p, at, still.get(i) ?? [])));
    climb = next.filter((_, i) => still.get(i)?.length);
  }
  for (const p of plan) {
    const worth = p.rated.filter((x) => x.ends > 0);
    p.best = worth.find((x) => x.left === 0) ?? worth.sort((a, b) => a.left - b.left)[0] ?? { to: null, left: p.list.length, ends: 0 };
  }
  // (what the version to go to has and the installed one has not: read once more, to say how grave it is)
  const odd = plan.filter((p) => p.best.fresh).slice(0, CLIMB.packages);
  const there = odd.map((p) => ({ eco: p.eco, name: p.name, version: p.best.to }));
  const theirs = odd.length ? await advisories(f, there) : null;
  if (theirs) odd.forEach((p, i) => {
    const known = new Set(p.list.flatMap((x) => x.ids ?? [x.id]));
    // (one flaw can have several ids, so it is counted again here)
    const own = packageFindings([there[i]], new Map([[0, (theirs.osv.get(i) ?? []).filter((v) => !notice(v, p.name))]]), [], new Date(0)).filter((x) => !(x.ids ?? [x.id]).some((id) => known.has(id)));
    p.best = { ...p.best, left: p.best.stays.length + own.length, own: own.map(({ id, title, severity }) => ({ id, title, severity })) };
  });
  const out = new Map(plan.map((p) => {
    const { fresh: _, ...best } = p.best;
    return [p.key, { ...best, sure: p.sure, ...(p.newer && !hasMalware(p.on.get(p.newer)) ? { latest: p.newer, ...(ids && p.on.has(p.newer) ? { latest_ends: rate(p, p.newer, p.on.get(p.newer)).ends } : {}) } : {}) }];
  }));
  return Object.assign(out, { asked: ids !== null });
}

/** How many of a package's known flaws its newest release ends: what was asked about it, else what the version to go to ends. */
const endedBy = (p, newest) => (p.latest === newest && p.latest_ends !== undefined ? p.latest_ends : p.to && (!newest || compareVersions(newest, p.to) >= 0) ? p.ends ?? p.flaws.length : 0);

/**
 * The project's own dependencies that have a newer release, security first, then the furthest behind. `packages`: the
 * grouped findings, to mark an update that also ends known flaws.
 */
export function updatesFor(components, latest, packages) {
  const risky = new Map(packages.map((p) => [keyOf(p), p]));
  const by = new Map();
  for (const c of components) {
    if (!c.eco || !c.version || c.direct === false) continue;
    const l = latest.get(`${c.eco}|${c.name}`);
    const how = l ? jump(c.version, l.version) : null;
    if (!how && !c.deprecated) continue;
    const p = risky.get(keyOf(c));
    const x = { name: c.name, version: c.version, eco: c.eco, latest: how ? l.version : null, at: l?.at ?? null, jump: how, flaws: p ? endedBy(p, l?.version) : 0, ...(c.dev === undefined ? {} : { dev: c.dev }), ...(c.deprecated ? { deprecated: c.deprecated } : {}) };
    const had = by.get(`${c.eco}|${c.name}`);
    if (!had || compareVersions(c.version, had.version) < 0) by.set(`${c.eco}|${c.name}`, x);
  }
  const far = { major: 0, minor: 1, patch: 2 };
  return [...by.values()].sort((a, b) => Number(b.flaws > 0) - Number(a.flaws > 0) || Number(!!b.deprecated) - Number(!!a.deprecated) || Number(!!a.dev) - Number(!!b.dev) || (far[a.jump] ?? 3) - (far[b.jump] ?? 3) || a.name.localeCompare(b.name));
}

/**
 * The whole look-up for a list of packages: advisories, exploited flaws, chances, the version to go to and what is
 * behind. `o.maxLatest`: how many packages the registries are asked about (vulnerable ones first). `o.facts`:
 * src/cyber-exploits.mjs exploitFacts, to say which flaws have a public exploit (it reads this file, so it is given).
 */
export async function lookUp(f, components, now, o = {}) {
  const [adv, kev] = await Promise.all([advisories(f, components), kevCatalog(f)]);
  const osv = adv?.osv ?? new Map();
  components = [...components];
  for (const [i, list] of osv) {
    const said = list.filter((v) => notice(v, components[i].name));
    if (!said.length) continue;
    if (!components[i].deprecated) components[i] = { ...components[i], deprecated: String(said[0].summary ?? "no longer looked after").slice(0, 200) };
    osv.set(i, list.filter((v) => !said.includes(v)));
  }
  const first = packageFindings(components, osv, kev.entries, now);
  const chances = exploitChances(f, first.flatMap((x) => x.cves));
  // the worst first, since only so many are asked about
  const facts = o.facts ? await o.facts(f, first.flatMap((x) => x.cves), { max: o.maxFacts ?? 150 }) : { ok: true, by: new Map() };
  const epss = await chances;
  const findings = epss.by.size || facts.by.size ? packageFindings(components, osv, kev.entries, now, epss.by, facts.by) : first;
  const want = new Map();
  for (const x of findings) if (x.eco) want.set(`${x.eco}|${x.component}`, [x.eco, x.component]);
  for (const c of components) if (c.eco && c.version && c.direct !== false) want.set(`${c.eco}|${c.name}`, [c.eco, c.name]);
  const names = [...want.entries()].slice(0, o.maxLatest ?? 250);
  const got = await pool(names, 24, ([, [eco, name]]) => latestOf(f, eco, name));
  const latest = new Map(names.map(([k], i) => [k, got[i]]).filter(([, v]) => v));
  const targets = await chooseTargets(f, findings, latest);
  const packages = byPackage(findings, targets);
  const updates = updatesFor(components, latest, packages);
  // the newest release is where a package that was taken over is malicious first
  const newest = updates.filter((u) => u.latest);
  const bad = newest.length ? await idsOf(f, newest.map((u) => ({ eco: u.eco, name: u.name, version: u.latest })), newest.map((_, i) => i)).catch(() => null) : new Map();
  newest.forEach((u, i) => {
    if (hasMalware(bad?.get(i))) Object.assign(u, { malicious: u.latest, latest: null, jump: null });
  });
  await pool(updates.filter((u) => u.latest && !u.at).slice(0, o.maxDates ?? 60), 24, async (u) => {
    u.at = await publishedAt(f, u.eco, u.name, u.latest);
  });
  return {
    findings, packages, updates,
    sources: { osv: adv !== null, kev: kev.ok, kev_entries: kev.entries.length, kev_date: kev.date, epss: epss.ok, epss_date: epss.date, exploits: facts.ok, advisories: adv?.total ?? 0, unread: adv?.unread ?? 0, versions: latest.size, versions_asked: names.length, versions_left: want.size - names.length, exploits_left: facts.left ?? 0, targets: targets.asked, newest: bad !== null },
    kev: kev.entries,
  };
}

/** What OSV has on each GitHub Action, whatever its version: { ok, by: Map(name in small letters -> advisories) }. */
export async function actionAnswers(f, uses) {
  let ok = true;
  const by = new Map(await pool([...new Set(uses.map((u) => u.name.toLowerCase()))], 12, async (name) => {
    try {
      const r = await f(OSV_QUERY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ package: { ecosystem: "GitHub Actions", name } }) });
      if (!r.ok) ok = false;
      return [name, r.ok ? arr((await r.json())?.vulns) : []];
    } catch {
      ok = false;
      return [name, []];
    }
  }));
  return { ok, by };
}

/**
 * The findings for the GitHub Actions a project's workflows use. OSV keeps their ranges but does not match a version,
 * so it is done here: "v45" moves with every 45.x, so it is as good as the last one, and "v45.0.7" is itself. Pure.
 * @param {{ by: Map<string, object[]> }} answers  actionAnswers
 * @param {{ name: string, version: string, pinned?: boolean }[]} uses
 */
export function actionFindings(answers, uses, kev, now) {
  const comps = [];
  const osv = new Map();
  for (const u of uses) {
    if (comps.some((c) => c.name === u.name && c.version === u.version)) continue;
    const parts = u.version.replace(/^v/, "").split(".");
    const last = u.pinned ? u.version : [...parts, ...["99999", "99999"].slice(parts.length - 1)].join(".");
    const c = { eco: "GitHub Actions", name: u.name, version: u.version, direct: true, dev: false };
    const hit = (answers.by.get(u.name.toLowerCase()) ?? []).filter((v) => rangesFor(v, c).some((r) => compareVersions(last, r.from) >= 0 && (r.fixed ? compareVersions(last, r.fixed) < 0 : r.last ? compareVersions(last, r.last) <= 0 : true)));
    if (hit.length) osv.set(comps.length, hit);
    comps.push(c);
  }
  return packageFindings(comps, osv, kev, now);
}
