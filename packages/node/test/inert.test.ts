// The SDK never changes what the app does: inert without a key, never throws when the collector is down or its
// request fails, init twice replaces the first, and the ES module and CommonJS builds share one client.

import * as dc from "node:diagnostics_channel";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activeTrace, captureException, checkIn, close, flush, init, instrumentDb, logger, metrics, setRoute, startSpan, withMonitor, withSpan, type GenClassClient } from "../src/index.js";
import { KEY, closedPort, serve, settle, startCollector, type Collector } from "./helpers.js";

const CHANNELS = [
  "http.server.request.start",
  "http.server.response.finish",
  "undici:request:create",
  "undici:request:headers",
  "undici:request:trailers",
  "undici:request:error",
  "http.client.request.created",
  "http.client.request.start",
  "http.client.response.finish",
  "http.client.request.error",
];
const EVENTS = ["uncaughtExceptionMonitor", "beforeExit", "exit"] as const;
const listeners = () => EVENTS.map((e) => process.listenerCount(e));

let client: GenClassClient | null = null;
afterEach(async () => {
  await client?.close();
  client = null;
});

function useEverything(): unknown[] {
  const out: unknown[] = [];
  captureException(new Error("x"));
  captureException("not an error", { level: "nope" as never, fingerprint: [1, null] as never });
  logger.info("hello", { a: 1 });
  metrics.count("c");
  metrics.gauge("g", 1);
  metrics.distribution("d", 2);
  out.push(checkIn("job", "in_progress"));
  out.push(withMonitor("job", () => 5));
  out.push(withSpan("s", (span) => span.spanId));
  const s = startSpan("manual");
  s.setAttrs({ fn: "x" });
  s.end();
  setRoute("/x");
  out.push(activeTrace());
  out.push(instrumentDb({ query: () => 9 }, { system: "x" }).query());
  return out;
}

describe("inert without a key", () => {
  beforeEach(async () => {
    await close();
  });

  it("subscribes to nothing, adds no process listener, leaves the console, and every call is a no-op", async () => {
    const before = listeners();
    const consoleBefore = [console.warn, console.error];
    const saved = process.env.GENCLASS_KEY;
    delete process.env.GENCLASS_KEY;
    try {
      client = init({ captureConsole: true });
      expect(client.active).toBe(false);
      for (const c of CHANNELS) expect(dc.hasSubscribers(c), c).toBe(false);
      expect(listeners()).toEqual(before);
      expect([console.warn, console.error]).toEqual(consoleBefore);
      expect(useEverything()).toEqual(["", 5, "", undefined, 9]);
      expect(await client.flush()).toBe(true);
      expect(await flush()).toBe(true);
      client = init({ key: KEY, enabled: false });
      expect(client.active).toBe(false);
      for (const c of CHANNELS) expect(dc.hasSubscribers(c), c).toBe(false);
    } finally {
      if (saved !== undefined) process.env.GENCLASS_KEY = saved;
    }
  });

  it("with a key it subscribes, and close removes every hook and listener again", async () => {
    const before = listeners();
    client = init({ key: KEY, endpoint: "http://127.0.0.1:9", checks: false });
    expect(client.active).toBe(true);
    for (const c of CHANNELS) expect(dc.hasSubscribers(c), c).toBe(true);
    expect(listeners()).toEqual(before.map((n) => n + 1));
    await client.close(100);
    expect(client.active).toBe(false);
    for (const c of CHANNELS) expect(dc.hasSubscribers(c), c).toBe(false);
    expect(listeners()).toEqual(before);
  });

  it("a start that fails half-way removes every hook it had added: an inert client, nothing left behind", () => {
    const before = listeners();
    const internals = {
      get tickMs(): number {
        throw new Error("fails after the hooks and process listeners are added");
      },
    };
    client = init({ key: KEY, endpoint: "http://127.0.0.1:9", checks: false }, internals);
    expect(client.active).toBe(false);
    for (const c of CHANNELS) expect(dc.hasSubscribers(c), c).toBe(false);
    expect(listeners()).toEqual(before);
    expect(() => captureException(new Error("no client"))).not.toThrow();
  });

  it("a frozen console: the client starts, captures nothing from it, and close removes what it added", () => {
    const DIST_CJS = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
    if (!existsSync(DIST_CJS)) throw new Error("dist is missing: run `npx tsup` before these tests");
    const script = [
      `"use strict";`,
      `Object.freeze(console);`,
      `const sdk = require(${JSON.stringify(DIST_CJS)});`,
      `const events = ["uncaughtExceptionMonitor", "beforeExit", "exit"];`,
      `const count = () => events.map((e) => process.listenerCount(e)).join(",");`,
      `const before = count();`,
      `const error = console.error;`,
      `const c = sdk.init({ key: ${JSON.stringify(KEY)}, endpoint: "http://127.0.0.1:9", captureConsole: true, checks: false });`,
      `const during = count();`,
      `const active = c.active;`,
      `c.close(0).then(() => process.stdout.write(JSON.stringify({ active, before, during, after: count(), same: console.error === error })));`,
    ].join("\n");
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ active: true, before: "0,0,0", during: "1,1,1", after: "0,0,0", same: true });
  });

  it("init twice replaces the first: one set of hooks, the new client reports", async () => {
    const before = listeners();
    const first = init({ key: KEY, endpoint: "http://127.0.0.1:9", checks: false });
    client = init({ key: KEY, endpoint: "http://127.0.0.1:9", checks: false });
    expect(first.active).toBe(false);
    expect(client.active).toBe(true);
    expect(listeners()).toEqual(before.map((n) => n + 1));
  });
});

describe("never throws into the app", () => {
  let collector: Collector;
  beforeAll(async () => {
    collector = await startCollector();
  });
  afterAll(async () => {
    await collector.close();
  });

  it("with the collector down: the app's requests are served, calls return, flush resolves false", async () => {
    const port = await closedPort();
    client = init({ key: KEY, endpoint: `http://127.0.0.1:${port}`, flushMs: 50, tracesSampleRate: 1, checks: false });
    const app = await serve((_req, res) => {
      captureException(new Error("in handler"));
      res.end("served");
    });
    try {
      for (let i = 0; i < 5; i++) expect(await fetch(`${app.url}/a`).then((r) => r.text())).toBe("served");
      expect(() => useEverything()).not.toThrow();
      expect(await client.flush(500)).toBe(false);
      await new Promise((r) => setTimeout(r, 200));
      expect(await fetch(`${app.url}/b`).then((r) => r.text())).toBe("served");
    } finally {
      await app.close();
    }
  });

  it("when http.request itself throws, nothing reaches the app, and sending resumes when it works again", async () => {
    const realRequest = http.request;
    client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, checks: false });
    http.request = (() => {
      throw new Error("http.request is broken");
    }) as typeof http.request;
    try {
      captureException(new Error("while http.request was broken"));
      expect(await client.flush(300)).toBe(false);
    } finally {
      http.request = realRequest;
    }
    await new Promise((r) => setTimeout(r, 1100));
    captureException(new Error("after"));
    await settle(client, () => collector.all("errors").length >= 1);
  });

  it("a hostile error object, attributes and values do not throw", () => {
    client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, checks: false });
    const hostile = new Proxy(new Error("p"), {
      get(t, k) {
        if (k === "stack" || k === "message" || k === "name") throw new Error("trap");
        return Reflect.get(t, k);
      },
    });
    expect(() => captureException(hostile)).not.toThrow();
    expect(() => logger.info({ toString: () => { throw new Error("x"); } } as never, new Proxy({}, { ownKeys: () => { throw new Error("y"); } }) as never)).not.toThrow();
    expect(() => metrics.count("n", 1, { tags: new Proxy({}, { ownKeys: () => { throw new Error("z"); } }) as never })).not.toThrow();
    expect(() => withSpan("s", () => 1, { attrs: new Proxy({}, { ownKeys: () => { throw new Error("w"); } }) as never })).not.toThrow();
  });
});

describe("one client for both builds", () => {
  const DIST_CJS = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
  const DIST_ESM = fileURLToPath(new URL("../dist/index.js", import.meta.url));

  it("init through import, captureException through require: the same client reports it", async () => {
    if (!existsSync(DIST_CJS) || !existsSync(DIST_ESM)) throw new Error("dist is missing: run `npx tsup` before these tests");
    const collector = await startCollector();
    try {
      const dir = mkdtempSync(join(tmpdir(), "gc-dual-"));
      const script = join(dir, "dual.mjs");
      writeFileSync(
        script,
        [
          `import { createRequire } from "node:module";`,
          `import * as esm from ${JSON.stringify(DIST_ESM)};`,
          `const cjs = createRequire(import.meta.url)(${JSON.stringify(DIST_CJS)});`,
          `const c = esm.init({ key: ${JSON.stringify(KEY)}, endpoint: ${JSON.stringify(collector.url)}, checks: false });`,
          `cjs.captureException(new Error("through require"));`,
          `const names = (m) => Object.keys(m).sort().join(",");`,
          `if (names(esm) !== names(cjs)) throw new Error("exports differ: " + names(esm) + " / " + names(cjs));`,
          `process.stdout.write(names(esm));`,
          `await c.close();`,
        ].join("\n"),
      );
      const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe("VERSION,activeTrace,captureException,checkIn,close,flush,init,instrumentDb,logger,metrics,setRoute,sqlShape,startSpan,withMonitor,withSpan");
      await collector.until((rs) => rs.length > 0);
      expect(collector.all<{ message: string }>("errors")[0]!.message).toBe("through require");
    } finally {
      await collector.close();
    }
  });
});
