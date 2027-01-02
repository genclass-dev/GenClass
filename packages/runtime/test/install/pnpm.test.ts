// `init` and `remove` when the package manager does its work and still ends with an error: pnpm 11 and later exit 1
// while a dependency's install script waits for a yes or no (ERR_PNPM_IGNORED_BUILDS; onnxruntime-web brings
// protobufjs, which has one). A stand-in for pnpm does what the real one was seen to do (12.15.0 and 12.30.1); no
// network. The real package managers are walked by hand (the pull request says how).

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { VERSION } from "../../bin/lib/version.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(HERE, "..", "..", "bin", "genclass-runtime.mjs");
const MOCK_FETCH = resolve(HERE, "mock-fetch.mjs");
const roots: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), name));
  roots.push(dir);
  return dir;
};
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const CONFIG = temp("gc-pnpm-cfg-");

/**
 * The stand-in, as `pnpm`, `npm` and `yarn` on PATH. FAKE_PM says how it ends:
 *   ok        does the work, exit 0
 *   ignored   does the work, records FAKE_PENDING in node_modules/.modules.yaml, exit 1
 *   error     does the work, exit 1 with nothing recorded (a script of the project's own failed)
 *   notfound  touches nothing, exit 1
 *   halfway   package.json, the lockfile and a new pnpm-workspace.yaml written, no package, exit 1
 */
const FAKE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const how = process.env.FAKE_PM, [verb, spec] = process.argv.slice(2);
const root = process.env.FAKE_ROOT || process.cwd();
const dir = "node_modules/@genclass/runtime";
if (how === "notfound") { console.error("ERR_PNPM_NO_MATCHING_VERSION"); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const add = verb === "add" || verb === "install";
if (add) pkg.dependencies = { ...pkg.dependencies, "@genclass/runtime": spec.replace("@genclass/runtime@", "") };
else if (how !== "stuck") { delete pkg.dependencies["@genclass/runtime"]; if (!Object.keys(pkg.dependencies).length) delete pkg.dependencies; }
fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\\n");
fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0' # changed\\n");
if (how === "halfway") { fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "minimumReleaseAgeExclude: []\\n"); console.error("ERR_PNPM_FETCH_500"); process.exit(1); }
if (how === "stuck") process.exit(1);
if (add) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + "/package.json", JSON.stringify({ name: "@genclass/runtime", version: process.env.FAKE_VERSION })); }
else fs.rmSync(dir, { recursive: true, force: true });
if (how === "ignored") {
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules/.modules.yaml"), JSON.stringify({ ignoredBuilds: process.env.FAKE_PENDING.split(",") }));
  console.error("ERR_PNPM_IGNORED_BUILDS");
}
process.exit(how === "ok" ? 0 : 1);
`;
const PATH_DIR = temp("gc-pnpm-bin-");
for (const name of ["pnpm", "npm", "yarn"]) {
  writeFileSync(join(PATH_DIR, name), FAKE);
  chmodSync(join(PATH_DIR, name), 0o755);
}

const APP = `document.title = "Shop";\n`;
const PACKAGE = JSON.stringify({ name: "shop", private: true, devDependencies: { vite: "^8.0.0" } }, null, 2) + "\n";
const LOCK = "lockfileVersion: '9.0'\n";

function app(dir = temp("gc-pnpm-"), lock: string | null = "pnpm-lock.yaml"): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), PACKAGE);
  writeFileSync(join(dir, "index.html"), `<!doctype html><html><head><title>Shop</title></head><body><script type="module" src="/src/main.js"></script></body></html>\n`);
  writeFileSync(join(dir, "src/main.js"), APP);
  if (lock) writeFileSync(join(dir, lock), LOCK);
  return dir;
}

function run(dir: string, how: string, args: string[], env: Record<string, string> = {}): { code: number; out: string } {
  const o = {
    encoding: "utf8" as const,
    env: {
      ...process.env, GENCLASS_HOST: "", XDG_CONFIG_HOME: CONFIG, APPDATA: CONFIG, GENCLASS_TEST_FETCH: "fail", NO_COLOR: "1", FORCE_COLOR: "0",
      PATH: `${PATH_DIR}${delimiter}${process.env.PATH}`, FAKE_PM: how, FAKE_PENDING: "protobufjs@7.6.6", FAKE_VERSION: VERSION, ...env,
    },
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
  };
  try {
    return { code: 0, out: execFileSync(process.execPath, ["--import", pathToFileURL(MOCK_FETCH).href, BIN, ...args, "--cwd", dir], o) };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}
const INIT = ["init", "--yes", "--no-token", "--no-network"];
const text = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const APPROVE = "pnpm install fails until you run pnpm approve-builds";

describe.skipIf(process.platform === "win32")("init and remove when pnpm does the work and ends with an error", () => {
  it("the package is there: init sets the app up, and one sentence says what pnpm still wants", () => {
    const dir = app();
    const r = run(dir, "ignored", INIT);
    expect(r.code, r.out).toBe(0);
    expect(text(dir, "src/main.js")).toBe(`import "@genclass/runtime/auto"; // genclass:init\n${APP}`);
    expect(r.out).toContain("GenClass Runtime is set up.");
    expect(r.out).not.toContain("failed");
    const lines = r.out.split("\n");
    const at = lines.findIndex((l) => l.includes(APPROVE));
    expect(lines[at + 1]).toBe("    (leave protobufjs off) and commit pnpm-workspace.yaml.");
    for (const l of [lines[at], lines[at + 1]]) expect(l.length).toBeLessThanOrEqual(58);
    // the answer is the person's: nothing is approved (or refused) for them
    expect(existsSync(join(dir, "pnpm-workspace.yaml"))).toBe(false);
  });

  it("an install that ends well says none of it", () => {
    const dir = app();
    const r = run(dir, "ok", INIT);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("approve-builds");
    expect(r.out).not.toContain("ended with an error");
  });

  it("in a workspace, pnpm's record is at the root; another package's script is not called GenClass's", () => {
    const root = temp("gc-pnpm-ws-");
    writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: [apps/*]\n");
    writeFileSync(join(root, "pnpm-lock.yaml"), LOCK);
    const dir = app(join(root, "apps/web"), null);
    const r = run(dir, "ignored", INIT, { FAKE_ROOT: root, FAKE_PENDING: "@scope/native@1.0.0,core-js@3.39.0" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`${APPROVE}\n    and commit pnpm-workspace.yaml.`);
    expect(text(root, "pnpm-workspace.yaml")).toBe("packages: [apps/*]\n");
  });

  it("an error for another reason, or from another package manager, is named and does not stop init", () => {
    for (const [pm, lock] of [["pnpm", "pnpm-lock.yaml"], ["npm", "package-lock.json"], ["yarn", "yarn.lock"]]) {
      const dir = app(undefined, lock);
      const r = run(dir, "error", INIT);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(`${pm} ended with an error, but the change was made.`);
      expect(r.out).not.toContain("approve-builds");
      expect(text(dir, "src/main.js")).toContain("genclass:init");
    }
  });

  it("a real failure is one: exit code 1 and every file as it was", () => {
    for (const how of ["notfound", "halfway"]) {
      const dir = app();
      const r = run(dir, how, INIT);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("pnpm could not install @genclass/runtime, so no files were changed.");
      expect(r.out).not.toContain("approve-builds");
      expect(text(dir, "package.json")).toBe(PACKAGE);
      expect(text(dir, "src/main.js")).toBe(APP);
      expect(text(dir, "pnpm-lock.yaml")).toBe(LOCK);
      expect(existsSync(join(dir, "pnpm-workspace.yaml"))).toBe(false);
    }
  });

  it("an upgrade counts only when the version changed: the old copy in node_modules is no proof", () => {
    const old = () => {
      const dir = app();
      writeFileSync(join(dir, "package.json"), JSON.stringify({ ...JSON.parse(PACKAGE), dependencies: { "@genclass/runtime": "^0.2.0" } }, null, 2) + "\n");
      mkdirSync(join(dir, "node_modules/@genclass/runtime"), { recursive: true });
      writeFileSync(join(dir, "node_modules/@genclass/runtime/package.json"), JSON.stringify({ name: "@genclass/runtime", version: "0.2.2" }));
      return dir;
    };
    const offline = old();
    const no = run(offline, "notfound", INIT);
    expect(no.code, no.out).toBe(1);
    expect(no.out).toContain("so no files were changed");
    expect(text(offline, "src/main.js")).toBe(APP);
    const yes = run(old(), "ignored", INIT);
    expect(yes.code, yes.out).toBe(0);
    expect(yes.out).toContain(APPROVE);
  });

  it("the package alone (GenClass imported already, a mode switch): the same rule", () => {
    const dir = app();
    writeFileSync(join(dir, "src/main.js"), `import "@genclass/runtime/auto"; // genclass:init\n${APP}`);
    const only = run(dir, "ignored", INIT);
    expect(only.code, only.out).toBe(0);
    expect(only.out).toContain(APPROVE);
    const dir2 = app();
    writeFileSync(join(dir2, "src/main.js"), `import "@genclass/runtime/auto"; // genclass:init\n${APP}`);
    expect(run(dir2, "notfound", [...INIT, "--mode", "guard"]).code).toBe(1);
    expect(text(dir2, "src/main.js")).toContain(`"@genclass/runtime/auto";`);
    const sw = run(dir2, "ignored", [...INIT, "--mode", "guard"]);
    expect(sw.code, sw.out).toBe(0);
    expect(text(dir2, "src/main.js")).toContain(`"@genclass/runtime/auto/guard";`);
  });

  it("remove: gone is gone, whatever the exit code; still there is a failure with the command to run", () => {
    const dir = app();
    expect(run(dir, "ok", INIT).code).toBe(0);
    const r = run(dir, "ignored", ["remove", "--yes"], { FAKE_PENDING: "core-js@3.39.0" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("GenClass Runtime is removed.");
    expect(r.out).toContain(APPROVE);
    expect(text(dir, "package.json")).toBe(PACKAGE);
    expect(text(dir, "src/main.js")).toBe(APP);
    const stuck = app();
    expect(run(stuck, "ok", INIT).code).toBe(0);
    const s = run(stuck, "stuck", ["remove", "--yes"]);
    expect(s.code, s.out).toBe(1);
    expect(s.out).toContain("uninstalling @genclass/runtime failed; run pnpm remove @genclass/runtime yourself");
  });
});
