// Cyber Safe's automatic stack (src/cyber-detect.ts): lockfiles, site fingerprints, the public-host guard.
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyze, matchesKev } from "../src/cyber.js";
import { CYBER_LIMITS, cyberLimits, fromHeadersAndHtml, fromScriptText, fromUrls, parseLockfile, publicHost, scanRepo, scanSite, siteScan, toComponents } from "../src/cyber-detect.js";
import { call, setup } from "./account-helpers.js";

const v = (xs: { name: string; version: string; eco: string | null }[]) => xs.map((x) => `${x.eco}:${x.name}@${x.version}`);

describe("Cyber Safe detection: lockfiles", () => {
  it("reads yarn (v1 and berry), pnpm, requirements.txt, package-lock and package.json", () => {
    expect(v(parseLockfile("yarn.lock", '"@babel/core@^7.0.0", "@babel/core@^7.12.3":\n  version "7.12.3"\n\nnext@^14.1.0:\n  version "14.1.0"\n'))).toEqual(["npm:@babel/core@7.12.3", "npm:next@14.1.0"]);
    expect(v(parseLockfile("yarn.lock", '"next@npm:14.1.0":\n  version: 14.1.0\n'))).toEqual(["npm:next@14.1.0"]);
    expect(v(parseLockfile("pnpm-lock.yaml", "packages:\n\n  /next@14.1.0(react@18.2.0):\n    resolution: x\n  '@babel/core@7.12.3':\n    x: y\n"))).toEqual(["npm:next@14.1.0", "npm:@babel/core@7.12.3"]);
    expect(v(parseLockfile("requirements.txt", "Django==3.2.0\nrequests[socks] == 2.19.0\nflask>=2\n# x==1\n"))).toEqual(["PyPI:django@3.2.0", "PyPI:requests@2.19.0"]);
    expect(v(parseLockfile("package-lock.json", JSON.stringify({ packages: { "": {}, "node_modules/next": { version: "14.1.0" } } })))).toEqual(["npm:next@14.1.0"]);
    expect(v(parseLockfile("package.json", JSON.stringify({ dependencies: { next: "^14.1.0", react: "latest" } })))).toEqual(["npm:next@14.1.0"]);
  });
});

describe("Cyber Safe detection: a public site", () => {
  it("names packages from CDN addresses and versioned file names", () => {
    expect(v(fromUrls([
      "https://cdn.jsdelivr.net/npm/@popperjs/core@2.11.8/dist/umd/popper.min.js",
      "https://unpkg.com/react@16.8.0/umd/react.production.min.js",
      "https://cdnjs.cloudflare.com/ajax/libs/lodash.js/4.17.15/lodash.min.js",
      "https://ajax.googleapis.com/ajax/libs/jquery/1.12.4/jquery.min.js",
      "https://code.jquery.com/jquery-3.4.1.slim.min.js",
      "https://shop.example.com/assets/moment-2.18.1.min.js?v=2",
      "https://shop.example.com/app.js",
    ], "s"))).toEqual(["npm:@popperjs/core@2.11.8", "npm:react@16.8.0", "npm:lodash@4.17.15", "npm:jquery@1.12.4", "npm:jquery@3.4.1", "npm:moment@2.18.1"]);
  });

  it("reads the versions React, Next.js, jQuery and Bootstrap leave in bundles", () => {
    expect(v(fromScriptText('a={bundleType:0,version:"18.2.0",rendererPackageName:"react-dom"}', "s"))).toEqual(["npm:react-dom@18.2.0", "npm:react@18.2.0"]);
    expect(v(fromScriptText('window.next={version:"14.1.0",appDir:!0}', "s"))).toEqual(["npm:next@14.1.0"]);
    expect(v(fromScriptText('let r="13.4.2";window.next={version:r,router:o}', "s"))).toEqual(["npm:next@13.4.2"]);
    expect(v(fromScriptText("/*! jQuery v3.5.1 | (c) */ /*! Bootstrap v4.3.1 */", "s"))).toEqual(["npm:jquery@3.5.1", "npm:bootstrap@4.3.1"]);
  });

  it("names products from headers and the generator tag, and checks only recent exploits for them", () => {
    const h = new Headers({ server: "Apache/2.4.49 (Unix)", "x-powered-by": "PHP/8.1.2" });
    const found = fromHeadersAndHtml(h, '<meta name="generator" content="WordPress 6.4.2">', "s");
    expect(v(found)).toEqual(["null:Apache HTTP Server@2.4.49", "null:PHP@8.1.2", "null:WordPress@6.4.2"]);
    expect(matchesKev({ eco: null, name: "PHP", version: "" }, { cveID: "C", vendorProject: "PHP Group", product: "PHP" })).toBe(true);
    expect(matchesKev({ eco: null, name: "Fortinet", version: "" }, { cveID: "C", vendorProject: "Fortinet", product: "FortiOS" })).toBe(false);
    const now = new Date("2026-12-07T00:00:00Z");
    const kev = [
      { cveID: "CVE-2021-41773", vendorProject: "Apache", product: "HTTP Server", dateAdded: "2021-11-03" },
      { cveID: "CVE-2026-0001", vendorProject: "Apache", product: "HTTP Server", dateAdded: "2026-11-20" },
    ];
    expect(analyze(toComponents(found), new Map(), kev, now).map((f) => f.id)).toEqual(["CVE-2026-0001"]);
  });

  it("accepts public host names only", () => {
    expect(publicHost("https://Shop.Example.co/path?q=1")).toBe("shop.example.co");
    expect(publicHost("polarparts.ca")).toBe("polarparts.ca");
    for (const bad of ["localhost", "127.0.0.1", "http://10.0.0.1", "https://a.b:8443", "printer.local", "x.internal", "user:pw@site.com", "", "a"]) expect(publicHost(bad), bad).toBeNull();
  });

  it("scans a home page and its own scripts", async () => {
    const f = async (u: string): Promise<Response> => {
      if (u === "https://shop.example.co/") return new Response('<html><meta name="generator" content="WordPress 6.4.2"><script src="/_next/static/chunks/main-app-1.js"></script><script src="https://code.jquery.com/jquery-3.4.1.min.js"></script></html>', { headers: { server: "nginx" } });
      if (u.endsWith("main-app-1.js")) return new Response('window.next={version:"14.1.0",appDir:!0}');
      return new Response("", { status: 404 });
    };
    expect(v(await scanSite(f, "shop.example.co"))).toEqual(["null:WordPress@6.4.2", "npm:jquery@3.4.1", "npm:next@14.1.0"]);
    expect(await scanSite(async () => { throw new Error("down"); }, "shop.example.co")).toEqual([]);
  });

  it("reads a linked repository's first npm lockfile and requirements.txt", async () => {
    const b64 = (s: string) => btoa(s);
    const files: Record<string, string> = { "package-lock.json": JSON.stringify({ packages: { "node_modules/next": { version: "14.1.0" } } }), "package.json": JSON.stringify({ dependencies: { next: "1.0.0" } }), "requirements.txt": "django==3.2.0" };
    const gh = { get: async (p: string) => {
      const name = p.split("/contents/")[1]!;
      if (!(name in files)) throw new Error("404");
      return { type: "file", encoding: "base64", content: b64(files[name]!) };
    } };
    const got = await scanRepo(gh, "/repos/acme/shop", "acme/shop");
    expect(v(got)).toEqual(["npm:next@14.1.0", "PyPI:django@3.2.0"]);
    expect(got[0]!.from).toBe("acme/shop");
  });
});

describe("Cyber Safe: the public check by website address", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("checks a site by address and refuses a private one", async () => {
    vi.stubGlobal("fetch", async (u: string) => {
      if (u === "https://shop.example.co/") return new Response('<script src="https://code.jquery.com/jquery-1.12.4.min.js"></script>');
      if (u.includes("cisa.gov")) return new Response(JSON.stringify({ vulnerabilities: [] }));
      if (u.endsWith("/querybatch")) return new Response(JSON.stringify({ results: [{ vulns: [{ id: "GHSA-x" }] }] }));
      return new Response(JSON.stringify({ id: "GHSA-x", aliases: ["CVE-2020-11022"], published: "2020-04-29T00:00:00Z", affected: [{ package: { name: "jquery", ecosystem: "npm" }, ranges: [{ events: [{ fixed: "3.5.0" }] }] }] }));
    });
    const w = setup();
    const r = (await (await call(w.env, "POST", "/api/cyber/check", { body: { site: "shop.example.co" } })).json()) as any;
    expect(r.auto.site).toBe("shop.example.co");
    expect(r.findings[0].fixed).toBe("3.5.0");
    expect((await call(w.env, "POST", "/api/cyber/check", { body: { site: "localhost" } })).status).toBe(400);
  });
});

describe("Cyber Safe: limits on a site it reads (src/cyber-detect.ts, docs/runtime/SCANNING.md)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const noWait = { wait: async () => undefined };
  const page = (scripts: number) => `<html>${Array.from({ length: scripts }, (_, i) => `<script src="/app-${i}.js"></script>`).join("")}</html>`;

  it("reads its limits from the Worker's vars, within bounds; unset, the defaults", () => {
    expect(CYBER_LIMITS).toEqual({ maxRequests: 16, concurrency: 3, gapMs: 200, scripts: 6 });
    expect(cyberLimits({})).toEqual(CYBER_LIMITS);
    expect(cyberLimits({ CYBER_MAX_REQUESTS: "8", CYBER_CONCURRENCY: "1", CYBER_GAP_MS: "0", CYBER_MAX_SCRIPTS: "2" })).toEqual({ maxRequests: 8, concurrency: 1, gapMs: 0, scripts: 2 });
    expect(cyberLimits({ CYBER_MAX_REQUESTS: "9999", CYBER_CONCURRENCY: "x", CYBER_GAP_MS: "-5" })).toMatchObject({ maxRequests: 60, concurrency: 3, gapMs: 0 });
  });

  it("follows redirects hop by hop with GET only, and never asks a government host", async () => {
    const asked: { url: string; method: string; redirect?: string }[] = [];
    const f = async (u: string, i?: RequestInit): Promise<Response> => {
      asked.push({ url: u, method: i?.method ?? "GET", redirect: i?.redirect });
      if (u === "https://shop.example.co/") return new Response(null, { status: 301, headers: { location: "https://www.shop.example.co/" } });
      if (u === "https://www.shop.example.co/") return new Response('<script src="https://code.jquery.com/jquery-3.4.1.min.js"></script>');
      if (u === "https://moved.example.co/") return new Response(null, { status: 302, headers: { location: "https://www.canada.ca/en.html" } });
      return new Response("", { status: 404 });
    };
    expect(v(await scanSite(f, "shop.example.co", noWait))).toEqual(["npm:jquery@3.4.1"]);
    expect(asked.every((a) => a.method === "GET" && a.redirect === "manual")).toBe(true);
    const gov = await siteScan(f, "moved.example.co", noWait);
    expect(gov).toMatchObject({ found: [], government: true, note: "GenClass does not check government websites." });
    expect(asked.some((a) => a.url.includes("canada.ca"))).toBe(false);
    asked.length = 0;
    expect((await siteScan(f, "cyber.gc.ca", noWait)).government).toBe(true);
    expect(asked).toEqual([]);
  });

  it("reads scripts a few at a time, a gap apart, within the budget", async () => {
    let active = 0;
    let most = 0;
    const waits: number[] = [];
    const f = async (u: string): Promise<Response> => {
      if (u === "https://shop.example.co/") return new Response(page(6));
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return new Response("/*! jQuery v3.5.1 */");
    };
    const r = await siteScan(f, "shop.example.co", { wait: async (ms) => void waits.push(ms), now: () => 0 });
    expect(most).toBe(3);
    expect(r.requests).toBe(7);
    expect(r.note).toBeNull();
    expect(v(r.found)).toEqual(["npm:jquery@3.5.1"]);
    // the clock does not move here, so each start waits one gap more than the one before
    expect(waits).toEqual([200, 400, 600, 800, 1000, 1200]);
    const few = await siteScan(f, "shop.example.co", { limits: { ...CYBER_LIMITS, maxRequests: 3 }, ...noWait });
    expect(few.requests).toBe(3);
    expect(few.note).toBe("Read less than usual: Cyber Safe sends at most 3 requests to a site in one check.");
  });

  it("stops when the site shows strain (429, Retry-After, timeouts), keeps what it read and says so", async () => {
    const asked: string[] = [];
    const busy = async (u: string): Promise<Response> => {
      asked.push(u);
      if (u === "https://shop.example.co/") return new Response('<meta name="generator" content="WordPress 6.4.2">' + page(6));
      return new Response("slow down", { status: 429, headers: { "retry-after": "30" } });
    };
    const r = await siteScan(busy, "shop.example.co", { limits: { ...CYBER_LIMITS, concurrency: 1 }, ...noWait });
    expect(asked).toHaveLength(2);
    expect(v(r.found)).toEqual(["null:WordPress@6.4.2"]);
    expect(r.note).toBe("Stopped early: the site started to slow down or asked us to wait.");
    asked.length = 0;
    const hung = async (u: string): Promise<Response> => {
      asked.push(u);
      if (u === "https://shop.example.co/") return new Response(page(6));
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    };
    const t = await siteScan(hung, "shop.example.co", { limits: { ...CYBER_LIMITS, concurrency: 1 }, ...noWait });
    expect(asked).toHaveLength(3);
    expect(t.note).toContain("Stopped early");
  });
});

describe("Cyber Safe: the public check's limits (POST /api/cyber/check)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const feeds = (u: string): Response | null => {
    if (u.includes("cisa.gov")) return new Response(JSON.stringify({ vulnerabilities: [] }));
    if (u.endsWith("/querybatch")) return new Response(JSON.stringify({ results: [] }));
    return null;
  };

  it("refuses a government site, typed or reached by a redirect, and never asks it", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      asked.push(u);
      if (u === "https://moved.example.co/") return new Response(null, { status: 301, headers: { location: "https://www.ontario.ca/" } });
      return feeds(u) ?? new Response("", { status: 404 });
    });
    const w = setup();
    for (const site of ["canada.ca", "https://www.ontario.ca/page", "foo.gov", "moved.example.co"]) {
      const r = await call(w.env, "POST", "/api/cyber/check", { body: { site } });
      expect(r.status, site).toBe(400);
      expect(((await r.json()) as any).error).toBe("GenClass does not check government websites.");
    }
    expect(asked).toEqual(["https://moved.example.co/"]);
    // an ordinary .ca site is checked
    expect((await call(w.env, "POST", "/api/cyber/check", { body: { site: "shopify.ca" } })).status).toBe(200);
  });

  it("reads one site at most CYBER_LIMIT's times a minute across all users; another site is not held back", async () => {
    vi.stubGlobal("fetch", async (u: string) => feeds(u) ?? new Response("<html></html>"));
    const keys: string[] = [];
    const counts = new Map<string, number>();
    const CYBER_LIMIT = { limit: async ({ key }: { key: string }) => {
      keys.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key)! <= 2 };
    } };
    const w = setup({ CYBER_LIMIT });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await call(w.env, "POST", "/api/cyber/check", { body: { site: "shop.example.co" } })).status);
    expect(statuses).toEqual([200, 200, 429]);
    const busy = await call(w.env, "POST", "/api/cyber/check", { body: { site: "shop.example.co" } });
    expect(busy.headers.get("retry-after")).toBe("60");
    expect(((await busy.json()) as any).error).toContain("checked many times in the last minute");
    expect((await call(w.env, "POST", "/api/cyber/check", { body: { site: "other.example.co" } })).status).toBe(200);
    // the key is a hash, never the host itself
    expect(keys.every((k) => /^[0-9a-f]{32}$/.test(k))).toBe(true);
  });

  it("says when it stopped early because the site slowed down", async () => {
    vi.stubGlobal("fetch", async (u: string) => {
      if (u === "https://shop.example.co/") return new Response('<script src="/app.js"></script><script src="https://code.jquery.com/jquery-3.4.1.min.js"></script>');
      return feeds(u) ?? new Response("", { status: 503 });
    });
    const w = setup();
    const r = (await (await call(w.env, "POST", "/api/cyber/check", { body: { site: "shop.example.co" } })).json()) as any;
    expect(r.ok).toBe(true);
    expect(r.note).toBe("Stopped early: the site started to slow down or asked us to wait.");
    expect(v(r.found)).toEqual(["npm:jquery@3.4.1"]);
  });
});
