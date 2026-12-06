// init's options, their environment variables and defaults; the propagateTo host rules.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostMatcher, isPrivateHost } from "../src/hosts.js";
import { DEFAULT_ENDPOINT, resolveOptions } from "../src/options.js";
import { SDK, VERSION } from "../src/version.js";

describe("options and environment", () => {
  it("the SDK's version is package.json's", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string; name: string };
    expect(VERSION).toBe(pkg.version);
    expect(SDK).toBe(`genclass-node/${pkg.version}`);
    expect(pkg.name).toBe("@genclass/node");
  });

  it("without a key, or with enabled false, it stays off and says why", () => {
    expect(resolveOptions({}, {}, "/nowhere")).toEqual({ off: expect.stringContaining("no key") });
    expect(resolveOptions({ key: "gc_x", enabled: false }, {}, "/nowhere")).toEqual({ off: "enabled is false" });
    expect(resolveOptions({ key: "gc_x", endpoint: "ftp://x" }, {}, "/nowhere")).toEqual({ off: expect.stringContaining("not http") });
  });

  it("reads the environment and the app's package.json, options win", () => {
    const dir = mkdtempSync(join(tmpdir(), "gc-opt-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "billing-api" }));
    const env = { GENCLASS_KEY: "gc_env", GENCLASS_ENDPOINT: "http://127.0.0.1:8787/", GENCLASS_RELEASE: "api@1.4.2", NODE_ENV: "production" };
    const r = resolveOptions({}, env, dir);
    if (!("ok" in r)) throw new Error("off");
    expect(r.ok).toMatchObject({
      key: "gc_env",
      endpoint: "http://127.0.0.1:8787",
      url: "http://127.0.0.1:8787/v1/ingest",
      service: "billing-api",
      release: "api@1.4.2",
      environment: "production",
      flushMs: 5000,
      tracesSampleRate: 0.2,
      serverTiming: true,
      captureConsole: false,
      crashFlushMs: 1500,
      debug: false,
    });
    const r2 = resolveOptions({ key: "gc_opt", service: "svc", environment: "staging" }, { ...env, GENCLASS_ENVIRONMENT: "qa", GENCLASS_SERVICE: "env-svc" }, dir);
    if (!("ok" in r2)) throw new Error("off");
    expect(r2.ok).toMatchObject({ key: "gc_opt", service: "svc", environment: "staging" });
    const r3 = resolveOptions({}, { GENCLASS_KEY: "k", GENCLASS_ENVIRONMENT: "qa", GENCLASS_SERVICE: "env-svc" }, "/nowhere");
    if (!("ok" in r3)) throw new Error("off");
    expect(r3.ok).toMatchObject({ endpoint: DEFAULT_ENDPOINT, url: "https://genclass.dev/api/v1/ingest", environment: "qa", service: "env-svc", release: null });
  });

  it("the default posts to https://genclass.dev/api/v1/ingest, the path genclass.dev routes to the collector", () => {
    // genclass.dev sends only /api/* (and a few page paths) to the collector (telemetry-worker/wrangler.toml routes):
    // https://genclass.dev/v1/ingest would never reach it.
    expect(DEFAULT_ENDPOINT).toBe("https://genclass.dev/api");
    const r = resolveOptions({ key: "gc_x" }, {}, "/nowhere");
    if (!("ok" in r)) throw new Error("off");
    expect(r.ok.url).toBe("https://genclass.dev/api/v1/ingest");
    expect(new URL(r.ok.url).pathname.startsWith("/api/")).toBe(true);
  });

  it("an endpoint the app sets is used as given, with /v1/ingest after it", () => {
    for (const [given, url] of [
      ["https://genclass.dev", "https://genclass.dev/v1/ingest"],
      ["https://collector.example.com/", "https://collector.example.com/v1/ingest"],
      ["https://genclass.dev/api", "https://genclass.dev/api/v1/ingest"],
      ["http://127.0.0.1:8787/base//", "http://127.0.0.1:8787/base/v1/ingest"],
    ] as const) {
      const byOption = resolveOptions({ key: "k", endpoint: given }, {}, "/nowhere");
      if (!("ok" in byOption)) throw new Error("off");
      expect(byOption.ok.url, given).toBe(url);
      const byEnv = resolveOptions({}, { GENCLASS_KEY: "k", GENCLASS_ENDPOINT: given }, "/nowhere");
      if (!("ok" in byEnv)) throw new Error("off");
      expect(byEnv.ok.url, given).toBe(url);
    }
  });

  it("an endpoint that already ends in /v1/ingest is used as it is, as the Python package's _ingest_url does", () => {
    for (const [given, url] of [
      ["https://genclass.dev/api/v1/ingest", "https://genclass.dev/api/v1/ingest"],
      ["https://genclass.dev/api/v1/ingest/", "https://genclass.dev/api/v1/ingest"],
      ["http://127.0.0.1:8787/v1/ingest", "http://127.0.0.1:8787/v1/ingest"],
      // only the whole route at the end: anything else still gets it after it
      ["https://collector.example.com/v1/ingest-proxy", "https://collector.example.com/v1/ingest-proxy/v1/ingest"],
      ["https://collector.example.com/v1", "https://collector.example.com/v1/v1/ingest"],
    ] as const) {
      const byOption = resolveOptions({ key: "k", endpoint: given }, {}, "/nowhere");
      if (!("ok" in byOption)) throw new Error("off");
      expect(byOption.ok.url, given).toBe(url);
      const byEnv = resolveOptions({}, { GENCLASS_KEY: "k", GENCLASS_ENDPOINT: given }, "/nowhere");
      if (!("ok" in byEnv)) throw new Error("off");
      expect(byEnv.ok.url, given).toBe(url);
      expect(byEnv.ok.url).not.toContain("/v1/ingest/v1/ingest");
    }
  });

  it("clamps numbers and reads the checks switches", () => {
    const r = resolveOptions({ key: "k", flushMs: 1, tracesSampleRate: 7, crashFlushMs: -5, checks: { HeapGrowing: false, RequestStalled: { afterMs: 5000 } } }, {}, "/nowhere");
    if (!("ok" in r)) throw new Error("off");
    expect(r.ok.flushMs).toBe(50);
    expect(r.ok.tracesSampleRate).toBe(1);
    expect(r.ok.crashFlushMs).toBe(0);
    expect(r.ok.checks.HeapGrowing.on).toBe(false);
    expect(r.ok.checks.RequestStalled).toMatchObject({ on: true, afterMs: 5000 });
    expect(r.ok.checks.EventLoopBlocked).toMatchObject({ on: true, thresholdMs: 200 });
    const off = resolveOptions({ key: "k", checks: false }, {}, "/nowhere");
    if (!("ok" in off)) throw new Error("off");
    expect(Object.values(off.ok.checks).every((c) => !c.on)).toBe(true);
  });
});

describe("propagateTo: which hosts get a traceparent", () => {
  it("by default only private names", () => {
    for (const h of ["localhost", "api.localhost", "127.0.0.1", "10.2.3.4", "172.16.0.1", "172.31.255.255", "192.168.1.10", "[::1]", "::1", "fd12:3456::1", "redis", "orders-svc", "db.internal", "printer.local", "api.default.svc", "127.0.0.1:8080"]) {
      expect(isPrivateHost(h), h).toBe(true);
    }
    for (const h of ["example.com", "api.stripe.com", "8.8.8.8", "172.32.0.1", "192.169.0.1", "2001:db8::1", "internal.example.com", "local.example.com", ""]) {
      expect(isPrivateHost(h), h).toBe(false);
    }
    const m = hostMatcher(undefined);
    expect(m("localhost:3000")).toBe(true);
    expect(m("api.github.com")).toBe(false);
  });

  it("a list replaces the default: exact names, *.domain, 'private', patterns; [] matches nothing", () => {
    const m = hostMatcher(["api.example.com", "*.corp.example", "private", /^svc-\d+$/]);
    expect(m("api.example.com")).toBe(true);
    expect(m("API.EXAMPLE.COM:443")).toBe(true);
    expect(m("other.example.com")).toBe(false);
    expect(m("a.corp.example")).toBe(true);
    expect(m("corp.example")).toBe(false);
    expect(m("10.0.0.1")).toBe(true);
    expect(m("svc-12")).toBe(true);
    const none = hostMatcher([]);
    expect(none("localhost")).toBe(false);
    const only = hostMatcher(["api.example.com"]);
    expect(only("localhost")).toBe(false);
  });
});
