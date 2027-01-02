// Cyber Safe's bounds (src/cyber.ts, src/cyber-detect.ts): the public check has no account, and the site it reads is the
// caller's choice, so no input may make it compute for seconds. The texts here took from 2 s to minutes before 2027-01-02
// on a laptop and take milliseconds now; SLOW leaves room for a busy CI machine.
import { beforeEach, describe, expect, it } from "vitest";
import { fromHeadersAndHtml, fromUrls, parseLockfile, siteScan } from "../src/cyber-detect.js";
import { analyze, matchesKev, parseStack, type KevEntry } from "../src/cyber.js";
import { call, resetClock, setup } from "./account-helpers.js";

const SLOW = 2000;
const K = 1024;
const timed = <T>(f: () => T): [T, number] => {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
};
const generator = (html: string) => fromHeadersAndHtml(new Headers(), html, "s").map((x) => `${x.name} ${x.version}`);
const site = (html: string) => siteScan(async (u) => new Response(u === "https://shop.example.co/" ? html : "", { status: 200 }), "shop.example.co", { wait: async () => undefined });
const KEV: KevEntry[] = Array.from({ length: 1600 }, (_, i) => ({ cveID: `CVE-2026-${1000 + i}`, vendorProject: i % 4 ? `Vendor${i}` : "Microsoft", product: i % 4 ? `Thing ${i}` : "Windows", dateAdded: "2026-01-01" }));

beforeEach(() => void resetClock());

describe("Cyber Safe: what a page or a paste holds cannot make it slow", () => {
  it("a page: <meta over and over, a <meta that never ends, <script over and over, 30,000 libraries", async () => {
    for (const html of [`<meta name="generator" `.repeat(40_000), "<meta " + `name="generator" content="`.repeat(40_000), "<meta ".repeat(200_000), `<meta ${"a".repeat(1_400_000)}`]) expect(timed(() => generator(html))[1]).toBeLessThan(SLOW);
    for (const html of ["<script ".repeat(180_000), "<link href=".repeat(130_000), `<script ${"src=\"".repeat(280_000)}`]) {
      const t = performance.now();
      await site(html);
      expect(performance.now() - t).toBeLessThan(SLOW);
    }
    const urls = Array.from({ length: 30_000 }, (_, i) => `https://unpkg.com/a${i}@1.0.${i}/x.js`);
    const [found, ms] = timed(() => fromUrls([...urls, ...urls], "s"));
    expect(found).toHaveLength(30_000);
    expect(ms).toBeLessThan(SLOW);
  });
  it("a paste: one endless line, 80 long ones, # over and over; a requirements.txt of blank lines or open brackets", () => {
    for (const text of ["a1 ".repeat(85_000), Array.from({ length: 80 }, (_, i) => `x${i} ` + "b2 ".repeat(1000)).join("\n"), "#".repeat(250_000) + "\r#", "\r".repeat(250_000), "@".repeat(250_000), "pkg:" + "a".repeat(250_000)]) {
      const [, ms] = timed(() => analyze(parseStack(text).slice(0, 80), new Map(), KEV, new Date("2026-10-13")));
      expect(ms, text.slice(0, 12)).toBeLessThan(SLOW);
    }
    for (const text of ["\n".repeat(200_000), "a[".repeat(200_000), "a[\n".repeat(100_000), "a[\u2028".repeat(100_000), " ".repeat(300_000)]) expect(timed(() => parseLockfile("requirements.txt", text))[1]).toBeLessThan(SLOW);
  });
  it("80 products that each match hundreds of entries", () => {
    const comps = parseStack(Array.from({ length: 80 }, (_, i) => `Microsoft Windows ${i}`).join("\n"));
    const [found, ms] = timed(() => analyze(comps, new Map(), KEV, new Date("2026-10-13")));
    expect(found).toHaveLength(80 * 400);
    expect(ms).toBeLessThan(SLOW);
  });
});

describe("Cyber Safe: and still finds what it found", () => {
  it("the generator, whichever attribute comes first, on any line, after other tags", () => {
    expect(generator('<meta charset="utf-8"><meta name="generator" content="WordPress 6.4.2">')).toEqual(["WordPress 6.4.2"]);
    expect(generator('<meta content="Drupal 10 (https://www.drupal.org)"\n  name="Generator" />')).toEqual(["Drupal Core 10"]);
    expect(generator('<meta name="author" content="WordPress 1.0"><meta name="generator"><meta name="generator" content="Joomla! - Open Source">')).toEqual(["Joomla! ?"]);
    expect(generator('<meta property="og:title" content="generator"><p name="generator" content="WordPress 6.4">')).toEqual([]);
  });
  it("a page's libraries: absolute and relative addresses, an escaped &, single quotes, each once", async () => {
    const r = await site(`<link rel=stylesheet href='https://unpkg.com/bootstrap@5.3.0/x.css?a=1&amp;b=2'><script async src="https://cdn.jsdelivr.net/npm/vue@3.4.1/dist/vue.js"></script><script src="/js/jquery-3.5.1.min.js"></script><script src="/js/jquery-3.5.1.min.js"></script><script src="http://[bad"></script>`);
    expect(r.found.map((x) => `${x.name}@${x.version}`)).toEqual(["bootstrap@5.3.0", "vue@3.4.1", "jquery@3.5.1"]);
  });
  it("requirements.txt and pasted lines with comments", () => {
    const req = "# web\n\n  Django==4.2.1 ; python_version > '3'\nuvicorn[standard] == 0.23.0\nflask>=2\nDjango==4.2.1\n";
    expect(parseLockfile("requirements.txt", req).map((x) => `${x.name}@${x.version}`)).toEqual(["django@4.2.1", "uvicorn@0.23.0"]);
    expect(parseStack("next@14.1.0 # the shop\n# nothing\r\nFortinet FortiOS 7.4.6#edge")).toEqual([
      { eco: "npm", name: "next", version: "14.1.0" },
      { eco: null, name: "Fortinet FortiOS", version: "7.4.6" },
    ]);
    // a lockfile's version that is not a string
    expect(parseStack('{"packages":{"node_modules/a":{"version":5}}}')).toEqual([{ eco: "npm", name: "a", version: "5" }]);
  });
  it("analyze finds exactly the entries matchesKev says", () => {
    const names = ["Microsoft Windows", "Microsoft", "Windows", "Vendor7 Thing 7", "Thing 7", "Vendor7", "Microsoft Exchange Server", "the of"];
    for (const name of names) {
      const c = { eco: null, name, version: "" };
      expect(analyze([c], new Map(), KEV, new Date("2026-10-13")).map((x) => x.id).sort(), name).toEqual(KEV.filter((k) => matchesKev(c, k)).map((k) => k.cveID).sort());
    }
  });
});

describe("Cyber Safe: the public check's caller", () => {
  it("at most 1 MB, and AUTH_LIMIT's budget per network; a missing or failing limiter lets it through", async () => {
    const keys: string[] = [];
    const limited = setup({ AUTH_LIMIT: { async limit(o: { key: string }) { keys.push(o.key); return { success: keys.length < 3 }; } } } as never);
    const ask = (env: typeof limited.env, ip: string, body: unknown = { stack: "  " }) => call(env, "POST", "/api/cyber/check", { body, headers: { "cf-connecting-ip": ip } } as never);
    // nothing to check: answered before any source is asked
    expect((await ask(limited.env, "192.0.2.1")).status).toBe(400);
    expect((await ask(limited.env, "192.0.2.1")).status).toBe(400);
    const refused = await ask(limited.env, "192.0.2.1");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);

    const open = setup();
    expect((await ask(open.env, "192.0.2.1")).status).toBe(400);
    const big = await ask(open.env, "192.0.2.1", { stack: "x".repeat(1100 * K) });
    expect(big.status).toBe(413);
    for (const body of [null, 5, "text", []]) expect((await ask(open.env, "192.0.2.1", body)).status, JSON.stringify(body)).toBe(400);
    const broken = setup({ AUTH_LIMIT: { async limit() { throw new Error("down"); } } } as never);
    expect((await ask(broken.env, "192.0.2.1")).status).toBe(400);
  });
});
