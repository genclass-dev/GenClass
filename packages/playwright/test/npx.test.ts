// What npx really does with the commands we print, with the npm this machine has: `npx -p @genclass/playwright <command>`
// runs the copy installed in the project without asking the registry for anything and hands every argument to the
// command, and where nothing is installed it asks npm for our packages only. The layouts the README tells
// apart (workspaces, a global copy, one of the two packages installed) are run too. The registry here is a server in
// this process that has no package, or the stand-ins a test gives it, and writes down what it was asked for; nothing
// leaves the machine.
// (packages/runtime/test/npx-names.test.ts checks the text of every command in the repository.)

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { USAGE } from "../src/cli.js";
import { RUN_USAGE } from "../src/run.js";
import { here } from "./helpers.js";

const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as { bin: Record<string, string> };
const readme = readFileSync(join(here, "..", "README.md"), "utf8");

let root: string;
let registry: Server;
let asked: string[] = [];
/** The packed packages the registry has, by name. */
const served = new Map<string, Buffer>();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "genclass-npx-"));
  registry = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? "").slice(1);
    const file = served.get(path.replace(/^tarball\//, ""));
    if (file && path.startsWith("tarball/")) return res.writeHead(200).end(file);
    if (req.method === "GET") asked.push(path);
    if (!file) return res.writeHead(404, { "content-type": "application/json" }).end("{}");
    const dist = { tarball: `http://${req.headers.host}/tarball/${encodeURIComponent(path)}`, integrity: `sha512-${createHash("sha512").update(file).digest("base64")}` };
    const version = { name: path, version: "9.0.0", dist, ...(path === "@genclass/playwright" ? { bin: pkg.bin } : {}) };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: path, "dist-tags": { latest: "9.0.0" }, versions: { "9.0.0": version } }));
  });
  await new Promise<void>((done) => registry.listen(0, "127.0.0.1", done));
});

afterAll(async () => {
  await new Promise((done) => registry.close(done));
  rmSync(root, { recursive: true, force: true });
});

/**
 * A stand-in for this package in `modules` (a node_modules folder), its commands linked from `bin`. They print their
 * arguments, and on stderr whether they see a runtime where findRuntimeDir looks: from their own file, then from the
 * working directory.
 */
function install(modules: string, bin: string, version = "0.0.1"): string {
  const own = join(modules, "@genclass", "playwright");
  mkdirSync(own, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(own, "package.json"), JSON.stringify({ name: "@genclass/playwright", version, type: "module", bin: pkg.bin }));
  for (const [command, file] of Object.entries(pkg.bin)) {
    mkdirSync(dirname(join(own, file)), { recursive: true });
    writeFileSync(
      join(own, file),
      `#!/usr/bin/env node
import { createRequire } from "node:module";
const sees = [import.meta.url, process.cwd() + "/noop.js"].some((from) => { try { return !!createRequire(from).resolve("@genclass/runtime/package.json"); } catch { return false; } });
console.error("version ${version}, runtime " + (sees ? "found" : "missing"));
console.log(JSON.stringify([${JSON.stringify(command)}, ...process.argv.slice(2)]));
`,
    );
    chmodSync(join(own, file), 0o755);
    symlinkSync(relative(bin, join(own, file)), join(bin, command));
  }
  return own;
}

/** A project folder, with that stand-in when `installed`. `more` goes in its package.json. */
function project(name: string, installed: boolean, more: Record<string, unknown> = {}): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", private: true, ...more }));
  if (installed) install(join(dir, "node_modules"), join(dir, "node_modules", ".bin"));
  return dir;
}

/** A package of the workspace in `dir`, with a package.json of its own and nothing installed in it. */
function workspacePackage(dir: string): string {
  const web = join(dir, "packages", "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "package.json"), JSON.stringify({ name: "web", version: "1.0.0" }));
  return web;
}

/** Packs a folder the way npm does and puts it in the registry. */
function serve(name: string, dir: string): void {
  const top = join(root, `pack-${served.size}`);
  mkdirSync(top);
  symlinkSync(dir, join(top, "package"));
  served.set(name, execFileSync("tar", ["-czhf", "-", "-C", top, "package"]));
}

/** Runs npx with these arguments in a folder, with npm's settings and global packages in the test's own folder and an empty cache per folder. */
function npx(cwd: string, args: string[], globals = "prefix"): Promise<{ code: number | null; out: string; err: string; asked: string[] }> {
  asked = [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(npm_|init_cwd$|node_options$)/i.test(k)));
  Object.assign(env, {
    npm_config_registry: `http://127.0.0.1:${(registry.address() as AddressInfo).port}/`,
    npm_config_cache: join(cwd, ".npm-cache"),
    npm_config_userconfig: join(root, "npmrc"),
    npm_config_globalconfig: join(root, "global-npmrc"),
    npm_config_prefix: join(root, globals),
    npm_config_update_notifier: "false",
    npm_config_fetch_retries: "0",
  });
  return new Promise((done, fail) => {
    const p = spawn("npx", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", fail);
    p.on("close", (code) => done({ code, out, err, asked: [...new Set(asked)].sort() }));
  });
}

describe.skipIf(process.platform === "win32")("the printed npx commands, run by this machine's npx", { timeout: 60000 }, () => {
  it("run the installed copy, ask the registry for nothing and pass every argument on", async () => {
    const dir = project("installed", true);
    const report = await npx(dir, ["-p", "@genclass/playwright", "genclass-playwright-report", "--max-chars", "0", "-p", "--yes", "--out", "-"]);
    expect(report, report.err).toMatchObject({ code: 0, asked: [] });
    expect(JSON.parse(report.out)).toEqual(["genclass-playwright-report", "--max-chars", "0", "-p", "--yes", "--out", "-"]);
    const run = await npx(dir, ["-p", "@genclass/playwright", "genclass-playwright-run", "--project", "chromium", "--grep", "one order", "a.spec.ts"]);
    expect(run, run.err).toMatchObject({ code: 0, asked: [] });
    expect(JSON.parse(run.out)).toEqual(["genclass-playwright-run", "--project", "chromium", "--grep", "one order", "a.spec.ts"]);
  });

  it("where nothing is installed, ask npm for our packages only; the bare command asks for its own name", async () => {
    const dir = project("empty", false);
    const both = await npx(dir, ["-p", "@genclass/playwright", "-p", "@genclass/runtime", "genclass-playwright-run"]);
    // npm gives up at the first answer, so the second name may not have been asked for yet
    expect(both.asked).toContain("@genclass/playwright");
    expect(both.asked.filter((name) => !["@genclass/playwright", "@genclass/runtime"].includes(name))).toEqual([]);
    expect((await npx(dir, ["-p", "@genclass/playwright", "genclass-playwright-report", "--max-chars", "0"])).asked).toEqual(["@genclass/playwright"]);
    // why no text of ours has this form
    expect((await npx(dir, ["genclass-playwright-run"])).asked).toEqual(["genclass-playwright-run"]);
  });

  it("use the root's copy from a package of an npm workspace, but no global copy and no pnpm workspace root's: as the README says", async () => {
    const command = ["-p", "@genclass/playwright", "genclass-playwright-run"];
    const web = workspacePackage(project("npm-workspace", true, { workspaces: ["packages/*"] }));
    expect(await npx(web, command)).toMatchObject({ code: 0, asked: [] });

    const pnpm = project("pnpm-workspace", true);
    writeFileSync(join(pnpm, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    expect(await npx(pnpm, command)).toMatchObject({ code: 0, asked: [] });
    expect((await npx(workspacePackage(pnpm), command)).asked).toEqual(["@genclass/playwright"]);

    install(join(root, "global", "lib", "node_modules"), join(root, "global", "bin"));
    expect((await npx(project("beside-global", false), command, "global")).asked).toEqual(["@genclass/playwright"]);
    // it is there: the bare command finds it
    expect(await npx(join(root, "beside-global"), ["genclass-playwright-run"], "global")).toMatchObject({ code: 0, asked: [] });
  });

  it("with both packages named: enough where neither is installed, not where only @genclass/playwright is, so there the runtime has to be installed", async () => {
    const runtime = join(root, "runtime");
    mkdirSync(runtime);
    writeFileSync(join(runtime, "package.json"), JSON.stringify({ name: "@genclass/runtime", version: "9.0.0" }));
    serve("@genclass/runtime", runtime);
    serve("@genclass/playwright", install(join(root, "release"), join(root, "release-bin"), "9.0.0"));
    try {
      const command = ["-y", "-p", "@genclass/playwright", "-p", "@genclass/runtime", "genclass-playwright-run", "--list"];
      const neither = await npx(project("neither", false), command);
      expect(neither, neither.err).toMatchObject({ code: 0, out: '["genclass-playwright-run","--list"]\n' });
      expect(neither.err).toContain("version 9.0.0, runtime found");
      // npx fetches the runtime into its cache and runs the project's copy, which does not look there (a cache that
      // has both from an earlier run answers instead, so the advice cannot be this command)
      const one = await npx(project("only-playwright", true), command);
      expect(one, one.err).toMatchObject({ code: 0, asked: ["@genclass/runtime"] });
      expect(one.err).toContain("version 0.0.1, runtime missing");
    } finally {
      served.clear();
    }
  });
});

describe("the printed npx commands, as text", () => {
  it("the usage of both commands and the README name the package", () => {
    expect(USAGE).toContain("\nwith npx: npx -p @genclass/playwright genclass-playwright-report ...\n");
    // the second form is for a project with neither package only: see "with both packages named" above
    expect(RUN_USAGE).toContain("\nwith npx, both packages installed: npx -p @genclass/playwright genclass-playwright-run ...\nwith npx, neither installed:       npx -p @genclass/playwright -p @genclass/runtime genclass-playwright-run ...\n");
    // no comment behind a command: zsh on a Mac hands its words to the command when the line is pasted
    for (const command of Object.keys(pkg.bin)) expect(readme).toMatch(new RegExp(`\\nnpx -p @genclass/playwright ${command}(?=[ \\n])(?! +#)`));
    expect(readme).toContain("run: npx -p @genclass/playwright genclass-playwright-report --max-chars 300000 --out - >>");
  });

  it("the published notes give the command that works, and say nothing about names on npm that are not ours", () => {
    const notes = readFileSync(join(here, "..", "CHANGELOG.md"), "utf8");
    for (const command of Object.keys(pkg.bin)) expect(notes).toContain(`npx -p @genclass/playwright ${command}`);
    for (const text of [notes, readme]) expect(text.replace(/\s+/g, " ")).not.toMatch(/not (?:a )?packages? of ours|names? alone|stranger's code|ask(?:ed)? npm for a package/i);
  });

  it("the README says where npx does not use a copy that is there, and where naming both packages is not enough", () => {
    const text = readme.replace(/\s+/g, " ");
    expect(text).toContain("It does not look at a global copy, nor, from a package of a pnpm workspace, at the one installed at the root: there, `pnpm exec genclass-playwright-run`");
    expect(text).toContain("in a project that has neither package, let npx fetch both: `npx -p @genclass/playwright -p @genclass/runtime genclass-playwright-run`. Where `@genclass/playwright` is installed and `@genclass/runtime` is not, install the runtime");
  });
});
