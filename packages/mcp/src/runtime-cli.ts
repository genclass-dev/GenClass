// How this package runs @genclass/runtime's CLI at the version it pins (clients.ts, RUNTIME_VERSION): for genclass_scan
// (scan.ts) and for `genclass-mcp init` (cli.ts). Two steps, neither of them started through a shell:
//
//   1. npx fetches the pinned package (or finds it in npm's cache) and says where it is. The command that runs inside
//      npx is a constant, LOCATE: it prints the Node that npx uses, the PATH npx made (its first folders are the
//      node_modules/.bin of the package) and the two npm settings the CLI reads. npx starts it through a shell of its
//      own, so all that a shell reads is that constant.
//   2. Node runs that package's own bin with the arguments. This step alone sees a page's address or a folder's name.
//
// Why not `npx <package> scan <url>`: npx hands the arguments of what it runs to a shell of its own (cmd.exe, sh, or
// npm's `script-shell` setting), escaped as well as that npm version knows how. An address comes from an agent, so from
// whatever text the agent read, and it never gets there.
//
// On Windows `npx` is a batch file (npx.cmd). Node starts one only through cmd.exe (CVE-2024-27980), and with `shell`
// it joins command and arguments into one line unquoted, so there npm's own npx-cli.js is run with Node instead. When
// it cannot be found the caller says what to run by hand; nothing falls back to a shell.
//
// The platform, Node's path, the environment and the file checks come in as a Host, so the tests build the Windows
// commands on any machine.

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { RUNTIME_VERSION, pinnedRuntime } from "./clients.js";

type Env = Record<string, string | undefined>;

/** The machine a command is built for. */
export interface Host {
  platform: string;
  execPath: string;
  env: Env;
  isFile(path: string): boolean;
  /** A file's text, or null. */
  readText(path: string): string | null;
}

/** This machine. */
export function thisHost(): Host {
  return {
    platform: process.platform,
    execPath: process.execPath,
    env: process.env,
    isFile: (path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    },
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
  };
}

/** A program and its arguments, for spawn without a shell. `env`: what to set besides the caller's environment. */
export interface Command {
  cmd: string;
  args: string[];
  env: Record<string, string>;
}

/** Where the runtime CLI is: the Node to run it with, its bin, and what npx had set for it. */
export interface RuntimeCli {
  node: string;
  bin: string;
  env: Record<string, string>;
}

/** What runs inside npx: a constant, with no quote, space, `$` or `%` in it for a shell to read. */
export const LOCATE = "JSON.stringify([process.execPath,process.env.PATH,process.env.npm_config_prefix,process.env.npm_config_user_agent])";

const pathsOf = (host: Host) => (host.platform === "win32" ? win32 : posix);
const pathOf = (env: Env): string => env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toLowerCase() === "path")?.[1] ?? "";

/** The absolute folders on a PATH (a relative one would be looked up in the project's folder). */
function foldersOn(path: string, host: Host): string[] {
  const p = pathsOf(host);
  return path
    .split(p.delimiter)
    .map((d) => (host.platform === "win32" ? d.replaceAll('"', "") : d))
    .filter((d) => p.isAbsolute(d));
}

/** Whether a path names Node itself (not Electron, Bun or another program this server is embedded in). */
const isNode = (path: string, host: Host): boolean => ["node", "node.exe"].includes(pathsOf(host).basename(path).toLowerCase());

/**
 * npm's npx-cli.js on Windows, or null. In order: the npm that started this process (`npx @genclass/mcp` sets
 * npm_execpath), npm's global folder (npx.cmd prefers a newer npm there too), next to node.exe (the installer,
 * nvm-windows, fnm and Volta all keep npm there), then the same place under every folder on the PATH.
 */
export function findNpxCli(host: Host): string | null {
  const { env } = host;
  const under = (dir: string | undefined): string[] => (dir && win32.isAbsolute(dir) ? [win32.join(dir, "node_modules", "npm", "bin", "npx-cli.js")] : []);
  const started = env.npm_execpath;
  const places = [
    ...(started && win32.isAbsolute(started) ? [win32.join(win32.dirname(started), "npx-cli.js")] : []),
    ...under(env.npm_config_prefix),
    ...under(env.npm_config_global_prefix),
    ...under(env.APPDATA && win32.join(env.APPDATA, "npm")),
    ...under(win32.dirname(host.execPath)),
    ...foldersOn(pathOf(env), host).flatMap(under),
  ];
  return places.find((f) => host.isFile(f)) ?? null;
}

/** npx with these arguments, for spawn without a shell; null on Windows when npm cannot be found. */
export function npxCommand(args: string[], host: Host): Command | null {
  if (host.platform !== "win32") return { cmd: "npx", args, env: {} };
  const folders = foldersOn(pathOf(host.env), host);
  const cli = findNpxCli(host);
  if (cli === null) {
    // a version manager's own npx.exe (Volta's shims) is a program, not a batch file
    const exe = folders.map((d) => win32.join(d, "npx.exe")).find((f) => host.isFile(f));
    return exe ? { cmd: exe, args, env: {} } : null;
  }
  const node = isNode(host.execPath, host) ? host.execPath : (folders.map((d) => win32.join(d, "node.exe")).find((f) => host.isFile(f)) ?? host.execPath);
  // npx looks `node` up on the PATH, and a server a desktop app started may not have it there
  return { cmd: node, args: [cli, ...args], env: { PATH: [...(pathOf(host.env) ? [pathOf(host.env)] : []), win32.dirname(node)].join(win32.delimiter) } };
}

/** Step 1's command: npx fetches the pinned runtime (`version`, RUNTIME_VERSION unless a test passes another) and prints where it is. Null as in npxCommand. */
export function locateCommand(host: Host, version: string = RUNTIME_VERSION): Command | null {
  return npxCommand(["-y", `--package=${pinnedRuntime(version)}`, "--", "node", "-p", LOCATE], host);
}

/** The CLI step 1's output names, or null: the first folder on npx's PATH that holds the pinned version (`version`, as in locateCommand). */
export function readLocated(stdout: string, host: Host, version: string = RUNTIME_VERSION): RuntimeCli | null {
  const p = pathsOf(host);
  let said: unknown;
  try {
    said = JSON.parse(stdout.split("\n").filter((l) => l.startsWith("[")).pop() ?? "");
  } catch {
    return null;
  }
  if (!Array.isArray(said)) return null;
  const [node, path, prefix, agent] = said as unknown[];
  if (typeof node !== "string" || typeof path !== "string" || !p.isAbsolute(node)) return null;
  for (const dir of foldersOn(path, host)) {
    if (p.basename(dir) !== ".bin") continue;
    const pkg = p.join(dir, "..", "@genclass", "runtime");
    const bin = p.join(pkg, "bin", "genclass-runtime.mjs");
    try {
      if ((JSON.parse(host.readText(p.join(pkg, "package.json")) ?? "null") as { version?: unknown } | null)?.version !== version) continue;
    } catch {
      continue;
    }
    if (!host.isFile(bin)) continue;
    return { node, bin, env: { PATH: path, ...(typeof prefix === "string" ? { npm_config_prefix: prefix } : {}), ...(typeof agent === "string" ? { npm_config_user_agent: agent } : {}) } };
  }
  return null;
}

/** Why step 1 has no command on this machine, for the line that says what to run by hand. */
export const NO_NPX = "npm's npx-cli.js was not found (next to node.exe, in npm's global folder or on the PATH), so nothing was run";

/** The part of spawnSync that runRuntimeCli uses (tests pass a fake). */
export type SpawnSync = (cmd: string, args: string[], o: { cwd: string; env: Env; shell: false; stdio: ("ignore" | "pipe" | "inherit")[]; encoding: "utf8" }) => { status: number | null; stdout?: string | null; error?: Error };

/**
 * Runs the pinned runtime's CLI in `cwd` with the terminal attached. Its exit code (1 when it did not start) and, when
 * it is this function that failed and nothing on the terminal says so, why.
 */
export function runRuntimeCli(args: string[], cwd: string, host: Host = thisHost(), run: SpawnSync = spawnSync as unknown as SpawnSync): { code: number; why?: string } {
  const locate = locateCommand(host);
  if (!locate) return { code: 1, why: NO_NPX };
  try {
    const env = { ...host.env };
    const at = run(locate.cmd, locate.args, { cwd, env: { ...env, ...locate.env }, shell: false, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
    if (at.error) return { code: 1, why: `npx did not start: ${at.error.message}` };
    if (at.status !== 0) return { code: at.status ?? 1 }; // npm said why on the terminal
    const cli = readLocated(at.stdout ?? "", host);
    if (!cli) return { code: 1, why: `npx ran, but its copy of ${pinnedRuntime()} was not found` };
    const r = run(cli.node, [cli.bin, ...args], { cwd, env: { ...env, ...cli.env }, shell: false, stdio: ["inherit", "inherit", "inherit"], encoding: "utf8" });
    return r.error ? { code: 1, why: `${pinnedRuntime()} did not start: ${r.error.message}` } : { code: r.status ?? 1 };
  } catch (e) {
    return { code: 1, why: e instanceof Error ? e.message : String(e) };
  }
}
