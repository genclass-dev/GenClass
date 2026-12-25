// The limits every GenClass tool keeps on a site it does not run (bin/lib/safeguards.mjs, docs/runtime/SCANNING.md):
// the government exclusion as a table (government-table.ts, the twin of genclass-site's
// scan-worker/test/government.test.ts), private hosts, the strain watch, the pacer and the concurrency limiter, and
// the visual bench's public sites. Pure: no network.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { boundedInt, GOV_DOMAINS, GOV_MESSAGE, isGovernmentHost, isPrivateHost, limiter, normaliseHost, pacer, SKIPPED_GOV, STOP_MESSAGE, strainWatch } from "../../bin/lib/safeguards.mjs";
// @ts-expect-error plain ESM module without types
import { publicSites } from "../../../../bench/visual/corpus.mjs";
import { PASSED, REFUSED } from "./government-table.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

describe("safeguards: the government exclusion (bin/lib/safeguards.mjs, SCANNING.md)", () => {
  it("normalises a host: lower case, no trailing dot, an international name in ASCII, a host or an address", () => {
    expect(normaliseHost("WWW.Example.CA.")).toBe("www.example.ca");
    expect(normaliseHost("https://Shop.Example.com:8443/a?b=1")).toBe("shop.example.com");
    expect(normaliseHost("bücher.de")).toBe("xn--bcher-kva.de");
    expect(normaliseHost("")).toBe("");
    expect(normaliseHost("http://")).toBe("");
  });

  it.each(REFUSED)("refuses %s", (h) => expect(isGovernmentHost(h)).toBe(true));
  it.each(PASSED)("passes %s", (h) => expect(isGovernmentHost(h)).toBe(false));

  it("reads the host of a whole address too", () => {
    for (const u of ["https://www.irs.gov/forms", "http://user@canada.ca:8443/x", "https://x.go.jp/"]) expect(isGovernmentHost(u), u).toBe(true);
    for (const u of ["https://shopify.ca/", "https://shop.go.co/cart", "not a url at all"]) expect(isGovernmentHost(u), u).toBe(false);
  });

  it("keeps the curated list as plain lower-case names, and the refusal in plain words", () => {
    for (const d of GOV_DOMAINS) {
      expect(d, d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      expect(isGovernmentHost(d) && isGovernmentHost(`www.${d}`), d).toBe(true);
    }
    expect(new Set(GOV_DOMAINS).size).toBe(GOV_DOMAINS.length);
    expect(GOV_MESSAGE).toBe("GenClass does not check government websites.");
    expect(STOP_MESSAGE).toBe("Stopped early: the site started to slow down or asked us to wait.");
  });
});

describe("safeguards: a site on this machine or its network (isPrivateHost)", () => {
  it("localhost, loopback, *.localhost, *.test, private ranges and single labels; a public name never", () => {
    for (const h of ["localhost", "http://localhost:5173/", "127.0.0.1", "http://[::1]:8080/", "app.localhost", "shop.test", "10.0.0.2", "192.168.1.4", "172.20.0.1", "intranet", "dev.local", "[fd00::1]"]) expect(isPrivateHost(h), h).toBe(true);
    for (const h of ["example.com", "https://shop.example/", "172.32.0.1", "8.8.8.8", "test.com", "localhost.example.com"]) expect(isPrivateHost(h), h).toBe(false);
    // nothing readable is no host at all: never taken for this machine (which would lift the gap and the strain stop)
    for (const h of ["", "   ", null, undefined, "http://"]) expect(isPrivateHost(h), String(h)).toBe(false);
  });
});

describe("safeguards: when a site shows strain (strainWatch)", () => {
  it("a healthy site never stops it", () => {
    const w = strainWatch();
    for (const ms of [300, 900, 800, 1200, 400]) expect(w.record({ status: 200, ms })).toBe(false);
    expect(w.record({ status: 404, ms: 100 })).toBe(false);
    expect(w.stopped).toBe(false);
  });

  it("stops on 429, 503, a Retry-After header, two timeouts in a row, or an answer over 3 times the first and over 5 s", () => {
    const after = (calls: Record<string, unknown>[]) => {
      const w = strainWatch();
      for (const c of calls) w.record(c);
      return w.reason;
    };
    expect(after([{ status: 200, ms: 100 }, { status: 429, ms: 50 }])).toBe("busy");
    expect(after([{ status: 503, ms: 50 }])).toBe("busy");
    expect(after([{ status: 301, retryAfter: "120", ms: 50 }])).toBe("wait");
    expect(after([{ timedOut: true }, { timedOut: true }])).toBe("timeouts");
    // a timeout, an answer, a timeout: not in a row
    expect(after([{ timedOut: true }, { status: 200, ms: 10 }, { timedOut: true }])).toBeNull();
    expect(after([{ status: 200, ms: 1500 }, { status: 200, ms: 5200 }])).toBe("slow");
    // much slower but under 5 s, or over 5 s but not 3 times the first: still fine
    expect(after([{ status: 200, ms: 100 }, { status: 200, ms: 4900 }])).toBeNull();
    expect(after([{ status: 200, ms: 2000 }, { status: 200, ms: 5500 }])).toBeNull();
  });

  it("takes its baseline from the first document answer: never a redirect, never a request marked doc: false", () => {
    const after = (calls: Record<string, unknown>[]) => {
      const w = strainWatch();
      for (const c of calls) w.record(c);
      return w.reason;
    };
    // a 20 ms 301 first: the 1.8 s home page is the baseline, so a 5.2 s answer is not 3 times slower
    expect(after([{ status: 301, ms: 20 }, { status: 200, ms: 1800 }, { status: 200, ms: 5200 }])).toBeNull();
    // a fast robots.txt marked as a side request does not set it either
    expect(after([{ status: 404, ms: 30, doc: false }, { status: 200, ms: 1800 }, { status: 200, ms: 5300 }])).toBeNull();
    // once the home page set it, a side request can still be the slow one
    expect(after([{ status: 200, ms: 1000 }, { status: 200, ms: 6000, doc: false }])).toBe("slow");
  });

  it("stays stopped", () => {
    const w = strainWatch();
    w.record({ status: 429 });
    expect(w.record({ status: 200, ms: 10 })).toBe(true);
    expect(w.reason).toBe("busy");
  });
});

describe("safeguards: the pacer and the limiter", () => {
  it("spends a budget, then refuses", () => {
    const p = pacer({ budget: 2, gapMs: 0, now: () => 0, wait: async () => undefined });
    expect([p.take(), p.take(), p.take()]).toEqual([true, true, false]);
    expect(p.used).toBe(2);
  });

  it("keeps the gap between two starts on one host, reserved before the wait; other hosts do not wait", async () => {
    let t = 1000;
    const waits: number[] = [];
    const p = pacer({ budget: 10, gapMs: 200, now: () => t, wait: async (ms: number) => void waits.push(ms) });
    await Promise.all([p.turn("a.example"), p.turn("a.example"), p.turn("a.example"), p.turn("b.example")]);
    expect(waits).toEqual([200, 400]);
    t += 1000;
    await p.turn("a.example");
    expect(waits).toEqual([200, 400]);
  });

  it("runs at most `limit` tasks at once, in the order asked, and passes results and errors through", async () => {
    const run = limiter(2);
    let active = 0;
    let most = 0;
    const order: number[] = [];
    const task = (i: number) => async () => {
      order.push(i);
      active++;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (i === 3) throw new Error("three");
      return i * 10;
    };
    const got = await Promise.allSettled([0, 1, 2, 3, 4].map((i) => run(task(i))));
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(got.map((g) => (g.status === "fulfilled" ? g.value : (g.reason as Error).message))).toEqual([0, 10, 20, "three", 40]);
  });

  it("reads a whole number from a flag or a setting within bounds", () => {
    expect(boundedInt(undefined, 5, 1, 10)).toBe(5);
    expect(boundedInt("", 5, 1, 10)).toBe(5);
    expect(boundedInt("abc", 5, 1, 10)).toBe(5);
    expect(boundedInt("7", 5, 1, 10)).toBe(7);
    expect(boundedInt(70, 5, 1, 10)).toBe(10);
    expect(boundedInt("-3", 5, 0, 10)).toBe(0);
  });
});

describe("safeguards: the visual bench never loads a government site (bench/visual/sites.json, corpus.mjs)", () => {
  it("no listed public site is a government one", () => {
    const sites = JSON.parse(readFileSync(join(REPO, "bench", "visual", "sites.json"), "utf8")).sites as { id: string; url: string; category: string }[];
    expect(sites.length).toBe(35);
    for (const s of sites) {
      expect(isGovernmentHost(s.url), s.url).toBe(false);
      expect(s.category).not.toBe("government");
    }
  });

  it("an entry added back is skipped and counted", () => {
    const said: string[] = [];
    const kept = publicSites([{ id: "a", url: "https://www.gov.uk/" }, { id: "b", url: "https://github.com/" }, { id: "c", url: "https://www.canada.ca/en.html" }], (m: string) => said.push(m));
    expect(kept.map((s: { id: string }) => s.id)).toEqual(["b"]);
    expect(said).toEqual([`${SKIPPED_GOV}: 2`]);
  });
});
