// What options.mjs does not read by itself: the packages of the same repository the app uses, however deep; files of the
// app that are not followed (a server's template, an .mdx page, a file that is too large); and code outside the app's
// folder that may start GenClass in it: the repository's own files (a relative import, a path alias) and installed
// packages that bring GenClass along (a company's own monitoring package).
//
// Invariants: reads files only, and at most 2,000 folders for the packages. What is found in a file that is not followed
// is never said to be sure: whether the app loads it, and with which options, is not read.

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isDir, readJson, readText, walkSkipped, walkSources } from "../../runtime/bin/lib/detect.mjs";
import { bare, importsOf, KEYS, leads, leftOut, mentions, readOptions, UNREAD, withoutComments } from "./options.mjs";

const ROOTS = ["pnpm-workspace.yaml", "nx.json", "lerna.json", "turbo.json", "rush.json", ".git"];
const NOT_PACKAGES = new Set(["node_modules", "dist", "build", "out", "coverage", "vendor", "tmp", "target"]);
const inside = (dir, file) => file.startsWith(dir + sep);
const depsOf = (pkg) => Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies, ...pkg?.optionalDependencies, ...pkg?.peerDependencies });

/** The top of the repository or workspace around `cwd`, or null when there is none above it. */
function rootOf(cwd) {
  let root = null;
  for (let d = cwd; !existsSync(join(d, ".git")) && dirname(d) !== d && dirname(d) !== homedir(); ) {
    d = dirname(d);
    if (ROOTS.some((f) => existsSync(join(d, f))) || readJson(join(d, "package.json"))?.workspaces) root = d;
  }
  return root;
}

/** The packages below `root`, by name: { dir, pkg }. The folders nearest to it come first. */
function packagesIn(root) {
  const found = new Map();
  const dirs = [[root, 0]];
  for (let i = 0; i < dirs.length && i < 2000; i++) {
    const [dir, depth] = dirs[i];
    const pkg = depth ? readJson(join(dir, "package.json")) : null;
    if (pkg?.name && !found.has(pkg.name)) found.set(pkg.name, { dir, pkg });
    if (depth > 4) continue;
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && !NOT_PACKAGES.has(e.name)) dirs.push([join(dir, e.name), depth + 1]);
    } catch {
      /* cannot be read */
    }
  }
  return found;
}

/** The package.json of an installed package, as Node finds it from `dir`. */
function installed(dir, name) {
  for (let d = dir; ; d = dirname(d)) {
    const pkg = readJson(join(d, "node_modules", name, "package.json"));
    if (pkg || dirname(d) === d) return pkg;
  }
}

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?)$/i;
/** Files that hold no code of the app: pictures, styles, documents, data, scripts for a terminal. */
const NO_CODE = /^\.|\.(?:json|lock|png|jpe?g|gif|webp|avif|ico|svg|mp[34]|webm|mov|wav|woff2?|[ot]tf|eot|pdf|zip|t?gz|wasm|onnx|map|css|s[ac]ss|less|md|txt|log|csv|ya?ml|toml|po|sql|db|sqlite|sh|bash|zsh|ps1|bat|cff)$|^(?:Dockerfile|Makefile|LICENSE|README)\b/i;
/** The data files that can name what an app loads, and how they name GenClass there (package.json also lists it for npm). */
const SCRIPT = /@genclass\/runtime|genclass[^/"\s]{0,99}\.[cm]?[jt]s\b/;
const LOADS = { "angular.json": SCRIPT, "project.json": SCRIPT, "workspace.json": SCRIPT, "manifest.json": SCRIPT, "package.json": /@genclass\/runtime\/|genclass[^/"\s]{0,99}\.global/ };
const NOT_WALKED = new Set(["node_modules", "bower_components", "vendor", "venv", "__pycache__", "Pods", "target"]);

/** Why walkSources leaves a source file out, by its path. */
const place = (rel) =>
  /(?:^|\/)\./.test(rel) ? "its folder's name starts with a dot" : /(?:^|\/)(?:dist|build|out|tmp|coverage|storybook-static)\//.test(rel) ? "its folder is named like a build's output" : "this folder holds more than this command reads";

/**
 * The files of the app's folder that walkSources leaves out and that name GenClass or its consent switches: { at (the
 * file), why (it is not read), sets, analytics, watch } (options.mjs mentions). A build's output at the top of the
 * folder is not looked at: it is made from the files that are read.
 */
function unfollowed(st) {
  const read = new Set(st.files);
  const found = [];
  let looked = 0;
  const look = (file, name, rel, link) => {
    const source = SOURCE.test(name);
    if (read.has(file) || (!source && NO_CODE.test(name) && !(name in LOADS)) || looked++ > 20000) return;
    let size;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    if (size > (source ? 20_000_000 : 1_000_000)) return;
    let text = readText(file) ?? "";
    if (name === "package.json") text = rel === name ? JSON.stringify(Object.entries(st.project.pkg ?? {}).filter(([k]) => !/dependencies|overrides|resolutions/i.test(k))) : "";
    const m = mentions(text, LOADS[name]);
    if (!m.sets && !m.analytics && !m.watch) return;
    const why = source ? leftOut(rel, text) : null;
    if (why !== "") found.push({ at: rel, why: `It is not read: ${link ? "it is behind a link" : !source ? "this kind of file is not followed" : size > 1_000_000 ? "it is over 1 MB" : (why ?? place(rel))}.`, ...m });
  };
  const walk = (dir, at, depth, link) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      /* cannot be read */
    }
    for (const e of entries) {
      const file = join(dir, e.name);
      const rel = at ? `${at}/${e.name}` : e.name;
      if (e.isFile()) look(file, e.name, rel, link);
      else if ((e.name.startsWith(".") && e.name !== ".vitepress") || NOT_WALKED.has(e.name) || (!depth && NOT_PACKAGES.has(e.name)) || depth > 20) continue;
      else if (e.isDirectory()) walk(file, rel, depth + 1, link);
      else if (e.isSymbolicLink() && !link) {
        try {
          const real = realpathSync(file);
          if (inside(realpathSync(st.cwd), real)) continue;
          if (isDir(real)) walk(real, rel, depth + 1, true);
          else look(real, e.name, rel, true);
        } catch {
          /* leads nowhere */
        }
      }
    }
  };
  walk(st.cwd, "", 0, false);
  if (looked > 20000) found.push({ at: "the rest of this folder", why: "It is not read: it holds too many files.", sets: true });
  return found;
}

const PROJECT = [".git", "package.json", "composer.json", "Gemfile", "manage.py", "pyproject.toml", "go.mod", "pom.xml", "mix.exs"];

/**
 * A project of a kind the runtime CLI does not know (a server with its own templates, a documentation site), when its
 * files may start GenClass: { st, r } as readSetup takes and gives them, or null. Only a project's own folder is looked
 * through, never a home folder.
 */
export function readUnknown(st) {
  if (st.cwd === homedir() || !PROJECT.some((f) => existsSync(join(st.cwd, f)))) return null;
  const all = { ...st, files: walkSources(st.cwd) };
  const r = readSetup(all);
  return r.starts.length ? { st: all, r } : null;
}

/**
 * The app's setup (options.mjs readOptions) with the packages it uses from its own repository read too, and
 * `notFollowed`: the files and imports of the app that are not read, for who says that something was not found. When
 * nothing read here starts GenClass and something else may, `elsewhere` names it ("file:line", or a package) and no
 * option is known.
 */
export function readSetup(st) {
  const root = rootOf(st.cwd);
  const local = root ? packagesIn(root) : new Map();
  const files = [];
  const seen = new Set();
  const users = [[st.cwd, st.project.pkg]];
  for (const [, pkg] of users) {
    for (const name of depsOf(pkg)) {
      const p = seen.has(name) || /^(?:@genclass\/|genclass$)/.test(name) ? null : local.get(name);
      seen.add(name);
      if (!p || p.dir === st.cwd) continue;
      users.push([p.dir, p.pkg]);
      files.push(...walkSources(p.dir).filter((f) => !inside(st.cwd, f)));
    }
  }
  // what a package.json further up lists is installed there
  const known = new Map();
  for (let d = st.cwd; root && d !== root; ) for (const name of depsOf(readJson(join((d = dirname(d)), "package.json")))) known.set(name, true);
  const here = [...st.files, ...files];
  // "@acme/consent" is src/consent.js only where the settings say what @acme stands for, or a folder has that name
  const aliases = ["tsconfig.json", "tsconfig.app.json", "jsconfig.json"].map((f) => readText(join(st.cwd, f)) ?? "").join("\n");
  const named = new Map();
  for (const f of here) {
    const name = basename(bare(f));
    if (!named.has(name)) named.set(name, []);
    named.get(name).push(f);
  }
  const isHere = (spec, file) => {
    const scope = /^@([\w-]+)\//.exec(spec)?.[1];
    return (named.get(basename(bare(spec.startsWith(".") ? resolve(dirname(file), spec) : spec))) ?? []).some((f) => leads(spec, file, f) && (!scope || f.split(sep).includes(scope) || aliases.includes(`"@${scope}`)));
  };
  /** Whether an import leads to code that is not read: out of the app's folder, or by a name that is no package here. */
  const outside = (spec, file) => {
    if (NO_CODE.test(`-${basename(spec.replace(/\?.*/, ""))}`)) return false;
    if (spec.startsWith(".")) return !inside(st.cwd, resolve(dirname(file), spec)) && !isHere(spec, file);
    if (/^[@~]\//.test(spec)) return !isHere(spec, file);
    if (/^[$#]|:/.test(spec) || !/^[\w@]/.test(spec) || isBuiltin(spec)) return false;
    const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    if (!known.has(name)) known.set(name, seen.has(name) || local.has(name) || !!installed(dirname(file), name));
    return !known.get(name) && !isHere(spec, file);
  };
  const left = unfollowed(st);
  // an installed package that needs GenClass may start it, with options of its own
  for (const [dir, pkg] of users) for (const name of depsOf(pkg)) if (!local.has(name) && !/^(?:@genclass\/|genclass$)/.test(name) && depsOf({ ...installed(dir, name), devDependencies: {} }).some((d) => /^@genclass\/(?:runtime|nuxt|astro)$/.test(d))) left.push({ at: `the package ${name}`, why: "It uses GenClass, and packages are not read.", sets: true });
  const r = readOptions(st, files, { blind: left.filter((f) => f.sets), outside });
  for (const f of left) for (const k of ["analytics", "watch"]) if (f[k]) r.calls[k] ??= f.at;
  if (r.starts.length) {
    // (an import is only looked at twice when it leads away: most files need no second reading)
    const away = new Set();
    for (const f of here) {
      const text = leftOut(relative(st.cwd, f).split(sep).join("/"), "") === null ? (readText(f) ?? "") : "";
      if (!importsOf(text).some((i) => outside(i.spec, f))) continue;
      for (const i of importsOf(withoutComments(text, f))) if (!i.type && outside(i.spec, f)) away.add(i.spec);
    }
    return { ...r, notFollowed: [...new Set([...left, ...r.blind].filter((b) => /^It is not read/.test(b.why)).map((b) => b.at)), ...r.scripts, ...away] };
  }

  /** Where one of these files names GenClass, started or not. */
  const names = (list) => {
    const x = readOptions({ cwd: st.cwd, files: list });
    return x.starts.length ? `${x.starts[0].rel}:${x.starts[0].line}` : (x.named ?? x.blind[0]?.at);
  };
  const beside = () => walkSources(root).filter((f) => !inside(st.cwd, f) && !/\.html?$/i.test(f) && ![...local.values()].some((p) => inside(p.dir, f)));
  const elsewhere = r.named ?? r.blind[0]?.at ?? names(walkSkipped(st.cwd)) ?? (root ? names(beside()) : null);
  if (!elsewhere) return r;
  return { ...r, elsewhere, starts: [{ kind: "code", rel: elsewhere }], opts: Object.fromEntries(KEYS.map((k) => [k, UNREAD])), notRead: KEYS.map((option) => ({ option, at: elsewhere })) };
}
