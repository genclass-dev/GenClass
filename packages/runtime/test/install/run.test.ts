// Starting a package manager on Windows (bin/lib/run.mjs): the exact cmd.exe line, and that what comes out of cmd.exe's
// two parses (its own, then the batch file's %*) is the argument that went in. cmd.exe is modelled here so this runs
// on any machine; "for real" starts a batch file through the real one, on Windows only (.github/workflows/mcp.yml,
// job `windows`). "init and remove" goes through the commands themselves, with spawnSync watched: that they start the
// package manager this way, and not with `shell: true` as they did.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM module without types
import { run as runCommand } from "../../bin/lib/init.mjs";
import { cmdArgument, programCommand, runProgram } from "../../bin/lib/run.mjs";
import { VERSION } from "../../bin/lib/version.mjs";

/** While `watched.on`, what would have been started is written down and nothing starts. */
const watched = vi.hoisted(() => ({ on: false, calls: [] as { file: string; args: string[]; o: Record<string, unknown> }[] }));
vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  return {
    ...real,
    spawnSync: (...a: Parameters<typeof real.spawnSync>) => {
      if (!watched.on) return real.spawnSync(...a);
      watched.calls.push({ file: a[0], args: a[1] as string[], o: a[2] as Record<string, unknown> });
      return { status: 0 };
    },
  };
});

const NODEJS = "C:\\Program Files\\nodejs";
const windows = (files: string[], env: Record<string, string> = {}) => ({
  platform: "win32",
  env: { Path: `C:\\Windows\\system32;"${NODEJS}\\";tools`, ComSpec: "C:\\Windows\\system32\\cmd.exe", ...env },
  isFile: (f: string) => files.includes(f),
});

/** Arguments a person can hand to `init --from`, and worse. */
const ARGS = [
  "@genclass/runtime@^0.3.2",
  "C:\\Users\\Jane Doe\\my runtime.tgz",
  "C:\\Users\\Jane Doe\\R&D\\",
  "C:\\100%\\%COMSPEC%\\x.tgz",
  "https://x.example/?a&calc.exe",
  "a|b<c>d^e!PATH!(f)",
  'say "hi" & calc.exe',
  'ends with \\"',
  "ends with a space and a slash \\",
  "^^&&",
  "a;b,c=d *?",
  "",
];

/** What cmd.exe makes of a line: ^ takes the next character as it is, quotes turn the special ones off, & | < > act. */
function parse(line: string): string {
  let out = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (!quoted && ch === "^") out += line[++i] ?? "";
    else if (!quoted && /[&|<>]/.test(ch)) throw new Error(`cmd.exe acts on ${ch} in ${line}`);
    else {
      if (ch === '"') quoted = !quoted;
      out += ch;
    }
  }
  return out;
}

/** How a program splits its command line into arguments (CommandLineToArgvW, without the "" rule nothing here uses). */
function argv(line: string): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    let slashes = 0;
    while (line[i] === "\\") slashes++, i++;
    if (line[i] === '"') {
      cur = (cur ?? "") + "\\".repeat(slashes >> 1);
      if (slashes % 2) cur += '"';
      else quoted = !quoted;
      continue;
    }
    if (slashes) cur = (cur ?? "") + "\\".repeat(slashes);
    if (i >= line.length) break;
    if (line[i] === " " && !quoted) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else cur = (cur ?? "") + line[i];
  }
  if (cur !== null) out.push(cur);
  return out;
}

describe("a package manager on Windows (bin/lib/run.mjs)", () => {
  it("a batch file: cmd.exe with a line of its own, no `shell`, the ^ of a range kept", () => {
    const c = programCommand("npm", ["install", "@genclass/runtime@^0.3.2", "--no-audit", "--no-fund"], windows([`${NODEJS}\\npm.cmd`]));
    expect(c).toEqual({ file: "C:\\Windows\\system32\\cmd.exe", args: ["/d", "/s", "/c", '"npm install @genclass/runtime@^^^^0.3.2 --no-audit --no-fund"'], verbatim: true });
    // what `shell: true` handed over before: the range became an exact version
    expect(parse("npm install @genclass/runtime@^0.3.2")).toBe("npm install @genclass/runtime@0.3.2");
    // a path with a space is one argument
    expect(programCommand("pnpm", ["add", "C:\\Users\\Jane Doe\\r.tgz"], windows([`${NODEJS}\\pnpm.cmd`])).args[3]).toBe('"pnpm add ^^^"C:\\Users\\Jane^^^ Doe\\r.tgz^^^""');
  });

  it("a program: started as it is, by its full path, the arguments untouched", () => {
    const file = `${NODEJS}\\bun.exe`;
    expect(programCommand("bun", ["add", ARGS[1]], windows([file, `${NODEJS}\\bun.cmd`], { PATHEXT: ".COM;.EXE;.BAT;.CMD" }))).toEqual({ file, args: ["add", ARGS[1]], verbatim: false });
    // the first folder on the PATH wins, whatever is in a later one; a relative folder is the project's, and not read
    expect(programCommand("yarn", ["-v"], { ...windows(["C:\\a\\yarn.cmd", "C:\\b\\yarn.exe"], { Path: "C:\\a;C:\\b" }) }).verbatim).toBe(true);
    expect(programCommand("yarn", ["-v"], windows(["tools\\yarn.exe"])).verbatim).toBe(true);
  });

  it("not on the PATH: cmd.exe says so", () => {
    expect(programCommand("pnpm", ["add", "x"], windows([]))).toEqual({ file: "C:\\Windows\\system32\\cmd.exe", args: ["/d", "/s", "/c", '"pnpm add x"'], verbatim: true });
  });

  it.each(ARGS)("comes out of cmd.exe and the batch file as it went in: %s", (arg) => {
    const line = [cmdArgument("add", true), cmdArgument(arg, true), cmdArgument("--last", true)].join(" ");
    expect(argv(parse(parse(line)))).toEqual(["add", arg, "--last"]);
    expect(argv(parse([cmdArgument(arg), "--last"].join(" ")))).toEqual([arg, "--last"]);
    // no %NAME% is left for the first parse to fill in: each % has a ^ before it, so the name it reads ends in one
    expect(line).not.toMatch(/(?<!\^)%/);
  });

  it("a line break in an argument is refused, and nothing is started", () => {
    for (const bad of ["a\nb", "a\r\ncalc.exe", "a\u0000b", "a\tb"]) expect(() => cmdArgument(bad, true)).toThrow("control character");
    let ran = 0;
    const r = runProgram("npm", ["install", "a\ncalc.exe"], "C:\\app", windows([]), () => (ran++, { status: 0 }));
    expect(r.status).toBeNull();
    expect(r.error?.message).toContain("control character");
    expect(ran).toBe(0);
  });

  it("runs it without `shell`, there and elsewhere", () => {
    const calls: unknown[][] = [];
    const run = (...a: unknown[]) => (calls.push(a), { status: 0 });
    runProgram("npm", ["install", "x y"], "C:\\app", windows([]), run);
    runProgram("npm", ["install", "x y"], "/app", { platform: "darwin", env: {}, isFile: () => false }, run);
    expect(calls[0]).toEqual(["C:\\Windows\\system32\\cmd.exe", ["/d", "/s", "/c", '"npm install ^^^"x^^^ y^^^""'], { cwd: "C:\\app", stdio: "inherit", shell: false, windowsVerbatimArguments: true }]);
    expect(calls[1]).toEqual(["npm", ["install", "x y"], { cwd: "/app", stdio: "inherit", shell: false, windowsVerbatimArguments: false }]);
  });
});

describe("init and remove on Windows start the package manager through it", () => {
  const root = mkdtempSync(join(tmpdir(), "gc-run-init-"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const CMD_EXE = "C:\\Windows\\system32\\cmd.exe";
  beforeAll(() => {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.stubEnv("PATH", "C:\\nowhere"); // the machine's own npm.cmd or bun.exe is not what this is about
    vi.stubEnv("ComSpec", CMD_EXE);
    vi.stubEnv("GENCLASS_HOST", "");
    vi.stubEnv("GENCLASS_TEST_DIST_TAGS", "fail");
    vi.stubEnv("XDG_CONFIG_HOME", root);
    vi.stubEnv("APPDATA", root);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in this test")));
    watched.on = true;
  });
  beforeEach(() => void (watched.calls.length = 0));
  afterAll(() => {
    watched.on = false;
    Object.defineProperty(process, "platform", platform);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  });

  /** A Vite app that uses this package manager. */
  const app = (lock: string, dependencies?: Record<string, string>) => {
    const dir = mkdtempSync(join(root, "Jane Doe R&D "));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "shop", private: true, dependencies, devDependencies: { vite: "^8.0.0" } }));
    writeFileSync(join(dir, "index.html"), `<!doctype html><html><head><title>Shop</title></head><body><script type="module" src="/src/main.js"></script></body></html>\n`);
    writeFileSync(join(dir, "src", "main.js"), `document.title = "Shop";\n`);
    writeFileSync(join(dir, lock), "");
    return dir;
  };
  /** Runs `init` or `remove`, its output kept, and gives the package manager's start (git is asked things too). */
  const started = async (cmd: string, dir: string, ...args: string[]) => {
    const said: string[] = [];
    const streams = [process.stdout, process.stderr].map((s) => vi.spyOn(s, "write").mockImplementation((x) => (said.push(String(x)), true)));
    let code: number;
    try {
      code = await runCommand(cmd, ["--yes", ...args, "--cwd", dir]);
    } finally {
      for (const s of streams) s.mockRestore();
    }
    expect(code, said.join("")).toBe(0);
    const calls = watched.calls.filter((c) => c.file !== "git");
    expect(calls).toHaveLength(1);
    return calls[0];
  };
  const OPTIONS = (cwd: string) => ({ cwd, stdio: "inherit", shell: false, windowsVerbatimArguments: true });

  it.each([
    ["npm", "package-lock.json", `npm install @genclass/runtime@^^^^${VERSION} --no-audit --no-fund`, "npm uninstall @genclass/runtime --no-audit --no-fund"],
    ["pnpm", "pnpm-lock.yaml", `pnpm add @genclass/runtime@^^^^${VERSION}`, "pnpm remove @genclass/runtime"],
    ["yarn", "yarn.lock", `yarn add @genclass/runtime@^^^^${VERSION}`, "yarn remove @genclass/runtime"],
    ["bun", "bun.lock", `bun add @genclass/runtime@^^^^${VERSION}`, "bun remove @genclass/runtime"],
  ])("%s", async (_pm, lock, install, uninstall) => {
    const dir = app(lock);
    const line = (l: string) => ({ file: CMD_EXE, args: ["/d", "/s", "/c", `"${l}"`], o: OPTIONS(dir) });
    expect(await started("init", dir, "--no-token", "--no-network")).toEqual(line(install));
    const has = app(lock, { "@genclass/runtime": `^${VERSION}` });
    watched.calls.length = 0;
    expect(await started("remove", has)).toEqual({ ...line(uninstall), o: OPTIONS(has) });
  });

  it("--from a file in a folder with a space and an & in its name: one argument, as it was given", async () => {
    const dir = app("pnpm-lock.yaml");
    const from = join(dir, "my runtime.tgz");
    const { file, args, o } = await started("init", dir, "--no-token", "--no-network", "--from", from);
    expect({ file, o }).toEqual({ file: CMD_EXE, o: OPTIONS(dir) });
    expect(argv(parse(parse(args[3].slice(1, -1))))).toEqual(["pnpm", "add", from]);
  });
});

describe.runIf(process.platform === "win32")("for real: a batch file through this machine's cmd.exe", () => {
  const root = mkdtempSync(join(tmpdir(), "gc-run-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("gets every argument as it was, and no other command runs", () => {
    const bin = join(root, "Jane Doe R&D");
    mkdirSync(bin);
    const got = join(root, "argv.json");
    writeFileSync(join(bin, "echo.cjs"), `require("fs").writeFileSync(${JSON.stringify(got)}, JSON.stringify(process.argv.slice(2)));`);
    // the shape npm gives the commands it installs
    writeFileSync(join(bin, "pnpm.cmd"), `@ECHO off\r\nSETLOCAL\r\n"${process.execPath}" "%~dp0\\echo.cjs" %*\r\n`);
    // in the folder it runs in, where cmd.exe looks first: a command an argument could name
    writeFileSync(join(root, "gc-canary.cmd"), "@echo ran> ran.txt\r\n");
    const args = ["add", ...ARGS.map((a) => a.replaceAll("calc.exe", "gc-canary.cmd")), "--last"];
    const saved = process.env.PATH;
    process.env.PATH = `${bin};${saved}`; // cmd.exe looks `pnpm` up itself
    try {
      expect(runProgram("pnpm", args, root).status).toBe(0);
    } finally {
      process.env.PATH = saved;
    }
    expect(JSON.parse(readFileSync(got, "utf8"))).toEqual(args);
    expect(existsSync(join(root, "ran.txt"))).toBe(false);
  });
});
