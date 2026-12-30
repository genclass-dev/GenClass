// Facts measured from a live site (src/suggest/site.mjs), against a stand-in site and stand-in DNS: no network.
import { describe, expect, it, vi } from "vitest";
import { runChecks } from "../src/suggest/checks.mjs";
import { AI_CRAWLERS, collectSiteFacts, emptySiteFacts, isPublicHost, parseHtml, parseRobots, robotsBlocks, scriptSources, SCRIPT_LIMITS, SITE_BOUNDS, SITE_LIMITS } from "../src/suggest/site.mjs";
import { fakeKeys, jwt, pieceOf, scramble } from "./keys-fixture.js";

type Page = { status?: number; headers?: Record<string, string>; body?: string };

/** A stand-in for the internet: a map from address to answer. An address that is not listed fails like a dead host. */
function fakeWeb(pages: Record<string, Page | (() => Promise<Response>)>) {
  const calls: { url: string; method: string; redirect: string | undefined; agent: string | null }[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", redirect: init?.redirect, agent: new Headers(init?.headers as HeadersInit).get("user-agent") });
    const p = pages[url];
    if (!p) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    if (typeof p === "function") return p();
    return new Response(p.status && p.status >= 300 && p.status < 400 ? null : (p.body ?? ""), { status: p.status ?? 200, headers: p.headers ?? { "content-type": "text/html; charset=utf-8" } });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const dnsOf = (o: { mx?: unknown[] | Error; txt?: Record<string, string[][] | Error> } = {}) => ({
  resolveMx: async (_host: string) => {
    if (o.mx instanceof Error) throw o.mx;
    return o.mx ?? [];
  },
  resolveTxt: async (host: string) => {
    const v = o.txt?.[host];
    if (v instanceof Error) throw v;
    if (!v) throw Object.assign(new Error("no data"), { code: "ENODATA" });
    return v;
  },
});
const redirect = (to: string, status = 301): Page => ({ status, headers: { location: to } });
const text = (body: string, type = "text/plain"): Page => ({ body, headers: { "content-type": type } });

const GOOD_HOME = `<!doctype html>
<html lang="en-CA">
<head>
  <meta charset="utf-8">
  <title>Polar Parts &amp; Co: snowmobile parts shipped across Canada</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <META NAME='description' CONTENT='Belts, skis and carbides for every sled. Orders before noon ship the same day &quot;from Waterloo&quot;.'>
  <link rel="canonical" href="/">
  <link rel="icon" href="/icon.png">
  <meta property="og:title" content="Polar Parts">
  <meta content="Parts for every sled" property="og:description">
  <meta property="og:image" content="/og.png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="generator" content="Astro v5.1.0">
  <script type="application/ld+json">{"@type":"Store"}</script>
  <script src="/app.js"></script>
  <style>.x{color:red}</style>
</head>
<body>
  <h1>Parts for <em>every</em> sled</h1>
  <p>${"Drive belts, skis, carbides and more, in stock and ready to ship. ".repeat(6)}</p>
  <p>From $29 a set. <a href="/pricing">See pricing</a></p>
  <noscript>Turn JavaScript on.</noscript>
  <script>window.hidden = "this is not page text";</script>
</body>
</html>`;

const SPA_HOME = `<!doctype html><html><head><meta charset="utf-8"><title>Vite + React</title><script type="module" src="/assets/index.js"></script><script>window.STRIPE="pk_test_51Abcdefghijklmnop"</script></head><body><div id="root"></div></body></html>`;

describe("genclass suggest: a well-made site (src/suggest/site.mjs)", () => {
  const web = () =>
    fakeWeb({
      "https://polarparts.example/": { body: GOOD_HOME, headers: { "content-type": "text/html; charset=utf-8", "strict-transport-security": "max-age=31536000" } },
      "http://polarparts.example/": redirect("https://polarparts.example/"),
      "https://www.polarparts.example/": redirect("https://polarparts.example/"),
      "https://polarparts.example/robots.txt": text("User-agent: *\nDisallow: /admin\n\nSitemap: https://polarparts.example/sitemap.xml\n"),
      "https://polarparts.example/sitemap.xml": text('<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://polarparts.example/</loc></url><url><loc>https://polarparts.example/pricing</loc></url></urlset>', "application/xml"),
      "https://polarparts.example/llms.txt": text("# Polar Parts\n"),
      "https://polarparts.example/app.js": text('console.log("hello")', "text/javascript"),
      "https://polarparts.example/genclass-check-404-b7f3k9q2x": { status: 404, body: "<h1>Not found</h1>" },
    });

  it("every fact is read, with one GET per address, never followed by fetch itself, under the CLI's own name", async () => {
    const w = web();
    const dns = dnsOf({ mx: [{ exchange: "mx.polarparts.example", priority: 10 }], txt: { "polarparts.example": [["v=spf1 include:_spf.example ", "~all"]], "_dmarc.polarparts.example": [["v=DMARC1; p=none"]] } });
    const f = await collectSiteFacts("polarparts.example", { fetchFn: w.fetchFn, dns, now: () => 1000 });
    expect(f).toMatchObject({ url: "https://polarparts.example/", origin: "https://polarparts.example", host: "polarparts.example", reachable: true, error: null, elapsedMs: 0 });
    expect(f.https).toEqual({ ok: true, httpRedirects: true });
    expect(f.www).toEqual({ other: "www.polarparts.example", joined: true });
    expect(f.home).toEqual({
      status: 200,
      finalUrl: "https://polarparts.example/",
      bytes: Buffer.byteLength(GOOD_HOME),
      title: "Polar Parts & Co: snowmobile parts shipped across Canada",
      defaultTitle: false,
      description: 'Belts, skis and carbides for every sled. Orders before noon ship the same day "from Waterloo".',
      canonical: "https://polarparts.example/",
      lang: "en-CA",
      viewport: true,
      h1: ["Parts for every sled"],
      og: { title: "Polar Parts", description: "Parts for every sled", image: "https://polarparts.example/og.png" },
      twitterCard: "summary_large_image",
      jsonLd: true,
      favicon: true,
      noindex: false,
      textChars: expect.any(Number),
      scripts: 2,
      testStripeKey: false,
      stripe: false,
      mentionsPrice: true,
      pricingLink: true,
      generator: "Astro v5.1.0",
      hsts: true,
    });
    // the page's text is what a reader sees: no script, style or noscript text
    expect(f.home!.textChars).toBeGreaterThan(400);
    expect(f.home!.textChars).toBeLessThan(520);
    expect(f.robots).toEqual({ status: 200, html: false, allowsAll: true, blockedAi: [], sitemaps: ["https://polarparts.example/sitemap.xml"] });
    expect(f.sitemap).toEqual({ url: "https://polarparts.example/sitemap.xml", status: 200, valid: true, urls: 2 });
    expect(f.llms).toEqual({ status: 200, html: false });
    expect(f.notFound).toEqual({ status: 404 });
    expect(f.dns).toEqual({ mx: true, spf: true, dmarc: true });
    expect(f.bundle).toEqual({ read: 1, unread: 0, cut: [], pageCut: false, elsewhere: 0, found: [] });
    // each address once; only GETs; redirects are read here, not followed by fetch; the CLI says who it is
    const urls = w.calls.map((c) => c.url).sort();
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toEqual(
      ["http://polarparts.example/", "https://polarparts.example/", "https://polarparts.example/app.js", "https://polarparts.example/genclass-check-404-b7f3k9q2x", "https://polarparts.example/llms.txt", "https://polarparts.example/robots.txt", "https://polarparts.example/sitemap.xml", "https://www.polarparts.example/"].sort(),
    );
    for (const c of w.calls) expect([c.method, c.redirect, c.agent]).toEqual(["GET", "manual", "genclass-cli (+https://genclass.dev)"]);
  });
});

describe("genclass suggest: a bare single-page-app shell (src/suggest/site.mjs)", () => {
  it("an empty root, a placeholder title, a test key, a catch-all that answers every address with the app, and no mail records", async () => {
    const shell: Page = { body: SPA_HOME };
    const w = fakeWeb({
      "https://app.example/": shell,
      "http://app.example/": shell, // plain http is served as it is
      "https://www.app.example/": { body: "<title>Parked</title>" }, // the twin is another site
      "https://app.example/robots.txt": shell,
      "https://app.example/sitemap.xml": shell,
      "https://app.example/llms.txt": shell,
      "https://app.example/favicon.ico": shell,
      "https://app.example/genclass-check-404-b7f3k9q2x": shell,
    });
    const f = await collectSiteFacts("https://app.example", { fetchFn: w.fetchFn, dns: dnsOf() });
    expect(f.reachable).toBe(true);
    expect(f.https).toEqual({ ok: true, httpRedirects: false });
    expect(f.www.joined).toBe(false);
    expect(f.home).toMatchObject({ title: "Vite + React", defaultTitle: true, description: null, canonical: null, lang: null, viewport: false, h1: [], og: { title: null, description: null, image: null }, twitterCard: null, jsonLd: false, favicon: false, textChars: 0, scripts: 2, testStripeKey: true, stripe: true, mentionsPrice: false, pricingLink: false, hsts: false });
    // an HTML page at /robots.txt is no robots file: nothing is read out of it
    expect(f.robots).toEqual({ status: 200, html: true, allowsAll: true, blockedAi: [], sitemaps: [] });
    expect(f.sitemap).toMatchObject({ status: 200, valid: false, urls: null });
    expect(f.llms).toEqual({ status: 200, html: true });
    // a missing page answers 200: a soft 404
    expect(f.notFound).toEqual({ status: 200 });
    expect(f.dns).toEqual({ mx: false, spf: false, dmarc: false });
  });
});

describe("genclass suggest: addresses, failures and limits (src/suggest/site.mjs header)", () => {
  it("only public http and https addresses are measured; anything else is refused before any request", async () => {
    for (const host of ["localhost", "127.0.0.1", "10.0.0.5", "172.16.3.4", "192.168.1.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "[::ffff:127.0.0.1]", "[fd00::1]", "[fe80::1]", "printer.local", "db.internal", "app.localhost", "intranet", "0x7f000001", "2130706433"]) expect(isPublicHost(host), host).toBe(false);
    for (const host of ["example.com", "sub.example.co.uk", "8.8.8.8", "[2606:4700::1111]", "EXAMPLE.com."]) expect(isPublicHost(host), host).toBe(true);
    const w = fakeWeb({});
    for (const [bad, why] of [
      ["http://localhost:3000", "not a public address"],
      ["https://192.168.0.2/", "not a public address"],
      ["ftp://example.com", "not an http or https address"],
      ["javascript:alert(1)", "not an http or https address"],
      ["mailto:me@example.com", "not an http or https address"],
      ["", "no address given"],
      ["http://", "not a valid address"],
    ] as const) {
      const f = await collectSiteFacts(bad, { fetchFn: w.fetchFn, dns: dnsOf() });
      expect(f.reachable, bad).toBe(false);
      expect(f.error, bad).toContain(why);
      expect(f.home, bad).toBeNull();
    }
    expect(w.calls).toEqual([]);
    // a sign-in part of an address is never kept or sent
    const f = await collectSiteFacts("https://user:secret@nowhere.example/#frag", { fetchFn: w.fetchFn, dns: dnsOf() });
    expect(f.url).toBe("https://nowhere.example/");
    expect(JSON.stringify(f)).not.toContain("secret");
    expect(w.calls.every((c) => !c.url.includes("secret"))).toBe(true);
  });

  it("a public address that redirects to a private one is not followed there", async () => {
    const w = fakeWeb({ "https://trap.example/": redirect("http://169.254.169.254/latest/meta-data/"), "https://trap.example/robots.txt": redirect("http://localhost:8080/robots.txt") });
    const f = await collectSiteFacts("https://trap.example", { fetchFn: w.fetchFn, dns: dnsOf() });
    expect(f.reachable).toBe(false);
    expect(f.error).toBe("not a public address");
    expect(w.calls.some((c) => /169\.254|localhost/.test(c.url))).toBe(false);
    expect(f.robots.status).toBeNull();
  });

  it("a dead host, a thrown request, a hung request and a DNS failure give nulls and a short reason, never an exception", async () => {
    const dead = await collectSiteFacts("https://gone.example", { fetchFn: fakeWeb({}).fetchFn, dns: dnsOf({ mx: new Error("SERVFAIL"), txt: { "gone.example": new Error("SERVFAIL"), "_dmarc.gone.example": new Error("SERVFAIL") } }) });
    expect(dead).toMatchObject({ reachable: false, error: "ENOTFOUND", home: null, https: { ok: null, httpRedirects: null }, www: { joined: null }, robots: { status: null, allowsAll: null }, notFound: { status: null }, dns: { mx: null, spf: null, dmarc: null } });
    const thrown = await collectSiteFacts("https://odd.example", { fetchFn: (() => { throw new Error("with a secret in its message"); }) as never, dns: dnsOf() });
    expect(thrown).toMatchObject({ reachable: false, error: "request failed" });
    expect(JSON.stringify(thrown)).not.toContain("secret");
    const hung = await collectSiteFacts("https://slow.example", { fetchFn: (() => new Promise(() => undefined)) as never, dns: { resolveMx: () => new Promise(() => undefined), resolveTxt: () => new Promise(() => undefined) } as never, timeoutMs: 30 });
    expect(hung).toMatchObject({ reachable: false, error: "timeout", dns: { mx: null, spf: null, dmarc: null } });
    // a refused https connection is a fact, where the home page was asked over http
    const noTls = await collectSiteFacts("http://plain.example", {
      fetchFn: fakeWeb({ "http://plain.example/": { body: "<title>Plain old site</title><p>hello</p>" }, "https://plain.example/": async () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })) }).fetchFn,
      dns: dnsOf(),
    });
    expect(noTls).toMatchObject({ reachable: true, https: { ok: false, httpRedirects: false } });
  });

  it("at most 1 MB of a page is read, and a redirect loop ends", async () => {
    const big = `<title>A very large page indeed</title><p>${"x".repeat(1_300_000)}</p><h1>after the cut</h1>`;
    const f = await collectSiteFacts("https://big.example", { fetchFn: fakeWeb({ "https://big.example/": { body: big } }).fetchFn, dns: dnsOf() });
    expect(f.home!.bytes).toBe(1024 * 1024);
    expect(f.home!.title).toBe("A very large page indeed");
    expect(f.home!.h1).toEqual([]);
    const loop = await collectSiteFacts("https://loop.example", { fetchFn: fakeWeb({ "https://loop.example/": redirect("https://loop.example/a"), "https://loop.example/a": redirect("https://loop.example/") }).fetchFn, dns: dnsOf() });
    expect(loop).toMatchObject({ reachable: false, error: "too many redirects" });
  });

  it("a noindex header, a mail domain that takes no mail, and a www address measured from its twin", async () => {
    const f = await collectSiteFacts("https://www.shop.example/", {
      fetchFn: fakeWeb({
        "https://www.shop.example/": { body: "<title>Shop of many things, open daily</title><body><p>hi</p>", headers: { "content-type": "text/html", "x-robots-tag": "noindex, nofollow" } },
        "https://shop.example/": redirect("https://www.shop.example/"),
        "https://www.shop.example/robots.txt": { status: 404, body: "nope" },
        "https://www.shop.example/favicon.ico": { body: "ICO", headers: { "content-type": "image/x-icon" } },
      }).fetchFn,
      dns: dnsOf({ mx: [{ exchange: ".", priority: 0 }], txt: { "shop.example": [["google-site-verification=abc"]] } }),
    });
    expect(f.home).toMatchObject({ noindex: true, favicon: true });
    expect(f.www).toEqual({ other: "shop.example", joined: true });
    // no robots.txt at all means everything is allowed; the sitemap was looked for at its usual place
    expect(f.robots).toMatchObject({ status: 404, allowsAll: true, blockedAi: [] });
    expect(f.sitemap).toMatchObject({ url: "https://www.shop.example/sitemap.xml", status: null });
    // mail records are looked up on the domain without www; an MX of "." takes no mail
    expect(f.dns).toEqual({ mx: false, spf: false, dmarc: false });
    expect(emptySiteFacts("https://x.example/a#b")).toMatchObject({ url: "https://x.example/a", origin: "https://x.example", host: "x.example", reachable: false, home: null });
  });
});

describe("genclass suggest: limits on the site it reads (src/suggest/site.mjs header, docs/runtime/SCANNING.md)", () => {
  const noWait = async () => undefined;
  const HOME = "<!doctype html><html><head><title>Shop</title><link rel=icon href=/i.png></head><body><h1>Shop</h1></body></html>";

  it("defaults: a healthy site is read whole, every request a gap apart on its host, well inside the budget", async () => {
    expect(SITE_LIMITS).toEqual({ maxRequests: 30, concurrency: 4, gapMs: 100 });
    const w = fakeWeb({ "https://shop.example/": { body: HOME }, "http://shop.example/": redirect("https://shop.example/"), "https://shop.example/robots.txt": text("User-agent: *\nAllow: /\n") });
    const waits: number[] = [];
    const f = await collectSiteFacts("https://shop.example", { fetchFn: w.fetchFn, dns: dnsOf(), wait: async (ms: number) => void waits.push(ms) });
    expect(f).toMatchObject({ reachable: true, stopped: null, skipped: { government: 0 } });
    expect(f.requests).toBe(w.calls.length);
    expect(f.requests).toBeLessThan(SITE_LIMITS.maxRequests);
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.min(...waits)).toBeGreaterThan(0);
  });

  it("never reads a government site: refused before any request, and a home page that ends on one is dropped whole", async () => {
    const w = fakeWeb({ "https://moved.example/": redirect("https://www.canada.ca/en.html"), "https://moved.example/robots.txt": text("User-agent: *\nAllow: /\n") });
    for (const bad of ["canada.ca", "https://www.ontario.ca/", "foo.gov", "y.gov.bc.ca"]) {
      const f = await collectSiteFacts(bad, { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait });
      expect(f, bad).toMatchObject({ reachable: false, error: "GenClass does not check government websites.", home: null });
    }
    expect(w.calls).toEqual([]);
    const moved = await collectSiteFacts("https://moved.example", { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait });
    expect(moved).toMatchObject({ reachable: false, error: "GenClass does not check government websites.", home: null, robots: { status: null }, skipped: { government: 1 } });
    expect(w.calls.some((c) => c.url.includes("canada.ca"))).toBe(false);
  });

  it("a sitemap on a government host is skipped and counted", async () => {
    const w = fakeWeb({ "https://shop.example/": { body: HOME }, "https://shop.example/robots.txt": text("User-agent: *\nAllow: /\nSitemap: https://open.canada.ca/sitemap.xml\n") });
    const f = await collectSiteFacts("https://shop.example", { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait });
    expect(f).toMatchObject({ reachable: true, skipped: { government: 1 }, sitemap: { url: "https://open.canada.ca/sitemap.xml", status: null } });
    expect(w.calls.some((c) => c.url.includes("canada.ca"))).toBe(false);
  });

  it("stops asking when the site answers 429 or 503, keeps what it read, and says so", async () => {
    const w = fakeWeb({
      "https://shop.example/": { body: HOME },
      "https://shop.example/robots.txt": { status: 429, headers: { "retry-after": "60" }, body: "slow down" },
      "https://shop.example/llms.txt": { status: 503, body: "busy" },
    });
    const f = await collectSiteFacts("https://shop.example", { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait, limits: { concurrency: 1 } });
    expect(f.reachable).toBe(true);
    expect(f.home?.title).toBe("Shop");
    expect(f.stopped).toBe("Stopped early: the site started to slow down or asked us to wait.");
    expect(f.requests).toBeLessThan(6);
    expect(w.calls.length).toBe(f.requests);
  });

  it("asks at most `maxRequests` and at most `concurrency` at once", async () => {
    let active = 0;
    let most = 0;
    const calls: string[] = [];
    const fetchFn = (async (u: string) => {
      calls.push(u);
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return new Response(u === "https://shop.example/" ? HOME : "", { status: u === "https://shop.example/" ? 200 : 404, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    const f = await collectSiteFacts("https://shop.example", { fetchFn, dns: dnsOf(), wait: noWait, limits: { maxRequests: 3, concurrency: 2 } });
    expect(calls).toHaveLength(3);
    expect(most).toBeLessThanOrEqual(2);
    expect(f.stopped).toBe("Stopped at the limit of 3 requests to the site.");
  });
});

describe("genclass suggest: the home page first, plain words, a site of your own, and time to headers (site.mjs header)", () => {
  const noWait = async () => undefined;
  const HOME = "<!doctype html><html><head><title>Shop</title><link rel=icon href=/i.png></head><body><h1>Shop</h1></body></html>";

  it("a busy robots.txt cannot stop the run before the home page's redirects are read", async () => {
    const order: string[] = [];
    const w = fakeWeb({
      "https://shop.example/": redirect("https://shop.example/en/"),
      "https://shop.example/en/": redirect("https://www.shop.example/en/"),
      "https://www.shop.example/en/": { body: HOME },
      "https://shop.example/robots.txt": { status: 429, headers: { "retry-after": "60" }, body: "slow down" },
    });
    const fetchFn = (async (u: string, init?: RequestInit) => (order.push(u), w.fetchFn(u, init))) as unknown as typeof fetch;
    const f = await collectSiteFacts("https://shop.example", { fetchFn, dns: dnsOf(), wait: noWait });
    expect(order.slice(0, 3)).toEqual(["https://shop.example/", "https://shop.example/en/", "https://www.shop.example/en/"]);
    expect(f).toMatchObject({ reachable: true, error: null, stopped: "Stopped early: the site started to slow down or asked us to wait." });
    expect(f.home?.title).toBe("Shop");
  });

  it("a home page the run could not ask says why in plain words, never an internal word", async () => {
    const stopped = await collectSiteFacts("https://shop.example", { fetchFn: fakeWeb({ "https://shop.example/": { status: 301, headers: { location: "/next", "retry-after": "30" } }, "https://shop.example/next": { body: HOME } }).fetchFn, dns: dnsOf(), wait: noWait });
    expect(stopped).toMatchObject({ reachable: false, error: "Stopped early: the site started to slow down or asked us to wait." });
    const spent = await collectSiteFacts("https://shop.example", { fetchFn: fakeWeb({ "https://shop.example/": redirect("/a"), "https://shop.example/a": redirect("/b"), "https://shop.example/b": { body: HOME } }).fetchFn, dns: dnsOf(), wait: noWait, limits: { maxRequests: 2 } });
    expect(spent).toMatchObject({ reachable: false, error: "Stopped at the limit of 2 requests to the site.", stopped: "Stopped at the limit of 2 requests to the site." });
    for (const f of [stopped, spent]) expect(f.error).not.toMatch(/^(stopped|budget)$/);
  });

  it("a *.test site is the person's own: a 503 there is measured, with no gap and no stop; the budget holds", async () => {
    const waits: number[] = [];
    const w = fakeWeb({ "https://shop.test/": { body: HOME }, "https://shop.test/robots.txt": { status: 503, body: "compiling" }, "https://shop.test/llms.txt": { status: 503, headers: { "retry-after": "5" }, body: "compiling" } });
    const f = await collectSiteFacts("https://shop.test", { fetchFn: w.fetchFn, dns: dnsOf(), wait: async (ms: number) => void waits.push(ms) });
    expect(f).toMatchObject({ reachable: true, stopped: null, robots: { status: 503 }, llms: { status: 503 } });
    expect(waits).toEqual([]);
    const few = await collectSiteFacts("https://shop.test", { fetchFn: fakeWeb({ "https://shop.test/": { body: HOME } }).fetchFn, dns: dnsOf(), wait: noWait, limits: { maxRequests: 2 } });
    expect(few.requests).toBe(2);
    expect(few.stopped).toBe("Stopped at the limit of 2 requests to the site.");
  });

  it("times an answer to its headers, from the home page's: a large page on a slow link is not strain", async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const slowBody = (ms: number, html: string) =>
        new Response(new ReadableStream({ pull(c) { now += ms; c.enqueue(new TextEncoder().encode(html)); c.close(); } }), { status: 200, headers: { "content-type": "text/html" } });
      const fetchFn = (async (u: string) => {
        if (u === "https://shop.example/") { now += 20; return new Response(null, { status: 301, headers: { location: "https://www.shop.example/" } }); }
        if (u === "https://www.shop.example/") { now += 1000; return slowBody(9000, HOME); }
        if (u.endsWith("/robots.txt")) { now += 200; return slowBody(9000, "User-agent: *\nAllow: /\n"); }
        now += 50;
        return new Response("", { status: 404 });
      }) as unknown as typeof fetch;
      const f = await collectSiteFacts("https://shop.example", { fetchFn, dns: dnsOf(), wait: noWait });
      expect(f).toMatchObject({ reachable: true, stopped: null });
      expect(f.robots.allowsAll).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it("the bounds the command line checks are the ones the limits are kept in", () => {
    expect(SITE_BOUNDS).toEqual({ maxRequests: ["--max-requests", 1, 200], concurrency: ["--concurrency", 1, 16], gapMs: ["--gap-ms", 0, 60_000] });
  });
});

describe("genclass suggest: secret keys in the scripts the home page loads (src/suggest/site.mjs readScripts, scriptSources)", () => {
  const MB = 1024 * 1024;
  const K = fakeKeys();
  const ORIGIN = "https://shop.example";
  const noWait = async () => undefined;
  const js = (body: string): Page => ({ body, headers: { "content-type": "text/javascript" } });
  const leak = (value: string) => `const k=${JSON.stringify(value)};fetch("/x",{headers:{Authorization:"Bearer "+k}});`;
  const page = (srcs: string[], more = "") => `<!doctype html><html><head><title>Shop</title><link rel=icon href=/i.png>${srcs.map((s) => `<script type="module" src="${s}"></script>`).join("")}${more}</head><body><h1>Shop</h1></body></html>`;
  /** A script sent in pieces, which then ends, breaks off or never ends. */
  const pieces = (parts: string[], end: "close" | "break" | "stall") => async () => {
    let i = 0;
    return new Response(new ReadableStream({ pull: (c) => (i < parts.length ? c.enqueue(new TextEncoder().encode(parts[i++])) : end === "close" ? c.close() : end === "break" ? c.error(new Error("socket hang up")) : new Promise(() => {})) }, { highWaterMark: 0 }), { status: 200, headers: { "content-type": "text/javascript" } });
  };
  /** The facts of shop.example with this home page and these answers, and the addresses that were asked. */
  async function read(html: string, scripts: Record<string, Page | (() => Promise<Response>)> = {}, opts: object = {}) {
    const w = fakeWeb({ [`${ORIGIN}/`]: { body: html }, ...Object.fromEntries(Object.entries(scripts).map(([k, v]) => [k.startsWith("/") ? ORIGIN + k : k, v])) });
    const facts = await collectSiteFacts(ORIGIN, { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait, ...opts });
    const check = runChecks({ repo: null, site: facts }).find((r) => r.id === "secrets-in-bundle")!;
    return { facts, bundle: facts.bundle, check, asked: w.calls.map((c) => c.url), calls: w.calls };
  }

  it("a key in a bundle is found: its kind and the script's path, without the query, and no part of its value anywhere", async () => {
    for (const [kind, value] of Object.entries(K)) {
      const r = await read(page([`/assets/index-a1.js?v=${encodeURIComponent(value)}#${encodeURIComponent(value)}`]), { [`/assets/index-a1.js?v=${encodeURIComponent(value)}`]: js(leak(value)) });
      expect(r.bundle, kind).toEqual({ read: 1, unread: 0, cut: [], pageCut: false, elsewhere: 0, found: [{ kind, path: "/assets/index-a1.js" }] });
      expect(r.check.status, kind).toBe("fail");
      expect(r.check.evidence, kind).toEqual([expect.stringMatching(/^an? [A-Za-z_, ()]+ is in \/assets\/index-a1\.js$/)]);
      expect(pieceOf(value, JSON.stringify([r.facts, r.check])), kind).toBeNull();
    }
  });

  it("a key in a script's own name is not repeated either", async () => {
    const value = K["openai-key"]!;
    const r = await read(page([`/assets/${value}/index.js`]), { [`/assets/${value}/index.js`]: js(leak(value)) });
    expect(r.bundle.found).toEqual([{ kind: "openai-key", path: "/assets/[redacted]/index.js" }]);
    expect(pieceOf(value, JSON.stringify([r.facts, r.check]))).toBeNull();
  });

  it("a key in the page's own scripts and data is found; one in its visible text (documentation) is not", async () => {
    const value = K["anthropic-key"]!;
    const inline = await read(page([], `<script id="__NEXT_DATA__" type="application/json">{"props":{"key":"${value}"}}</script>`));
    expect(inline.bundle.found).toEqual([{ kind: "anthropic-key", path: null }]);
    expect(inline.check).toMatchObject({ status: "fail", evidence: ["an Anthropic key is in the home page itself"] });
    expect(pieceOf(value, JSON.stringify([inline.facts, inline.check]))).toBeNull();
    const text = await read(page([]).replace("<h1>Shop</h1>", `<h1>Shop</h1><pre>KEY=${value}</pre>`));
    expect(text.bundle.found).toEqual([]);
    expect(text.check.status).toBe("pass");
  });

  it("a page full of keys that are public by design passes", async () => {
    const maps = `AIza${scramble(35, 201)}`;
    const code = [
      `initializeApp({apiKey:"AIza${scramble(35, 202)}",authDomain:"shop.firebaseapp.com",projectId:"shop",storageBucket:"shop.appspot.com",messagingSenderId:"${scramble(12, 203, "0123456789")}",appId:"1:${scramble(12, 203, "0123456789")}:web:${scramble(22, 204, "0123456789abcdef")}",measurementId:"G-4T7QX92LMN"})`,
      `loadStripe("${["pk", "live", scramble(99, 205)].join("_")}")`,
      `createClient("https://qzkvhtwmcpdr.supabase.co","${jwt({ iss: "supabase", ref: "qzkvhtwmcpdr", role: "anon", iat: 1700000000, exp: 2015000000 })}")`,
      `createClient(u,"${["sb", "publishable", `${scramble(22, 206)}_${scramble(8, 207)}`].join("_")}")`,
      `Sentry.init({dsn:"https://${scramble(32, 208, "0123456789abcdef")}@o4501.ingest.sentry.io/4502"})`,
      `GenClass.init({token:"gc_${scramble(22, 209)}"})`,
      `mapboxgl.accessToken="pk.${Buffer.from('{"u":"shop","a":"ckz3v9q2x0h1"}').toString("base64url")}.${scramble(22, 210)}"`,
      `posthog.init("phc_${scramble(43, 211)}")`,
    ];
    const r = await read(page(["/app.js", `https://maps.googleapis.com/maps/api/js?key=${maps}`], `<script>window.GENCLASS_CONFIG={token:"gc_${scramble(22, 212)}"};${code.join(";")}</script>`), { "/app.js": js(code.join(";")) });
    expect(r.bundle).toEqual({ read: 1, unread: 0, cut: [], pageCut: false, elsewhere: 1, found: [] });
    expect(r.check).toMatchObject({ status: "pass", evidence: ["no secret key in the home page's own scripts (1 read)"] });
  });

  it("only the page's own scripts are asked for: not other sites', not old browsers' copies, not the ones the host adds", async () => {
    const html = page(
      ["/assets/a.js", "https://cdn.other.example/lib.js", "//www.googletagmanager.com/gtag/js?id=G-1", "https://assets.shop.example/b.js", "data:text/javascript,1", "blob:https://shop.example/1"],
      `<script nomodule src="/assets/a-legacy.js"></script><script src="/cdn-cgi/scripts/x/email-decode.min.js"></script><script src="/_vercel/insights/script.js"></script><!-- <script src="/old.js"></script> --><link rel="modulepreload" href="/assets/c.js"><link rel="preload" as="style" href="/d.css">`,
    );
    const r = await read(html, { "/assets/a.js": js("a()"), "/assets/c.js": js("c()") });
    expect(r.asked.filter((u) => /\.js|gtag|\.css/.test(u)).sort()).toEqual([`${ORIGIN}/assets/a.js`, `${ORIGIN}/assets/c.js`]);
    for (const c of r.calls) expect([c.method, c.redirect, c.agent]).toEqual(["GET", "manual", "genclass-cli (+https://genclass.dev)"]);
    // the script on another host of the same site was not read, so this is no pass
    expect(r.bundle).toEqual({ read: 2, unread: 1, cut: [], pageCut: false, elsewhere: 2, found: [] });
    expect(r.check).toMatchObject({ status: "unknown", evidence: ["1 script of the site could not be read"] });
  });

  it("finds a page's scripts whatever loads them: tags, a base, inline imports, preloads, Astro's islands, Next.js's own code last", () => {
    const own = (html: string, at = `${ORIGIN}/en/`) => scriptSources(html, at).own.map((u) => u.replace(ORIGIN, ""));
    expect(own(`<base href="/app/"><script src=main.js></script>`)).toEqual(["/app/main.js"]);
    expect(own(`<script type="module">import "/assets/manifest-1.js";import * as route0 from "/assets/root-2.js";import{a as b}from"./x.mjs?v=1";Promise.all([import("../_app/start.3.js")]);import y from "react";</script>`)).toEqual(["/assets/manifest-1.js", "/assets/root-2.js", "/en/x.mjs?v=1", "/_app/start.3.js"]);
    // code that a page only shows, or holds as data, loads nothing
    expect(own(`<script type="application/json">{"code":"import x from '/a.js'"}</script><pre>&lt;script src="/b.js"></pre>`)).toEqual([]);
    expect(own(`<astro-island component-url="/_astro/Cart.1.js" renderer-url="/_astro/client.2.js"></astro-island>`)).toEqual(["/_astro/Cart.1.js", "/_astro/client.2.js"]);
    // "<!--" inside a script hides nothing that comes after it
    expect(own(`<script>var a="<!--";</script><script src="/a.js"></script><!-- x --><script src="/b.js"></script>`)).toEqual(["/a.js", "/b.js"]);
    const next = (f: string) => `<script src="/_next/static/chunks/${f}" async></script>`;
    expect(own([next("webpack-1a2b.js"), next("main-app-3c4d.js"), next("117-5e6f.js"), next("app/page-7a8b.js"), `<script>self.__next_f.push([1,"3:I[\\"static/chunks/941-9c0d.js\\"]"])</script>`, next("941-9c0d.js")].join(""))).toEqual(["app/page-7a8b.js", "941-9c0d.js", "117-5e6f.js", "webpack-1a2b.js", "main-app-3c4d.js"].map((f) => `/_next/static/chunks/${f}`));
    expect(scriptSources("<script src=/a.js></script>", "not an address")).toEqual({ own: [], related: 0, elsewhere: 0 });
    // a comment that never ends holds the rest of the page, as in a browser, and many of them cost no more than one
    expect(own("<script src=/a.js></script><!-- <script src=/b.js></script>")).toEqual(["/a.js"]);
    const open = "<!--".repeat(250_000);
    const t0 = performance.now();
    expect(own(open)).toEqual([]);
    expect(parseHtml(open, ORIGIN).title).toBe(parseHtml("", ORIGIN).title);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(own(null as never)).toEqual([]);
  });

  it("a script that could not be read is never a pass, whatever the reason; a key in another one still counts", async () => {
    const never = () => new Promise<Response>(() => {});
    const down = async () => {
      throw new Error(`connect failed for ${K["openai-key"]}`);
    };
    const bad: Record<string, Page | (() => Promise<Response>)> = {
      "not found": { status: 404, body: "no" },
      "forbidden": { status: 403, body: "no" },
      "a server error": { status: 500, body: "no" },
      "the app's page in its place": { body: page([]) },
      "a page called a script": js("\n<!doctype html><html></html>"),
      "a redirect to another site": redirect("https://cdn.other.example/a.js"),
      "a redirect to a government site": redirect("https://www.canada.ca/a.js"),
      "a redirect that never ends": redirect("/a.js"),
      "no answer": down,
      "too slow": never,
      "a body that breaks off": pieces(["a();"], "break"),
      "a body that never ends": pieces(["a();"], "stall"),
      "a part of it": { status: 206, body: "a()" },
    };
    for (const [name, answer] of Object.entries(bad)) {
      const r = await read(page(["/a.js", "/b.js"]), { "/a.js": answer, "/b.js": js("b()") }, { timeoutMs: 40 });
      expect(r.bundle, name).toMatchObject({ read: 1, unread: 1, found: [] });
      expect(r.check, name).toMatchObject({ status: "unknown", evidence: ["1 script of the site could not be read"] });
      expect(r.asked.filter((u) => !u.includes("shop.example")), name).toEqual([]);
      expect(pieceOf(K["openai-key"]!, JSON.stringify(r.facts)), name).toBeNull();
      const beside = await read(page(["/a.js", "/b.js"]), { "/a.js": answer, "/b.js": js(leak(K["groq-key"]!)) }, { timeoutMs: 40 });
      expect(beside.check, name).toMatchObject({ status: "fail", evidence: ["a Groq key is in /b.js"] });
    }
    // a redirect on the site itself is followed
    const moved = await read(page(["/a.js"]), { "/a.js": redirect("/assets/a.2.js"), "/assets/a.2.js": js(leak(K["groq-key"]!)) });
    expect(moved.bundle).toMatchObject({ read: 1, unread: 0, found: [{ kind: "groq-key", path: "/a.js" }] });
  });

  it("what came of a script before it broke off, stalled or was cut is still looked at", async () => {
    const start = leak(K["supabase-service-role"]!);
    for (const end of ["break", "stall"] as const) {
      const r = await read(page(["/a.js"]), { "/a.js": pieces([start, "more();"], end) }, { timeoutMs: 40 });
      expect(r.bundle, end).toMatchObject({ read: 0, unread: 1, found: [{ kind: "supabase-service-role", path: "/a.js" }] });
      expect(r.check.status, end).toBe("fail");
      expect(r.facts.stopped, end).toBeNull();
    }
    const big = "x();".repeat((3 * MB) / 4);
    const cut = await read(page(["/a.js"]), { "/a.js": js(big + start) });
    expect(cut.bundle).toEqual({ read: 0, unread: 0, cut: ["/a.js"], pageCut: false, elsewhere: 0, found: [] });
    expect(cut.check).toMatchObject({ status: "unknown", evidence: ["/a.js is too large to read to its end"] });
    expect((await read(page(["/a.js"]), { "/a.js": js(start + big) })).check.status).toBe("fail");
  });

  it("a home page that was cut or broke off may load more than was seen: unknown", async () => {
    const long = await read(page(["/a.js"]) + " ".repeat(MB), { "/a.js": js("a()") });
    expect(long.bundle).toMatchObject({ read: 1, pageCut: true });
    expect(long.check).toMatchObject({ status: "unknown", evidence: ["the home page itself could not be read to its end"] });
    const w = fakeWeb({ [`${ORIGIN}/`]: pieces([page(["/a.js"])], "break") });
    const broken = await collectSiteFacts(ORIGIN, { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait });
    expect(broken.bundle).toMatchObject({ read: 0, pageCut: true });
  });

  it("at most 16 requests for scripts, 8 MB of them, inside the run's own limit, and last: they take nothing from the other checks", async () => {
    expect(SCRIPT_LIMITS).toEqual({ count: 16, bytes: 3 * MB, total: 8 * MB, ms: 20_000 });
    const many = Array.from({ length: 40 }, (_, i) => `/s${i}.js`);
    const scripts = Object.fromEntries(many.map((s) => [s, js("a()")]));
    const all = await read(page(many), scripts);
    expect(all.asked.filter((u) => u.endsWith(".js"))).toHaveLength(16);
    expect(all.bundle).toMatchObject({ read: 16, unread: 24 });
    expect(all.check.status).toBe("unknown");
    expect(all.facts).toMatchObject({ stopped: null });
    expect(all.facts.requests).toBeLessThanOrEqual(SITE_LIMITS.maxRequests);
    // a script's redirects count
    const hops = await read(page(many.slice(0, 16)), { ...scripts, "/s0.js": redirect("/t.js"), "/t.js": js("a()") });
    expect(hops.asked.filter((u) => u.endsWith(".js"))).toHaveLength(16);
    expect(hops.bundle).toMatchObject({ read: 15, unread: 1 });
    // the run's own limit holds, and what it left out is not a pass
    const few = await read(page(many), scripts, { limits: { maxRequests: 12 } });
    expect(few.facts.requests).toBe(12);
    expect(few.asked).toHaveLength(12);
    expect(few.check.status).toBe("unknown");
    expect(few.facts).toMatchObject({ stopped: null, notFound: { status: null } });
    const first = few.asked.findIndex((u) => u.endsWith(".js"));
    expect(few.asked.slice(first).every((u) => u.endsWith(".js"))).toBe(true);
    // 8 MB of all scripts together
    const heavy = await read(page(many.slice(0, 6)), Object.fromEntries(many.map((s) => [s, js("x();".repeat(MB / 2))])));
    expect(heavy.bundle.read).toBe(4);
    expect(heavy.bundle.unread).toBe(2);
  });

  it("no script is asked for once 20 seconds have passed since the first", async () => {
    let t = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => t);
    try {
      const slow = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/s${i}.js`, async () => ((t += 4000), new Response("a()", { headers: { "content-type": "text/javascript" } }))]));
      const r = await read(page(Object.keys(slow)), slow, { limits: { concurrency: 1 } });
      expect(r.bundle).toMatchObject({ read: 6, unread: 4 });
      expect(r.check.status).toBe("unknown");
    } finally {
      clock.mockRestore();
    }
  });

  it("a site that asks us to slow down is asked nothing more, and the scripts left are unknown", async () => {
    const many = Array.from({ length: 10 }, (_, i) => `/s${i}.js`);
    const r = await read(page(many), { ...Object.fromEntries(many.map((s) => [s, js("a()")])), "/s0.js": { status: 429, headers: { "retry-after": "60" }, body: "slow down" } });
    expect(r.asked.filter((u) => u.endsWith(".js")).length).toBeLessThanOrEqual(SITE_LIMITS.concurrency);
    expect(r.facts.stopped).toBe("Stopped early: the site started to slow down or asked us to wait.");
    expect(r.check.status).toBe("unknown");
  });

  it("no script is read when the home page is an error, a government site, or another site", async () => {
    const shop = { "/a.js": js(leak(K["openai-key"]!)) };
    const run = async (home: Page, more: Record<string, Page> = {}) => {
      const w = fakeWeb({ [`${ORIGIN}/`]: home, [`${ORIGIN}/a.js`]: shop["/a.js"], ...more });
      const facts = await collectSiteFacts(ORIGIN, { fetchFn: w.fetchFn, dns: dnsOf(), wait: noWait });
      return { facts, asked: w.calls.map((c) => c.url), status: runChecks({ repo: null, site: facts }).find((r) => r.id === "secrets-in-bundle")!.status };
    };
    const error = await run({ status: 500, body: page(["/a.js"]) });
    const gov = await run(redirect("https://www.canada.ca/"), { "https://www.canada.ca/": { body: page(["/a.js"]) } });
    const other = await run(redirect("https://sign-in.other.example/"), { "https://sign-in.other.example/": { body: page(["/a.js"]) }, "https://sign-in.other.example/a.js": shop["/a.js"] });
    for (const [name, r] of Object.entries({ error, gov, other })) {
      expect(r.asked.filter((u) => u.endsWith(".js")), name).toEqual([]);
      expect(r.facts.bundle, name).toEqual(emptySiteFacts(ORIGIN).bundle);
      expect(r.status, name).toBe("unknown");
    }
    // the site's own www address is the same site
    const www = await run(redirect("https://www.shop.example/"), { "https://www.shop.example/": { body: page(["/a.js"]) }, "https://www.shop.example/a.js": shop["/a.js"] });
    expect(www.status).toBe("fail");
  });

  it("a page with no script passes, and one whose scripts are all on other sites is unknown", async () => {
    expect((await read(page([]))).check).toMatchObject({ status: "pass", evidence: ["the home page loads no script, and there is no secret key in it"] });
    expect((await read(page(["https://cdn.other.example/app.js"]))).check).toMatchObject({ status: "unknown", evidence: ["the home page loads its scripts from other sites, which are not read"] });
  });
});

describe("genclass suggest: robots.txt and HTML parsing (src/suggest/site.mjs parseRobots, robotsBlocks, parseHtml)", () => {
  it("groups, the most specific group, an empty Disallow, and an Allow that cancels a Disallow", () => {
    const r = parseRobots(["# comment", "User-agent: GPTBot", "User-agent: ClaudeBot # both", "Disallow: /", "", "User-agent: *", "Disallow:", "Crawl-delay: 5", "Sitemap: /sitemap.xml", "", "User-agent: PerplexityBot", "Disallow: /", "Allow: /", "", "User-agent: CCBot", "Disallow: /private"].join("\r\n"));
    expect(r.groups.map((g) => g.agents)).toEqual([["gptbot", "claudebot"], ["*"], ["perplexitybot"], ["ccbot"]]);
    expect(r.sitemaps).toEqual(["/sitemap.xml"]);
    expect(Object.fromEntries(["*", ...AI_CRAWLERS].map((a) => [a, robotsBlocks(r, a)]))).toEqual({ "*": false, GPTBot: true, "OAI-SearchBot": false, "ChatGPT-User": false, ClaudeBot: true, "Claude-User": false, PerplexityBot: false, "Google-Extended": false, CCBot: false, Bytespider: false });
    // "*" blocks everyone it is not overridden for
    const all = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\n");
    expect([robotsBlocks(all, "*"), robotsBlocks(all, "GPTBot"), robotsBlocks(all, "ClaudeBot")]).toEqual([true, false, true]);
    expect(robotsBlocks(parseRobots(""), "*")).toBe(false);
    expect(robotsBlocks(null as never, "GPTBot")).toBe(false);
  });

  it("tags in any attribute order and quote style, entities, and text that is really on the page", () => {
    const p = parseHtml(`<html lang=fr><head><title>\n  Caf&eacute; &amp; Th&#233; &lt;3  </title><meta content='Une description' name=description><meta name="robots" content="NOINDEX"><link href='icon.svg' rel="shortcut icon"><a title="a > b" href="/plans">Our plans</a></head><body><h1>Un</h1><h1>Deux <span>!</span></h1><script>var a = "<h1>not a heading</h1>";</script></body></html>`, "https://cafe.example/menu/");
    expect(p).toMatchObject({ title: "Caf&eacute; & Thé <3", description: "Une description", lang: "fr", noindex: true, h1: ["Un", "Deux !"], pricingLink: true, scripts: 1 });
    expect(p.iconLink).toBeTruthy();
    expect(parseHtml("", "https://x.example/")).toMatchObject({ title: null, description: null, h1: [], textChars: 0, scripts: 0 });
    for (const t of ["Vite + React", "create next app", "React App", "Document", "  Home "]) expect(parseHtml(`<title>${t}</title>`).defaultTitle, t).toBe(true);
    expect(parseHtml("<title>Home of the best pies in town</title>").defaultTitle).toBe(false);
  });
});
