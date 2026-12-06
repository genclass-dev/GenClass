// Crashes and exits in a real child process: the report leaves before the process ends (a worker thread sends it
// while the main thread waits), the process ends exactly as Node ends it without the SDK, and a report that cannot
// be sent is kept on disk for the next start. Needs the build (dist/index.cjs): `npx tsup` first.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { init } from "../src/index.js";
import { KEY, settle, startCollector, type Collector } from "./helpers.js";

const CHILD = fileURLToPath(new URL("./fixtures/child.cjs", import.meta.url));
const DIST = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));

interface Run {
  code: number | null;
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
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - t0 }));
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
