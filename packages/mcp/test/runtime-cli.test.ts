// How the pinned runtime's CLI is started (src/runtime-cli.ts): without a shell on every platform, so an address or a
// folder's name is never read by one. The Windows commands are built here on any machine from an injected Host (its
// files, its environment, Node's path); "for real" runs this machine's own npx offline on a stand-in package, on
// Windows too when the suite runs there (.github/workflows/mcp.yml, job `windows`).

import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { init } from "../src/cli.js";
import { RUNTIME_VERSION } from "../src/clients.js";
import { LOCATE, NO_NPX, findNpxCli, locateCommand, npxCommand, readLocated, runRuntimeCli, thisHost, type Host, type SpawnSync } from "../src/runtime-cli.js";
import { normalUrl, runScan, spawnRunner, type Runner, type ScanReport } from "../src/scan.js";

/** While set, what the code under test starts with spawnSync goes to it instead, with the real one to hand it on to. */
type Start = (cmd: string, args: string[], o: Record<string, unknown>) => unknown;
const watch = vi.hoisted(() => ({ start: null as ((real: Start, ...a: Parameters<Start>) => unknown) | null }));
vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  const start = real.spawnSync as unknown as Start;
  return { ...real, spawnSync: (...a: Parameters<Start>) => (watch.start ? watch.start(start, ...a) : start(...a)) };
});

const SPEC = `@genclass/runtime@${RUNTIME_VERSION}`;
const NODE = "C:\\Program Files\\nodejs\\node.exe";
const NPX_CLI = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js";
const CACHE = "C:\\Users\\Jane Doe\\AppData\\Local\\npm-cache\\_npx\\0a1b2c";
const PKG = `${CACHE}\\node_modules\\@genclass\\runtime`;
const PKG_FILES = { [`${PKG}\\package.json`]: JSON.stringify({ name: "@genclass/runtime", version: RUNTIME_VERSION }), [`${PKG}\\bin\\genclass-runtime.mjs`]: "" };
/**
 * A pinned runtime with the scan's safeguards (src/scan.ts, SAFEGUARDS_AFTER), for genclass_scan of a public address:
 * with a pinned one without them the address is refused before npx is asked for anything (test/scan.test.ts).
 */
const SAFE = "0.3.5";
const SAFE_SPEC = `@genclass/runtime@${SAFE}`;
const SAFE_FILES = { [`${PKG}\\package.json`]: JSON.stringify({ name: "@genclass/runtime", version: SAFE }), [`${PKG}\\bin\\genclass-runtime.mjs`]: "" };

/** A Windows machine with these files. */
const windows = (files: string[] | Record<string, string>, env: Host["env"] = { Path: "C:\\Windows\\system32;C:\\Program Files\\nodejs\\" }, execPath = NODE): Host => {
  const all = new Map(Array.isArray(files) ? files.map((f) => [f, ""]) : Object.entries(files));
  return { platform: "win32", execPath, env, isFile: (p) => all.has(p), readText: (p) => all.get(p) ?? null };
};
/** What step 1 prints. */
const located = (path: string, node = NODE) => `${JSON.stringify([node, path, "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm", "npm/11.8.0"])}\n`;
const NPX_PATH = `${CACHE}\\node_modules\\.bin;C:\\Users\\Jane Doe\\R&D\\node_modules\\.bin;C:\\Windows\\system32`;

/** Addresses that mean something to cmd.exe, PowerShell or sh, with a space and quotes for good measure. */
const HOSTILE = [
  "https://x.example/?a&calc.exe",
  "https://x.example/?page=2&sort=asc",
  "https://x.example/a|calc.exe",
  "https://x.example/?a=<in>out&b",
  "https://x.example/^&calc.exe",
  "https://x.example/%COMSPEC%?%PATH%&!PATH!",
  'https://x.example/"&calc.exe&"',
  "https://x.example/(a) b/',;=?c d",
  "https://x.example/?$(calc.exe)`calc.exe`;calc.exe",
  "https://x.example/#&calc.exe",
  "--version",
  "-e",
  "--",
];

describe("the pinned runtime's CLI on Windows: npm's npx-cli.js run with Node (AGENT.md §4.2)", () => {
  it("builds the exact command, in a folder with a space, with no value from outside in it", () => {
    const c = locateCommand(windows([NPX_CLI]))!;
    expect(c.cmd).toBe(NODE);
    expect(c.args).toEqual([NPX_CLI, "-y", `--package=${SPEC}`, "--", "node", "-p", LOCATE]);
    // npx looks node up on the PATH
    expect(c.env.PATH).toBe("C:\\Windows\\system32;C:\\Program Files\\nodejs\\;C:\\Program Files\\nodejs");
    // npm hands these to a shell of its own: nothing in them that one reads differently once npm has escaped it
    expect(LOCATE).toMatch(/^[A-Za-z_.,()[\]]+$/);
    // elsewhere npx is a program with a shebang
    expect(locateCommand({ ...windows([]), platform: "darwin" })).toEqual({ cmd: "npx", args: ["-y", `--package=${SPEC}`, "--", "node", "-p", LOCATE], env: {} });
  });

  it("finds npx-cli.js where the installer, npm itself and the version managers keep it", () => {
    const at = (dir: string) => win32.join(dir, "node_modules", "npm", "bin", "npx-cli.js");
    const J = "C:\\Users\\Jane Doe\\AppData";
    const cases: [string, string, Host["env"], string][] = [
      ["the installer", at("C:\\Program Files\\nodejs"), {}, NODE],
      ["nvm-windows, the version's own folder", at(`${J}\\Local\\nvm\\v22.20.0`), {}, `${J}\\Local\\nvm\\v22.20.0\\node.exe`],
      ["fnm", at(`${J}\\Roaming\\fnm\\node-versions\\v22.20.0\\installation`), {}, `${J}\\Roaming\\fnm\\node-versions\\v22.20.0\\installation\\node.exe`],
      ["Volta", at(`${J}\\Local\\Volta\\tools\\image\\node\\22.20.0`), {}, `${J}\\Local\\Volta\\tools\\image\\node\\22.20.0\\node.exe`],
      ["the npm that started the server", "D:\\tools\\npm\\bin\\npx-cli.js", { npm_execpath: "D:\\tools\\npm\\bin\\npm-cli.js" }, NODE],
      ["a newer npm in npm's own prefix", at("D:\\npm-global"), { npm_config_prefix: "D:\\npm-global" }, NODE],
      ["a newer npm in the default prefix", at(`${J}\\Roaming\\npm`), { APPDATA: `${J}\\Roaming` }, NODE],
      ["a folder on the PATH, in quotes", at("E:\\node 22"), { Path: 'C:\\Windows;"E:\\node 22"' }, "C:\\Apps\\Agent.exe"],
    ];
    for (const [name, file, env, execPath] of cases) expect(findNpxCli(windows([file], env, execPath)), name).toBe(file);
    // npx.cmd prefers the newer npm in the global folder to the one that came with Node; so does this
    expect(findNpxCli(windows([NPX_CLI, at(`${J}\\Roaming\\npm`)], { APPDATA: `${J}\\Roaming` }))).toBe(at(`${J}\\Roaming\\npm`));
    // pnpm and yarn set npm_execpath too, to their own file; a relative folder on the PATH is the project's
    expect(findNpxCli(windows([NPX_CLI], { npm_execpath: "D:\\pnpm\\bin\\pnpm.cjs" }))).toBe(NPX_CLI);
    expect(findNpxCli(windows([at("tools"), at(".")], { Path: "tools;.;;" }))).toBeNull();
  });

  it("inside a program that is not Node, npx-cli.js runs with the node.exe on the PATH", () => {
    const c = npxCommand(["-v"], windows([NPX_CLI, NODE], { Path: "C:\\Program Files\\nodejs" }, "C:\\Users\\Jane Doe\\Agent\\Agent.exe"))!;
    expect(c.cmd).toBe(NODE);
    expect(c.args).toEqual([NPX_CLI, "-v"]);
  });

  it("no npx-cli.js: a version manager's npx.exe, else nothing at all; never npx.cmd", () => {
    const env = { Path: "C:\\Volta" };
    expect(npxCommand(["-v"], windows(["C:\\Volta\\npx.exe", "C:\\Volta\\npx.cmd"], env))).toEqual({ cmd: "C:\\Volta\\npx.exe", args: ["-v"], env: {} });
    expect(npxCommand(["-v"], windows(["C:\\Volta\\npx.cmd", "C:\\Volta\\npx.bat"], env))).toBeNull();
    expect(npxCommand(["-v"], windows([], {}))).toBeNull();
  });

  it("reads where the package is from what npx printed: the pinned version only, its own bin", () => {
    const host = windows(PKG_FILES);
    const cli = readLocated(`npm notice something\r\n${located(NPX_PATH)}`, host)!;
    expect(cli.node).toBe(NODE);
    expect(cli.bin).toBe(`${PKG}\\bin\\genclass-runtime.mjs`);
    // what npx would have set for the command: scan finds a global Playwright through the prefix
    expect(cli.env).toEqual({ PATH: NPX_PATH, npm_config_prefix: "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm", npm_config_user_agent: "npm/11.8.0" });
    // another version, no package, a .bin folder that is not absolute, output that is something else
    expect(readLocated(located(NPX_PATH), windows({ ...PKG_FILES, [`${PKG}\\package.json`]: '{"version":"0.0.1"}' }))).toBeNull();
    expect(readLocated(located(NPX_PATH), windows({ ...PKG_FILES, [`${PKG}\\package.json`]: "not json" }))).toBeNull();
    expect(readLocated(located(NPX_PATH), windows([]))).toBeNull();
    expect(readLocated(located("node_modules\\.bin"), host)).toBeNull();
    for (const out of ["", "npm warn", "[1]", "[not json", "{}", '["node","C:\\\\x"]']) expect(readLocated(out, host), out).toBeNull();
  });
});

describe("genclass_scan on Windows: the address is one argument of Node's and nothing else's", () => {
  const report = (url: string): ScanReport => ({ format: "genclass-scan/1", url, ranAt: "local", score: { value: 100, basis: "visual" }, summary: { total: 0 }, views: [], findings: [], notes: [] });
  type Call = { cmd: string; args: string[]; env?: Record<string, string> };
  const runner = (calls: Call[]): Runner => async (cmd, args, o) => {
    calls.push({ cmd, args, env: o.env });
    return args.includes(LOCATE) ? { code: 0, stdout: located(NPX_PATH), stderr: "" } : { code: 0, stdout: JSON.stringify(report(args[2])), stderr: "" };
  };
  const project = mkdtempSync(join(tmpdir(), "gc-mcp-win-"));
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  it.each(HOSTILE)("%s", async (raw) => {
    const calls: Call[] = [];
    const r = await runScan({ url: raw }, project, runner(calls), windows({ ...SAFE_FILES, [NPX_CLI]: "" }), SAFE);
    expect(r.isError, r.text).toBeUndefined();
    const url = new URL(/^https?:/.test(raw) ? raw : `https://${raw}`).href;
    expect(calls).toHaveLength(2);
    // npx never sees it: npm would hand it to cmd.exe
    expect(calls[0].args).toEqual([NPX_CLI, "-y", `--package=${SAFE_SPEC}`, "--", "node", "-p", LOCATE]);
    expect(calls[1].cmd).toBe(NODE);
    expect(calls[1].args).toEqual([`${PKG}\\bin\\genclass-runtime.mjs`, "scan", url, "--json", "--local"]);
    expect(calls[1].env!.PATH).toBe(NPX_PATH);
    expect(url).toMatch(/^https:\/\//); // so the CLI never reads it as an option
  });

  it("an address with a line break or another control character in it is refused, and nothing runs", async () => {
    for (const raw of ["https://x.example/\ncalc.exe", "https://x.example/\r\n&calc.exe", "https://x.example/\u0000a", "https://x.\texample/", "https://x.example/\u001b[2J", "https://x.example/\u007f"]) {
      const calls: Call[] = [];
      const r = await runScan({ url: raw }, project, runner(calls), windows({ ...SAFE_FILES, [NPX_CLI]: "" }), SAFE);
      expect(r.isError, JSON.stringify(raw)).toBe(true);
      expect(r.text).toContain("control character");
      expect(calls).toHaveLength(0);
    }
    // the white space around a pasted address is not part of it
    expect(normalUrl("  https://x.example/a \n")).toEqual({ url: "https://x.example/a" });
  });

  it("npm cannot be found: says what to run, without the address in the command, and runs nothing", async () => {
    const calls: Call[] = [];
    const r = await runScan({ url: "https://x.example/?a&calc.exe" }, project, runner(calls), windows(["C:\\Program Files\\nodejs\\npx.cmd"]), SAFE);
    expect(calls).toHaveLength(0);
    expect(r.isError).toBe(true);
    expect(r.text).toContain(NO_NPX);
    expect(/`([^`]+)`/.exec(r.text)![1]).toBe(`npm install -D ${SAFE_SPEC}`);
  });

  it("npx fails, or its copy is not there: says so, and never what it printed (the environment is in there)", async () => {
    const host = windows([NPX_CLI]);
    const down = await runScan({ url: "https://x.example/" }, project, async () => ({ code: 1, stdout: "SECRET", stderr: "npm error code ENOTFOUND\nnpm error network" }), host, SAFE);
    expect(down.isError).toBe(true);
    expect(down.text).toContain("npm error code ENOTFOUND");
    const quiet = await runScan({ url: "https://x.example/" }, project, async () => ({ code: 7, stdout: "SECRET", stderr: "" }), host, SAFE);
    expect(quiet.text).toContain("npx stopped with exit code 7");
    const gone = await runScan({ url: "https://x.example/" }, project, async () => ({ code: 0, stdout: located(`C:\\SECRET;${NPX_PATH}`), stderr: "" }), host, SAFE);
    expect(gone.text).toContain(`its copy of ${SAFE_SPEC} was not found`);
    for (const r of [down, quiet, gone]) expect(r.text).not.toContain("SECRET");
  });
});

describe("genclass-mcp init on Windows: the project's folder is one argument of Node's", () => {
  const cwd = "C:\\Users\\Jane Doe\\R&D %COMSPEC% ^(x)";
  const args = ["init", "--agent-link", "--cwd", cwd, "--yes"];
  it("fetches with npx, then runs the bin with Node, neither through a shell", () => {
    const calls: { cmd: string; args: string[]; o: Parameters<SpawnSync>[2] }[] = [];
    const run: SpawnSync = (cmd, a, o) => (calls.push({ cmd, args: a, o }), calls.length === 1 ? { status: 0, stdout: located(NPX_PATH) } : { status: 3 });
    expect(runRuntimeCli(args, cwd, windows({ ...PKG_FILES, [NPX_CLI]: "" }), run)).toEqual({ code: 3 });
    expect(calls[0]).toMatchObject({ cmd: NODE, args: [NPX_CLI, "-y", `--package=${SPEC}`, "--", "node", "-p", LOCATE], o: { cwd, shell: false } });
    expect(calls[1]).toMatchObject({ cmd: NODE, args: [`${PKG}\\bin\\genclass-runtime.mjs`, ...args], o: { cwd, shell: false, stdio: ["inherit", "inherit", "inherit"] } });
  });

  it("says why when it did not get that far", () => {
    const host = windows({ ...PKG_FILES, [NPX_CLI]: "" });
    expect(runRuntimeCli(args, cwd, windows([]), () => ({ status: 0 }))).toEqual({ code: 1, why: NO_NPX });
    expect(runRuntimeCli(args, cwd, host, () => ({ status: null, error: new Error("spawn EPERM") })).why).toContain("spawn EPERM");
    expect(runRuntimeCli(args, cwd, host, () => ({ status: 1 }))).toEqual({ code: 1 });
    expect(runRuntimeCli(args, cwd, host, () => ({ status: 0, stdout: "" })).why).toContain("was not found");
    expect(
      runRuntimeCli(args, cwd, host, () => {
        throw new Error("spawn EINVAL");
      }),
    ).toEqual({ code: 1, why: "spawn EINVAL" });
  });
});

// The real thing: this machine's npx (offline, a cache of its own), its shell, a stand-in @genclass/runtime at the
// pinned version whose bin writes down the arguments it got. No network, nothing outside a temporary folder.
describe("for real: this machine's npx and Node, offline", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "gc-mcp-npx-")));
  const pkg = join(root, "stand-in");
  // the same at a version with the scan's safeguards, for genclass_scan of a public address (SAFE)
  const pkgSafe = join(root, "stand-in-safe");
  const app = join(root, "Jane Doe R&D (x)");
  const got = join(root, "argv.json");
  const canary = join(app, "ran.txt");
  const shellLog = join(root, "shell.log");
  const win = process.platform === "win32";
  // set for this whole process, so npm is offline whichever way the code under test starts it
  const env: Record<string, string> = {
    npm_config_cache: join(root, "cache"),
    npm_config_userconfig: join(root, "npmrc"),
    npm_config_offline: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
  };
  /** The stand-in in place of the registry's package, however npx is told its name. */
  const local = (args: string[]) =>
    args.map((a) => (a === SPEC ? pkg : a === `--package=${SPEC}` ? `--package=${pkg}` : a === SAFE_SPEC ? pkgSafe : a === `--package=${SAFE_SPEC}` ? `--package=${pkgSafe}` : a));

  beforeAll(() => {
    mkdirSync(app);
    writeFileSync(join(root, "npmrc"), "");
    for (const [dir, version] of [[pkg, RUNTIME_VERSION], [pkgSafe, SAFE]] as const) {
      mkdirSync(join(dir, "bin"), { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@genclass/runtime", version, type: "module", bin: { "genclass-runtime": "bin/genclass-runtime.mjs" } }));
      writeFileSync(
        join(dir, "bin", "genclass-runtime.mjs"),
        `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(got)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
console.log(JSON.stringify({ format: "genclass-scan/1", url: process.argv[3], ranAt: "local", score: { value: 100, basis: "visual" }, summary: { total: 0 }, views: [], findings: [], notes: [] }));
`,
      );
    }
    // in the project's folder, where cmd.exe looks first: a command an address could name
    writeFileSync(join(app, "gc-canary.cmd"), "@echo ran> ran.txt\r\n");
    if (!win) {
      // the shell npm runs its command with, writing down what it was given
      writeFileSync(join(root, "sh"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${shellLog}'\nexec /bin/sh "$@"\n`);
      chmodSync(join(root, "sh"), 0o755);
      env.npm_config_script_shell = join(root, "sh");
    }
    Object.assign(process.env, env);
  });
  afterAll(() => {
    for (const k of Object.keys(env)) delete process.env[k];
    rmSync(root, { recursive: true, force: true, maxRetries: 5 }); // Windows holds a folder a moment longer
  });

  const real: Runner = (cmd, args, o) => spawnRunner(cmd, local(args), o);

  it.each([
    "https://x.example/?a&gc-canary.cmd&b=%COMSPEC%^&gc-canary.cmd",
    'https://x.example/a|gc-canary.cmd|!PATH!/"&gc-canary.cmd&"',
    "https://x.example/?a=$(touch${IFS}ran.txt)`touch${IFS}ran.txt`;touch${IFS}ran.txt;'",
    "https://x.example/?page=2&sort=asc",
  ])("genclass_scan %s", async (raw) => {
    rmSync(got, { force: true });
    const r = await runScan({ url: raw }, app, real, undefined, SAFE);
    expect(r.isError, r.text).toBeUndefined();
    const { argv, cwd } = JSON.parse(readFileSync(got, "utf8")) as { argv: string[]; cwd: string };
    expect(argv).toEqual(["scan", new URL(raw).href, "--json", "--local"]);
    expect(realpathSync.native(cwd)).toBe(app); // Playwright resolves from the project
    expect(existsSync(canary)).toBe(false);
    if (!win) {
      const log = readFileSync(shellLog, "utf8");
      expect(log).toContain("process.execPath"); // npm's shell ran the constant
      expect(log).not.toContain("x.example"); // and never saw the address
    }
  });

  it("genclass-mcp init in a folder with a space, & and parentheses in its name", () => {
    const args = ["init", "--agent-link", "--cwd", app, "--yes"];
    const cmds: string[] = [];
    // the real spawnSync, with the stand-in package in place of the registry's and nothing on the test's terminal
    const run: SpawnSync = (cmd, a, o) => (cmds.push(cmd), spawnSync(cmd, local(a), { ...o, stdio: ["ignore", "pipe", "pipe"] } as SpawnSyncOptionsWithStringEncoding));
    rmSync(got, { force: true });
    expect(runRuntimeCli(args, app, thisHost(), run)).toEqual({ code: 0 });
    expect(cmds).toHaveLength(2);
    expect((JSON.parse(readFileSync(got, "utf8")) as { argv: string[] }).argv).toEqual(args);
    expect(existsSync(canary)).toBe(false);
  });

  it("the command itself, genclass-mcp init: that is how it starts them, and on Windows no shell either", () => {
    const dir = join(root, "Jane Doe R&D (init)");
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), "{}");
    const run = () => {
      const said: string[] = [];
      const io = { cwd: dir, env: {}, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
      expect(init(io, { link: true, yes: true, skill: false })).toBe(0);
      return said.join("");
    };
    const calls: { args: string[]; shell: unknown }[] = [];
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    rmSync(got, { force: true });
    try {
      watch.start = (start, cmd, a, o) => (calls.push({ args: a, shell: o.shell }), start(cmd, local(a), { ...o, stdio: ["ignore", "pipe", "pipe"] }));
      expect(run()).toContain("Left to do:");
      const args = ["init", "--agent-link", "--cwd", dir, "--yes"];
      expect((JSON.parse(readFileSync(got, "utf8")) as { argv: string[] }).argv).toEqual(args);
      expect(calls.map((c) => c.shell)).toEqual([false, false]);
      expect(calls[0].args.at(-1)).toBe(LOCATE); // npx is told nothing of the folder
      expect(calls[0].args.join(" ")).not.toContain("Jane Doe R&D");
      expect(calls[1].args.slice(1)).toEqual(args);

      // a pretend Windows (npm is found there only when this is one): whatever starts, starts without a shell
      calls.length = 0;
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      watch.start = (_start, _cmd, a, o) => (calls.push({ args: a, shell: o.shell }), { status: 1 });
      const said = run();
      expect(calls.filter((c) => c.shell !== false || c.args.includes(dir))).toEqual([]);
      if (!win) expect(said).toContain(`${NO_NPX}. To run it yourself, in this folder: npx -y ${SPEC} init --agent-link`);
      expect(said).toContain("Your app is not connected yet");
    } finally {
      watch.start = null;
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("spawnRunner: a program that is not there, and an argument no platform takes, are results, not throws", async () => {
    expect((await spawnRunner(join(root, "nothing-here"), [], { cwd: root, timeoutMs: 5000 })).code).toBeNull();
    const r = await spawnRunner(process.execPath, ["a\u0000b"], { cwd: root, timeoutMs: 5000 });
    expect(r.code).toBeNull();
    expect(r.stderr).not.toBe("");
  });
});
