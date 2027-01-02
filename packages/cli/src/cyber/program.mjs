// Which program `genclass cyber` starts when it means git, a coding agent or the clipboard: the machine's own, by its full
// path.
//
// Invariants:
// - Never a program inside the checked folder or its repository, nor one from any node_modules, nor from a relative
//   place on the PATH (which would be the folder again).
// - What is started gets a PATH without those places.
// - Never throws: a program that is not there is null.

import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { copyText, findAgents, sessionMcp, startAgent } from "../fix.mjs";

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The nearest folder at or above `cwd` that has a .git, or null. */
export function repoTop(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** Says of a real path whether it came with the folder. (A home folder kept in git is the person's own, not a project.) */
function cameWith(cwd) {
  const top = repoTop(cwd);
  const home = real(homedir());
  const roots = [real(cwd), ...(top ? [real(top)] : [])].filter((r) => r !== home && !home.startsWith(r + sep));
  return (p) => roots.some((r) => p === r || p.startsWith(r + sep));
}

/** The places of the PATH a program may come from. */
function places(cwd, path) {
  const ours = cameWith(cwd);
  return String(path ?? "").split(delimiter).filter((dir) => isAbsolute(dir) && !/(?:^|[\\/])node_modules(?:[\\/]|$)/.test(dir) && !ours(real(dir)));
}

/** The full path of a program, or null. */
export function program(name, cwd, path = process.env.PATH ?? process.env.Path, win = process.platform === "win32") {
  const names = win && !/\.\w+$/.test(name) ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  const ours = cameWith(cwd);
  for (const dir of places(cwd, path)) {
    for (const n of names) {
      try {
        const file = join(dir, n);
        if (!statSync(file).isFile() || ours(real(file))) continue;
        if (!win) accessSync(file, constants.X_OK);
        return file;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** The environment for what is started: the person's own, with a PATH the folder has no part in. */
export function cleanEnv(cwd, env = process.env) {
  const e = { ...env };
  const key = Object.keys(e).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  e[key] = places(cwd, e[key]).join(delimiter);
  return e;
}

/**
 * From here on, what this process starts by name is the machine's own.
 */
export function leaveFolder(cwd, env = process.env) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  env[key] = cleanEnv(resolve(cwd ?? "."), env)[key];
}

/**
 * The words to type to run this check again. `at`: the folder, when `--cwd` named one. For the coding agent, which
 * works inside that folder, the line first steps out of it, so that npx takes no program from there.
 */
export function command(words = "", at = null, agent = false) {
  const path = !at || /^[\w@%+=:,./-]+$/.test(at) ? at : process.platform === "win32" ? `"${at}"` : `'${at.replace(/'/g, "'\\''")}'`;
  const line = ["npx genclass cyber", path ? `--cwd ${path}` : "", words].filter(Boolean).join(" ");
  return path && agent ? `(cd ~ && ${line})` : line;
}

/** What hands the prompt over (fix-page.mjs handOff): the agents found, started, and the clipboard, all by full path. */
export function handlers(cwd, deps = {}) {
  const run = (name, args, o) => {
    const file = program(name, cwd);
    if (!file) throw new Error(`${name} is not on this machine`);
    return spawn(file, args, { ...o, env: cleanEnv(cwd) });
  };
  // (a new, empty folder as npx's prefix: it takes the published package)
  const mcp = () => {
    const own = sessionMcp(cwd);
    return own && { ...own, args: ["--prefix", mkdtempSync(join(tmpdir(), "genclass-")), ...own.args] };
  };
  return {
    ...deps,
    agents: deps.agents ?? ((only) => findAgents(only, (n) => program(n, cwd))),
    start: deps.start ?? ((agent, prompt, dir) => startAgent(agent, prompt, dir, run, mcp())),
    copy: deps.copy ?? ((text) => copyText(text, process.platform, run)),
  };
}
