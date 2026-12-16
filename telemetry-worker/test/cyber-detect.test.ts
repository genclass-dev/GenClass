// Cyber Safe's automatic stack (src/cyber-detect.ts): lockfiles, site fingerprints, the public-host guard.
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyze, matchesKev } from "../src/cyber.js";
import { fromHeadersAndHtml, fromScriptText, fromUrls, parseLockfile, publicHost, scanRepo, scanSite, toComponents } from "../src/cyber-detect.js";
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
