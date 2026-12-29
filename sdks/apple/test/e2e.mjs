#!/usr/bin/env node
// The whole way, on this Mac: a release build without names in it, its symbols sent with `genclass symbols`, one crash
// of each kind, and what the collector (telemetry-worker, this checkout's own code) makes of them. Nothing leaves the
// machine. Needs Xcode, and `npm ci` at the repository's root.
//
//   node sdks/apple/test/e2e.mjs

import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalCollector } from "../../../telemetry-worker/scripts/local-collector.mjs";

const KIT = fileURLToPath(new URL("..", import.meta.url));
const CLI = fileURLToPath(new URL("../../../packages/cli/src/main.mjs", import.meta.url));
const say = (s) => process.stdout.write(`${s}\n`);

say("building for release");
execFileSync("swift", ["build", "-c", "release", "--product", "CrashSample"], { cwd: KIT, stdio: "ignore" });
const built = join(execFileSync("swift", ["build", "-c", "release", "--show-bin-path"], { cwd: KIT, encoding: "utf8" }).trim());
const dir = mkdtempSync(join(tmpdir(), "genclass-e2e-"));
const app = join(dir, "CrashSample");
cpSync(join(built, "CrashSample"), app);
cpSync(join(built, "CrashSample.dSYM"), join(dir, "Sample.xcarchive/dSYMs/CrashSample.dSYM"), { recursive: true });
// as Xcode does it for the App Store
execFileSync("strip", ["-rSTx", app], { stdio: "ignore" });
execFileSync("codesign", ["-s", "-", "-f", app], { stdio: "ignore" });

const run = (cmd, args, env = {}) =>
  new Promise((done) => {
    const p = spawn(cmd, args, { cwd: KIT, env: { ...process.env, ...env } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code, signal) => done({ code, signal, out }));
  });

const c = await startLocalCollector();
const bad = [];
const check = (what, is, want) => {
  const ok = want instanceof RegExp ? want.test(String(is)) : is === want;
  say(`  ${ok ? "ok " : "NO "} ${what}: ${is}`);
  if (!ok) bad.push(what);
};
try {
  const up = await run("node", [CLI, "symbols", join(dir, "Sample.xcarchive")], { GENCLASS_SECRET_KEY: c.secret, GENCLASS_HOST: c.origin, NO_COLOR: "1" });
  say(up.out.trim());
  check("symbols sent", up.code, 0);
  const source = readFileSync(join(KIT, "Sources/CrashSample/main.swift"), "utf8").split("\n");
  // the last frame of the app's own is on the line that holds this text
  const cases = [
    ["nil", "Fatal error", "Unexpectedly found nil while unwrapping an Optional value", "c.photo!"],
    ["index", "Fatal error", "Index out of range", 'case "index"'],
    ["exception", "NSInvalidArgumentException", "the date is missing", 'case "exception"'],
    ["memory", "Bad memory access", /./, 'case "memory"'],
    ["overflow", "Stack overflow", /./, "func again"],
    ["thread", "Fatal error", "Unexpectedly found nil while unwrapping an Optional value", "c.photo!"],
  ];
  for (const [how, type, message, text] of cases) {
    await c.sql("DELETE FROM issues");
    await c.sql("DELETE FROM issue_events");
    const release = `sample@1.0+${how}`;
    const args = [c.key, `${c.origin}/api`];
    const crashed = await run(app, [...args, how], { RELEASE: release });
    await run(app, [...args, "nothing"], { RELEASE: release });
    const [i] = await c.sql("SELECT * FROM issues");
    say(`${how} (${crashed.signal})`);
    check("type", i?.title, type);
    check("message", i?.message, message);
    check("place", i?.culprit, /main\.swift\)$/);
    const [s] = await c.sql("SELECT * FROM issue_events");
    const e = JSON.parse(s?.data ?? "{}");
    check("line", (e.frames ?? []).findLast((f) => f.app)?.line, source.findIndex((l) => l.includes(text)) + 1);
    for (const f of (e.frames ?? []).slice(-5)) say(`       ${f.app ? "*" : " "} ${f.fn}  ${f.file ?? ""}${f.line ? `:${f.line}` : ""}`);
  }
} finally {
  await c.close();
  rmSync(dir, { recursive: true, force: true });
}
say(bad.length ? `${bad.length} wrong` : "all right");
process.exit(bad.length ? 1 : 0);
