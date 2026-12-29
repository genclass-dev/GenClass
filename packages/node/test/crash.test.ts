// Crashes and exits in a real child process: the report leaves before the process ends (a worker thread sends it
// while the main thread waits), the process ends exactly as Node ends it without the SDK, and a report that cannot
// be sent is kept on disk for the next start. Needs the build (dist/index.cjs): `npx tsup` first.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { init } from "../src/index.js";
import { withoutPreloads } from "../src/sync.js";
import { KEY, settle, startCollector, type Collector } from "./helpers.js";

const CHILD = fileURLToPath(new URL("./fixtures/child.cjs", import.meta.url));
const DIST = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));

interface Run {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function run(mode: string, env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [CHILD], {
      env: { PATH: process.env.PATH ?? "", MODE: mode, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      // a child that never ends fails its test (code null) and is not left running, sending to the next test's collector
      timeout: 20_000,
      killSignal: "SIGKILL",
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr, ms: Date.now() - t0 }));
  });
}

/** A server on 127.0.0.1 that takes every connection and never answers: a collector that hangs. */
async function silent(): Promise<{ url: string; connections: () => number; close(): Promise<void> }> {
  const sockets = new Set<net.Socket>();
  let seen = 0;
  const server = net.createServer((s) => {
    seen++;
    sockets.add(s);
    s.on("error", () => undefined);
    s.on("close", () => sockets.delete(s));
    s.resume();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    connections: () => seen,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

let collector: Collector;
let tmp: string;
const sdkEnv = () => ({ WITH_SDK: "1", GENCLASS_KEY: KEY, GENCLASS_ENDPOINT: collector.url, GENCLASS_RELEASE: "app@1.0.0", TMPDIR: tmp });

beforeAll(async () => {
  if (!existsSync(DIST)) throw new Error("dist/index.cjs is missing: run `npx tsup` before these tests");
  collector = await startCollector();
});
afterAll(async () => {
  await collector.close();
});
beforeEach(async () => {
  await collector.reset();
  tmp = mkdtempSync(join(tmpdir(), "gc-crash-"));
});

interface SentError {
  type: string;
  message: string;
  level: string;
  handled: boolean;
  frames: { fn?: string; file?: string; line?: number; app?: true }[];
  route?: string;
  traceId?: string;
  spanId?: string;
}

describe("a crash: reported before the process ends, and the process ends as Node ends it", () => {
  it("a throw at top level", async () => {
    const plain = await run("throw");
    const withSdk = await run("throw", sdkEnv());
    expect(plain.code).toBe(1);
    expect(plain.stderr).toContain("boom at top level");
    expect(withSdk.code).toBe(plain.code);
    expect(withSdk.stderr).toBe(plain.stderr);
    expect(withSdk.stdout).toBe(plain.stdout);
    expect(collector.received).toHaveLength(1);
    const body = collector.received[0]!.body;
    expect(body).toMatchObject({ schema: "genclass-ingest/1", source: "node", release: "app@1.0.0", sessions: [{ status: "crashed", count: 1 }] });
    const err = (body.errors as SentError[])[0]!;
    expect(err).toMatchObject({ type: "Error", message: "boom at top level", level: "fatal", handled: false });
    expect(err.frames[err.frames.length - 1]).toMatchObject({ file: expect.stringMatching(/fixtures\/child\.cjs$/), line: 10, app: true });
  });

  it("an unhandled rejection", async () => {
    const plain = await run("reject");
    const withSdk = await run("reject", sdkEnv());
    expect(plain.code).toBe(1);
    expect(plain.stderr).toContain("rejected at top level");
    expect(withSdk.code).toBe(plain.code);
    expect(withSdk.stderr).toBe(plain.stderr);
    const err = collector.all<SentError>("errors")[0]!;
    expect(err).toMatchObject({ type: "TypeError", message: "rejected at top level", level: "fatal", handled: false });
    expect(collector.all("sessions")).toEqual([{ status: "crashed", count: 1, ts: expect.any(Number) }]);
  });

  it("a rejection inside a request handler carries the request's route and trace", async () => {
    const plain = await run("request");
    const withSdk = await run("request", sdkEnv());
    expect(withSdk.code).toBe(plain.code);
    expect(withSdk.stderr).toBe(plain.stderr);
    const err = collector.all<SentError>("errors")[0]!;
    expect(err).toMatchObject({ type: "RangeError", message: "handler failed for /boom/123?secret=x", route: "/boom/:id", traceId: expect.stringMatching(/^[0-9a-f]{32}$/), spanId: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(collector.received.some((r) => r.text.includes("secret=x") && !r.text.includes("handler failed"))).toBe(false);
  });

  it("when the collector does not answer, the report goes to the spool and the next start sends it", async () => {
    await collector.plan([{ destroy: true }]);
    const withSdk = await run("throw", { ...sdkEnv(), CRASH_MS: "800" });
    expect(withSdk.code).toBe(1);
    expect(withSdk.stderr).toContain("boom at top level");
    const dir = join(tmp, "genclass-node");
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{16}-\d+-\d+-[0-9a-f]{8}\.json$/);
    await collector.reset();
    const client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, checks: false }, { spoolDir: dir });
    try {
      await settle(client, () => collector.all("errors").length === 1);
      expect(collector.all<SentError>("errors")[0]).toMatchObject({ message: "boom at top level", level: "fatal" });
      expect(collector.received[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
      await settle(client, () => readdirSync(dir).length === 0);
    } finally {
      await client.close();
    }
  });

  it("the worker that sends the report does not run the app's preload file again (NODE_OPTIONS)", async () => {
    const seen = join(tmp, "preloads.txt");
    const file = join(realpathSync(tmp), "preload.cjs");
    writeFileSync(file, `require("node:fs").appendFileSync(${JSON.stringify(seen)}, require("node:worker_threads").isMainThread ? "main\\n" : "worker\\n");`);
    const r = await run("throw", { ...sdkEnv(), NODE_OPTIONS: `--require ${file} --dns-result-order=ipv4first` });
    expect(r.code).toBe(1);
    expect(collector.all("errors")).toHaveLength(1);
    expect(readFileSync(seen, "utf8")).toBe("main\n");
  });

  it("NODE_OPTIONS for that worker: without what loads a file, the rest as it was; nothing when its words are quoted", () => {
    expect(withoutPreloads("--require ./a.js --dns-result-order=ipv4first -r b --import=./c.mjs --use-env-proxy --import data:text/javascript,1")).toBe("--dns-result-order=ipv4first --use-env-proxy");
    expect(withoutPreloads("--experimental-loader ./l.mjs --loader=./m.mjs  --max-http-header-size=100")).toBe("--max-http-header-size=100");
    expect(withoutPreloads('--require "./my file.js" --use-env-proxy')).toBe("");
    expect(withoutPreloads(undefined)).toBe("");
  });

  it("crashFlushMs 0 sends nothing while the process ends and writes the report to the spool", async () => {
    const r = await run("throw", { ...sdkEnv(), CRASH_MS: "0" });
    expect(r.code).toBe(1);
    expect(collector.received).toHaveLength(0);
    expect(readdirSync(join(tmp, "genclass-node"))).toHaveLength(1);
  });
});

describe("ending without a crash", () => {
  it("an idle process with the SDK and every check on ends at once: its timers never hold the process", async () => {
    const plain = await run("idle");
    const r = await run("idle", { ...sdkEnv(), CHECKS: "1" });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(plain.stderr);
    // the flush interval is 5 s and the checks tick every second: ending well under that means neither held it
    expect(r.ms).toBeLessThan(plain.ms + 900);
    expect(collector.received).toHaveLength(0);
  });

  it("a crash with every check on ends as Node ends it", async () => {
    const plain = await run("throw");
    const r = await run("throw", { ...sdkEnv(), CHECKS: "1" });
    expect(r.code).toBe(plain.code);
    expect(r.stderr).toBe(plain.stderr);
    expect(collector.all("errors")).toHaveLength(1);
  });

  it("what is held is sent when the process ends by itself", async () => {
    const r = await run("captured", sdkEnv());
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(collector.all<SentError>("errors")).toMatchObject([{ message: "captured, then the process ends by itself", handled: true }]);
  });

  it("an app that logs in its own beforeExit listener ends: one request, and Node emits beforeExit as often as without the SDK", async () => {
    const plain = await run("logs-before-exit");
    const r = await run("logs-before-exit", sdkEnv());
    expect(plain.stdout).toBe("beforeExit ran 1 time(s)\n");
    expect(r.stdout).toBe(plain.stdout);
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(plain.ms + 1500);
    expect(collector.received).toHaveLength(1);
    expect(collector.all<{ body: string }>("logs").map((l) => l.body)).toEqual(["started", "beforeExit 1"]);
  });

  it("work the app starts in beforeExit is waited for, and what it reports is sent with the rest", async () => {
    const plain = await run("cleanup-before-exit");
    const r = await run("cleanup-before-exit", sdkEnv());
    expect(r.stdout).toBe(plain.stdout);
    expect(r.code).toBe(0);
    expect(collector.received).toHaveLength(1);
    expect(collector.all<SentError>("errors").map((e) => e.message)).toEqual(["held at the first beforeExit", "failed while cleaning up"]);
  });

  it("a working directory that was removed: init starts, with a key and without one", () => {
    const code = (key: string) => `
      const fs = require("node:fs");
      const dir = fs.mkdtempSync(${JSON.stringify(join(tmp, "gone-"))});
      process.chdir(dir);
      fs.rmdirSync(dir);
      const c = require(${JSON.stringify(DIST)}).init(${key});
      process.stdout.write("app runs, active " + c.active);
      process.exit(0);`;
    for (const [key, active] of [[`{ key: ${JSON.stringify(KEY)}, endpoint: "http://127.0.0.1:9" }`, true], ["{}", false]] as const) {
      const r = spawnSync(process.execPath, ["-e", code(key)], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8", timeout: 10_000 });
      expect(r.stderr).toBe("");
      expect(r.stdout).toBe(`app runs, active ${active}`);
    }
  });

  it("an explicit process.exit still sends a held error, and keeps its exit code", async () => {
    const r = await run("exit", sdkEnv());
    expect(r.code).toBe(3);
    expect(r.stderr).toBe("");
    expect(collector.all<SentError>("errors")).toMatchObject([{ message: "captured, then process.exit" }]);
  });

  it("a scheduled job's check-ins leave before a short script ends", async () => {
    const r = await run("cron", sdkEnv());
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("done\n");
    expect(collector.all<{ slug: string; status: string }>("checkins").map((c) => [c.slug, c.status])).toEqual([
      ["nightly-export", "in_progress"],
      ["nightly-export", "ok"],
    ]);
  });

  it("a collector that never answers holds a process that ends by itself for crashFlushMs at most; what was held goes to the spool", async () => {
    const hang = await silent();
    try {
      const plain = await run("captured");
      const r = await run("captured", { ...sdkEnv(), GENCLASS_ENDPOINT: hang.url, CRASH_MS: "500" });
      expect(r.code).toBe(0);
      expect(r.stderr).toBe("");
      expect(hang.connections()).toBeGreaterThan(0);
      // the sender's request time limit is 5 s: an async request at the end would have held the process that long
      expect(r.ms).toBeLessThan(plain.ms + 500 + 1500);
      const dir = join(tmp, "genclass-node");
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      expect(readFileSync(join(dir, files[0]!), "utf8")).toContain("captured, then the process ends by itself");
    } finally {
      await hang.close();
    }
  });

  it("a report kept from an earlier start is sent off the main thread: a short script never waits for a collector that hangs", async () => {
    const hang = await silent();
    try {
      const env = { ...sdkEnv(), GENCLASS_ENDPOINT: hang.url, CRASH_MS: "300" };
      await run("captured", env);
      expect(readdirSync(join(tmp, "genclass-node"))).toHaveLength(1);
      const plain = await run("cron");
      const r = await run("cron", env);
      expect(r.code).toBe(0);
      expect(r.stdout).toBe("done\n");
      expect(r.stderr).toBe("");
      // the kept report's request runs in a worker that does not hold the process; the check-ins wait 300 ms at most
      expect(r.ms).toBeLessThan(plain.ms + 300 + 1500);
    } finally {
      await hang.close();
    }
  });
});

describe("the app's own handlers: what they take is sent, even when they end the process at once", () => {
  const EXITS = [
    ["handler-exit", "Error", "thrown in a timer, the app's handler exits"],
    ["handler-exit-reject", "TypeError", "rejected in a timer, the app's handler exits"],
    ["rejection-handler-exit", "TypeError", "rejected in a timer, the app's handler exits"],
  ] as const;
  for (const [mode, type, message] of EXITS) {
    it(`${mode}: process.exit(1) in the handler; the error leaves before the process ends, which ends as without the SDK`, async () => {
      const plain = await run(mode);
      const withSdk = await run(mode, sdkEnv());
      expect(plain.code).toBe(1);
      expect(plain.stderr).toContain(message);
      expect(withSdk.code).toBe(plain.code);
      expect(withSdk.stderr).toBe(plain.stderr);
      expect(withSdk.stdout).toBe(plain.stdout);
      await collector.until((rs) => rs.length > 0, 3000);
      expect(collector.all<SentError>("errors")).toMatchObject([{ type, message, level: "error", handled: false }]);
      expect(readdirSync(tmp)).not.toContain("genclass-node");
    });
  }

  const STAYS = [
    ["handler-stays", "Error", "thrown in a timer, the app's handler stays"],
    ["rejection-handler-stays", "TypeError", "rejected in a timer, the app's handler stays"],
  ] as const;
  for (const [mode, type, message] of STAYS) {
    it(`${mode}: the error leaves at once, not with the next regular send, and the process is not held`, async () => {
      // killed with SIGKILL 1 s after the error, so no exit handler runs; the regular send is 5 s away
      const killed = await run(mode, { ...sdkEnv(), HOLD: "1000" });
      expect(killed.signal).toBe("SIGKILL");
      await collector.until((rs) => rs.length > 0, 3000);
      expect(collector.all<SentError>("errors")).toMatchObject([{ type, message, level: "error", handled: false }]);
      await collector.reset();
      // with nothing else to do, the process ends by itself as it does without the SDK
      const plain = await run(mode);
      const r = await run(mode, sdkEnv());
      expect(plain.code).toBe(0);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe(plain.stderr);
      expect(r.ms).toBeLessThan(plain.ms + 900);
      await collector.until((rs) => rs.length > 0, 3000);
      expect(collector.all<SentError>("errors")).toMatchObject([{ type, message, handled: false }]);
    });
  }

  it("a rejection the app's listener throws again is a crash: reported once, at level fatal, as without that listener", async () => {
    const plain = await run("rejection-handler-rethrows");
    const withSdk = await run("rejection-handler-rethrows", sdkEnv());
    expect(plain.code).toBe(1);
    expect(plain.stderr).toContain("the app's listener throws it again");
    expect(withSdk.code).toBe(plain.code);
    expect(withSdk.stderr).toBe(plain.stderr);
    expect(collector.received).toHaveLength(1);
    expect(collector.all<SentError>("errors")).toMatchObject([{ type: "TypeError", message: "rejected in a timer, the app's listener throws it again", level: "fatal", handled: false }]);
    expect(collector.all("sessions")).toEqual([{ status: "crashed", count: 1, ts: expect.any(Number) }]);
  });

  it("two copies of the package (two versions, a client each) never count each other's listener as the app's", () => {
    // another version of the package: its own registry, so its client stays active next to this one
    const other = join(tmp, "other-version.cjs");
    const src = readFileSync(DIST, "utf8");
    const changed = src.replace(/\bVERSION = "[^"]+"/, 'VERSION = "0.0.0-other"');
    expect(changed).not.toBe(src);
    writeFileSync(other, changed);
    const opts = JSON.stringify({ key: KEY, endpoint: "http://127.0.0.1:9", checks: false, crashFlushMs: 0 });
    const script = [
      `"use strict";`,
      `const a = require(${JSON.stringify(DIST)});`,
      `const b = require(${JSON.stringify(other)});`,
      `const n = () => process.listenerCount("unhandledRejection");`,
      `const ca = a.init(${opts});`,
      `const cb = b.init(${opts});`,
      `const app = () => undefined;`,
      `const out = { active: [ca.active, cb.active], before: n() };`,
      `process.on("unhandledRejection", app);`,
      `out.withApp = [n(), process.listeners("unhandledRejection").indexOf(app)];`,
      `process.off("unhandledRejection", app);`,
      `out.appGone = n();`,
      `process.stdout.write(JSON.stringify(out));`,
      // with no listener of the app's, a rejection still ends the process
      `Promise.reject(new Error("still ends the process"));`,
    ].join("\n");
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", TMPDIR: tmp } });
    expect(JSON.parse(r.stdout)).toEqual({ active: [true, true], before: 0, withApp: [3, 2], appGone: 0 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("still ends the process");
  });

  it("the SDK listens on unhandledRejection only while the app does, ahead of the app's listener; close takes it off", () => {
    const opts = JSON.stringify({ key: KEY, endpoint: "http://127.0.0.1:9", checks: false });
    const script = [
      `"use strict";`,
      `const sdk = require(${JSON.stringify(DIST)});`,
      `const n = () => process.listenerCount("unhandledRejection");`,
      `const second = () => process.listeners("unhandledRejection")[1] === app;`,
      `const meta = () => process.listenerCount("newListener") + "," + process.listenerCount("removeListener");`,
      `const app = () => undefined;`,
      `const out = { before: n() };`,
      `const metaBefore = meta();`,
      `let c = sdk.init(${opts});`,
      `out.alone = n();`,
      `process.on("unhandledRejection", app);`,
      `out.withApp = [n(), second()];`,
      `process.off("unhandledRejection", app);`,
      `out.appGone = n();`,
      `process.once("unhandledRejection", app);`,
      `out.once = [n(), second()];`,
      `process.removeAllListeners("unhandledRejection");`,
      `out.cleared = n();`,
      `process.on("unhandledRejection", app);`,
      `c.close(0)`,
      `  .then(() => {`,
      `    out.closed = n();`,
      `    c = sdk.init(${opts});`,
      `    out.appFirst = [n(), second()];`,
      `    return c.close(0);`,
      `  })`,
      `  .then(() => {`,
      `    out.closedAgain = n();`,
      `    out.metaSame = meta() === metaBefore;`,
      `    process.stdout.write(JSON.stringify(out));`,
      `  });`,
    ].join("\n");
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", TMPDIR: tmp } });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      before: 0,
      // a listener of the SDK's alone would stop Node from ending the process on a rejection: there is none
      alone: 0,
      withApp: [2, true],
      appGone: 0,
      once: [2, true],
      cleared: 0,
      closed: 1,
      appFirst: [2, true],
      closedAgain: 1,
      metaSame: true,
    });
  });
});
