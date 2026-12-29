// Code outside the app's folder that may start GenClass in it: the packages of the same repository the app uses, however
// deep, the repository's own files next to them (a relative import, a path alias), and installed packages that bring
// GenClass along (a company's own monitoring package).
//
// Invariants: reads files only, and at most 2,000 folders for the packages. What is found here is never said to be sure:
// whether the app loads it is not read.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { readJson, walkSkipped, walkSources } from "../../runtime/bin/lib/detect.mjs";
import { KEYS, readOptions, UNREAD } from "./options.mjs";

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

/**
 * The app's setup (options.mjs readOptions) with the packages it uses from its own repository read too. When nothing
 * read here starts GenClass and something else may, `elsewhere` names it ("file:line", or a package) and no option is
 * known.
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
  const r = readOptions(st, files);
  if (r.starts.length) return r;

  /** Where one of these files names GenClass, started or not. */
  const names = (list) => {
    const x = readOptions({ cwd: st.cwd, files: list });
    return x.starts.length ? `${x.starts[0].rel}:${x.starts[0].line}` : x.named;
  };
  const beside = () => walkSources(root).filter((f) => !inside(st.cwd, f) && !/\.html?$/i.test(f) && ![...local.values()].some((p) => inside(p.dir, f)));
  const brings = () => {
    for (const [dir, pkg] of users) for (const name of depsOf(pkg)) if (!/^(?:@genclass\/|genclass$)/.test(name) && depsOf({ ...installed(dir, name), devDependencies: {} }).some((d) => /^@genclass\/(?:runtime|nuxt|astro)$/.test(d))) return `the package ${name}`;
    return null;
  };
  const elsewhere = r.named ?? names(walkSkipped(st.cwd)) ?? brings() ?? (root ? names(beside()) : null);
  if (!elsewhere) return r;
  return { ...r, elsewhere, starts: [{ kind: "code", rel: elsewhere }], opts: Object.fromEntries(KEYS.map((k) => [k, UNREAD])), notRead: KEYS.map((option) => ({ option, at: elsewhere })) };
}
