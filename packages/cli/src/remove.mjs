// `genclass remove`: the runtime CLI's remove (the import, the config file, the package), then what this command's
// other steps wrote in the project: GenClass's entry in the agent configuration, the skill, the pull-request
// workflow, the genclass command in package.json.
//
// Invariants:
// - Only what GenClass wrote is taken out. The agent configuration keeps every other server and key, and the
//   file is deleted only when GenClass's entry was all it held. The skill goes only while it carries the marker (a
//   file the person made their own stays). The workflow goes only while its text is exactly what this command writes
//   for this project (an edited one stays, and is named). The command goes with the project's own package manager, and
//   a "genclass" script or version the person wrote stays (repo.mjs planRemoval).
// - Shown before it is done, in the same preview and under the same question as the runtime's own changes: --yes does
//   it, a terminal is asked once, --dry-run writes nothing, and without a terminal and without --yes nothing is written.
// - Nothing in the account is touched: the app and what it found stay there.

import { readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { detectProject, walkSources } from "../../runtime/bin/lib/detect.mjs";
import { removeMarked } from "../../runtime/bin/lib/edit.mjs";
import { rewriteJson } from "../../runtime/bin/lib/json-text.mjs";
import { readText as read, writeText } from "../../runtime/bin/lib/text.mjs";
import { manualRefs } from "../../runtime/bin/lib/init.mjs";
import { blank } from "../../runtime/bin/lib/js-config.mjs";
import { c, out } from "../../runtime/bin/lib/ui.mjs";
import { SKILL_MARK, SKILL_PATH, workflowFor } from "./actions.mjs";
import { gitInfo } from "./git.mjs";
import { installedVersion } from "./name.mjs";
import { asTyped, changePackages, planRemoval } from "./repo.mjs";
import { appsBelow, WORKFLOW_PATH } from "./state.mjs";
import { bad, clean, good, note, spinner } from "./tui.mjs";
import { viteRemovals } from "./vite.mjs";

/**
 * A file whose own lines (outside init's markers) bring GenClass into the app's build, or undefined: an import that is
 * not commented out, in the config file itself too (GenClass's Astro and Nuxt integrations) and in a page's module
 * script. Not a page's script tag, which Vite does not bundle, and not a test, which no build has.
 */
function stillBuilt(cwd) {
  const uses = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']@genclass\/(?:runtime|nuxt|astro)\b|["']@genclass\/nuxt["']/g;
  return manualRefs(walkSources(cwd)).find((f) => {
    if (/(?:^|[\\/])(?:__tests__|__mocks__|tests?|e2e|cypress)[\\/]|\.(?:test|spec|cy|stories)\.\w+$/.test(relative(cwd, f))) return false;
    const text = removeMarked(read(f) ?? "");
    const code = /\.[cm]?[jt]sx?$/.test(f) ? blank(text) : text.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm, (x) => " ".repeat(x.length));
    // (a comment is blank there; of a string only the quotes are left)
    return [...text.matchAll(uses)].some((m) => code[m.index] === text[m.index]);
  });
}

/**
 * What this command's steps left in the project, as changes to make and files to keep.
 * @param {string} cwd
 * @param {{ runGit?: (args: string[], cwd: string) => string | null, keepPackage?: boolean }} [deps] keepPackage: the
 *   command's package and script stay (remove --no-install, --keep-package)
 * @returns {{ changes: { file: string, path: string, kind: "delete" | "modify", after?: string, command?: [string, string[]], what: string }[], kept: { file: string, why: string }[] }}
 */
export function planLeftovers(cwd, deps = {}) {
  const changes = [];
  const kept = [];
  // 1. the agent configuration: GenClass's server entry, and the file when that was all it held
  for (const file of [".mcp.json", ".cursor/mcp.json"]) {
    const path = join(cwd, file);
    const text = read(path);
    if (text === null) continue;
    let json = null;
    try {
      json = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      json = null;
    }
    const servers = json && typeof json === "object" && !Array.isArray(json) && json.mcpServers && typeof json.mcpServers === "object" && !Array.isArray(json.mcpServers) ? json.mcpServers : null;
    if (!servers || !Object.prototype.hasOwnProperty.call(servers, "genclass")) continue;
    if (!/@genclass\/mcp|genclass-mcp/.test(JSON.stringify(servers.genclass))) {
      kept.push({ file, why: 'its "genclass" entry is not the one this command writes' });
      continue;
    }
    const { genclass: _gone, ...others } = servers;
    const { mcpServers: _old, ...rest } = json;
    const next = Object.keys(others).length ? { ...json, mcpServers: others } : rest;
    if (Object.keys(next).length) changes.push({ file, path, kind: "modify", after: rewriteJson(text, next) ?? `${JSON.stringify(next, null, 2)}\n`, what: "GenClass's MCP server entry; your other servers stay" });
    else changes.push({ file, path, kind: "delete", what: "GenClass's MCP server was all it held" });
  }
  // the two Vite settings this command wrote (vite.mjs), or the config file when it created it
  const written = viteRemovals(cwd);
  // lines a person wrote stay in the app (init.mjs remove): its build still needs the settings then
  const user = written.length ? stillBuilt(cwd) : undefined;
  for (const vite of written) if (user) kept.push({ file: vite.file, why: `${relative(cwd, user).split(sep).join("/")} still uses GenClass, and your build fails without these two settings. Delete it there, then run remove again` });
  else if (vite.kind === "kept") kept.push({ file: vite.file, why: vite.why });
  else changes.push({ ...vite, what: vite.kind === "delete" ? "the Vite config this command created" : "the two Vite settings GenClass needed; the rest of the file stays" });
  // 2. the skill, while it is the file this command wrote
  const skill = read(join(cwd, SKILL_PATH));
  if (skill !== null) {
    if (skill.includes(SKILL_MARK)) changes.push({ file: SKILL_PATH, path: join(cwd, SKILL_PATH), kind: "delete", what: "the skill your coding agent follows" });
    else kept.push({ file: SKILL_PATH, why: "you made it your own (its marker line is gone)" });
  }
  // 3. what the coding agent's tools recorded on this machine (.genclass, written by @genclass/mcp when it runs)
  try {
    if (statSync(join(cwd, ".genclass")).isDirectory()) changes.push({ file: ".genclass/", path: join(cwd, ".genclass"), kind: "delete", what: "what the coding agent's tools recorded on this machine" });
  } catch {
    /* no such folder */
  }
  // 4. the pull-request workflow at the repository's root, while it is the text this command writes
  const root = gitInfo(cwd, deps.runGit).root;
  if (root) {
    const path = join(root, WORKFLOW_PATH);
    const text = read(path);
    if (text !== null) {
      const file = relative(cwd, path).split(sep).join("/") || WORKFLOW_PATH;
      if (text === workflowFor(relative(root, cwd).split(sep).join("/"))) changes.push({ file, path, kind: "delete", what: "the pull-request workflow" });
      else if (/genclass-playwright-run|@genclass\/playwright/.test(text)) kept.push({ file, why: "it was edited since this command wrote it; delete it by hand if you no longer want it" });
    }
  }
  // 5. the command itself: its script, then its dev dependency with the package manager. Last, because this may be the
  // copy that is running
  if (!deps.keepPackage) {
    const own = planRemoval(cwd);
    if (own.after !== null || own.command) {
      const what = [own.command ? "dev dependency" : null, own.after !== null ? "script" : null].filter(Boolean).join(" and its ");
      changes.push({ file: "package.json", path: own.path, kind: "modify", ...(own.after !== null ? { after: own.after } : {}), ...(own.command ? { command: own.command } : {}), what: `the genclass command: its ${what}` });
    }
    for (const why of own.kept) kept.push({ file: "package.json", why });
  }
  return { changes, kept };
}

/** Removes folders that became empty, from `dir` up to (not including) `stop`. */
function prune(dir, stop) {
  for (let d = dir; d.startsWith(stop) && d !== stop; d = dirname(d)) {
    try {
      if (readdirSync(d).length) return;
      rmdirSync(d);
    } catch {
      return;
    }
  }
}

/**
 * `genclass remove`. Exit code 0, or 1 when something could not be removed (or nothing was, for want of a yes).
 * @param {string[]} args
 * @param {{ runtime?: (ctx?: { also: ReturnType<typeof planLeftovers>, applied?: boolean }) => Promise<number>, installed?: () => string | null, runGit?: (args: string[], cwd: string) => string | null, install?: (command: [string, string[]], cwd: string) => Promise<{ ok: boolean, text: string }> }} [deps]
 */
export async function remove(args, deps = {}) {
  const runtime = deps.runtime ?? (async (ctx) => (await import("../../runtime/bin/lib/init.mjs")).run("remove", args, ctx));
  if (args.some((a) => a === "--help" || a === "-h")) return runtime();
  // from a folder inside the app, the app's own folder (the runtime's remove walks up the same way)
  const { inspectProject, parse, projectDir } = await import("../../runtime/bin/lib/init.mjs");
  const o = parse(args);
  let dir = projectDir(o);
  // at a monorepo's root, the one app below it, as setup does there (setup.mjs whichApp)
  if (!deps.runtime && !detectProject(dir).framework) {
    const { apps, more } = appsBelow(dir);
    const mine = apps.filter((a) => !inspectProject({ cwd: join(dir, a.dir) }).fresh);
    if (mine.length === 1 && !more) {
      dir = join(dir, mine[0].dir);
      args = [...args.filter((a, i) => a !== "--cwd" && args[i - 1] !== "--cwd" && !a.startsWith("--cwd=")), "--cwd", dir];
      note(`GenClass is in ${c.bold(mine[0].dir)}, the app below this folder.`);
    } else if (mine.length) {
      out();
      note("GenClass is in more than one app below this folder. Take it out of each:");
      for (const a of mine) out(`    ${c.cyan(`npx genclass remove --cwd ${/[^\w./@-]/.test(a.dir) ? `"${a.dir}"` : a.dir}`)}`);
      out();
      return 1;
    }
  }
  const plan = planLeftovers(dir, { ...deps, keepPackage: o.noInstall || o.keepPackage });
  // one preview and one question for all of it: what this command's other steps wrote is listed with the runtime's
  // own changes, and goes on the same yes
  const was = new Map(plan.changes.map((ch) => [ch.path, read(ch.path)]));
  const ctx = { also: plan, applied: undefined };
  const code = await runtime(ctx);
  if (code !== 0 || !ctx.applied) return code;
  let failed = false;
  const done = [];
  for (const ch of plan.changes) {
    try {
      // a file somebody saved while the question was open is theirs (package.json is edited as it is now)
      if (ch.file !== "package.json" && !ch.command && read(ch.path) !== was.get(ch.path)) throw new Error("it was changed after the preview was made. Run remove again");
      if (ch.kind === "delete") {
        // one folder is removed whole: GenClass's own, by its exact name in the project's folder
        rmSync(ch.path, ch.file === ".genclass/" ? { recursive: true } : {});
        prune(dirname(ch.path), dir);
      } else {
        // package.json was written by the runtime's uninstall a moment ago: the edit is made on what is there now
        const after = ch.file === "package.json" ? planRemoval(dirname(ch.path)).after : ch.after;
        if (typeof after === "string") writeText(ch.path, after);
      }
      if (ch.command) {
        const sp = spinner("Taking the genclass command out of this project");
        const r = await changePackages(ch.command, dirname(ch.path), deps.install);
        sp.stop();
        if (!r.ok && planRemoval(dirname(ch.path)).command) {
          failed = true;
          bad(`Could not uninstall genclass. By hand: ${asTyped(ch.command)}`);
          if (r.text) note(clean(r.text, 400));
          continue;
        }
      }
      done.push(ch.file);
    } catch (e) {
      failed = true;
      bad(`Could not ${ch.kind === "delete" ? "delete" : "edit"} ${ch.file}: ${e?.message ?? e}`);
    }
  }
  if (done.length) good(`Removed. ${c.gray(`(${done.join(", ")})`)}`);
  if (done.some((f) => f.endsWith(WORKFLOW_PATH))) note("If the workflow file was committed, commit its removal too.");
  note("Your app stays in your account with what it found. Nothing there was changed.");
  // setup installs the command on the computer too (home.mjs): said, with the way to take it off, never done here
  if ((deps.installed ?? installedVersion)()) note(`The genclass command stays on this computer. To take it off: ${c.cyan("npm uninstall -g genclass")}`);
  out();
  return failed ? 1 : 0;
}
