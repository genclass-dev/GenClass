// Two build settings an app on Vite 7 or earlier needs once GenClass is in it, and the change that writes them.
//
// Why: before version 8, Vite bundles a worker as one classic script unless told otherwise. The model's worker loads
// one of two ONNX Runtime builds on demand, which one classic script cannot hold, so `vite build` stops with
// 'Invalid value "iife" for option "worker.format"', and the dev server's pre-bundle has no worker file, so the model
// runs on the page's main thread with a warning on every load. `worker: { format: "es" }` fixes the build and
// `optimizeDeps: { exclude: ["@genclass/runtime"] }` the dev server (measured on Vite 7.3.8, 2026-11-12: build
// fails without the first and passes with it; the worker starts in dev with the second). Vite 8 needs neither.
// Every framework built on Vite 7 or earlier stops the same way (measured 2026-12-29: SvelteKit 2, React Router 7 and
// Nuxt 3 on Vite 7.3.8, Astro 5 on Vite 6.4.6, plain Vite 5.4.21), so each gets the settings where it takes them.
//
// Invariants:
// - Only a config this can edit without guessing is edited: one exported object literal (js-config.mjs follows
//   defineConfig, an arrow function, a name in the same file), and a `worker` or `optimizeDeps` of its own only when
//   that is an object literal too. An app with a classic worker of its own is left alone (the first setting changes
//   how every worker is bundled). Anything else gets the two lines to add by hand, and why.
// - What is written carries its own marker (not the runtime CLI's, whose remove knows only its own lines), and nothing
//   else in the file moves, so `genclass remove` gives the file back byte for byte, or deletes it when this command
//   created it.
// - Nothing is written without being shown first.

import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { firstFile, isRepoRoot, readJson, versionOf, walkSources } from "../../runtime/bin/lib/detect.mjs";
import { readText as read } from "../../runtime/bin/lib/text.mjs";
import { blank, closing, exportedObject, keysOf } from "../../runtime/bin/lib/js-config.mjs";

export const VITE_MARK = "genclass:vite";
const PKG = '"@genclass/runtime"';
const FORMAT = 'format: "es"';
const EXCLUDE = `exclude: [${PKG}]`;
const WORKER = `worker: { ${FORMAT} }`;
const DEPS = `optimizeDeps: { ${EXCLUDE} }`;
/** In the order Vite looks for its config: of two, the first is the one it reads. */
const exts = (name, order = ["js", "mjs", "ts", "cjs", "mts", "cts"]) => order.map((e) => `${name}.${e}`);
/** The first line of a config file this command creates. */
const FILE_HEAD = `// ${VITE_MARK}: two settings GenClass needs on Vite 7 and earlier (npx genclass remove takes this file out)\n`;
/** The whole file this command writes when a Vite app has no config. */
export const VITE_FILE = `${FILE_HEAD}export default { ${WORKER}, ${DEPS} };\n`;
const INNER = `vite: { ${WORKER}, ${DEPS} }`;

/**
 * Where a framework takes Vite's settings: `files` (its config), `key` (the option that holds them; none: the config
 * itself), `create` (the file to write when there is none; without it, the lines are given to add by hand), `via` (the
 * packages between the project and its Vite, for the version) and `known` (its own majors that never had Vite 8).
 */
const HOME = {
  vite: { files: exts("vite.config"), create: ["vite.config.js", VITE_FILE] },
  sveltekit: { files: exts("vite.config") },
  "react-router": { files: exts("vite.config") },
  remix: { files: exts("vite.config") },
  "tanstack-start": { files: exts("vite.config") },
  "solid-start": { files: [...exts("app.config"), ...exts("vite.config")], key: "vite", via: ["@solidjs/start", "vinxi"] },
  astro: { files: exts("astro.config", ["mjs", "js", "ts", "mts", "cjs", "cts"]), key: "vite", create: ["astro.config.mjs", `${FILE_HEAD}export default { ${INNER} };\n`], via: ["astro"], known: 5 },
  nuxt: { files: exts("nuxt.config"), key: "vite", create: ["nuxt.config.js", `${FILE_HEAD}export default defineNuxtConfig({ ${INNER} });\n`], via: ["nuxt", "@nuxt/vite-builder"], known: 3 },
};
/** electron-vite reads its own config, whose `renderer` holds the page's Vite settings. */
const ELECTRON = { files: exts("electron.vite.config"), key: "renderer" };

/** A piece as a pattern: also the way a formatter writes it over several lines, with other quotes or a last comma. */
const loose = (s) =>
  s
    .replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    .replace(/"/g, "[\"']")
    .replace(/ ?(\\[}\]])/g, ",?\\s*$1")
    .replace(/(\\\[)/g, "$1\\s*")
    .replace(/ /g, "\\s*");
const PIECES = [WORKER, DEPS, INNER, `renderer: { ${WORKER}, ${DEPS} }`, FORMAT, EXCLUDE, PKG].map(loose).join("|");
const LINE = new RegExp(`^[ \\t]*(?:${PIECES}),?[ \\t]*// ${VITE_MARK}[ \\t]*(?:\\r?\\n|$)`, "gm");
const INLINE = `(?:(?:${PIECES}), )+/\\* ${VITE_MARK} \\*/`;
const INLINE_RE = new RegExp(`(?<=[{[]) ${INLINE} (?=[}\\]])| ${INLINE}|${INLINE} `, "g");

/** A file's text without what a formatter changes: space, quotes, semicolons and last commas. */
const bare = (text) => text.replace(/[\s;]/g, "").replace(/'/g, '"').replace(/,(?=[}\])])/g, "");

/** Vite's major version in this project, or null: its own dependency, else the copy its framework brings. */
function viteMajor(cwd, project, home) {
  const own = versionOf(cwd, "vite", project.deps?.vite);
  if (own && !home.via) return own.major;
  // the framework's Vite, as Node finds it: from the real folder of each package on the way (pnpm keeps them apart)
  let from = cwd;
  for (const name of home.via ? [...home.via, "vite"] : []) {
    let found = null;
    for (let d = from; !found; d = dirname(d)) {
      const p = join(d, "node_modules", name);
      if (existsSync(join(p, "package.json"))) found = p;
      else if (dirname(d) === d || (d !== from && isRepoRoot(d) && !d.includes(`${sep}node_modules`))) break;
    }
    if (!found) continue;
    // a Vite at the top that another tool brought (vitest) says nothing while the framework itself is not installed
    if (name === "vite" && from === cwd) break;
    if (name === "vite") return Number.parseInt(readJson(join(found, "package.json"))?.version, 10) || null;
    try {
      from = realpathSync(found);
    } catch {
      from = found;
    }
  }
  // not installed: a framework version that never came with Vite 8 (its own major is below that Vite's)
  const fw = home.via && versionOf(cwd, home.via[0], project.deps?.[home.via[0]]);
  return fw && home.known && fw.major <= home.known ? 7 : (own?.major ?? null);
}

/** Whether the app starts a classic worker of its own: one bundled as a module would no longer start. */
function classicWorkers(cwd, except) {
  return walkSources(firstFile(cwd, ["src/main", "src/index", "src/routes", "src/pages"].flatMap((p) => [`${p}.ts`, `${p}.tsx`, `${p}.js`, `${p}.jsx`])) ? join(cwd, "src") : cwd, 4000).some((f) => {
    if (f === except) return false;
    const text = read(f) ?? "";
    if (!/new\s+(?:Shared)?Worker\s*\(/.test(text)) return false;
    const code = blank(text);
    return [...code.matchAll(/new\s+(?:Shared)?Worker\s*\(/g)].some((m) => {
      const open = m.index + m[0].length - 1;
      return !/\btype\s*:\s*["'`]module["'`]/.test(text.slice(open, Math.max(open, closing(code, open))));
    });
  });
}

/** `text` with `pieces` as the first entries of the object or array whose bracket is at `open`: on lines of their own when its entries are, else right after the bracket. */
function insertFirst(text, open, pieces) {
  const at = open + 1;
  const rest = text.slice(at);
  const lineEnd = /^[ \t]*\r?\n/.exec(rest);
  if (!lineEnd) {
    const code = `${pieces.map((p) => `${p}, `).join("")}/* ${VITE_MARK} */`;
    // {} becomes { ... }
    return `${text.slice(0, at)}${rest.startsWith(" ") ? ` ${code}` : /^[}\]]/.test(rest) ? ` ${code} ` : `${code} `}${rest}`;
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  // the indentation of the first entry when it is on a line of its own, else two spaces
  const indent = /^([ \t]+)[^\s\]}]/.exec(rest.slice(lineEnd[0].length))?.[1] ?? "  ";
  return `${text.slice(0, at)}${lineEnd[0]}${pieces.map((p) => `${indent}${p}, // ${VITE_MARK}${eol}`).join("")}${rest.slice(lineEnd[0].length)}`;
}

/** The JS or TS file an import of `from` in the file at `path` means, or null. */
function neighbour(path, from) {
  const base = join(dirname(path), from);
  return [base, ...["ts", "js", "mjs", "mts", "cjs", "cts"].map((e) => `${base.replace(/\.[cm]?js$/, "")}.${e}`)].find((f) => /\.[cm]?[jt]s$/.test(f) && existsSync(f)) ?? null;
}

/**
 * Whether what a config takes in at `spread` plainly holds no `name` setting. Only what can be read here counts: an
 * object written in the spread, a const of this file, or one imported by its name from a file next to it, each a plain
 * object with no spread of its own, named nowhere else in this file (a function given it could add to it), in files
 * where `name` is no key, no property and no text in quotes. A function's
 * result, a package's object, a .json file or a computed key is unknown, so the settings go in by hand.
 */
function harmless(text, code, spread, name, path) {
  // (of the text itself: in the blanked one a quoted key is gone)
  const unsure = (t) => new RegExp(`\\b${name}\\b["'\`]?\\s*[:(,}\\]=.?]|\\]\\s*[:=]|\\bObject\\s*\\.|\\bReflect\\b`).test(t);
  if (!code.startsWith("...", spread.at) || unsure(text)) return false;
  // `a ? {..} : b`, `a && b`, `b`: the condition's own value is no object that is taken in
  let rest = "";
  for (let i = spread.at + 3; i < spread.end; i++) {
    const end = code[i] === "{" ? closing(code, i) : -1;
    if (end >= 0 && code.slice(i, end).includes("...")) return false;
    rest += end >= 0 ? "{}" : code[i];
    if (end >= 0) i = end - 1;
  }
  rest = rest.trim();
  while (rest.startsWith("(") && closing(rest, 0) === rest.length) rest = rest.slice(1, -1).trim();
  const one = "(\\{\\}|[A-Za-z_$][\\w$]*)";
  const m = new RegExp(`^(?:[^?{}|]+\\?\\s*${one}\\s*:\\s*${one}|[^?{}|]+&&\\s*${one}|${one})$`).exec(rest);
  if (!m) return false;
  /** The object literal that starts in `t` (blanked) where `re` ends: plain, and all there is to its value. */
  const plain = (t, re) => {
    const at = re.exec(t);
    const end = at ? closing(t, at.index + at[0].length - 1) : -1;
    return end >= 0 && !t.slice(at.index, end).includes("...") && /^\s*(?:;|$|as\b|satisfies\b|\n)/.test(t.slice(end).replace(/^[ \t]*\r?\n[\s\S]*/, "\n"));
  };
  const named = (id) => new RegExp(`\\bconst\\s+${id.replace(/\$/g, "\\$&")}\\s*(?::[^={]+)?=\\s*\\{`);
  return m.slice(1).every((id) => {
    if (!id || id === "{}") return true;
    const others = code.slice(0, spread.at) + code.slice(spread.end);
    if ((others.match(new RegExp(`(?<![\\w$.])${id.replace(/\$/g, "\\$&")}(?![\\w$])(?!\\s*:)`, "g")) ?? []).length > 1) return false;
    if (plain(code, named(id))) return true;
    for (const [, what, from] of text.matchAll(/\bimport\s+([^;"'()]*?)\s*from\s*["'](\.[^"']*)["']/g)) {
      const byDefault = new RegExp(`^${id.replace(/\$/g, "\\$&")}\\s*(?:,|$)`).test(what);
      if (!byDefault && !(/\{([^}]*)\}/.exec(what)?.[1] ?? "").split(",").some((x) => x.trim() === id)) continue;
      const file = neighbour(path, from);
      const its = file ? (read(file) ?? "") : "";
      return !!file && !unsure(its) && plain(blank(its), byDefault ? /\bexport\s+default\s*\{/ : new RegExp(`\\bexport\\s+${named(id).source}`));
    }
    return false;
  });
}

/** The two settings put into the config text (of the file at `path`): { after } (null: they are there), or { why } it was left alone. */
function editConfig(before, key, path) {
  const parse = (text) => {
    const code = blank(text);
    const root = exportedObject(code);
    if (!root) return { why: "its shape is one this command does not edit" };
    const keys = keysOf(text, code, root);
    const objectOf = (m, name, open = "{") => {
      const v = m.get(name);
      return v && code[v.at] === open && closing(code, v.at) >= 0 ? { open: v.at, end: closing(code, v.at) } : null;
    };
    // a spread, a computed key or a line further down may set it again: what is written here would then do nothing
    const after = (m, name) => m.spreads.some((s) => !(m.has(name) && m.get(name).at > s.at) && !harmless(text, code, s, name, path));
    const elsewhere = { why: "part of its settings comes from elsewhere" };
    if (after(keys, key ?? "worker") || new RegExp(`\\.\\s*(?:worker|${key ?? "worker"})\\s*=(?!=)|\\bget\\s+(?:worker|${key ?? "worker"})\\b`).test(code)) return elsewhere;
    if (key && !keys.has(key)) return { text, root, holder: null };
    const holder = key ? objectOf(keys, key) : root;
    if (!holder) return { why: `its ${key} setting is not a plain object` };
    const inside = key ? keysOf(text, code, holder) : keys;
    if (after(inside, "worker")) return elsewhere;
    return { text, code, root, holder, inside, objectOf };
  };
  const p = parse(before);
  if (p.why) return p;
  if (!p.holder) return { after: insertFirst(before, p.root.open, [`${key}: { ${WORKER}, ${DEPS} }`]) };
  const { code, holder, inside, objectOf } = p;
  /** @type {[number, string][]} where each piece goes: the offset of a bracket, and the entry after it */
  const edits = [];
  if (!inside.has("worker")) edits.push([holder.open, WORKER]);
  else {
    const w = objectOf(inside, "worker");
    if (!w) return { why: "its worker setting is not a plain object" };
    const set = keysOf(before, code, w);
    const format = set.get("format");
    if (set.has("...") && !(format?.at > set.get("...").at)) return { why: "part of its worker setting comes from elsewhere" };
    if (!format) edits.push([w.open, FORMAT]);
    else if (!/^["']es["']/.test(before.slice(format.at))) return { why: "it sets worker.format to something else" };
  }
  if (!inside.has("optimizeDeps")) edits.push([holder.open, DEPS]);
  else {
    const d = objectOf(inside, "optimizeDeps");
    const own = d && keysOf(before, code, d);
    if (d && !own.has("exclude")) edits.push([d.open, EXCLUDE]);
    else {
      const list = d && objectOf(own, "exclude", "[");
      if (!list) {
        // only the dev server's comfort: the build is right with the first setting alone
        if (!edits.length) return { after: null };
      } else if (!/["']@genclass\/runtime["']/.test(before.slice(list.open, list.end))) edits.push([list.open, PKG]);
    }
  }
  // the build setting is the one that matters: with it there, nothing is missing
  if (!edits.some(([, piece]) => piece === WORKER || piece === FORMAT)) return { after: null };
  let after = before;
  for (const open of [...new Set(edits.map(([o]) => o))].sort((a, b) => b - a)) after = insertFirst(after, open, edits.filter(([o]) => o === open).map(([, piece]) => piece));
  return { after };
}

/**
 * The config the app's production build names (`vite build --config config/vite.prod.js`): null when it reads the one in
 * the folder, as most do, else { names, file }. `file` only when the script called "build" says it plainly; a build
 * that other scripts, a runner or a quoted command start is not followed, and the lines go in by hand.
 */
function namedConfig(cwd) {
  const scripts = readJson(join(cwd, "package.json"))?.scripts ?? {};
  /** For each `vite build` of a script: null (no config named), its config, or "" (not plainly one). */
  const builds = (script) =>
    (typeof script === "string" ? script : "").split(/&&?|\|\|?|;/).filter((x) => /(?:^|[\s/"'])vite\s+build\b/.test(x)).map((x) => {
      if (!/\s["']?(?:--config|-c)\b/.test(x)) return null;
      const name = /["']/.test(x) ? "" : (/\s(?:--config|-c)(?:=|\s+)(\S+)/.exec(x)?.[1] ?? "");
      return /vite[^\\/]*$/i.test(name) ? name.replace(/^\.\//, "") : "";
    });
  const own = builds(scripts.build);
  // (where "build" starts something else, which of the other scripts it runs is not known: one that names a config is enough)
  const found = own.length ? own : Object.values(scripts).flatMap(builds).filter((x) => x !== null);
  if (!found.length || found.includes(null)) return null;
  const names = [...new Set(found)];
  return { names: names.filter(Boolean), file: own.length && names.length === 1 && names[0] ? names[0] : null };
}

/**
 * The config file of a project's Vite settings and where in it they go: { home, path (null: no such file) }; with
 * `why`, they go in by hand.
 */
function configOf(cwd, project) {
  const electron = firstFile(cwd, ELECTRON.files);
  if (electron) return { home: ELECTRON, path: electron };
  const home = HOME[project?.framework];
  if (!home || (project.framework === "remix" && !project.details?.vite)) return null;
  const named = project.framework === "vite" ? namedConfig(cwd) : null;
  if (named) {
    const path = join(cwd, named.file ?? named.names[0] ?? home.files[0]);
    const there = named.file && !/^\.\.|node_modules/.test(relative(cwd, path)) && existsSync(path);
    return { home: { ...home, key: undefined }, path, ...(there ? {} : { why: `your build names its own Vite config${named.names.length ? `: ${named.names.join(", ")}` : ""}` }) };
  }
  // `vite build client` reads client/vite.config
  const root = project.details?.root;
  const path = firstFile(cwd, home.files) ?? (root && root !== cwd ? firstFile(root, home.files) : null);
  // SolidStart on Vite's own config file: the settings go into it as they are
  return { home: path && home.key && /[\\/]vite\.config\.\w+$/.test(path) ? { ...home, key: undefined } : home, path };
}

/**
 * What the app at `cwd` needs: null (not built with Vite, Vite 8 or later, or the settings are there), `{ change }`
 * (the edit or the new file, `{ file, path, kind, before, after }`), or `{ note, file, lines }` (what to add by hand,
 * and why). `major`: its Vite's.
 * @param {string} cwd
 * @param {{ framework?: string | null, deps?: Record<string, string>, details?: { root?: string, vite?: boolean } }} project the runtime CLI's detected project
 */
export function planViteSettings(cwd, project) {
  const where = configOf(cwd, project);
  if (!where) return null;
  const { home, path } = where;
  const major = viteMajor(cwd, project, home);
  if (!major || major >= 8) return null;
  const file = path ? relative(cwd, path).split(sep).join("/") : (home.create?.[0] ?? home.files[0]);
  const lines = home.key ? [`${home.key}: {`, `  ${WORKER},`, `  ${DEPS},`, "},"] : [`${WORKER},`, `${DEPS},`];
  const byHand = (why) => ({ major, file, lines, why, note: `Vite ${major} needs two settings for GenClass's model worker, or "vite build" fails. Add ${WORKER} and ${DEPS} to your Vite config (${why}).` });
  if (where.why) return byHand(where.why);
  if (!path) return home.create ? { major, change: { file, path: join(cwd, file), kind: "create", before: "", after: home.create[1] } } : byHand(`there is no ${home.files[0]} yet`);
  const before = read(path) ?? "";
  if (before.startsWith(FILE_HEAD)) return null;
  const r = editConfig(before, home.key, path);
  if (r.why) {
    // the settings may be there in a shape that is not followed: found as text, nothing is asked for
    const code = blank(before);
    const there = [...before.matchAll(new RegExp(loose(FORMAT), "g"))].some((m) => code[m.index] === before[m.index] && /\bworker\s*:\s*\{[^}]*$/.test(code.slice(0, m.index)));
    return there ? null : byHand(`${file} was left alone: ${r.why}`);
  }
  if (r.after === null) return null;
  if (classicWorkers(cwd, path)) return byHand(`this app has workers of its own that are not module workers, and the first setting changes how they are bundled too`);
  return { major, change: { file, path, kind: "modify", before, after: r.after } };
}

/**
 * The reverse, for `genclass remove`: `{ file, path, kind: "delete" | "modify", after? }` for the config this command
 * wrote or edited, `{ file, path, kind: "kept", why }` when its lines were changed since, or null when there is
 * nothing of it.
 */
export function viteRemovals(cwd) {
  const all = [];
  const names = [...new Set([...Object.values(HOME), ELECTRON].flatMap((h) => h.files))];
  const found = [...new Set([...names, namedConfig(cwd)?.file ?? names[0]])].map((n) => join(cwd, n)).filter((p) => existsSync(p));
  // a config in the folder Vite's root is (`vite build client`), or one a script named
  if (!found.some((p) => (read(p) ?? "").includes(VITE_MARK))) found.push(...walkSources(cwd, 4000).filter((f) => /vite[^\\/]*\.[cm]?[jt]s$/.test(f)));
  for (const path of found) {
    const text = read(path) ?? "";
    if (!text.includes(VITE_MARK)) continue;
    const file = relative(cwd, path).split(sep).join("/");
    if (Object.values(HOME).some((h) => h.create && bare(h.create[1]) === bare(text))) {
      all.push({ file, path, kind: "delete" });
      continue;
    }
    const after = text.replace(LINE, "").replace(INLINE_RE, "");
    const line = after.split("\n").findIndex((l) => l.includes(VITE_MARK)) + 1;
    all.push(line ? { file, path, kind: "kept", why: `the settings marked ${VITE_MARK} (line ${text.split("\n").findIndex((l) => l.includes(VITE_MARK)) + 1}) were changed since, so they are yours to delete` } : { file, path, kind: "modify", after });
  }
  return all;
}

/** The first of them, or null. */
export const planViteRemoval = (cwd) => viteRemovals(cwd)[0] ?? null;
