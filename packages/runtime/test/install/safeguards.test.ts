// The limits every GenClass tool keeps on a site it does not run (bin/lib/safeguards.mjs, docs/runtime/SCANNING.md):
// the government exclusion as a table, the strain watch, the pacer and the concurrency limiter. Pure: no network.

import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { boundedInt, GOV_DOMAINS, GOV_MESSAGE, isGovernmentHost, limiter, normaliseHost, pacer, STOP_MESSAGE, strainWatch } from "../../bin/lib/safeguards.mjs";

describe("safeguards: the government exclusion (bin/lib/safeguards.mjs, SCANNING.md)", () => {
  it("normalises a host: lower case, no trailing dot, an international name in ASCII, a host or an address", () => {
    expect(normaliseHost("WWW.Example.CA.")).toBe("www.example.ca");
    expect(normaliseHost("https://Shop.Example.com:8443/a?b=1")).toBe("shop.example.com");
    expect(normaliseHost("bücher.de")).toBe("xn--bcher-kva.de");
    expect(normaliseHost("")).toBe("");
    expect(normaliseHost("http://")).toBe("");
  });

  const refused = [
    // the cases the rule was written for
    "canada.ca", "cyber.gc.ca", "www.ontario.ca", "foo.gov", "bar.gov.uk", "x.gouv.qc.ca", "y.gov.bc.ca", "toronto.ca",
    // government top-level domains
    "nasa.gov", "army.mil", "who.int", "FOO.GOV.", "https://www.irs.gov/forms",
    // a government label before a country code
    "gov.uk", "www.gouv.fr", "sat.gob.mx", "ird.govt.nz", "mofa.go.jp", "bmi.gv.at", "gc.ca", "presidencia.gov.co", "ejercito.mil.co", "nsw.gov.au", "india.gov.in",
    // Canadian provincial namespaces, every province and territory
    ...["ab", "bc", "mb", "nb", "nl", "ns", "nt", "nu", "on", "pe", "qc", "sk", "yk"].map((p) => `www.gov.${p}.ca`),
    "www.mern.gouv.qc.ca",
    // US locality namespaces
    "state.tx.us", "www.ci.seattle.wa.us", "co.fairfax.va.us",
    // the curated list, and a name under one of them
    "elections.ca", "www.canada.ca", "assnat.qc.ca", "ville.montreal.qc.ca", "spvm.qc.ca", "europa.eu", "ec.europa.eu", "www.nhs.uk", "bund.de", "admin.ch", "x.nic.in",
    // an international name in its Unicode form under a government namespace
    "bücher.gov.uk",
  ];
  const passed = [
    "shopify.ca", "cbc.ca", "rbc.com", "example.ca", "gov-tech.com", "government.ca", "govern.ca", "gov.com", "my.gov.com",
    "notcanada.ca", "mytoronto.ca", "toronto.ca.example.com", "canada.ca.evil.com", "polarparts.ca", "www.shopify.com",
    "gov.example.com", "example.org", "go.com", "go.io", "links.go.ai", "gc.co", "gv.tv",
    "ma.us", "example.us", "nyc.us",
    "8.8.8.8", "[2606:4700::1111]", "", "not a host",
  ];
  it.each(refused)("refuses %s", (h) => expect(isGovernmentHost(h)).toBe(true));
  it.each(passed)("passes %s", (h) => expect(isGovernmentHost(h)).toBe(false));

  it("keeps the curated list as plain lower-case names, and the refusal in plain words", () => {
    for (const d of GOV_DOMAINS) expect(d, d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    expect(new Set(GOV_DOMAINS).size).toBe(GOV_DOMAINS.length);
    expect(GOV_MESSAGE).toBe("GenClass does not check government websites.");
    expect(STOP_MESSAGE).toBe("Stopped early: the site started to slow down or asked us to wait.");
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
