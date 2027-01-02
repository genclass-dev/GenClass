// How `genclass cyber` asks git: reading only.
//
// Invariants:
// - Never writes and never fetches (no protocol is allowed, and a missing object is not looked for elsewhere).
// - Reads the history as it is: no hook, pager, text conversion or outside diff.
// - Never throws: null when git is missing, fails, or takes too long.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { cleanEnv, program } from "./program.mjs";

const OFF = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false", "-c", "core.pager=cat", "-c", "diff.external=", "-c", "core.attributesFile=/dev/null"];
const env = (cwd) => {
  const e = { ...cleanEnv(cwd), GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none", GIT_PAGER: "cat" };
  delete e.GIT_EXTERNAL_DIFF;
  return e;
};
/** The commands that print a file or a change would run what .gitattributes and the settings name for it. */
const asked = ([cmd, ...rest]) => [...OFF, cmd, ...(/^(?:log|show|diff)$/.test(cmd) ? ["--no-textconv", "--no-ext-diff"] : []), ...rest];

const had = new Map();
/** The machine's own git, by its full path. Throws when there is none. */
function ours(cwd) {
  if (!had.has(cwd)) had.set(cwd, program("git", cwd));
  const file = had.get(cwd);
  if (!file) throw new Error("no git");
  return file;
}

/** `git <args>` in `cwd`, at once: its output, or null. */
export function gitNow(args, cwd, ms = 8000) {
  try {
    const r = spawnSync(ours(cwd), asked(args), { cwd, encoding: "utf8", timeout: ms, maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env: env(cwd) });
    return r.status === 0 && typeof r.stdout === "string" ? r.stdout : null;
  } catch {
    return null;
  }
}

/** The same without waiting, `input` on its standard input. An answer over `max` characters is null: half of one is not an answer. */
export const git = (args, cwd, { input = "", ms = 20_000, max = 64_000_000 } = {}) =>
  new Promise((done) => {
    const parts = [];
    let size = 0;
    let child;
    try {
      child = spawn(ours(cwd), asked(args), { cwd, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: env(cwd) });
    } catch {
      return done(null);
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), ms);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      size += d.length;
      if (size > max) child.kill("SIGKILL");
      else parts.push(d);
    });
    child.on("error", () => (clearTimeout(timer), done(null)));
    child.on("close", (code) => (clearTimeout(timer), done(code === 0 && size <= max ? parts.join("") : null)));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/**
 * Whether the history git would read is this folder's own. A folder can say that its .git is somewhere else, and then
 * another project's history and packages would be read as this one's. A worktree and a submodule do say so, and there
 * the other end names this folder too.
 */
export function ownHistory(cwd) {
  try {
    const at = (p) => realpathSync(resolve(cwd, p));
    const [dir, top] = (gitNow(["rev-parse", "--absolute-git-dir", "--show-toplevel"], cwd) ?? "").split("\n").filter(Boolean).map(at);
    if (!dir || !top) return false;
    const inside = (p, root) => p === root || p.startsWith(root + sep);
    if (!inside(at("."), top)) return false;
    if (inside(dir, top)) return true;
    const back = (() => {
      try {
        return readFileSync(join(dir, "gitdir"), "utf8").trim(); // a worktree's: the path of its .git file
      } catch {
        return null;
      }
    })();
    if (back) return realpathSync(resolve(dir, back)) === realpathSync(join(top, ".git"));
    const tree = gitNow(["config", "--file", join(dir, "config"), "core.worktree"], cwd)?.trim(); // a submodule's
    return !!tree && realpathSync(resolve(dir, tree)) === top;
  } catch {
    return false;
  }
}
