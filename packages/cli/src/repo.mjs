// The command kept in the project: `genclass` as a dev dependency of the app and a "genclass" script in its
// package.json, so `npx genclass` runs the project's own copy, `npm run genclass` works, and everyone who installs the
// project has both (the owner, 2026-12-22: "npx genclass is temporary, we need the commands to stick ... in their
// repo"). Reading (repoCommand) and planning (planRemoval) are pure; keepCommand runs the project's package manager.
//
// Invariants:
// - Only added, never replaced: a project that already names genclass keeps its version, and a script called
//   "genclass" keeps its text.
// - A dev dependency: the command is a tool for the people working on the app, and no part of what the site serves.
// - The app's own folder gets it, also in a workspace. A copy a folder above already has counts: npx finds it there.
// - A failed install is a warning with the command to run by hand. It never fails the setup.
// - remove takes out only what this file writes: the script while its text is "genclass", and the dev dependency while
//   it names a version as a package manager writes it (^x.y.z, or what the project's own save settings make of it).
//   Anything else is the person's own and is named.
// - GENCLASS_NO_INSTALL=1 turns this off too, as it does the install in the terminal (home.mjs).

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { detectPackageManager, workspaceFlag } from "../../runtime/bin/lib/detect.mjs";
import { keepFormat, rewriteJson } from "../../runtime/bin/lib/json-text.mjs";
import { readText, writeText } from "../../runtime/bin/lib/text.mjs";
import { c, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { BUILD } from "./assets.mjs";
import { agree, clean, note, spinner } from "./tui.mjs";

export const SCRIPT = "genclass";
const DEP_KEYS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const OWN_RANGE = /^[\^~]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);

/** package.json in `dir`: { path, text, json }, or null when there is none that can be read. */
function readPackage(dir) {
  const path = join(dir, "package.json");
  try {
    const text = readText(path) ?? "";
    const json = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isObject(json) ? { path, text, json } : null;
  } catch {
    return null;
  }
}

const rangeIn = (json) => DEP_KEYS.map((k) => json[k]?.genclass).find((v) => typeof v === "string") ?? null;

/** The version of genclass installed for `dir` (node_modules here or in a folder above, as npx looks), or null. */
function installedFor(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const v = readPackage(join(d, "node_modules", "genclass"))?.json.version;
    if (typeof v === "string") return v;
    if (dirname(d) === d || existsSync(join(d, ".git"))) return null;
  }
}

/**
 * Whether the project in `cwd` has the command.
 * - possible: there is a package.json to keep it in (and this is not the command's own package)
 * - version: the range its package.json names, or null; `dir` is the folder that names it: this one, or a folder
 *   above (a workspace's root)
 * - installed: the version npx runs here, or null (not installed yet, as in a fresh clone)
 * - script: the text of its "genclass" script, or null
 * @returns {{ possible: boolean, version: string | null, dir: string | null, installed: string | null, script: string | null }}
 */
export function repoCommand(cwd) {
  const none = { possible: false, version: null, dir: null, installed: null, script: null };
  const own = readPackage(cwd);
  if (!own || own.json.name === "genclass") return none;
  const script = typeof own.json.scripts?.[SCRIPT] === "string" ? own.json.scripts[SCRIPT] : null;
  // a workspace's root: npx looks for the command from this folder up, so its copy serves this app too
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const pkg = readPackage(dir);
    const version = pkg ? rangeIn(pkg.json) : null;
    if (version !== null) return { possible: true, version, dir, installed: installedFor(cwd), script };
    if (dirname(dir) === dir || existsSync(join(dir, ".git"))) return { ...none, possible: true, script };
  }
}

/** Whether this file may add anything here (GENCLASS_NO_INSTALL=1: no). */
export const mayKeep = () => !process.env.GENCLASS_NO_INSTALL;

/**
 * The project folder whose own copy of the command is running (npx genclass and npm run genclass in a project that
 * has it), or null: npx's own download, the installed `genclass`, a checkout. It is a copy in the node_modules of the
 * folder the person is in, or of one above it.
 */
export function repoCopy(argv1 = process.argv[1] ?? "", cwd = process.cwd()) {
  const file = String(argv1);
  if (!/[\\/]genclass(?:\.mjs)?$/.test(file) || /[\\/]_npx[\\/]/.test(file)) return null;
  // node_modules/.bin/genclass (npm, yarn), or the package's own file (Windows, and pnpm under node_modules/.pnpm)
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (file.startsWith(join(d, "node_modules") + sep) && existsSync(join(d, "package.json"))) return d;
    if (dirname(d) === d) return null;
  }
}

/**
 * The package manager's command that adds genclass (at `range`, when given) as a dev dependency of the project in `cwd`:
 * [command, arguments]. A workspace's root needs a flag for it (detect.mjs workspaceFlag).
 */
export function addArgs(pm, range = null, cwd = null) {
  const spec = range ? `genclass@${range}` : "genclass";
  const flag = cwd ? workspaceFlag(pm, cwd) : null;
  if (pm === "pnpm" || pm === "yarn") return [pm, ["add", "-D", ...(flag ? [flag] : []), spec]];
  if (pm === "bun") return ["bun", ["add", "-d", spec]];
  return ["npm", ["install", "-D", spec, "--no-audit", "--no-fund"]];
}

/** The package manager's command that takes it out again. */
export function dropArgs(pm, cwd = null) {
  if (pm === "yarn" && cwd && workspaceFlag(pm, cwd)) return ["yarn", ["remove", "-W", "genclass"]];
  if (["pnpm", "yarn", "bun"].includes(pm)) return [pm, ["remove", "genclass"]];
  return ["npm", ["uninstall", "genclass", "--no-audit", "--no-fund"]];
}

/** A command as a person types it (npm's quiet flags left out). No ^ in it: some shells read it as a pattern. */
export const asTyped = ([cmd, args]) => [cmd, ...args.filter((a) => a !== "--no-audit" && a !== "--no-fund")].join(" ");

/** How the project's script is run: npm run genclass, pnpm genclass, yarn genclass, bun run genclass. */
export const runScript = (pm) => (pm === "npm" || pm === "bun" ? `${pm} run ${SCRIPT}` : `${pm} ${SCRIPT}`);

/** The package manager of the project in `cwd` (the runtime CLI's own detection). */
export const packageManager = (cwd) => detectPackageManager(cwd, readPackage(cwd)?.json);

/** The range this version of the command asks for. */
export const ownRange = () => `^${BUILD.version}`;

/** package.json's text with `json` in it, only what changed written anew (json-text.mjs); else the same indent, line ends and final newline. */
function withJson(text, json) {
  const kept = rewriteJson(text, json);
  if (kept !== null) return kept;
  const indent = /^\s*\{\s*?\r?\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  const body = JSON.stringify(json, null, indent);
  return `${/\r\n/.test(text) ? body.replace(/\n/g, "\r\n") : body}${/\r?\n$/.exec(text)?.[0] ?? ""}`;
}

/** The project's package.json with the script added, or null when it has one of that name (or no room for one). */
function withScript(pkg) {
  const { scripts } = pkg.json;
  if (scripts !== undefined && !isObject(scripts)) return null;
  if (scripts && Object.prototype.hasOwnProperty.call(scripts, SCRIPT)) return null;
  return withJson(pkg.text, scripts ? { ...pkg.json, scripts: { ...scripts, [SCRIPT]: "genclass" } } : { ...pkg.json, scripts: { [SCRIPT]: "genclass" } });
}

/**
 * Runs a package manager's command in `cwd` and keeps package.json in the format it had: package managers sort its
 * dependencies and reindent it, and remove is to give back the exact file (json-text.mjs).
 */
export async function changePackages(command, cwd, install = runQuietly) {
  const before = readPackage(cwd);
  const r = await install(command, cwd);
  const after = readPackage(cwd);
  if (before && after && before.text !== after.text) {
    try {
      const kept = keepFormat(before.text, after.text);
      if (kept !== after.text) writeText(after.path, kept);
    } catch {
      /* the package manager's own text stays */
    }
  }
  return r;
}

/** What went wrong, in one line of a package manager's output: its first error that says more than a code. */
export function reason(text) {
  const lines = String(text)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const said = lines.filter((l) => /\berr(?:or)?\b|ERR_|^[×✖]/i.test(l)).map((l) => l.replace(/^npm (?:error|ERR!)\s*/, ""));
  return said.find((l) => l && !/^code\b|^A complete log/i.test(l)) ?? said[0] ?? lines.at(-1) ?? "";
}

/** Runs a package manager quietly in `cwd`. Resolves { ok, text }: what went wrong, in one line, when it failed. */
export function runQuietly([cmd, args], cwd, run = spawn) {
  return new Promise((done) => {
    let text = "";
    let child;
    try {
      // on Windows npm, pnpm and yarn are .cmd files, which Node starts only through a shell; ^ is cmd.exe's escape
      // character, so an argument with one goes in quotes. Every argument here is this program's own
      const win = process.platform === "win32";
      child = run(cmd, win ? args.map((a) => (a.includes("^") ? `"${a}"` : a)) : args, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: win });
    } catch (e) {
      done({ ok: false, text: String(e?.message ?? e) });
      return;
    }
    child.stdout?.on("data", (d) => (text += d));
    child.stderr?.on("data", (d) => (text += d));
    child.on("error", (e) => done({ ok: false, text: String(e?.message ?? e) }));
    child.on("close", (code) => done({ ok: code === 0, text: code === 0 ? "" : reason(text) }));
  });
}

/**
 * Adds the command to the project in `cwd`: the dev dependency with the project's own package manager, then the
 * script. The caller has the person's yes (the setup step's sentence says it). Returns "done" (also when it was there
 * already), or "skipped" when there is no package.json or the install failed, which is said with what to run by hand.
 * @param {string} cwd
 * @param {{ install?: (command: [string, string[]], cwd: string) => Promise<{ ok: boolean, text: string }> }} [deps]
 */
export async function keepCommand(cwd, deps = {}) {
  if (!mayKeep()) return "skipped";
  const now = repoCommand(cwd);
  if (now.version !== null) return "done";
  if (!now.possible) {
    if (!existsSync(join(cwd, "package.json"))) note("No package.json here, so the genclass command is not kept in the project.");
    return "skipped";
  }
  const pm = packageManager(cwd);
  const command = addArgs(pm, ownRange(), cwd);
  const before = readPackage(cwd);
  const sp = spinner("Adding the genclass command to this project");
  const r = await changePackages(command, cwd, deps.install);
  const pkg = readPackage(cwd);
  // what counts is that it is there: pnpm (seen with 12) adds the package and still ends with an error while another
  // package's install script waits for approval
  if (!pkg || rangeIn(pkg.json) === null || (!r.ok && installedFor(cwd) === null)) {
    // a package manager that stopped half way leaves package.json as it found it; if one did not, put it back
    if (before && pkg?.text !== before.text) {
      try {
        writeText(before.path, before.text);
      } catch {
        /* the by-hand line below still holds */
      }
    }
    sp.stop("warn", "Could not add the genclass command to this project. The rest of the setup goes on.");
    if (r.text) note(clean(r.text, 400));
    note(`By hand: ${c.cyan(asTyped(addArgs(pm, null, cwd)))}`);
    return "skipped";
  }
  const text = withScript(pkg);
  try {
    if (text !== null) writeText(pkg.path, text);
  } catch {
    /* the dependency is there: npx genclass runs it without the script */
  }
  // run from another folder (--cwd apps/web), the script is found only in the app's own
  const away = relative(process.cwd(), resolve(cwd));
  sp.stop("ok", `genclass is in ${away ? away.split(sep).join("/") : "this project"}${repoCommand(cwd).script === "genclass" ? `: ${c.cyan(runScript(pm))}` : ""}`);
  note("Commit package.json and your lockfile, and everyone who installs the project has it too.");
  return "done";
}

/**
 * The same for an app that had GenClass before the command was kept in projects: two lines on what is added, then one
 * question on a terminal (`yes`: none; no terminal: nothing is written). Returns "done" or "skipped".
 * @param {string} cwd
 * @param {{ yes?: boolean }} [o]
 * @param {Parameters<typeof keepCommand>[1]} [deps]
 */
export async function offerCommand(cwd, o = {}, deps = {}) {
  const now = repoCommand(cwd);
  if (!mayKeep() || !now.possible || now.version !== null) return "skipped";
  if (!o.yes) {
    if (!interactive()) return "skipped";
    out();
    out(`  ${c.bold("Keep the genclass command in this project?")}`);
    note(`It goes into package.json (a dev dependency${now.script === null ? " and a script" : ""}), so everyone who installs the project has it.`);
    if (!(await agree("Add it?"))) {
      note(`Left as it is. By hand: ${c.cyan(asTyped(addArgs(packageManager(cwd), null, cwd)))}`);
      return "skipped";
    }
  }
  return keepCommand(cwd, deps);
}

/** The command that brings the project's copy to the newest version, and the folder to run it in when it is not `cwd`. */
export function updateLine(cwd, now = repoCommand(cwd)) {
  const dir = now.dir ?? cwd;
  return `${c.cyan(asTyped(addArgs(packageManager(dir), "latest", dir)))}${resolve(dir) === resolve(cwd) ? "" : ` (in ${dir})`}`;
}

/**
 * What `genclass remove` takes out of package.json: the script (`after`, the file's text without it) and the dev
 * dependency (`command`, what uninstalls it), each null when it is not there or is the person's own (then `kept`
 * says so).
 * @returns {{ path: string, after: string | null, command: [string, string[]] | null, kept: string[] }}
 */
export function planRemoval(cwd) {
  const pkg = readPackage(cwd);
  const kept = [];
  if (!pkg || pkg.json.name === "genclass") return { path: join(cwd, "package.json"), after: null, command: null, kept };
  let after = null;
  const script = pkg.json.scripts?.[SCRIPT];
  if (script === "genclass") {
    const { [SCRIPT]: _gone, ...others } = pkg.json.scripts;
    const { scripts: _old, ...rest } = pkg.json;
    after = withJson(pkg.text, Object.keys(others).length ? { ...pkg.json, scripts: others } : rest);
  } else if (typeof script === "string") kept.push('its "genclass" script is your own');
  const dev = pkg.json.devDependencies?.genclass;
  const own = typeof dev === "string" && OWN_RANGE.test(dev);
  if (!own && rangeIn(pkg.json) !== null) kept.push(`you added genclass ${clean(rangeIn(pkg.json), 40)} yourself`);
  return { path: pkg.path, after, command: own ? dropArgs(packageManager(cwd), cwd) : null, kept };
}
