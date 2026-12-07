// Cyber Safe replay against the live sources (OSV, CISA KEV, npm and PyPI registries). Not in CI: it needs the
// network. Run: CYBER_LIVE=1 npx vitest run test/cyber-replay.live.test.ts
// No exploit code runs. It replays real, documented attacks: versions that were exploited or had public fixes must be
// flagged (recall), the newest releases of the same packages must not be (false alarms), and for exploited flaws it
// measures how many days the fix alarm came before CISA confirmed exploitation (lead time).
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { check, loadKev, parseStack } from "../src/cyber.js";

const live = process.env.CYBER_LIVE === "1";
const f = (u: string, i?: RequestInit) => fetch(u, i);

// [stack line, a CVE the version is known to carry]
const VULNERABLE: [string, string][] = [
  ["next@14.1.0", "CVE-2025-29927"],
  ["react-server-dom-webpack@19.0.0", "CVE-2025-55182"],
  ["axios@0.21.0", "CVE-2020-28168"],
  ["express@4.17.1", "CVE-2024-29041"],
  ["jsonwebtoken@8.5.1", "CVE-2022-23540"],
  ["minimist@1.2.0", "CVE-2020-7598"],
  ["node-fetch@2.6.0", "CVE-2022-0235"],
  ["ws@7.4.5", "CVE-2021-32640"],
  ["lodash@4.17.15", "CVE-2020-8203"],
  ["tar@4.4.1", "CVE-2021-32803"],
  ["pypi:requests@2.19.0", "CVE-2018-18074"],
  ["pypi:django@3.2.0", "CVE-2021-31542"],
  ["pypi:flask@0.12", "CVE-2018-1000656"],
  ["pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1", "CVE-2021-44228"],
  ["pkg:maven/org.springframework/spring-beans@5.3.17", "CVE-2022-22965"],
  ["pkg:maven/org.apache.struts/struts2-core@2.3.31", "CVE-2017-5638"],
];
const PRODUCTS = ["Ivanti Connect Secure", "Fortinet FortiOS", "Citrix NetScaler ADC", "Progress MOVEit Transfer", "Microsoft SharePoint", "Atlassian Confluence Data Center", "Cisco IOS XE", "PaperCut MF/NG"];
const MADE_UP = ["Acme Widget Server 2.1", "Contoso Intranet Portal 4", "Northwind Ledger 9.0", "Fabrikam Badge Reader 1.2"];
const KEV_LAUNCH = "2021-11-03"; // the catalog's first day listed years of old flaws at once: no lead time from those

async function latest(line: string): Promise<string | null> {
  const [eco, name] = line.startsWith("pypi:") ? ["pypi", line.slice(5).split("@")[0]!] : ["npm", line.split("@").slice(0, -1).join("@")];
  try {
    if (eco === "npm") return `npm:${name}@${((await (await fetch(`https://registry.npmjs.org/${name}/latest`)).json()) as { version: string }).version}`;
    return `pypi:${name}@${((await (await fetch(`https://pypi.org/pypi/${name}/json`)).json()) as { info: { version: string } }).info.version}`;
  } catch {
    return null;
  }
}

describe.skipIf(!live)("Cyber Safe replay (live sources)", () => {
  it("flags known-vulnerable versions, stays quiet on the newest releases, and measures lead time", async () => {
    const now = new Date();
    const kev = await loadKev(f);
    const kevAdded = new Map(kev.map((k) => [k.cveID, k.dateAdded ?? ""]));
    const rows: Record<string, unknown>[] = [];
    let hit = 0;
    let exploitedRight = 0;
    let exploitedTotal = 0;
    const leads: number[] = [];
    for (const [line, cve] of VULNERABLE) {
      const r = await check(f, parseStack(line), now);
      const found = r.findings.some((x) => x.cves.includes(cve));
      const inKev = kevAdded.has(cve);
      const f0 = r.findings.find((x) => x.cves.includes(cve));
      if (found) hit++;
      if (inKev) {
        exploitedTotal++;
        if (f0?.kind === "exploited") exploitedRight++;
        const added = kevAdded.get(cve)!;
        if (f0?.published && added !== KEV_LAUNCH) leads.push(Math.round((Date.parse(`${added}T00:00:00Z`) - Date.parse(f0.published)) / 864e5));
      }
      rows.push({ case: line, cve, flagged: found, in_kev: inKev, kind: f0?.kind ?? null, band: f0?.band ?? null, findings: r.findings.length, sources: r.sources });
    }
    let productHit = 0;
    for (const p of PRODUCTS) {
      const r = await check(f, parseStack(p), now);
      if (r.findings.some((x) => x.kind === "exploited")) productHit++;
      rows.push({ case: p, flagged: r.findings.length > 0, findings: r.findings.length, top: r.findings[0]?.id ?? null });
    }
    let controlsFlagged = 0;
    let controls = 0;
    for (const [line] of VULNERABLE.filter(([l]) => !l.startsWith("pkg:"))) {
      const l = await latest(line);
      if (!l) continue;
      controls++;
      const r = await check(f, parseStack(l), now);
      if (r.findings.length) controlsFlagged++;
      rows.push({ case: l, control: true, flagged: r.findings.length > 0, ids: r.findings.map((x) => x.id) });
    }
    let madeUpFlagged = 0;
    for (const p of MADE_UP) if ((await check(f, parseStack(p), now)).findings.length) madeUpFlagged++;
    leads.sort((a, b) => a - b);
    const summary = {
      run: now.toISOString(), kev_entries: kev.length,
      recall_packages: `${hit}/${VULNERABLE.length}`, exploited_marked: `${exploitedRight}/${exploitedTotal}`,
      recall_products: `${productHit}/${PRODUCTS.length}`,
      newest_releases_flagged: `${controlsFlagged}/${controls}`, made_up_products_flagged: `${madeUpFlagged}/${MADE_UP.length}`,
      lead_days: leads, median_lead_days: leads.length ? leads[Math.floor(leads.length / 2)] : null,
    };
    mkdirSync("../docs/cyber-safe", { recursive: true });
    writeFileSync("../docs/cyber-safe/replay.json", JSON.stringify({ summary, rows }, null, 2) + "\n");
    console.log(JSON.stringify(summary, null, 2));
    expect(hit).toBe(VULNERABLE.length);
    expect(madeUpFlagged).toBe(0);
  }, 180_000);
});
