// genclass_scan never checks a government website (docs/runtime/SCANNING.md section 3): src/government.ts, the runtime's
// rule copied by `npm run sync -w @genclass/mcp`, against the runtime's refused/passed table
// (packages/runtime/test/install/government-table.ts, the twin of genclass-site's scan-worker/test/government.test.ts);
// the copy answers as the runtime's own rule does; and runScan refuses a government URL before it runs anything.
// The limit arguments (maxLoads, concurrency, delay) reach the CLI as flags only when given.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { isGovernmentHost as runtimeRule, isPrivateHost as runtimePrivate } from "../../runtime/bin/lib/safeguards.mjs";
import { PASSED, REFUSED } from "../../runtime/test/install/government-table.js";
import { GOV_MESSAGE, GOV_DOMAINS, isGovernmentHost, isPrivateHost } from "../src/government.js";
import { runScan, scanArgs, type Runner } from "../src/scan.js";
import { TOOLS } from "../src/tools.js";

/** A project folder whose @genclass/runtime has `scan` and the scan's safeguards: its bin runs, without npx. */
const root = mkdtempSync(join(tmpdir(), "gc-mcp-gov-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const lib = join(root, "node_modules", "@genclass", "runtime", "bin", "lib");
mkdirSync(lib, { recursive: true });
for (const f of [join(lib, "..", "genclass-runtime.mjs"), join(lib, "scan.mjs"), join(lib, "safeguards.mjs")]) writeFileSync(f, "");

describe("genclass_scan: the government rule's copy (src/government.ts)", () => {
  it.each(REFUSED)("refuses %s", (h) => expect(isGovernmentHost(h)).toBe(true));
  it.each(PASSED)("passes %s", (h) => expect(isGovernmentHost(h)).toBe(false));

  it("answers as the runtime's rule does, on the table, the curated list and whole addresses", () => {
    const hosts = [...REFUSED, ...PASSED, ...GOV_DOMAINS, ...GOV_DOMAINS.map((d) => `www.${d}`), "https://www.canada.ca/en.html", "http://localhost:5173/", "https://shop.example.com/cart"];
    for (const h of hosts) expect(isGovernmentHost(h), h).toBe(runtimeRule(h));
    expect(GOV_MESSAGE).toBe("GenClass does not check government websites.");
  });

  it("carries the runtime's isPrivateHost too (which says when a runtime without the scan's safeguards may run)", () => {
    const hosts = ["localhost", "http://localhost:5173/", "127.0.0.1", "http://[::1]:8080/", "app.localhost", "shop.test", "10.0.0.2", "192.168.1.4", "172.20.0.1", "100.64.0.1", "intranet", "dev.local", "[fd00::1]", "example.com", "https://shop.example/", "172.32.0.1", "8.8.8.8", "", "not a host"];
    for (const h of hosts) expect(isPrivateHost(h), h).toBe(runtimePrivate(h));
    expect(isPrivateHost("http://localhost:5173/")).toBe(true);
    expect(isPrivateHost("https://example.com/")).toBe(false);
  });
});

describe("genclass_scan: a government URL is refused before anything runs", () => {
  it("the runner is never called, local or hosted, and the answer is the plain sentence", async () => {
    let calls = 0;
    const run: Runner = async () => {
      calls++;
      return { code: 0, stdout: "{}", stderr: "" };
    };
    for (const url of ["https://www.canada.ca/en.html", "canada.ca", "foo.gov", "https://bar.gov.uk/x", "toronto.ca", "x.gouv.qc.ca"]) {
      for (const hosted of [false, true]) {
        const r = await runScan({ url, hosted }, root, run);
        expect(r, url).toEqual({ text: "GenClass does not check government websites.", isError: true });
      }
    }
    expect(calls).toBe(0);
    // an ordinary .ca site runs (with a runtime that has the scan's safeguards: src/scan.ts)
    await runScan({ url: "https://shopify.ca/" }, root, run);
    expect(calls).toBe(1);
  });

  it("the tool's description says so", () => {
    expect(TOOLS.find((t) => t.name === "genclass_scan")!.description).toContain("GenClass does not check government websites");
  });
});

describe("genclass_scan: maxLoads, concurrency and delay (the runtime's scan limit flags)", () => {
  it("are listed with their bounds, and say they need a runtime with those flags", () => {
    const props = (TOOLS.find((t) => t.name === "genclass_scan")!.inputSchema as { properties: Record<string, { type: string; minimum: number; maximum: number; description: string }> }).properties;
    expect(props.maxLoads).toMatchObject({ type: "integer", minimum: 1, maximum: 20 });
    expect(props.concurrency).toMatchObject({ type: "integer", minimum: 1, maximum: 4 });
    expect(props.delay).toMatchObject({ type: "number", minimum: 0, maximum: 60 });
    for (const k of ["maxLoads", "concurrency", "delay"]) expect(props[k]!.description).toContain("needs a runtime with the scan limit flags");
  });

  it("reach the CLI as flags only when given", async () => {
    expect(scanArgs("https://shop.example/", {})).not.toEqual(expect.arrayContaining(["--max-loads"]));
    const seen: string[][] = [];
    const run: Runner = async (_c, args) => (seen.push(args), { code: 2, stdout: "", stderr: "x" });
    await runScan({ url: "https://shop.example/" }, root, run);
    await runScan({ url: "https://shop.example/", maxLoads: 2, concurrency: 2, delay: 0.5 }, root, run);
    expect(seen[0]!.some((a) => /^--(max-loads|concurrency|delay)$/.test(a))).toBe(false);
    const tail = seen[1]!.slice(seen[1]!.indexOf("--local"));
    expect(tail).toEqual(["--local", "--max-loads", "2", "--concurrency", "2", "--delay", "0.5"]);
  });

  it("a value out of bounds is an error, and nothing runs", async () => {
    let calls = 0;
    const run: Runner = async () => (calls++, { code: 0, stdout: "", stderr: "" });
    for (const bad of [{ maxLoads: 0 }, { maxLoads: 2.5 }, { concurrency: 9 }, { delay: -1 }, { delay: "1" }]) {
      const r = await runScan({ url: "https://shop.example/", ...bad }, root, run);
      expect(r.isError, JSON.stringify(bad)).toBe(true);
      expect(r.text).toMatch(/must be a (whole )?number from/);
    }
    expect(calls).toBe(0);
  });
});
