import { describe, expect, it } from "vitest";
import { analyze, check, matchesKev, parseStack, pinned, routeCyber, type KevEntry, type OsvVuln } from "../src/cyber.js";
import { cyberPublicPage } from "../src/cyber-ui.js";

const NOW = new Date("2026-12-07T12:00:00Z");
const KEV: KevEntry[] = [
  { cveID: "CVE-2021-44228", vendorProject: "Apache", product: "Log4j2", vulnerabilityName: "Apache Log4j2 RCE", dateAdded: "2021-12-10", requiredAction: "Apply updates per vendor instructions.", knownRansomwareCampaignUse: "Known" },
  { cveID: "CVE-2026-0001", vendorProject: "Fortinet", product: "FortiOS", vulnerabilityName: "FortiOS SSL-VPN overflow", dateAdded: "2026-12-01" },
  { cveID: "CVE-2026-0002", vendorProject: "Microsoft", product: "Windows", dateAdded: "2026-12-02" },
];
const LOG4J: OsvVuln = { id: "GHSA-jfh8-c2jp-5v3q", summary: "Remote code injection in Log4j", published: "2021-12-10T00:00:00Z", aliases: ["CVE-2021-44228"], database_specific: { severity: "CRITICAL" }, affected: [{ package: { name: "org.apache.logging.log4j:log4j-core", ecosystem: "Maven" }, ranges: [{ events: [{ introduced: "2.0" }, { fixed: "2.15.0" }] }] }] };
const FRESH: OsvVuln = { id: "GHSA-aaaa-bbbb-cccc", summary: "Middleware bypass", published: "2026-12-07T02:00:00Z", aliases: ["CVE-2026-9999"], database_specific: { severity: "HIGH" }, affected: [{ package: { name: "next", ecosystem: "npm" }, ranges: [{ events: [{ fixed: "15.9.1" }] }] }] };

describe("Cyber Safe: parsing a stack", () => {
  it("reads package.json pins, lockfiles, SBOM purls and product lines", () => {
    expect(pinned("^14.1.0")).toBe("14.1.0");
    expect(pinned("latest")).toBe("");
    expect(parseStack(JSON.stringify({ dependencies: { next: "^14.1.0", react: "latest" } }))).toEqual([{ eco: "npm", name: "next", version: "14.1.0" }]);
    expect(parseStack(JSON.stringify({ packages: { "": { version: "1.0.0" }, "node_modules/@scope/a/node_modules/b": { version: "2.0.0" } } }))).toEqual([{ eco: "npm", name: "b", version: "2.0.0" }]);
    expect(parseStack(JSON.stringify({ bomFormat: "CycloneDX", components: [{ purl: "pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1" }, { purl: "pkg:pypi/django@3.2.0" }] }))).toEqual([
      { eco: "Maven", name: "org.apache.logging.log4j:log4j-core", version: "2.14.1" },
      { eco: "PyPI", name: "django", version: "3.2.0" },
    ]);
    expect(parseStack("next@14.1.0\npypi:requests==2.19.0\n# comment\nFortinet FortiOS 7.4.6\nIvanti Connect Secure")).toEqual([
      { eco: "npm", name: "next", version: "14.1.0" },
      { eco: "PyPI", name: "requests", version: "2.19.0" },
      { eco: null, name: "Fortinet FortiOS", version: "7.4.6" },
      { eco: null, name: "Ivanti Connect Secure", version: "" },
    ]);
  });
});

describe("Cyber Safe: matching and ranking", () => {
  it("matches products by vendor and product words, not vendor alone", () => {
    expect(matchesKev({ eco: null, name: "Fortinet FortiOS", version: "7.4.6" }, KEV[1]!)).toBe(true);
    expect(matchesKev({ eco: null, name: "Microsoft Exchange Server", version: "" }, KEV[2]!)).toBe(false);
    expect(matchesKev({ eco: null, name: "Fortinet FortiGate", version: "" }, KEV[1]!)).toBe(false);
  });

  it("marks an OSV advisory whose CVE is in KEV as exploited and ranks it first", () => {
    const comps = parseStack("pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1\nnext@15.9.0\nFortinet FortiOS 7.4.6");
    const f = analyze(comps, new Map([[0, [LOG4J]], [1, [FRESH]]]), KEV, NOW);
    expect(f.map((x) => [x.component, x.kind, x.band])).toEqual([
      ["org.apache.logging.log4j:log4j-core", "exploited", "Act now"],
      ["Fortinet FortiOS", "exploited", "Act now"],
      ["next", "patch-drop", "This week"],
    ]);
    expect(f[0]!.fixed).toBe("2.15.0");
    expect(f[0]!.steps[0]).toBe("Apply updates per vendor instructions.");
    expect(f[2]!.window).toContain("10 h ago");
    expect(analyze(comps, new Map([[0, [LOG4J]], [1, [FRESH]]]), KEV, NOW)).toEqual(f);
  });
});

describe("Cyber Safe: the check and its routes", () => {
  const fake = (osvOk = true) => async (u: string): Promise<Response> => {
    if (u.includes("cisa.gov")) return new Response(JSON.stringify({ vulnerabilities: KEV }));
    if (u.endsWith("/querybatch")) return osvOk ? new Response(JSON.stringify({ results: [{ vulns: [{ id: LOG4J.id }] }] })) : new Response("down", { status: 503 });
    return new Response(JSON.stringify(LOG4J));
  };

  it("checks a stack end to end, and says which source it could not reach", async () => {
    const comps = parseStack("pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1");
    const r = await check(fake(), comps, NOW);
    expect(r.findings[0]!.cves).toEqual(["CVE-2021-44228"]);
    expect(r.bands["Act now"]).toBe(1);
    const down = await check(fake(false), comps, NOW);
    expect(down.sources).toEqual({ osv: false, kev: true, kev_entries: 3 });
    expect(down.findings).toEqual([]);
  });

  it("serves the public check without an account and refuses an empty stack", async () => {
    const post = (stack: string) => new Request("https://genclass.dev/api/cyber/check", { method: "POST", body: JSON.stringify({ stack }) });
    const ok = await routeCyber(null, post("pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1"), "/api/cyber/check", fake());
    expect(ok!.status).toBe(200);
    expect(((await ok!.json()) as { findings: unknown[] }).findings).toHaveLength(1);
    expect((await routeCyber(null, post("   "), "/api/cyber/check", fake()))!.status).toBe(400);
    expect(await routeCyber(null, post("x"), "/api/other", fake())).toBeNull();
  });

  it("renders the public page with its nonce and no inline handlers", () => {
    const html = cyberPublicPage("abc123");
    expect(html).toContain('<script nonce="abc123">');
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(html).toContain('data-cyber="/api/cyber/check"');
  });
});
