// Project detection for `genclass-runtime init`: package manager, framework, TypeScript, entry files, state
// libraries. Reads files only.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { blank, closing, exportedObject, keysOf } from "./js-config.mjs";
import { htmlFiles, serverKind, sitePages } from "./pages.mjs";
import { maxSource, readText } from "./text.mjs";

export { htmlFiles, readText };
export const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
export const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
export const readJson = (p) => {
  const t = readText(p);
  if (t === null) return null;
  try {
    return JSON.parse(t.replace(/^\uFEFF/, "")); // a byte order mark (Windows editors, PowerShell) is no part of the JSON
  } catch {
    return null;
  }
};

/** First existing file among candidates (relative to dir), as an absolute path, or null. */
export function firstFile(dir, candidates) {
  for (const c of candidates) {
    const p = join(dir, c);
    if (isFile(p)) return p;
  }
  return null;
}

const JS_EXT = ["tsx", "ts", "jsx", "js", "mts", "mjs"];
export const withExts = (base, exts = JS_EXT) => exts.map((e) => `${base}.${e}`);

// ------------------------------------------------------------------------------------------- walker

const SKIP_DIRS = new Set([
  "node_modules", "bower_components", ".git", ".hg", "dist", "build", "out", ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".vercel",
  ".netlify", "coverage", ".turbo", ".cache", ".parcel-cache", ".angular", ".vite", ".react-router", ".remix", "storybook-static",
  ".idea", ".vscode", "tmp", ".tmp", "_site", "venv", ".venv", "__pycache__",
]);
/** Pages a server renders: PHP, Rails, Django and Flask, Laravel, Express views, Jekyll, Hugo, Shopify, Phoenix, ... */
const TEMPLATE_EXT = /\.(?:php|phtml|erb|ejs|hbs|handlebars|mustache|njk|liquid|twig|jinja2?|j2|jsp|gohtml|tmpl|eex|heex|ftl|edge|eta|cshtml|pug|haml|slim)$/i;
const SRC_EXT = new RegExp(`\\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?)$|${TEMPLATE_EXT.source}`, "i");

/** Source files under dir (skipping build output and dependencies), at most `max`. */
export function walkSources(dir, max = 20000) {
  const outFiles = [];
  const stack = [[dir, 0]];
  while (stack.length && outFiles.length < max) {
    const [d, depth] = stack.pop();
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < 10 && (!e.name.startsWith(".") || e.name === ".vitepress")) stack.push([join(d, e.name), depth + 1]);
      } else if (e.isFile() && SRC_EXT.test(e.name)) {
        const p = join(d, e.name);
        try {
          if (statSync(p).size <= maxSource(p)) outFiles.push(p);
        } catch {
          /* ignore */
        }
      }
    }
  }
  return outFiles.sort();
}

// Generated or third-party directories even the full scan below skips: dependencies, version control and the
// frameworks' own caches (they are rebuilt from the sources).
const NEVER_SCAN = new Set([
  "node_modules", ".git", ".hg", ".svn", ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".vercel", ".netlify",
  ".turbo", ".cache", ".parcel-cache", ".angular", ".vite", ".react-router", ".remix", "coverage",
]);

/** A bundler's content-hashed file name (index-BxK3a9Qz.js, chunk.4f9a1c2e.mjs): the hash has a digit or a capital. */
const HASHED_NAME = /[.-](?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{8,}\.(?:m|c)?js$/;
/** A path inside a build's output folder. */
const OUTPUT_DIR = /[\\/](?:dist|build|out|storybook-static)[\\/]/;

/**
 * A bundler's output, not a source: a content-hashed file in a build's output folder, or a minified file (a line of
 * more than 5,000 characters). The app's own build holds the package inlined, so it would keep the package installed
 * after `remove` (the 2026-11-25 onboarding walk: "still imported in dist/assets/index-....js" after one build).
 */
export function bundleOutput(p, read = (f) => readFileSync(f, "utf8")) {
  if (OUTPUT_DIR.test(p) && HASHED_NAME.test(basename(p))) return true;
  try {
    return read(p).slice(0, 200_000).split("\n").some((l) => l.length > 5000);
  } catch {
    return false;
  }
}

/**
 * Source files walkSources leaves out (dot-directories such as .storybook, tmp, out, build, dist, deeper than 10
 * levels), read-only: `remove` checks them for imports before it uninstalls the package. A build's own output
 * (bundleOutput) is not a source and is left out.
 */
export function walkSkipped(dir, max = 20000) {
  const seen = new Set(walkSources(dir));
  const outFiles = [];
  const stack = [[dir, 0]];
  while (stack.length && outFiles.length < max) {
    const [d, depth] = stack.pop();
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!NEVER_SCAN.has(e.name) && depth < 30) stack.push([join(d, e.name), depth + 1]);
      } else if (e.isFile() && SRC_EXT.test(e.name)) {
        const p = join(d, e.name);
        if (seen.has(p)) continue;
        try {
          if (statSync(p).size <= maxSource(p) && !bundleOutput(p)) outFiles.push(p);
        } catch {
          /* ignore */
        }
      }
    }
  }
  return outFiles.sort();
}

// -------------------------------------------------------------------------------------- package manager

const PMS = ["npm", "pnpm", "yarn", "bun"];
/** Whether `dir` is a repository's root: `.git` is a folder, or a file in a git worktree and in a submodule. */
export const isRepoRoot = (dir) => existsSync(join(dir, ".git"));

/**
 * Names a starter or an app builder writes into every project it makes (Lovable, v0, Bolt, Replit, create-vite, the
 * framework starters), and names that only say which part of a repository it is. Two apps with such a name are not the
 * same app, and it says nothing on a dashboard.
 */
const STARTER_NAMES = /^(?:vite[_-]react[_-]shadcn[_-]ts|my-v0-(?:project|app)|vite-react-typescript-starter|vite-(?:react|vue|svelte|typescript)-starter|rest-express|vite-project|vite-(?:react|vue|svelte|vanilla)(?:-(?:app|ts))?|nextjs?|nextjs?-(?:app|starter|template)|nuxt-app|react-app|my-(?:next-|react-|vue-|nuxt-|remix-|astro-|svelte-|sveltekit-)?app|my-(?:project|website|site)|astro-(?:basics|minimal|blog)|example-(?:basics|minimal|blog)|(?:react|vue|tailwind)-example|untitled(?:-\w+)?|new-project|package\.json|temp|tmp|test|demo|starter|template|boilerplate)$/i;
const PART_NAMES = /^(?:@[^/]+\/)?(?:web|webapp|web-app|app|apps|www|site|website|front|frontend|front-end|client|ui|src|public|html|public_html|htdocs|dist|build|docs|root|main|monorepo|workspace)$/i;

/** The repository a folder is in, `{ root, name }`: its remote's name ("owner/name.git" is "name"), else its folder's; or null. */
function repoOf(dir) {
  for (const d of upward(dir)) {
    if (!isRepoRoot(d)) continue;
    // in a linked worktree .git is a file naming the real one
    const linked = /^gitdir:\s*(.+?)[\\/]worktrees[\\/]/.exec(readText(join(d, ".git")) ?? "")?.[1];
    const url = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(readText(join(linked ?? join(d, ".git"), "config")) ?? "")?.[1];
    return { root: d, name: url?.replace(/[\\/]+$/, "").split(/[\\/:]/).pop().replace(/\.git$/, "") || basename(d) };
  }
  return null;
}

/** Whether a name says nothing about which app it is: a starter gives it to every project, or it only names a part. */
export const saysNothing = (n) => !n || STARTER_NAMES.test(n) || PART_NAMES.test(n);

/**
 * What to call the app: package.json's name, unless a starter wrote it or it only names a part ("web"): then the
 * repository's at its root, else the folder's, and the two together where the folder only names a part ("storefront web").
 */
export function projectName(dir, pkg) {
  const says = (n) => !saysNothing(n);
  const own = typeof pkg?.name === "string" ? pkg.name.trim() : "";
  if (says(own)) return own;
  const folder = basename(dir);
  const repo = repoOf(dir);
  const best = [repo?.root === dir ? repo.name : "", folder].find(says);
  if (best) return best;
  if (repo && repo.root !== dir && says(repo.name)) return `${repo.name} ${folder}`;
  return own || folder;
}

/** The package manager a package.json names ("packageManager": "pnpm@10.1.0", or devEngines), or null. */
function namedPm(pkg) {
  const named = [typeof pkg?.packageManager === "string" ? pkg.packageManager.split("@")[0] : null, pkg?.devEngines?.packageManager?.name];
  return named.find((n) => PMS.includes(n)) ?? null;
}

/**
 * npm | pnpm | yarn | bun, for this directory or the nearest one above it that says: the package manager its
 * package.json names (Corepack refuses any other), else its lockfile. Else the user agent.
 */
export function detectPackageManager(cwd, pkg) {
  let d = resolve(cwd);
  for (;;) {
    const named = namedPm(d === resolve(cwd) && pkg ? pkg : readJson(join(d, "package.json")));
    if (named) return named;
    if (isFile(join(d, "pnpm-lock.yaml"))) return "pnpm";
    if (isFile(join(d, "bun.lockb")) || isFile(join(d, "bun.lock"))) return "bun";
    if (isFile(join(d, "yarn.lock"))) return "yarn";
    if (isFile(join(d, "package-lock.json")) || isFile(join(d, "npm-shrinkwrap.json"))) return "npm";
    if (isRepoRoot(d)) break;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  const ua = process.env.npm_config_user_agent || "";
  for (const pm of ["pnpm", "yarn", "bun"]) if (ua.startsWith(`${pm}/`)) return pm;
  return "npm";
}

// -------------------------------------------------------------------------------------------- versions

/** `dir` and the folders above it, up to the repository's root. */
function* upward(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    yield d;
    if (isRepoRoot(d) || dirname(d) === d) return;
  }
}

/** The range a catalog has for `name` ("catalog:", "catalog:react18"): pnpm-workspace.yaml, or Bun's and Yarn's own places. */
function fromCatalog(cwd, name, declared) {
  const which = declared.slice("catalog:".length).trim() || "default";
  for (const d of upward(cwd)) {
    const pkg = readJson(join(d, "package.json"));
    const own = pkg?.workspaces?.catalogs?.[which] ?? pkg?.catalogs?.[which] ?? (which === "default" ? (pkg?.workspaces?.catalog ?? pkg?.catalog) : null);
    if (typeof own?.[name] === "string") return own[name];
    for (const f of ["pnpm-workspace.yaml", ".yarnrc.yml"]) {
      const yaml = readText(join(d, f));
      const v = yaml && catalogEntry(yaml, name, which);
      if (v) return v;
    }
  }
  return null;
}

/** `name`'s range in the `catalog:` block of a YAML file, or in `catalogs:` under `which`. Only the plain block form is read. */
function catalogEntry(yaml, name, which) {
  const at = [];
  for (const line of yaml.split(/\r?\n/)) {
    const m = /^(\s*)(["']?)([^"'\s:#][^"':]*)\2\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    while (at.length && at[at.length - 1].indent >= indent) at.pop();
    const path = at.map((x) => x.key).join("/");
    const value = m[4].replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2").trim();
    if (m[3] === name && value && (path === `catalogs/${which}` || (which === "default" && path === "catalog"))) return value;
    at.push({ indent, key: m[3] });
  }
  return null;
}

/**
 * Major/minor of a package: the installed one (in this folder's node_modules, or in the workspace's above it, where
 * package managers hoist it), else the declared range, also one that names a workspace catalog. Null when unknown.
 */
export function versionOf(cwd, name, declared) {
  let v = null;
  for (const d of upward(cwd)) {
    v = readJson(join(d, "node_modules", name, "package.json"))?.version;
    if (v) break;
  }
  v ||= String(declared ?? "").startsWith("catalog:") ? fromCatalog(cwd, name, String(declared)) : declared;
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(v ?? "")) ?? /(\d+)/.exec(String(v ?? ""));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2] ?? 0), patch: Number(m[3] ?? 0), raw: v };
}

/**
 * The flag a package manager wants before it adds to a workspace's own root package.json (without it the command is
 * refused there): "-w" for pnpm, "-W" for Yarn 1, null for the others and outside a workspace's root.
 */
export function workspaceFlag(pm, cwd) {
  if (pm === "pnpm") return /^[ \t]*["']?packages["']?\s*:/m.test(readText(join(cwd, "pnpm-workspace.yaml")) ?? "") ? "-w" : null;
  if (pm !== "yarn") return null;
  const pkg = readJson(join(cwd, "package.json"));
  if (!pkg?.workspaces) return null;
  const said = /^yarn@(\d+)/.exec(String(pkg.packageManager ?? ""))?.[1];
  const classic = said ? said === "1" : !isFile(join(cwd, ".yarnrc.yml")) && !/^__metadata:/m.test(readText(join(cwd, "yarn.lock")) ?? "");
  return classic ? "-W" : null;
}

// --------------------------------------------------------------------------------------------- framework

const VITE_FLAVORS = [
  ["@sveltejs/vite-plugin-svelte", "Svelte"],
  ["vite-plugin-solid", "Solid"],
  ["@preact/preset-vite", "Preact"],
  ["@vitejs/plugin-vue", "Vue"],
  ["@vitejs/plugin-react", "React"],
  ["@vitejs/plugin-react-swc", "React"],
  ["lit", "Lit"],
  ["vue", "Vue"],
  ["svelte", "Svelte"],
  ["solid-js", "Solid"],
  ["preact", "Preact"],
  ["react", "React"],
];

/** The module script of an index.html (Vite's entry): `<script type="module" src="/src/main.tsx">`. */
export function htmlModuleEntry(html) {
  const re = /<script\b([^>]*)>/gi;
  const live = html.replace(/<!--[\s\S]*?-->/g, "");
  let m;
  while ((m = re.exec(live))) {
    const attrs = m[1];
    if (!/\btype\s*=\s*["']?module/i.test(attrs)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
    // one from a package (a web component's) is not the app's own
    if (src && !/^(https?:)?\/\/|(?:^|\/)node_modules\//.test(src[1])) return src[1];
  }
  return null;
}

/** The strings in a config file's `key: <expression>` ("client" in `root: path.resolve(import.meta.dirname, "client")`), joined, or null. */
function configPath(text, key) {
  const m = new RegExp(`(?:^|[\\s{,])${key}\\s*:\\s*([^\\n]*)`).exec(text ?? "");
  if (!m) return null;
  // the expression up to its own comma: `path.join(a, "b"), build: ...`
  let depth = 0;
  let end = 0;
  for (; end < m[1].length; end++) {
    const ch = m[1][end];
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch) && --depth < 0) break;
    else if (ch === "," && depth === 0) break;
  }
  const parts = [...m[1].slice(0, end).matchAll(/(["'`])([^"'`$]*)\1/g)].map((x) => x[2]);
  return parts.length ? join(...parts) : null;
}

const VITE_CONFIGS = withExts("vite.config", ["ts", "js", "mts", "mjs", "cts", "cjs"]);

/** The page's own module script as a file, or null: `/src/main.tsx` is from `root`, `./main.js` from the page. */
export function moduleEntryOf(page, root) {
  const src = htmlModuleEntry(readText(page) ?? "")?.split(/[?#]/)[0];
  if (!src) return null;
  const p = src.startsWith("/") ? join(root, src) : join(dirname(page), src);
  return isFile(p) ? p : null;
}

/** Folders (this one, then at most three down) with an index.html whose module script is a file of the project. */
function pageRoots(dir) {
  const found = [];
  const walk = (at, depth) => {
    if (at !== dir && (isFile(join(at, "package.json")) || isRepoRoot(at))) return;
    const html = join(at, "index.html");
    if (isFile(html) && moduleEntryOf(html, at)) found.push(at);
    if (depth >= 3) return;
    let entries = [];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && !/^(?:tests?|__tests__|e2e|fixtures|examples?|public|docs)$/i.test(e.name)) walk(join(at, e.name), depth + 1);
  };
  walk(dir, 0);
  return found;
}

/**
 * Vite's own `root` in its config: { set, path }. `path` is the folder it names, also through a const of the file, or
 * null when it cannot be read (a function's result). A plugin's or the tests' `root` is another setting; a config whose
 * shape is not followed is searched for the word, and then `set` is false.
 */
function rootSetting(text) {
  const code = blank(text ?? "");
  const obj = exportedObject(code);
  if (!obj) return { set: false, path: configPath(text, "root") };
  const v = keysOf(text, code, obj).get("root");
  if (!v) return { set: false, path: null };
  let value = text.slice(v.at, v.end).trim();
  const named = /^[A-Za-z_$][\w$]*$/.test(value) && new RegExp(`\\b(?:const|let|var)\\s+${value.replace(/\$/g, "\\$&")}\\s*(?::[^=;\\n]*)?=\\s*`).exec(code);
  if (named) {
    // to the end of the statement, over the lines its brackets take
    const from = named.index + named[0].length;
    let k = from;
    while (k < code.length && !/[;,\n]/.test(code[k])) k = "([{".includes(code[k]) && closing(code, k) > k ? closing(code, k) : k + 1;
    value = text.slice(from, k);
  }
  return { set: true, path: configPath(`root: ${value.replace(/\s+/g, " ")}`, "root") };
}

/**
 * Where a Vite app's index.html is: Vite's `root` in vite.config, else this folder, else the folder named in a
 * package.json script (`vite build client`), else the only folder below it with an index.html that starts a module of
 * the project. `{ root, others }`: `others` are the other such folders when there is no telling which one is meant. `lost`:
 * vite.config sets a root that is not a folder of this project, or cannot be read while there are pages further down:
 * then nothing is guessed.
 */
function viteRoot(dir, pkg) {
  const conf = firstFile(dir, VITE_CONFIGS);
  const own = rootSetting(conf && readText(conf));
  if (own.path && isFile(join(dir, own.path, "index.html"))) return { root: join(dir, own.path), others: [] };
  const lost = own.path ? own.path.split(sep).join("/") : "set in vite.config";
  if (own.set && lost.startsWith("..")) return { root: dir, others: [], lost };
  if (isFile(join(dir, "index.html"))) return { root: dir, others: [] };
  // a folder without a page: a server writes the page (Django, Flask), and the entry is looked for there and here
  if (own.path && isDir(join(dir, own.path)) && own.set) return { root: join(dir, own.path), others: [] };
  // `vite client`, `vite build client`: the folder, never the command itself (build/ is where the last build went)
  const scripts = own.set ? [] : Object.values(pkg?.scripts ?? {}).map((x) => /\bvite(?:\s+(?:build|dev|serve|preview))?\s+(?!-|(?:build|dev|serve|preview)(?![\w./-]))([\w./-]+)/.exec(String(x))?.[1]);
  for (const n of scripts) if (n && isFile(join(dir, n, "index.html"))) return { root: join(dir, n), others: [] };
  const below = pageRoots(dir);
  // (`root: __dirname` names no folder either: only a page further down would be a guess)
  if (own.set) return { root: dir, others: [], ...(own.path || below.length ? { lost } : {}) };
  return below.length === 1 ? { root: below[0], others: [] } : { root: dir, others: below };
}

/** Why a Vite project is a library, not an app, or null: it builds with `build.lib`, or it is published and has no page. */
function viteLibrary(dir, pkg, root) {
  const conf = firstFile(dir, VITE_CONFIGS);
  const text = (conf && readText(conf)) || "";
  const code = blank(text);
  const obj = exportedObject(code);
  const build = obj && keysOf(text, code, obj).get("build");
  // the exported `build` only: a comment, or a mode that builds a widget beside the app, does not make it a library
  if (build && code[build.at] === "{" && keysOf(text, code, { open: build.at, end: closing(code, build.at) }).has("lib")) return `${basename(conf)} builds a library (build.lib)`;
  return isFile(join(root, "index.html")) ? null : libraryEvidence(pkg);
}

const asLibrary = (what, lib) =>
  `${what}, but this looks like a library or a CLI (${lib}), not an app: GenClass would start in every app that imports it. init only edits apps; run it in the app that uses this package`;

/** Frameworks whose pages init does not edit: what a person adds by hand, and where (plan.mjs tagSnippet). */
const BY_HAND = [
  ["@docusaurus/core", "Docusaurus", "docusaurus"],
  ["vitepress", "VitePress", "vitepress"],
  ["@builder.io/qwik", "Qwik", "head"],
  ["@qwik.dev/core", "Qwik", "head"],
  ["ember-source", "Ember", "ember"],
  ["hexo", "Hexo", "head"],
  ["@tanstack/solid-start", "TanStack Start (Solid)", "head"],
];

/**
 * {
 *   dir, pkg, deps, pm, ts, name,
 *   framework: "next" | "nuxt" | "sveltekit" | "astro" | "angular" | "remix" | "react-router" | "tanstack-start" |
 *     "solid-start" | "gatsby" | "cra" | "vite" | "webpack" | "html" | "by-hand" | null,
 *   label, details: {...},
 *   refused?: why init will not edit this project (a bundler but no sign of a browser app)
 * }
 */
export function detectProject(cwd) {
  const dir = resolve(cwd);
  const pkg = readJson(join(dir, "package.json"));
  const deps = { ...(pkg?.peerDependencies ?? {}), ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) };
  const has = (n) => Object.prototype.hasOwnProperty.call(deps, n);
  const ts = isFile(join(dir, "tsconfig.json")) || has("typescript");
  const pm = pkg ? detectPackageManager(dir, pkg) : null;
  const p = { dir, pkg, deps, has, pm, ts, name: projectName(dir, pkg), framework: null, label: "", details: {} };

  // pages without a bundler: .html files, or a server's templates
  const pages = (opts) => {
    const site = sitePages(dir, pkg, opts);
    if (site.kind?.id === "wordpress")
      return { ...p, refused: "this is a whole WordPress site, whose own files an update writes over. Run it in the folder of the theme you made (wp-content/themes/<your theme>)" };
    return site.files.length ? { ...p, framework: "html", label: site.kind?.label ?? "Plain HTML (no bundler)", details: { pages: site.files, below: site.below, kind: site.kind?.id ?? null, more: !!site.more } } : p;
  };
  if (!pkg) {
    const text = readText(join(dir, "package.json"));
    if (text !== null && text.trim()) return { ...p, refused: `its package.json is not valid JSON${jsonProblem(text)}. Fix that first` };
    return pages();
  }
  if (has("next")) {
    const srcDir = isDir(join(dir, "src", "app")) || isDir(join(dir, "src", "pages")) ? join(dir, "src") : dir;
    const appDir = isDir(join(srcDir, "app")) ? join(srcDir, "app") : null;
    const pagesDir = isDir(join(srcDir, "pages")) ? join(srcDir, "pages") : null;
    const v = versionOf(dir, "next", deps.next);
    const router = appDir ? "app" : "pages";
    return { ...p, framework: "next", label: `Next.js${v ? ` ${v.major}` : ""} (${router === "app" ? "App Router" : "Pages Router"})`, details: { srcDir, appDir, pagesDir, router, version: v } };
  }
  if (has("nuxt") || has("nuxt3")) {
    const v = has("nuxt") ? versionOf(dir, "nuxt", deps.nuxt) : { major: 3, minor: 0, patch: 0, raw: "3" };
    const conf = readText(firstFile(dir, withExts("nuxt.config", ["ts", "js", "mjs"])) ?? "") ?? "";
    // the app's own folder: `srcDir` in nuxt.config, else app/ (Nuxt 4, or 3 with its layout), else the project's folder
    const named = configPath(conf, "srcDir");
    const four = !v || v.major >= 4 || /compatibilityVersion\s*:\s*4/.test(conf);
    const srcDir = named && isDir(join(dir, named)) ? join(dir, named) : isFile(join(dir, "app", "app.vue")) || (four && isDir(join(dir, "app"))) ? join(dir, "app") : dir;
    return { ...p, framework: "nuxt", label: `Nuxt${v ? ` ${v.major}` : ""}`, details: { srcDir, version: v } };
  }
  if (has("@sveltejs/kit")) return { ...p, framework: "sveltekit", label: "SvelteKit" };
  if (has("astro")) return { ...p, framework: "astro", label: "Astro" };
  if (has("@angular/core")) return { ...p, framework: "angular", label: "Angular" };
  if (has("@react-router/dev")) return { ...p, framework: "react-router", label: "React Router (framework mode)", details: { vite: true } };
  const start = ["@tanstack/react-start", "@tanstack/start"].find(has);
  if (start) {
    // its source folder is src/ unless the app moved it (tanstackStart({ srcDirectory })): app/ is the other common one
    const srcDir = ["src", "app"].map((d) => join(dir, d)).find((d) => isDir(join(d, "routes")) || firstFile(d, withExts("router"))) ?? join(dir, "src");
    return { ...p, framework: "tanstack-start", label: "TanStack Start", details: { srcDir, vite: true, version: start === "@tanstack/start" ? null : versionOf(dir, start, deps[start]) } };
  }
  if (has("@solidjs/start")) return { ...p, framework: "solid-start", label: "SolidStart" };
  if (has("@remix-run/dev") || has("@remix-run/react")) {
    const vite = has("vite") || !!firstFile(dir, withExts("vite.config", ["ts", "js", "mts", "mjs"]));
    return { ...p, framework: "remix", label: `Remix${vite ? " (Vite)" : ""}`, details: { vite } };
  }
  if (has("gatsby")) return { ...p, framework: "gatsby", label: "Gatsby" };
  const known = BY_HAND.find(([n]) => has(n));
  if (known) return { ...p, framework: "by-hand", label: known[1], details: { place: known[2] } };
  if (has("react-scripts")) return { ...p, framework: "cra", label: "Create React App" };
  if (has("vite") || firstFile(dir, VITE_CONFIGS)) {
    const flavor = VITE_FLAVORS.find(([n]) => has(n))?.[1] ?? "vanilla";
    const { root, others, lost } = viteRoot(dir, pkg);
    const lib = viteLibrary(dir, pkg, root);
    if (lib) return { ...p, refused: asLibrary("it is built with Vite", lib) };
    return { ...p, framework: "vite", label: `Vite + ${flavor}`, details: { flavor, root, others, lost } };
  }
  if (has("react-native") || has("expo")) return { ...p, refused: "this is a React Native app, and GenClass runs in web pages. Its website, if it has one, is where GenClass goes" };
  const bundler = ["webpack", "@rspack/core", "@rsbuild/core", "parcel", "esbuild", "rollup"].find((n) => has(n));
  if (bundler) {
    // a bundler alone does not make a browser app: Node servers, CLIs and libraries use them too
    const lib = libraryEvidence(pkg);
    // Rails, Laravel or Phoenix bundling its own scripts: the pages are the server's templates
    const served = () => {
      const kind = serverKind(dir);
      const site = kind && kind.id !== "node" ? pages() : null;
      return site?.framework ? site : null;
    };
    if (lib) return served() ?? { ...p, refused: asLibrary(`${bundler} is a dependency`, lib) };
    const evidence = browserEvidence(dir, pkg);
    if (!evidence && served()) return served();
    if (evidence) return { ...p, framework: "webpack", label: `${bundler} project`, details: { bundler, evidence } };
    return {
      ...p,
      refused:
        `${bundler} is a dependency, but nothing shows this is a browser app (no index.html in the project, src/ or public/, ` +
        `no UI framework such as react-dom or vue in dependencies, no HTML plugin or dev server). GenClass Runtime runs in the ` +
        `browser, so init does not edit a Node server's or a library's entry file`,
    };
  }
  // a published package's docs/ is not the app
  return pages({ docs: !libraryEvidence(pkg) });
}

/** Where a JSON text breaks (" (line 4)"), when the parser says, or "". */
function jsonProblem(text) {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ""));
    return "";
  } catch (e) {
    const said = /line (\d+)/.exec(String(e?.message))?.[1];
    const at = /position (\d+)/.exec(String(e?.message))?.[1];
    const line = said ?? (at ? text.slice(0, Number(at)).split("\n").length : null);
    return line ? ` (line ${line})` : "";
  }
}

// UI libraries and browser-app tooling. Counted only from dependencies/devDependencies, not peerDependencies (a
// component library lists its framework as a peer).
const BROWSER_DEPS = [
  "react-dom", "vue", "svelte", "preact", "solid-js", "lit", "@angular/core", "jquery", "alpinejs", "@hotwired/turbo",
  "@hotwired/stimulus", "html-webpack-plugin", "webpack-dev-server", "@rsbuild/core", "@rspack/dev-server",
  "@web/dev-server", "esbuild-plugin-html", "@rollup/plugin-html", "rollup-plugin-serve", "rollup-plugin-livereload",
];

// UI frameworks a component library lists as peer dependencies.
const UI_PEERS = ["react", "react-dom", "vue", "svelte", "preact", "solid-js", "lit", "@angular/core"];

/**
 * Why a bundler project's package.json looks like a published library or a CLI, or null: a UI framework as a peer
 * dependency, or the fields packages publish ("exports", "module", "types", "bin"). Apps have none of them ("main"
 * alone is npm init's default, so it does not count).
 */
export function libraryEvidence(pkg) {
  const peer = UI_PEERS.find((n) => Object.prototype.hasOwnProperty.call(pkg?.peerDependencies ?? {}, n));
  if (peer) return `${peer} is a peer dependency`;
  const field = ["exports", "module", "types", "typings", "bin"].find((f) => pkg?.[f] !== undefined);
  return field ? `package.json has a "${field}" field` : null;
}

/** Why a bundler project looks like a browser app ("index.html", "react-dom", ...), or null. */
export function browserEvidence(dir, pkg) {
  for (const f of ["index.html", "src/index.html", "public/index.html"]) if (isFile(join(dir, f))) return f;
  const own = { ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) };
  const dep = BROWSER_DEPS.find((n) => Object.prototype.hasOwnProperty.call(own, n));
  if (dep) return dep;
  // Parcel apps name their HTML entry: "source": "src/index.html"
  const sources = [pkg?.source].flat().filter((x) => typeof x === "string");
  if (sources.some((x) => /\.html?$/i.test(x))) return "package.json source (HTML)";
  if (htmlFiles(dir).length) return "an .html page";
  return null;
}

// ------------------------------------------------------------------------------------------- state usage

/** Redux / Zustand / React state and other stores, for the adapter recommendations. */
export function detectState(project, files) {
  const found = { redux: null, zustand: null, useState: 0, useStateFiles: 0, others: [] };
  const rel = (f) => relative(project.dir, f).split(sep).join("/");
  for (const f of files) {
    if (!/\.[cm]?[jt]sx?$|\.vue$|\.svelte$/.test(f)) continue;
    const t = readText(f) ?? "";
    if (!found.redux && /from\s+['"](@reduxjs\/toolkit|redux)['"]/.test(t)) {
      if (/\bconfigureStore\s*\(/.test(t)) found.redux = { file: rel(f), kind: "toolkit" };
      else if (/\b(?:legacy_)?createStore\s*\(/.test(t)) found.redux = { file: rel(f), kind: "createStore" };
    }
    if (!found.zustand && /from\s+['"]zustand(?:\/[a-z]+)?['"]/.test(t) && /\bcreate(?:Store)?\s*(?:<[^>]*>)?\s*\(/.test(t)) found.zustand = { file: rel(f) };
    const n = (t.match(/\buseState\s*(?:<[^>]*>)?\s*\(/g) ?? []).length;
    if (n) {
      found.useState += n;
      found.useStateFiles++;
    }
  }
  const h = project.has ?? (() => false);
  for (const [dep, label] of [["pinia", "Pinia"], ["vuex", "Vuex"], ["mobx", "MobX"], ["jotai", "Jotai"], ["valtio", "Valtio"], ["@ngrx/store", "NgRx"], ["recoil", "Recoil"], ["xstate", "XState"]]) {
    if (h(dep)) found.others.push(label);
  }
  return found;
}

// --------------------------------------------------------------------------------------- little to watch

// A request in the source text: fetch, XHR, sockets, streams, and the common wrappers around them.
const NET_RE = /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+(?:WebSocket|EventSource)\b|\$\.(?:ajax|get|post|getJSON)\s*\(|\baxios\b|\bnavigator\.sendBeacon\b/;
const NET_DEPS = ["axios", "ky", "ofetch", "swr", "@tanstack/react-query", "@tanstack/vue-query", "@tanstack/svelte-query", "@apollo/client", "urql", "graphql-request", "socket.io-client", "firebase", "@supabase/supabase-js", "@trpc/client", "@angular/common", "jquery"];
const SCRIPT_TAG_RE = /<script\b[^>]*>/gi;

/**
 * Whether the project looks mostly static, for init's note (issue 94): "none" when no source file under it calls
 * fetch, XHR, WebSocket or EventSource (nor a library that does, by name or dependency); "one-script" for a plain
 * HTML site whose pages hold one script besides GenClass's; null otherwise. A heuristic over the source text.
 */
export function littleToWatch(project, files) {
  const h = project.has ?? (() => false);
  if (NET_DEPS.some((d) => h(d))) return null;
  let scripts = 0;
  let calls = false;
  for (const f of files) {
    const t = readText(f) ?? "";
    if (!calls && NET_RE.test(t)) calls = true;
    if (project.framework === "html" && /\.html?$/i.test(f)) scripts = Math.max(scripts, (t.match(SCRIPT_TAG_RE) ?? []).filter((tag) => !/genclass/i.test(tag)).length);
  }
  if (!calls) return "none";
  return project.framework === "html" && scripts <= 1 ? "one-script" : null;
}

// ------------------------------------------------------------------------------------- Content-Security-Policy

const CSP_RE = /Content-Security-Policy/i;
const HELMET_RE = /\bhelmet\s*\(|\bcontentSecurityPolicy\s*[:(]/;
const TEST_FILE_RE = /(?:^|[\\/])(?:test|tests|__tests__|e2e|spec)[\\/]|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const HEADER_FILES = ["vercel.json", "netlify.toml", "_headers", "public/_headers", "static/_headers", "staticwebapp.config.json", "firebase.json", "nginx.conf", "Caddyfile"];

/**
 * Where the app sets a Content-Security-Policy: next.config / proxy / middleware headers(), a
 * `<meta http-equiv="Content-Security-Policy">`, helmet, or a hosting headers file. Returns null when nothing does,
 * else { files (relative), cdnMentioned (cdn.jsdelivr.net appears there), hostMentioned (genclass.dev does), wasmEval
 * ('wasm-unsafe-eval' or 'unsafe-eval' does) }. A heuristic over the source text: it cannot tell which policy is in
 * force.
 */
export function detectCsp(dir, files, pkg) {
  const found = [];
  let text = "";
  const look = (f) => {
    if (TEST_FILE_RE.test(relative(dir, f)) || /genclass\.config\.[cm]?[jt]s$/.test(f)) return;
    const t = readText(f);
    if (t && (CSP_RE.test(t) || HELMET_RE.test(t))) {
      found.push(relative(dir, f).split(sep).join("/"));
      text += `\n${t}`;
    }
  };
  for (const f of files) look(f);
  for (const h of HEADER_FILES) if (isFile(join(dir, h))) look(join(dir, h));
  const helmet = !!(pkg?.dependencies && Object.prototype.hasOwnProperty.call(pkg.dependencies, "helmet"));
  if (!found.length && helmet) found.push("package.json (helmet sets a Content-Security-Policy by default)");
  if (!found.length) return null;
  return { files: found, cdnMentioned: /cdn\.jsdelivr\.net/.test(text), hostMentioned: /\bgenclass\.dev\b/.test(text), wasmEval: /wasm-unsafe-eval|'unsafe-eval'/.test(text) };
}
