// Cyber Safe's site detection against a few public open-source project sites (not customers). Needs the network:
// CYBER_LIVE=1 npx vitest run test/cyber-sites.live.test.ts
import { describe, expect, it } from "vitest";
import { scanSite } from "../src/cyber-detect.js";

const SITES = ["nextjs.org", "react.dev", "jquery.com", "getbootstrap.com", "wordpress.org", "genclass.dev"];

describe.skipIf(process.env.CYBER_LIVE !== "1")("Cyber Safe detection on public sites", () => {
  it("finds something on most of them", async () => {
    let hits = 0;
    for (const s of SITES) {
      const found = await scanSite((u, i) => fetch(u, i), s);
      if (found.length) hits++;
      console.log(s.padEnd(18), found.map((x) => `${x.name}@${x.version}`).join(", ") || "(nothing)");
    }
    expect(hits).toBeGreaterThan(SITES.length / 2);
  }, 120_000);
});
