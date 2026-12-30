// What `genclass-runtime init` changes in each kind of project. Pure: reads files, returns the changes
// ({ file, rel, kind: "create" | "modify", before, after }) without writing anything.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { firstFile, isDir, isFile, moduleEntryOf, readText, walkSources, withExts } from "./detect.mjs";
import { documentTags, headEnd, headStart } from "./html.mjs";
import { blank } from "./js-config.mjs";
import { isMail, mainPage, sitePages } from "./pages.mjs";
import { keepChange, keepNote } from "./side-effects.mjs";
import { maxSource } from "./text.mjs";
import { HOST_CLI } from "./version.mjs";
import {
  AUTO,
  CONFIG_COMMENT,
  MARK,
  MARK_INLINE,
  NoPlace,
  START_CLIENT,
  appendEnd,
  bodyTagEnd,
  codeStyle,
  configStatement,
  indentOf,
  indentUnit,
  insertLineAt,
  insertTop,
  isEmptyConfig,
  isStartClient,
  lineIndexAt,
  linesOf,
  metaContent,
  switchMetaConfig,
  tagWithConfig,
  writtenConfig,
} from "./edit.mjs";

export { AUTO };
// the `genclass` command names itself in the files it writes (HOST_CLI, version.mjs); `remove` goes by the marker
const BY = HOST_CLI ? ["npx genclass", "npx genclass remove"] : ["npx @genclass/runtime init", "npx @genclass/runtime remove"];
const HEADER = `${MARK} start: GenClass Runtime, added by \`${BY[0]}\` (\`${BY[1]}\` takes it out)`;
const mark = (line) => `${line} // ${MARK}`;
const posix = (p) => p.split(sep).join("/");

/** Relative module specifier from a file to another file, without extension ("./genclass-init"). */
function specifier(fromFile, toFile) {
  let r = posix(relative(dirname(fromFile), toFile)).replace(/\.[cm]?[jt]sx?$/, "");
  if (!r.startsWith(".")) r = `./${r}`;
  return r;
}

const DEV = {
  vite: "import.meta.env.DEV",
  nuxt: "import.meta.dev",
  node: 'process.env.NODE_ENV === "development"',
};

/**
 * The snippets every JS entry gets: the auto import (top), the dev-only overlay (end) and, when init writes options,
 * the import of genclass.config right before the auto import (`file` is where these lines go).
 */
function snippets(style, { mode, devtools, devCond, configFile }, file) {
  const { q, semi } = style;
  const auto = AUTO(mode);
  return {
    top: devtools ? `import genclass from ${q}${auto}${q}${semi}` : `import ${q}${auto}${q}${semi}`,
    dev: devtools ? `if (${devCond}) import(${q}@genclass/runtime/devtools${q}).then((d) => d.mountDevtools(genclass))${semi}` : null,
    cfg: configFile && file ? `import ${q}${specifier(file, configFile)}${q}${semi}` : null,
  };
}

/** Adds the auto import as the first statement and the dev-only overlay line at the end of an existing file. */
function editEntry(file, opts, extraTop = []) {
  const before = readText(file) ?? "";
  const style = codeStyle(before);
  const s = snippets(style, opts, file);
  let after = insertTop(before, [...(s.cfg ? [s.cfg] : []), s.top, ...(s.dev ? extraTop.map((l) => l(style)) : [])].map(mark));
  if (s.dev) after = appendEnd(after, [mark(s.dev)]);
  return { file, kind: "modify", before, after };
}

/** A new file holding one marked block. */
function createFile(file, body, eol = "\n") {
  const lines = [`// ${HEADER}`, ...body, `// ${MARK} end`];
  return { file, kind: "create", before: "", after: lines.join(eol) + eol };
}

const DQ = { q: '"', semi: ";" };

// -------------------------------------------------------------------------------------------- frameworks

/** The entry files a laravel-vite-plugin or vite-plugin-ruby app names: `input: ["resources/css/app.css", "resources/js/app.js"]`. */
function configInputs(dir) {
  const conf = firstFile(dir, withExts("vite.config", ["ts", "js", "mts", "mjs"]));
  const m = /\binput\s*:\s*(\[[^\]]*\]|(["'`])[^"'`]*\2)/.exec((conf && readText(conf)) || "");
  return m ? [...m[1].matchAll(/(["'`])([^"'`]+\.[cm]?[jt]sx?)\1/g)].map((x) => join(dir, x[2])).filter(isFile) : [];
}

/** The pages vite.config names in folders (`rollupOptions.input: { main: "index.html", about: "about/index.html" }`). */
function configPages(dir, root) {
  const conf = firstFile(dir, withExts("vite.config", ["ts", "js", "mts", "mjs"]));
  const named = [...((conf && readText(conf)) || "").matchAll(/["'`](?:\.?\/)?([\w./-]+\.html)["'`]/g)].map((m) => m[1]);
  return [...new Set(named)].map((n) => [join(root, n), join(dir, n)].find(isFile)).filter(Boolean);
}

function planVite(p, o) {
  const root = p.details.root ?? p.dir;
  if (p.details.others?.length > 1) {
    const dirs = p.details.others.map((d) => posix(relative(p.dir, d)));
    return { changes: [], manual: `there is more than one app here (${dirs.slice(0, 4).join(", ")}${dirs.length > 4 ? ", ..." : ""})`, place: "page" };
  }
  const { lost } = p.details;
  // every page of the app that starts a module of its own (index.html, admin.html): the home page's entry first
  const pages = lost ? configPages(p.dir, join(p.dir, lost)) : [join(root, "index.html"), ...pagesOf(root).filter((f) => !/[\\/]index\.html$/i.test(f)), ...configPages(p.dir, root)];
  const entries = [...new Set(pages.map((f) => moduleEntryOf(f, root)).filter(Boolean))];
  // what a page loads is browser code, whatever it imports; an entry found another way may be a server's
  const fromPage = entries.length > 0;
  if (!entries.length) entries.push(...configInputs(p.dir));
  if (!entries.length && lost) return { changes: [], manual: `Vite's root (${lost}) has no index.html that was found from here`, place: "page" };
  const usual = [...withExts("src/main"), ...withExts("src/index"), ...withExts("resources/js/app"), ...withExts("app/frontend/entrypoints/application")];
  if (!entries.length) entries.push(...[firstFile(root, usual) ?? firstFile(p.dir, usual)].filter(Boolean));
  const nodeOnly = entries.length === 1 && !fromPage ? nodeOnlyImport(readText(entries[0])) : null;
  if (nodeOnly) return { changes: [], manual: `${posix(relative(p.dir, entries[0]))} imports "${nodeOnly}", so it is Node code (a server?), not the browser entry`, place: "page" };
  if (!entries.length) return { changes: [], manual: "no entry file found (looked at index.html's module script, src/main.*, src/index.*)", place: "page" };
  return { entry: entries[0], changes: entries.map((f) => editEntry(f, { ...o, devCond: DEV.vite })), notes: [] };
}

/** The .html files directly in `dir`. */
function pagesOf(dir) {
  try {
    return readdirSync(dir).filter((n) => /\.html?$/i.test(n)).sort().map((n) => join(dir, n));
  } catch {
    return [];
  }
}

function planCra(p, o) {
  const entry = firstFile(p.dir, withExts("src/index"));
  if (!entry) return { changes: [], manual: "no src/index.* found", place: "public/index.html" };
  return { entry, changes: [editEntry(entry, { ...o, devCond: DEV.node })] };
}

/** Gatsby runs gatsby-browser.js before the app, in the browser only: the app's own, or a new one. */
function planGatsby(p, o) {
  const opts = { ...o, devCond: DEV.node };
  const existing = firstFile(p.dir, withExts("gatsby-browser", ["js", "jsx", "ts", "tsx"]));
  if (existing) {
    // `exports.onClientEntry = ...`: an import in a CommonJS file would break it
    if (/\b(?:module\.)?exports\b|\brequire\s*\(/.test(readText(existing) ?? "") && !/^\s*(?:import|export)\b/m.test(readText(existing) ?? "")) return { changes: [], manual: `${posix(relative(p.dir, existing))} is CommonJS, where an import cannot go`, place: "head" };
    return { entry: existing, changes: [editEntry(existing, opts)] };
  }
  const file = join(p.dir, `gatsby-browser.${p.ts && firstFile(p.dir, ["gatsby-config.ts", "gatsby-node.ts"]) ? "ts" : "js"}`);
  const s = snippets(DQ, opts, file);
  return { entry: file, changes: [createFile(file, [...(s.cfg ? [s.cfg] : []), s.top, ...(s.dev ? [s.dev] : [])])] };
}

function planSolidStart(p, o) {
  const entry = firstFile(p.dir, withExts("src/entry-client", ["tsx", "jsx", "ts", "js"]));
  if (!entry) return { changes: [], manual: "no src/entry-client.* found", place: "head" };
  return { entry, changes: [editEntry(entry, { ...o, devCond: DEV.vite })] };
}

/** A project init knows by name but does not edit: the script tag, where that framework takes one (tagSnippet). */
const planByHand = (p) => ({ changes: [], manual: `init does not edit ${p.label} projects`, place: p.details.place });

// Modules only Node code imports: a server framework, Node's built-ins, server-side rendering.
const NODE_IMPORT_RE =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])(node:[\w/]+|express|fastify|koa|@hapi\/hapi|@nestjs\/core|restify|polka|http|https|http2|net|tls|dgram|fs|fs\/promises|child_process|cluster|worker_threads|react-dom\/server|vue\/server-renderer)\1/m;

/** The Node-only module a file imports (it is a server or tool entry, not a browser entry), or null. */
export function nodeOnlyImport(text) {
  const code = blank(text ?? "");
  for (const m of (text ?? "").matchAll(new RegExp(NODE_IMPORT_RE, "gm"))) {
    // not one in a comment or a string
    const at = m.index + m[0].search(/\S/);
    if (code[at] === text[at]) return m[2];
  }
  return null;
}

/** The browser entry a bundler project names itself: webpack's `entry`, rsbuild's `source.entry`, an HTML page's module (Parcel), an esbuild script. */
function namedEntry(p) {
  const exts = ["", ...["tsx", "ts", "jsx", "js", "mts", "mjs"].flatMap((e) => [`.${e}`, `/index.${e}`])];
  const file = (n) => {
    const at = join(p.dir, n);
    if (/(?:^|[\\/])(?:dist|build|out|node_modules)[\\/]/.test(posix(relative(p.dir, at)))) return null;
    return exts.map((e) => at + e).find((f) => /\.[cm]?[jt]sx?$/.test(f) && isFile(f)) ?? null;
  };
  for (const name of ["webpack.config", "config/webpack.common", "webpack.common", "webpack/webpack.common", "rspack.config", "rsbuild.config", "rollup.config"]) {
    const conf = firstFile(p.dir, withExts(name, ["ts", "js", "mts", "mjs", "cjs"]));
    const m = /\b(?:entry|input)\s*:\s*(?:\{[^}"'`]*?:\s*)?\[?\s*(?:path\.\w+\([^"'`)]*)?(["'`])([^"'`]+)\1/.exec((conf && readText(conf)) || "");
    const f = m && file(m[2]);
    if (f) return f;
  }
  const html = [p.pkg?.source].flat().filter((x) => typeof x === "string" && /\.html?$/i.test(x));
  for (const page of [...html, "index.html", "src/index.html", "public/index.html"]) {
    const f = isFile(join(p.dir, page)) && moduleEntryOf(join(p.dir, page), dirname(join(p.dir, page)));
    if (f && !/[\\/](?:dist|build|out)[\\/]/.test(f)) return f;
  }
  for (const x of Object.values(p.pkg?.scripts ?? {})) {
    const m = /\besbuild\s+(?!-)([\w./-]+\.[cm]?[jt]sx?)\b/.exec(String(x));
    if (m && file(m[1])) return file(m[1]);
  }
  return null;
}

function planWebpack(p, o) {
  const entry = namedEntry(p) ?? firstFile(p.dir, [...withExts("src/main"), ...withExts("src/index"), ...withExts("src/app"), ...withExts("index")]);
  if (!entry) return { changes: [], manual: "no entry file found (src/main.*, src/index.*, index.*)", place: "page" };
  // a bundler project with a page can still be a server (express serving public/index.html): never edit its entry
  const nodeOnly = nodeOnlyImport(readText(entry));
  if (nodeOnly) return { changes: [], manual: `${posix(relative(p.dir, entry))} imports "${nodeOnly}", so it is Node code (a server?), not the browser entry`, place: "page" };
  // webpack, rspack/rsbuild and parcel replace process.env.NODE_ENV; other bundlers may not define `process`
  const knowsNodeEnv = ["webpack", "@rspack/core", "@rsbuild/core", "parcel"].includes(p.details.bundler);
  const devtools = o.devtools && knowsNodeEnv;
  return {
    entry,
    changes: [editEntry(entry, { ...o, devtools, devCond: DEV.node })],
    notes: o.devtools && !knowsNodeEnv ? ["The devtools overlay was not added (unknown way to tell development builds). See the README's devtools snippet."] : [],
  };
}

/** The browser entry of an Angular workspace: src/main.ts, else the one application angular.json (or an Nx project.json) names. */
function angularEntry(dir) {
  const usual = firstFile(dir, ["src/main.ts", "src/main.js"]);
  if (usual) return { entry: usual, others: [] };
  let projects = {};
  try {
    projects = JSON.parse((readText(join(dir, "angular.json")) ?? "{}").replace(/^\uFEFF/, "")).projects ?? {};
  } catch {
    projects = {};
  }
  const apps = [];
  for (const [name, x] of Object.entries(projects)) {
    const build = (x?.architect ?? x?.targets)?.build?.options ?? {};
    const main = build.browser ?? build.main;
    if (x?.projectType !== "library" && typeof main === "string" && isFile(join(dir, main))) apps.push([name, join(dir, main)]);
  }
  // Nx keeps each app's settings in its own folder
  if (!apps.length) for (const f of walkSources(join(dir, "apps"), 4000)) if (/[\\/]src[\\/]main\.ts$/.test(f) && !nodeOnlyImport(readText(f)) && !/(?:-e2e|[\\/]api)[\\/]/.test(f)) apps.push([posix(relative(dir, dirname(dirname(f)))), f]);
  return apps.length === 1 ? { entry: apps[0][1], others: [] } : { entry: null, others: apps.map(([n]) => n) };
}

function planAngular(p, o) {
  const { entry, others } = angularEntry(p.dir);
  if (!entry) return { changes: [], manual: others.length ? `angular.json has more than one app (${others.slice(0, 4).join(", ")})` : "no src/main.ts found", place: "page" };
  const devImport = (st) => `import { isDevMode as genclassDevMode } from ${st.q}@angular/core${st.q}${st.semi}`;
  return { entry, changes: [editEntry(entry, { ...o, devCond: "genclassDevMode()" }, [devImport])] };
}

function planSvelteKit(p, o) {
  const existing = firstFile(p.dir, ["src/hooks.client.ts", "src/hooks.client.js"]);
  if (existing) return { entry: existing, changes: [editEntry(existing, { ...o, devCond: DEV.vite })] };
  const file = join(p.dir, "src", `hooks.client.${p.ts ? "ts" : "js"}`);
  const s = snippets(DQ, { ...o, devCond: DEV.vite }, file);
  return { entry: file, changes: [createFile(file, [...(s.cfg ? [s.cfg] : []), s.top, ...(s.dev ? [s.dev] : [])])] };
}

function planNuxt(p, o) {
  // Nuxt 2 has no defineNuxtPlugin and loads no plugin by itself
  if (p.details.version && p.details.version.major < 3) return { changes: [], manual: "init knows Nuxt 3 and later", place: "nuxt2" };
  const pluginsDir = join(p.details.srcDir, "plugins");
  const file = join(pluginsDir, `genclass.client.${p.ts || isFile(join(p.dir, "tsconfig.json")) ? "ts" : "js"}`);
  if (isFile(file)) return { changes: [], manual: `${posix(relative(p.dir, file))} already exists` };
  const s = snippets(DQ, { ...o, devCond: DEV.nuxt }, file);
  const top = [...(s.cfg ? [s.cfg] : []), s.top];
  const body = s.dev
    ? [...top, "", "export default defineNuxtPlugin(() => {", `  ${s.dev}`, "});"]
    : [...top, "", "export default defineNuxtPlugin(() => {});"];
  return { entry: file, changes: [createFile(file, body)] };
}

function planRemix(p, o) {
  const app = join(p.dir, "app");
  const devCond = p.details.vite ? DEV.vite : DEV.node;
  const client = firstFile(app, withExts("entry.client", ["tsx", "jsx", "ts", "js"]));
  if (client) return { entry: client, changes: [editEntry(client, { ...o, devCond })] };
  const root = firstFile(app, withExts("root", ["tsx", "jsx", "ts", "js"]));
  if (!root) return { changes: [], manual: "no app/entry.client.* or app/root.* found", place: "head" };
  // root runs on the server too: the auto entry is inert there; the overlay only loads in the browser
  return { entry: root, changes: [editEntry(root, { ...o, devCond: `${devCond} && typeof window !== "undefined"` })] };
}

/**
 * TanStack Start (React): the app's src/client.*, or a new one that is the framework's own default entry after GenClass's
 * imports. The default is compared with the installed version's, so a release that changes it is never overridden.
 */
function planTanStackStart(p, o) {
  const { srcDir, version } = p.details;
  const existing = firstFile(srcDir, withExts("client"));
  if (existing) return { entry: existing, changes: [editEntry(existing, { ...o, devCond: DEV.vite })] };
  const rel = posix(relative(p.dir, srcDir));
  if (!isDir(srcDir)) return { changes: [], manual: `no ${rel}/ folder found`, place: "head" };
  const own = firstFile(join(p.dir, "node_modules", "@tanstack", "react-start"), ["dist/plugin/default-entry/client.tsx", "src/default-entry/client.tsx"]);
  // not installed yet: <StartClient /> takes no router since 1.132
  const known = own ? isStartClient(readText(own)) : !!version && (version.major > 1 || (version.major === 1 && version.minor >= 132));
  if (!known)
    return { changes: [], manual: `no ${rel}/client.tsx, and this version of TanStack Start does not have the default client entry init knows. Create ${rel}/client.tsx (TanStack Start's docs, "Client Entry Point"), then run this again`, place: "head" };
  const file = join(srcDir, `client.${p.ts ? "tsx" : "jsx"}`);
  const s = snippets(DQ, { ...o, devCond: DEV.vite }, file);
  return { entry: file, changes: [createFile(file, [...(s.cfg ? [s.cfg] : []), s.top, ...START_CLIENT, ...(s.dev ? ["", s.dev] : [])])] };
}

/**
 * The files whose <body> every page of a Next.js app/ folder is in: app/layout.*, else the root layouts of its route
 * groups and its [locale] folder, else the one component of the app a layout leaves its <body> to.
 */
function bodyFiles(srcDir, appDir, root) {
  const holds = (f) => bodyTagEnd(readText(f) ?? "") >= 0;
  const main = firstFile(appDir, withExts("layout", ["tsx", "jsx", "js", "ts"]));
  if (main && holds(main)) return [main];
  const all = walkSources(srcDir, 5000).filter((f) => /\.[jt]sx?$/.test(f));
  const layouts = all.filter((f) => /[\\/]layout\.[jt]sx?$/.test(f) && f.startsWith(appDir + sep) && holds(f));
  if (layouts.length) return layouts;
  // the files the layouts import, and those import (`@/components/shell`, `../ui/shell`): only one of them can hold it
  const used = new Set(all.filter((f) => /[\\/]layout\.[jt]sx?$/.test(f) && f.startsWith(appDir + sep)));
  // (never an e-mail's: an action the layout imports may import one, and that has a <body> too)
  const known = new Set(all.filter((f) => !isMail(relative(srcDir, f))));
  // tsconfig's or jsconfig's own names for folders: "@ui/*": ["./src/ui/*"], from its baseUrl
  const conf = ["tsconfig.json", "jsconfig.json"].map((f) => readText(join(root, f)) ?? "").join("\n");
  const baseUrl = /"baseUrl"\s*:\s*"([^"]+)"/.exec(conf)?.[1];
  const from = join(root, baseUrl ?? ".");
  const names = [...conf.matchAll(/"([^"\n]+)"\s*:\s*\[\s*"([^"\n]+)"/g)].map((m) => [m[1].split("*")[0], m[1].includes("*"), m[2].split("*")[0]]);
  const places = (spec) => [
    ...names.filter(([k, star]) => (star ? spec.startsWith(k) : spec === k)).map(([k, star, to]) => join(from, to, star ? spec.slice(k.length) : "")),
    // a name with nothing before it is a package, unless a baseUrl makes it a folder's
    ...(/^[@~#]?\//.test(spec) ? [...new Set([from, srcDir, dirname(srcDir)])] : baseUrl ? [from] : []).map((d) => join(d, spec.replace(/^[@~#]?\//, ""))),
  ];
  for (const f of used) {
    if (used.size > 500) break;
    for (const m of (readText(f) ?? "").matchAll(/\b(?:from|import)\s*\(?\s*["']([^"'\n]+)["']/g)) {
      const bases = /^\.\.?\//.test(m[1]) ? [resolve(dirname(f), m[1])] : places(m[1]);
      const hit = bases.flatMap((b) => [b, ...withExts(b, ["tsx", "jsx", "ts", "js"]), ...withExts(join(b, "index"), ["tsx", "jsx", "ts", "js"])]).find((x) => known.has(x));
      if (hit) used.add(hit);
    }
  }
  const others = [...used].filter(holds);
  return others.length === 1 ? others : [];
}

function planNext(p, o) {
  const { srcDir, appDir, pagesDir, version } = p.details;
  const ext = p.ts ? "ts" : "js";
  const jsx = p.ts ? "tsx" : "jsx";
  const modern = !version || version.major > 15 || (version.major === 15 && version.minor >= 3);
  const strategy = o.strategy || (modern ? "instrumentation" : appDir ? "layout" : "pages");
  if (strategy === "instrumentation") {
    // Next.js >= 15.3 runs instrumentation-client before the app's own code, in the browser only.
    const existing = firstFile(srcDir, withExts("instrumentation-client", ["ts", "js", "mts", "mjs"]));
    if (existing) return { entry: existing, changes: [editEntry(existing, { ...o, devCond: DEV.node })] };
    const file = join(srcDir, `instrumentation-client.${ext}`);
    const s = snippets(DQ, { ...o, devCond: DEV.node }, file);
    const top = [...(s.cfg ? [s.cfg] : []), s.top];
    const body = s.dev ? [...top, "", `if (process.env.NODE_ENV === "development") {`, `  import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass));`, "}"] : top;
    return { entry: file, changes: [createFile(file, body)] };
  }

  if (strategy === "layout") {
    if (!appDir) return { changes: [], manual: "no app/ directory", place: "head" };
    const layouts = bodyFiles(srcDir, appDir, p.dir);
    if (!layouts.length) return { changes: [], manual: firstFile(appDir, withExts("layout", ["tsx", "jsx", "js", "ts"])) ? `no <body> element found in ${posix(relative(p.dir, appDir))}/` : "no app/layout.* found", place: "head" };
    const comp = join(appDir, `genclass-init.${jsx}`);
    const s = snippets(DQ, { ...o, devCond: DEV.node }, comp);
    const body = [
      '"use client";',
      "",
      "// Starts GenClass Runtime when this module loads in the browser (on the server it is inert).",
      ...(s.cfg ? [s.cfg] : []),
      s.top,
      "",
      ...(s.dev ? [`if (process.env.NODE_ENV === "development" && typeof window !== "undefined") {`, `  import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass));`, "}", ""] : []),
      "export function GenClassInit() {",
      "  return null;",
      "}",
    ];
    const created = createFile(comp, body);
    const changes = layouts.map((layout) => {
      const before = readText(layout) ?? "";
      const st = codeStyle(before);
      let after = insertTop(before, [mark(`import { GenClassInit } from ${st.q}${specifier(layout, comp)}${st.q}${st.semi}`)]);
      const pos = bodyTagEnd(after);
      const li = lineIndexAt(after, pos);
      const lines = linesOf(after);
      const rest = lines[li].slice(pos - after.lastIndexOf("\n", pos - 1) - 1);
      if (rest.trim() === "") {
        const next = lines.slice(li + 1).find((l) => l.trim() !== "");
        const indent = next !== undefined && indentOf(next).length > indentOf(lines[li]).length ? indentOf(next) : indentOf(lines[li]) + indentUnit(after);
        after = insertLineAt(after, li + 1, `${indent}<GenClassInit /> {/* ${MARK} */}`);
      } else {
        after = after.slice(0, pos) + `<GenClassInit />{/* ${MARK_INLINE} */}` + after.slice(pos);
      }
      return { file: layout, kind: "modify", before, after };
    });
    return { entry: layouts[0], importer: comp, changes: [created, ...changes] };
  }

  // pages router before 15.3: pages/_app
  const dir = pagesDir ?? join(srcDir, "pages");
  const existing = firstFile(dir, withExts("_app", ["tsx", "jsx", "js", "ts"]));
  const devCond = `${DEV.node} && typeof window !== "undefined"`;
  if (existing) return { entry: existing, changes: [editEntry(existing, { ...o, devCond })] };
  const file = join(dir, `_app.${jsx}`);
  const sd = snippets(DQ, { ...o, devCond }, file);
  const body = [
    ...(p.ts ? ['import type { AppProps } from "next/app";'] : []),
    ...(sd.cfg ? [sd.cfg] : []),
    sd.top,
    "",
    ...(sd.dev ? [sd.dev, ""] : []),
    `export default function App({ Component, pageProps }${p.ts ? ": AppProps" : ""}) {`,
    "  return <Component {...pageProps} />;",
    "}",
  ];
  return { entry: file, changes: [createFile(file, body)] };
}

/** The offset of an Astro file's own </head>, or null: not one in the frontmatter, a comment or a script. */
function astroHeadEnd(text) {
  const front = /^\uFEFF?\s*---[ \t]*\r?\n[\s\S]*?\n---[ \t]*(?=\r?\n|$)/.exec(text)?.[0].length ?? 0;
  // {/* ... */}: blanked out, so every offset stays
  const body = text.slice(front).replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, (m) => " ".repeat(m.length));
  const at = headEnd(body);
  return at === null ? null : front + at;
}

function planAstro(p, o) {
  const heads = walkSources(join(p.dir, "src"))
    .filter((f) => f.endsWith(".astro"))
    .map((f) => [f, astroHeadEnd(readText(f) ?? "")])
    .filter(([, at]) => at !== null);
  // the layouts first: a page with a <head> of its own uses none of them, so it gets the script too
  const inLayouts = (f) => (/[\\/]layouts?[\\/]/i.test(f) ? 0 : 1);
  heads.sort((x, y) => inLayouts(x[0]) - inLayouts(y[0]));
  if (!heads.length) return { changes: [], manual: p.has("@astrojs/starlight") ? "Starlight writes the <head> itself" : "no layout or page with a <head> found under src/", place: p.has("@astrojs/starlight") ? "starlight" : "head" };
  const changes = [];
  for (const [f, at] of heads) {
    const before = readText(f) ?? "";
    const s = snippets(DQ, { ...o, devCond: DEV.vite });
    const code = s.dev ? `${s.top} ${s.dev}` : s.top;
    const li = lineIndexAt(before, at);
    const line = linesOf(before)[li];
    let after;
    if (/^\s*<\/head/i.test(line)) after = insertLineAt(before, li, `${indentOf(line) + indentUnit(before)}<script>${code} // ${MARK}</script>`);
    else after = before.slice(0, at) + `<script>${code} // ${MARK_INLINE}</script>` + before.slice(at);
    changes.push({ file: f, kind: "modify", before, after });
  }
  return { entry: heads[0][0], changes };
}

export const cdnUrl = (version, min = true) => `https://cdn.jsdelivr.net/npm/@genclass/runtime@${version}/dist/genclass.global${min ? ".min" : ""}.js`;
const unpkgUrl = (version, min) => `https://unpkg.com/@genclass/runtime@${version}/dist/genclass.global${min ? ".min" : ""}.js`;

/**
 * SRI for the script URL, only when the URL is exactly this version's file on jsDelivr or unpkg, whose bytes are the
 * CLI's own copy. Any other URL (another version, @latest, no version, a mirror, a self-hosted copy) may serve
 * different bytes, and a wrong hash makes the browser refuse the script: no integrity attribute then.
 */
export function integrityFor(url, pkgDir, version) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(String(version))) return null;
  const min = [true, false].find((m) => url === cdnUrl(version, m) || url === unpkgUrl(version, m));
  if (min === undefined) return null;
  try {
    const buf = readFileSync(join(pkgDir, "dist", `genclass.global${min ? ".min" : ""}.js`));
    return `sha384-${createHash("sha384").update(buf).digest("base64")}`;
  } catch {
    return null;
  }
}

export function scriptTag(o, pkgDir, version) {
  const url = o.cdn || cdnUrl(version);
  const sri = o.sri === false ? null : integrityFor(url, pkgDir, version);
  const attrs = [`src="${url}"`];
  if (sri) attrs.push(`integrity="${sri}"`, 'crossorigin="anonymous"');
  // defer (the default, issue 94): a slow or blocked CDN never holds up parsing; it still runs before the page's
  // deferred and module scripts. --sync writes the blocking tag of 0.3.0-beta.1 and earlier.
  if (!o.sync) attrs.push("defer");
  // no data-mode: observe, the runtime's default
  if (o.mode) attrs.push(`data-mode="${o.mode}"`);
  if (o.devtools) attrs.push('data-devtools="local"');
  const cfg = writtenConfig(o.config);
  const open = isEmptyConfig(cfg) ? `<script ${attrs.join(" ")}>` : tagWithConfig(`<script ${attrs.join(" ")}>`, cfg);
  return `${open}</script>`;
}

/** More pages than this in one site are made by something: the tag goes into what makes them. */
const MAX_PAGES = 300;

/** A page's text with `tag` as the first thing in its <head> (where the browser starts one, for a page that leaves the tags out). */
function withTag(before, tag) {
  const at = headStart(before);
  if (at === null) return null;
  // something else follows on the line (or a lone CR, which ends no line here): the tag goes right after <head ...>, on the same one
  if (!/^[^\S\r\n]*\r?\n/.test(before.slice(at))) return before.slice(0, at) + `${tag}<!-- ${MARK_INLINE} -->` + before.slice(at);
  const li = lineIndexAt(before, at);
  const lines = linesOf(before);
  const next = lines.slice(li + 1).find((l) => l.trim() !== "");
  const own = documentTags(before).head ? indentOf(lines[lineIndexAt(before, documentTags(before).head.start)]) + indentUnit(before) : "";
  // as deep as what comes next, unless that closes the head
  const indent = next !== undefined && !/^\s*<\//.test(next) ? indentOf(next) : own;
  return insertLineAt(before, li + 1, `${indent}${tag} <!-- ${MARK} -->`);
}

function planHtml(p, o, ctx) {
  const { files, kind } = p.details.pages ? { files: p.details.pages, kind: p.details.kind } : sitePages(p.dir, p.pkg);
  if (!files.length) return { changes: [], manual: "no .html file with a <head> in this directory", place: "head" };
  if (files.length > MAX_PAGES) return { changes: [], manual: `there are ${files.length} pages here, so something makes them`, place: "template" };
  const tag = scriptTag(o, ctx.pkgDir, ctx.version);
  const changes = [];
  for (const f of files) {
    const before = readText(f) ?? "";
    const after = withTag(before, tag);
    if (after !== null) changes.push({ file: f, kind: "modify", before, after });
  }
  const notes = [];
  if (o.sri !== false && !/ integrity="/.test(tag) && (o.cdn || !HOST_CLI)) {
    notes.push(
      o.cdn
        ? `No integrity (SRI) attribute: --cdn is not ${cdnUrl(ctx.version)}, so the CLI cannot know the bytes it serves. Pin a version and add the hash yourself if you want one.`
        : `No integrity (SRI) attribute: this copy of the CLI has no built dist/genclass.global.min.js to hash.`,
    );
  }
  if (p.details.more) notes.push("The pages in folders below this one were left alone: nothing here says they are the same site. A repository (git init) or an index.html does.");
  if (kind === "shopify" || kind === "wordpress-theme") notes.push("An update of a theme you did not write takes this line out again. Edit a copy of your own (a child theme) then.");
  return { entry: mainPage(files, p.dir), changes, notes };
}

/** The attributes of a script tag as an object: `{ src: "https://...", defer: true, "data-token": "gc_..." }`. */
export function tagAttrs(tag) {
  const open = /<script\b([^>]*)>/i.exec(tag)?.[1] ?? "";
  const attrs = {};
  for (const m of open.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[m[1]] = m[2] ?? true;
  return attrs;
}

/**
 * What a person adds by hand where init cannot, for `place` (a planner's): `{ where, lines }`. Always the script tag,
 * which needs no package and carries the app's key itself, written the way that place takes it.
 */
export function tagSnippet(place, tag) {
  const attrs = tagAttrs(tag);
  const js = (o) => `{ ${Object.entries(o).map(([k, v]) => `${/^\w+$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} }`;
  if (place === "docusaurus") return { where: "docusaurus.config.js, as an item of scripts", lines: ["scripts: [", `  ${js(attrs)},`, "],"] };
  if (place === "vitepress") return { where: ".vitepress/config, as an item of head", lines: ["head: [", `  ["script", ${js({ ...attrs, ...(attrs.defer ? { defer: "" } : {}) })}],`, "],"] };
  if (place === "starlight") return { where: "astro.config, as an item of starlight's head", lines: ["head: [", `  { tag: "script", attrs: ${js(attrs)} },`, "],"] };
  if (place === "nuxt2") return { where: "nuxt.config.js, in head", lines: ["head: {", `  script: [${js(attrs)}],`, "},"] };
  if (place === "ember") return { where: "app/index.html, first in <head>", lines: [tag] };
  if (place === "public/index.html") return { where: "public/index.html, first in <head>", lines: [tag] };
  if (place === "page") return { where: "The HTML page of your app, first in <head>", lines: [tag] };
  if (place === "template") return { where: "The template your pages are made from, first in <head>", lines: [tag] };
  return { where: "The file that has your site's <head>, first in it", lines: [tag] };
}

const PLANNERS = {
  vite: planVite,
  cra: planCra,
  webpack: planWebpack,
  angular: planAngular,
  sveltekit: planSvelteKit,
  nuxt: planNuxt,
  remix: planRemix,
  "react-router": planRemix,
  "tanstack-start": planTanStackStart,
  "solid-start": planSolidStart,
  gatsby: planGatsby,
  "by-hand": planByHand,
  next: planNext,
  astro: planAstro,
  html: planHtml,
};

/**
 * Where init writes the options file for an entry: next to it, except where that folder is routed or auto-loaded
 * (Nuxt's plugins/, Next's pages/): then the source root.
 */
export function configFileFor(p, entry) {
  const ts = /\.[cm]?tsx?$/.test(entry);
  let dir = dirname(entry);
  if (p.framework === "nuxt") dir = p.details.srcDir;
  else if (p.framework === "next" && /[\\/]pages[\\/]_app\.[cm]?[jt]sx?$/.test(entry)) dir = dirname(dir);
  return join(dir, `genclass.config.${ts ? "ts" : "js"}`);
}

/** The options file: one marked block setting window.GENCLASS_CONFIG. */
export const configFileChange = (file, cfg) => createFile(file, [CONFIG_COMMENT, configStatement(cfg, /\.[cm]?tsx?$/.test(file))]);

/**
 * Why `ch` may not be made, or null: init only touches what `remove` finds again. `remove` reads the project's sources
 * (walkSources): not dependencies or build output, not what is outside the folder or behind a link that leads out of
 * it (one inside the project is fine: the walk finds the file itself), not a file
 * larger than maxSource. A line put there would stay for good.
 */
function outOfReach(ch, dir, sources) {
  const rel = posix(relative(dir, ch.file));
  const real = posix(relative(realPathOf(dir), realPathOf(ch.file)));
  if (!insideProject(dir, ch.file)) return `${rel} is outside this folder, or a link that leads out of it`;
  if (`${rel}/${real}`.split("/").includes("node_modules")) return `${rel} belongs to a package`;
  // package.json ("sideEffects") is put back by name, not found by its marker
  if (ch.kind !== "modify" || rel === "package.json" || sources().has(join(dir, real))) return null;
  return `${rel} is ${statSync(ch.file).size > maxSource(ch.file) ? "too large to edit" : "in a folder of generated files"}`;
}

/**
 * The change whose imports would miss a file init makes, or undefined. Bundlers follow a link before they look up
 * `./genclass.config`, so the files init touches must lie to each other as their names say (src -> web/src is fine:
 * they move together; one linked file or a linked pages/ beside a file that stays is not).
 */
function movedApart(changes) {
  const made = changes.filter((ch) => ch.kind === "create");
  return changes.find((ch) => made.some((m) => relative(dirname(realPathOf(ch.file)), realPathOf(m.file)) !== relative(dirname(ch.file), m.file)));
}

/** The planner's answer, or the by-hand one when a file has no safe place for the line. */
function planned(project, opts, ctx) {
  try {
    const r = PLANNERS[project.framework](project, opts, ctx);
    let all = null;
    const sources = () => (all ??= new Set(walkSources(project.dir)));
    for (const ch of r.changes) {
      const why = outOfReach(ch, project.dir, sources);
      if (why) return { changes: [], manual: why, place: project.framework === "html" ? "head" : "page" };
    }
    return r;
  } catch (e) {
    if (e instanceof NoPlace) return { changes: [], manual: `the app's first file was left alone: ${e.message}`, place: "page" };
    throw e;
  }
}

/** { entry?, importer? (the file that imports GenClass, when it is not the entry), changes, notes?, manual?, place? (tagSnippet) } for the detected project. opts.config: { token?, telemetry?, analytics?, watch?, model?, sinks? } to write. */
export function planInit(project, opts, ctx) {
  if (!PLANNERS[project.framework]) return { changes: [], manual: "the project type was not recognised" };
  // --telemetry alone writes nothing (it is the default)
  const cfg = writtenConfig(opts.config);
  let r = planned(project, opts, ctx);
  if (!isEmptyConfig(cfg) && !r.manual && r.entry && project.framework !== "html") {
    if (project.framework === "astro") {
      for (const ch of r.changes) {
        const next = switchMetaConfig(ch.after, cfg);
        // the line to add names the options asked for (the token is not known yet: it is made after the approval)
        if (next === ch.after) (r.notes ??= []).push(`${posix(relative(project.dir, ch.file))}: GenClass is inline in <head>, so its options were not written there: add <meta name="genclass" content="${metaContent({ ...cfg, token: undefined }) || "telemetry=off"}"> yourself.`);
        ch.after = next;
      }
      // a meta tag only takes a same-origin webhook URL (src/cdn/config.ts readMetaConfig); say so instead of writing a dead sink
      const far = (cfg.sinks ?? []).filter((s) => /^webhook[:=](?:[\\/]{2}|[a-z][a-z0-9+.-]*:)/i.test(s));
      if (far.length)
        (r.notes ??= []).push(
          `${far.join(", ")}: a <meta name="genclass"> tag only takes a same-origin webhook URL (one on another origin is ignored there, with a console warning). Prefer a path on your own site (webhook:/genclass), or set window.GENCLASS_CONFIG = { sinks: ${JSON.stringify(far)} } in an inline script before GenClass's.`,
        );
    } else {
      const file = configFileFor(project, r.importer ?? r.entry);
      if (isFile(file)) return { changes: [], manual: `${posix(relative(project.dir, file))} already exists (init writes its options there)` };
      r = planned(project, { ...opts, configFile: file }, ctx);
      if (r.manual) return r;
      r.changes.push(configFileChange(file, cfg));
      // "sideEffects": false would drop that file, and the key in it, from the production build
      const keep = keepChange(file, project.dir);
      if (keep) {
        r.changes.push(keep);
        (r.notes ??= []).push(keepNote(keep, posix(relative(project.dir, file))));
      }
    }
  }
  const apart = movedApart(r.changes);
  if (apart) return { changes: [], manual: `${posix(relative(project.dir, apart.file))} and a file GenClass adds would not find each other, because of a link`, place: "page" };
  for (const ch of r.changes) ch.rel = posix(relative(project.dir, ch.file));
  return r;
}

/**
 * The files init's planner picks for this project (its entry and the files it would edit beside it), wherever they
 * are: planInit refuses one outside the project, but an init before that refusal edited
 * it, and walkSources never finds it there. remove reads them so it never uninstalls the package under that import.
 */
export function plannedFiles(project, ctx) {
  const planner = PLANNERS[project.framework];
  if (!planner) return [];
  try {
    const r = planner(project, {}, ctx);
    return [...new Set([r.entry, ...r.changes.map((ch) => ch.file)].filter((f) => f && isFile(f)))];
  } catch {
    return [];
  }
}

/** The real path of p, or of its nearest existing parent joined with the rest (a file or folder init will create). */
function realPathOf(p) {
  const rest = [];
  for (let d = p; ; d = dirname(d)) {
    try {
      return join(realpathSync(d), ...rest);
    } catch {
      if (dirname(d) === d) return p;
      rest.unshift(basename(d));
    }
  }
}

/** The file's real place, all links followed, is under dir's. */
export function insideProject(dir, file) {
  const rel = relative(realPathOf(dir), realPathOf(file));
  return rel !== "" && rel.split(sep)[0] !== ".." && !isAbsolute(rel);
}
