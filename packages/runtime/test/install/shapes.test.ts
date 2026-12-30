// The kinds of project people really run setup in (docs/runtime/INSTALL.md "What it edits"): for each, which files
// `init` changes, that running it again changes nothing, and that `remove` gives back the exact bytes. No network and
// no package manager. The shapes come from a survey of 143 made on 2026-12-29; the cases here are those that were
// wrong before it.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { detectProject, detectPackageManager, projectName, versionOf, workspaceFlag } from "../../bin/lib/detect.mjs";
// @ts-expect-error plain ESM module without types
import { keepFormat, rewriteJson } from "../../bin/lib/json-text.mjs";
// @ts-expect-error plain ESM module without types
import { decode, encode, encodingOf, keepBytes } from "../../bin/lib/text.mjs";
// @ts-expect-error plain ESM module without types
import { writeChanges } from "../../bin/lib/init.mjs";
// @ts-expect-error plain ESM module without types
import { headStart } from "../../bin/lib/html.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(HERE, "..", "..", "bin", "genclass-runtime.mjs");
const TOKEN = "gc_AbCdEfGhIjKlMnOpQrStUv";
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "gc-shape-"));
  roots.push(d);
  return d;
};
const NO_ACCOUNT = temp();

type Files = Record<string, string | Buffer>;
function project(files: Files): string {
  const dir = temp();
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), content);
  }
  return dir;
}
/** Every file's bytes, as latin1 so that no byte is lost in the comparison. */
function bytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p).split(sep).join("/")] = readFileSync(p, "latin1");
    }
  };
  walk(dir);
  return out;
}
const utf8 = (s: string) => Buffer.from(s, "latin1").toString("utf8");

function cli(cwd: string, ...args: string[]): { code: number; out: string } {
  const opts = {
    encoding: "utf8" as const,
    cwd,
    env: { ...process.env, GENCLASS_HOST: "", XDG_CONFIG_HOME: NO_ACCOUNT, APPDATA: NO_ACCOUNT, GENCLASS_TEST_FETCH: "fail", GENCLASS_TEST_DIST_TAGS: "fail", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
  };
  try {
    return { code: 0, out: execFileSync(process.execPath, ["--import", pathToFileURL(resolve(HERE, "mock-fetch.mjs")).href, BIN, ...args], opts) };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}
const init = (cwd: string, ...args: string[]) => cli(cwd, "init", "--yes", "--no-install", "--token", TOKEN, ...args);

const J = (o: unknown) => `${JSON.stringify(o, null, 2)}\n`;
const pkg = (dependencies: Record<string, string>, more: Record<string, unknown> = {}) => J({ name: "shop", private: true, ...more, dependencies });
const REACT = { react: "^19.0.0", "react-dom": "^19.0.0" };
const HTML = (src: string) => `<!doctype html>\n<html lang="en">\n  <head>\n    <title>Shop</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="${src}"></script>\n  </body>\n</html>\n`;
const MAIN = 'import { createRoot } from "react-dom/client";\n\ncreateRoot(document.getElementById("root")).render(null);\n';
const VITE = { "package.json": pkg({ ...REACT, vite: "^8.0.0" }), "index.html": HTML("/src/main.jsx") };
const LAYOUT = 'export default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n';
const NEXT14 = { "package.json": pkg({ next: "14.2.3", ...REACT }), "tsconfig.json": "{}\n" };
const PAGE = (title: string) => `<!doctype html>\n<html>\n<head>\n  <title>${title}</title>\n</head>\n<body></body>\n</html>\n`;
const ASTRO = { "package.json": pkg({ astro: "^7.0.0" }) };
const DOC = (body: string) => `<html lang="en">\n  <head>\n    <title>x</title>\n  </head>\n  <body>${body}</body>\n</html>\n`;

/** [what it is, its files, the files init changes or creates, the folder it runs in] */
const SHAPES: [string, Files, string[], string?][] = [
  // ---- apps whose entry is not where the framework's starter puts it
  [
    "Vite with its root in client/ (a server next to it)",
    { "package.json": pkg({ express: "^4", ...REACT, vite: "^8.0.0" }), "vite.config.ts": 'export default defineConfig({\n  root: path.resolve(import.meta.dirname, "client"),\n});\n', "client/index.html": HTML("/src/main.tsx"), "client/src/main.tsx": MAIN, "server/index.ts": 'import express from "express";\nexpress();\n' },
    ["client/src/genclass.config.ts", "client/src/main.tsx"],
  ],
  [
    "Vite with several pages, one in a folder",
    { ...VITE, "src/main.jsx": MAIN, "vite.config.js": 'export default { build: { rollupOptions: { input: { main: "index.html", about: resolve(__dirname, "about/index.html") } } } };\n', "about/index.html": HTML("/src/about.js"), "src/about.js": "console.log(1);\n", "admin.html": HTML("./src/admin.js"), "src/admin.js": "console.log(2);\n" },
    ["src/about.js", "src/admin.js", "src/genclass.config.js", "src/main.jsx"],
  ],
  [
    "Laravel with Vite: the entry its plugin names",
    { "package.json": J({ private: true, devDependencies: { vite: "^8.0.0", "laravel-vite-plugin": "^2.0.0" } }), artisan: "", "vite.config.js": "export default defineConfig({\n    plugins: [laravel({ input: ['resources/css/app.css', 'resources/js/app.js'] })],\n});\n", "resources/js/app.js": "import './bootstrap';\n", "resources/js/bootstrap.js": "" },
    ["resources/js/app.js", "resources/js/genclass.config.js"],
  ],
  ["webpack with its entry elsewhere", { "package.json": pkg({ ...REACT, webpack: "^5" }), "webpack.config.js": 'module.exports = { entry: { app: "./frontend/app.jsx" } };\n', "frontend/app.jsx": MAIN }, ["frontend/app.jsx", "frontend/genclass.config.js"]],
  ["Parcel: the script of its source page", { "package.json": pkg({ ...REACT, parcel: "^2" }, { source: "src/index.html" }), "src/index.html": HTML("./shop.jsx"), "src/shop.jsx": MAIN }, ["src/genclass.config.js", "src/shop.jsx"]],
  ["esbuild: the entry in its script", { "package.json": pkg({ ...REACT, esbuild: "^0.25" }, { scripts: { build: "esbuild app/start.jsx --bundle --outfile=public/app.js" } }), "app/start.jsx": MAIN, "public/index.html": PAGE("x") }, ["app/genclass.config.js", "app/start.jsx"]],
  [
    "Angular in an Nx workspace",
    { "package.json": pkg({ "@angular/core": "^20.0.0", nx: "^21.0.0" }), "nx.json": "{}\n", "apps/shop/project.json": J({ name: "shop", sourceRoot: "apps/shop/src", targets: { build: { executor: "@angular/build:application", options: { browser: "apps/shop/src/main.ts" } } } }), "apps/shop/src/main.ts": "bootstrapApplication(App);\n" },
    ["apps/shop/src/genclass.config.ts", "apps/shop/src/main.ts"],
  ],
  ["Gatsby", { "package.json": pkg({ gatsby: "^5.0.0", ...REACT }), "gatsby-config.js": "module.exports = {};\n" }, ["gatsby-browser.js", "genclass.config.js"]],
  ["SolidStart", { "package.json": pkg({ "@solidjs/start": "^1.0.0", "solid-js": "^1.9" }), "app.config.ts": "export default {};\n", "src/entry-client.tsx": '// @refresh reload\nmount(() => <StartClient />, document.getElementById("app")!);\n' }, ["src/entry-client.tsx", "src/genclass.config.ts"]],
  ["Nuxt 3 with srcDir", { "package.json": pkg({ nuxt: "^3.10.0" }), "nuxt.config.ts": "export default defineNuxtConfig({\n  srcDir: 'client/',\n})\n", "client/app.vue": "<template><NuxtPage /></template>\n" }, ["client/genclass.config.js", "client/plugins/genclass.client.js"]],
  // ---- Next.js 14, which reads no instrumentation-client file: the layouts that hold <body>
  ["Next 14 with a [locale] folder", { ...NEXT14, "app/[locale]/layout.tsx": LAYOUT, "app/[locale]/page.tsx": "export default () => null;\n" }, ["app/[locale]/layout.tsx", "app/genclass-init.tsx", "app/genclass.config.ts"]],
  ["Next 14 with a root layout per route group", { ...NEXT14, "app/(shop)/layout.tsx": LAYOUT, "app/(admin)/layout.tsx": LAYOUT }, ["app/(admin)/layout.tsx", "app/(shop)/layout.tsx", "app/genclass-init.tsx", "app/genclass.config.ts"]],
  ["Next 14 named by a pnpm catalog", { "package.json": J({ name: "mono", private: true }), "pnpm-workspace.yaml": "packages:\n  - apps/*\ncatalog:\n  next: 14.2.3\n", "apps/web/package.json": pkg({ next: "catalog:", ...REACT }), "apps/web/app/layout.js": LAYOUT }, ["apps/web/app/genclass-init.jsx", "apps/web/app/genclass.config.js", "apps/web/app/layout.js"], "apps/web"],
  // ---- Astro: every file that writes its own <head>
  ["Astro's blog: the layout and the page with a <head> of its own", { ...ASTRO, "src/layouts/Post.astro": `---\nconst { x } = Astro.props;\n---\n${DOC("<slot />")}`, "src/pages/index.astro": `---\n---\n<!doctype html>\n${DOC("<h1>Home</h1>")}` }, ["src/layouts/Post.astro", "src/pages/index.astro"]],
  ["Astro with </head> in a comment and in code", { ...ASTRO, "src/layouts/Layout.astro": `---\n// before </head>\nconst x = "</head>";\n---\n<!-- the old </head> -->\n${DOC("<slot />")}` }, ["src/layouts/Layout.astro"]],
  // ---- pages without a bundler
  ["a site with pages in folders", { "index.html": PAGE("a"), "about/index.html": PAGE("b"), "blog/post.html": PAGE("c"), "node_modules/x/index.html": PAGE("no"), "dist/index.html": PAGE("built") }, ["about/index.html", "blog/post.html", "index.html"]],
  ["Django: the base template, not the ones that extend it", { "manage.py": "", "templates/base.html": `{% load static %}\n${PAGE("{% block title %}{% endblock %}")}`, "templates/home.html": '{% extends "base.html" %}\n', "templates/emails/welcome.html": PAGE("mail") }, ["templates/base.html"]],
  ["Rails that bundles with esbuild", { Gemfile: "gem 'rails'\n", "config/application.rb": "", "app/views/layouts/application.html.erb": PAGE("<%= yield :title %>"), "package.json": pkg({ esbuild: "^0.25" }) }, ["app/views/layouts/application.html.erb"]],
  ["PHP", { "index.php": `<?php $t = "x"; ?>\n${PAGE("<?= $t ?>")}`, "about.php": "<?php include 'index.php';\n" }, ["index.php"]],
  // ---- how the file is written
  ["a page in UTF-16", { "index.html": Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(PAGE("Café").replace(/\n/g, "\r\n"), "utf16le")]) }, ["index.html"]],
  ["a page in latin1", { "index.html": Buffer.from(PAGE("Caf\xe9 \x80 5"), "latin1") }, ["index.html"]],
  ["a page whose comment names <head> first", { "index.html": `<!doctype html>\n<!-- <head> is filled by the CMS -->\n<html>\n<head>\n<title>x</title>\n</head>\n<body></body>\n</html>\n` }, ["index.html"]],
  ["a page with <header> and no <head>", { "index.html": "<!doctype html>\n<html>\n<header>nav</header>\n<body><h1>x</h1></body>\n</html>\n" }, ["index.html"]],
  ["an entry with a byte order mark", { ...VITE, "src/main.jsx": `\uFEFF${MAIN}` }, ["src/genclass.config.js", "src/main.jsx"]],
  ["an entry in latin1", { ...VITE, "src/main.jsx": Buffer.from(`// Entr\xe9e\n${MAIN}`, "latin1") }, ["src/genclass.config.js", "src/main.jsx"]],
  ["an entry that starts with a licence and \"use strict\"", { ...VITE, "src/main.jsx": `// (c) Bakery\n"use strict";\n${MAIN}` }, ["src/genclass.config.js", "src/main.jsx"]],
];

describe("init and remove on the projects people have", () => {
  it.each(SHAPES)("%s", (_name, files, changed, at = "") => {
    const dir = project(files);
    const cwd = join(dir, at);
    const before = bytes(dir);
    const r = init(cwd);
    expect(r.code, r.out).toBe(0);
    const after = bytes(dir);
    expect(Object.keys(after).filter((f) => after[f] !== before[f]).sort()).toEqual([...changed].sort());
    // the key is in what was written, and running it again changes nothing
    expect(changed.some((f) => after[f].replace(/\0/g, "").includes(TOKEN))).toBe(true);
    const again = init(cwd);
    expect(again.code, again.out).toBe(0);
    expect(bytes(dir)).toEqual(after);
    const back = cli(cwd, "remove", "--yes");
    expect(back.code, back.out).toBe(0);
    expect(bytes(dir)).toEqual(before);
  });

  it("the script tag is first in the real <head>, never in a comment or <header>", () => {
    const dir = project({ "index.html": `<!doctype html>\n<!-- <head> is filled by the CMS -->\n<html>\n<head>\n<title>x</title>\n</head>\n</html>\n` });
    init(dir);
    expect(utf8(bytes(dir)["index.html"])).toMatch(/<head>\n<script src="[^"]+"[^>]*data-token="gc_[^>]*><\/script> <!-- genclass:init -->\n<title>/);
  });

  it("a site of many pages is shown as one change and the names of the others", () => {
    const dir = project(Object.fromEntries(["index", "a", "b", "c", "d"].map((n) => [`${n}.html`, PAGE(n)])));
    const r = init(dir);
    expect(r.out.match(/\+ .*genclass\.global/g)).toHaveLength(1);
    expect(r.out).toContain("The same line in 4 more pages");
    for (const n of ["a", "b", "c", "d"]) expect(r.out).toContain(`${n}.html`);
  });
});

describe("only the person's own app is edited, and only what remove finds again (the review of 2026-12-29)", () => {
  const MAIL = "export const html = (n) => `<html>\n<body style=\"margin:0\">\nHi ${n}\n</body></html>`;\n";
  const SHELL = { ...NEXT14, "app/layout.jsx": 'import { Shell } from "@/components/shell";\nexport default ({ children }) => <Shell>{children}</Shell>;\n', "lib/mailer.js": MAIL };
  const vite8 = (main: string) => ({ ...VITE, "src/main.jsx": main });
  const express = (files: Files) => ({ "package.json": pkg({ express: "^4" }), ...files });
  const ENTRY = ["src/genclass.config.js", "src/main.jsx"];

  it.each<[string, Files, string[], string?]>([
    ["Next 14: never the <body> in a mail's text", { ...SHELL, "app/layout.jsx": 'import { Shell } from "@acme/ui";\nexport default ({ children }) => <Shell>{children}</Shell>;\n' }, []],
    ["Next 14: the component the layout imports", { ...SHELL, "components/shell.jsx": 'export const Shell = ({ children }) => (\n  <html lang="en">\n    <body>{children}</body>\n  </html>\n);\n' }, ["app/genclass-init.tsx", "app/genclass.config.ts", "components/shell.jsx"]],
    ["a directive with an import that goes on in the next line", vite8('"use client"; import {\n  useState,\n} from "react";\n'), []],
    ["a directive with a comment that goes on in the next line", vite8('"use client"; /* The app\'s entry.\n   It mounts the page. */\nx();\n'), []],
    ["a directive with a template that goes on in the next line", vite8('"use strict"; const css = `\na`;\n'), []],
    ["a directive and a whole import on one line", vite8('"use client"; import a from "a";\nimport b from "b";\n'), ENTRY],
    ["Next 14: the component by a name of tsconfig's paths", { ...SHELL, "tsconfig.json": '{ "compilerOptions": { "paths": { "@ui/*": ["./packages/ui/*"] } } }\n', "app/layout.jsx": 'import { Shell } from "@ui/shell";\nexport default ({ children }) => <Shell>{children}</Shell>;\n', "packages/ui/shell.jsx": 'export const Shell = ({ children }) => (\n  <html lang="en">\n    <body>{children}</body>\n  </html>\n);\n' }, ["app/genclass-init.tsx", "app/genclass.config.ts", "packages/ui/shell.jsx"]],
    ["Next 14: an e-mail that an action of the layout imports is no page", { ...SHELL, "app/layout.jsx": 'import { act } from "@/lib/act";\nimport { Shell } from "@acme/ui";\nexport default ({ children }) => <Shell act={act}>{children}</Shell>;\n', "lib/act.js": 'import Welcome from "../emails/welcome";\nexport const act = () => Welcome;\n', "emails/welcome.jsx": "export default () => (\n  <html>\n    <body>Hi</body>\n  </html>\n);\n" }, []],
    ["a string that starts an expression is no directive", vite8('"abc"\n  .split("").forEach(x);\n'), ENTRY],
    ["a page of more than 1 MB", { "index.html": PAGE("a"), "big.html": PAGE("b").replace("<body>", `<body>${"x".repeat(1_300_000)}`) }, ["big.html", "index.html"]],
    ["Vite with its root outside the folder", { "server/package.json": pkg({ vite: "^8.0.0" }), "server/vite.config.js": 'export default { root: path.resolve(__dirname, "../client") };\n', "client/index.html": HTML("/src/main.js"), "client/src/main.js": "x();\n" }, [], "server"],
    ["the app's own module, not a package's or one in a comment", { ...vite8(MAIN), "index.html": HTML("/src/main.jsx").replace("<title>", '<!-- <script type="module" src="/src/old.js"></script> --><script type="module" src="/node_modules/icons/i.js"></script><title>'), "src/old.js": "old();\n", "node_modules/icons/i.js": "i();\n" }, ENTRY],
    ["a WordPress in a folder of the site", { "index.html": PAGE("a"), "about/index.html": PAGE("b"), "blog/wp-login.php": PAGE("l"), "blog/wp-content/themes/x/header.php": PAGE("t") }, ["about/index.html", "index.html"]],
    ["a saved page in a folder of sites", { "saved.html": PAGE("s"), "clientA/index.html": PAGE("a"), "clientB/index.html": PAGE("b") }, ["saved.html"]],
    ["an empty folder under one with a requirements.txt", { "requirements.txt": "x\n", "siteA/index.html": PAGE("a"), "empty/x.txt": "" }, [], "empty"],
    ["mail and printed pages, however they are named", express({ "email.html": PAGE("e"), "invoice.html": PAGE("i"), "views/index.ejs": PAGE("i"), "views/emailTemplates/welcome.ejs": PAGE("w"), "views/verifyEmail.ejs": PAGE("v") }), ["views/index.ejs"]],
    ["what Sphinx, MkDocs and Django wrote", { "requirements.txt": "flask\n", "mkdocs.yml": "", "templates/base.html": PAGE("b"), "docs/_build/html/index.html": PAGE("d"), "site/index.html": PAGE("m"), "staticfiles/x.html": PAGE("s") }, ["templates/base.html"]],
    ["a page PHP writes from strings", { "index.php": '<?php\necho "<?xml version=\\"1.0\\"?>\\n"; echo "<!DOCTYPE html>\\n<html>\\n<head>\\n<title>x</title></head>";\n' }, []],
  ])("%s", (_name, files, changed, folder = ".") => {
    const dir = project(files);
    const before = bytes(dir);
    const r = init(join(dir, folder));
    const now = bytes(dir);
    expect([...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => before[f] !== now[f]).sort()).toEqual(changed);
    expect(r.code).toBe(changed.length ? 0 : 1);
    if (changed.length) expect(cli(join(dir, folder), "remove", "--yes", "--no-install").code).toBe(0);
    expect(bytes(dir)).toEqual(before);
    // a preview never prints a whole page that is one line
    expect(r.out.length).toBeLessThan(20_000);
  });

  it.each([
    ["a.ftl", "<#-- old <head> x -->\n"],
    ["a.hbs", "{{!-- {{title}} <head> --}}\n"],
    ["a.jsp", "<%-- <%= x %> <head> --%>\n"],
    ["a.heex", "<%!-- <%= x %> <head> --%>\n"],
    ["a.gohtml", "{{/* {{ }} <head> */}}\n"],
    ["base.gohtml", "{{/* The <head> of every page. */ -}}\n"],
    ["trim.gohtml", "{{- /* <head> */}}\n"],
    ["a.php", "<?php // don't <head> \n # it's\n $x = <<<EOT\n<head> ?> '\nEOT;\n /* ' */ ?>\n"],
  ])("a comment in %s is no page", (name, comment) => {
    expect(headStart(comment + PAGE("x"))).toBe((comment + PAGE("x")).indexOf("<head>", comment.length) + "<head>".length);
    expect(headStart(comment), name).toBe(null);
  });

  it("options asked for on a hand-written setup are written next to its import, or said not to be", () => {
    const dir = project(vite8('import "@genclass/runtime/auto";\n' + MAIN));
    const before = bytes(dir);
    const r = cli(dir, "init", "--no-telemetry", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    expect(bytes(dir)["src/genclass.config.js"]).toContain("telemetry: false");
    expect(cli(dir, "remove", "--yes", "--no-install").code).toBe(0);
    expect(bytes(dir)).toEqual(before);
    const own = project(vite8('import { GenClass } from "@genclass/runtime";\nGenClass.init();\n'));
    const r2 = cli(own, "init", "--no-telemetry", "--yes", "--no-install");
    expect(r2.code).toBe(1);
    expect(r2.out).toContain("not written: GenClass is set up by hand here");
    expect(r2.out).not.toMatch(/Telemetry\s+off/);
    // options of the person's own: a second object would replace theirs, with the token and the mode in it
    const theirs = project({ ...vite8('import "./settings.js";\nimport "@genclass/runtime/auto";\n' + MAIN), "src/settings.js": 'window.GENCLASS_CONFIG = { token: "x", mode: "guard" };\n' });
    const was = bytes(theirs);
    const r3 = cli(theirs, "init", "--no-telemetry", "--yes", "--no-install");
    expect(r3.code).toBe(1);
    expect(r3.out).toContain("not written: GenClass is set up by hand here");
    expect(bytes(theirs)).toEqual(was);
    // the same beside init's own import, which has no options file yet
    const marked = project({ ...vite8(MAIN), "src/settings.js": 'window.GENCLASS_CONFIG = { token: "x" };\n' });
    expect(cli(marked, "init", "--yes", "--no-install", "--no-token").code).toBe(0);
    const set = bytes(marked);
    const r4 = cli(marked, "init", "--no-telemetry", "--yes", "--no-install");
    expect(set["src/genclass.config.js"]).toBeUndefined();
    expect(r4.code).toBe(1);
    expect(r4.out).toContain("your own code sets GenClass's options");
    expect(bytes(marked)).toEqual(set);
  });

  it("says that pages below a lone page were left alone", () => {
    const r = init(project({ "main.html": PAGE("m"), "pages/a.html": PAGE("a") }));
    expect(r.code).toBe(0);
    expect(r.out).toContain("The pages in folders below this one were left alone");
  });

  it("a link to another place is not followed", () => {
    const dir = project(vite8(MAIN));
    const elsewhere = project({ "main.jsx": MAIN });
    rmSync(join(dir, "src"), { recursive: true });
    symlinkSync(elsewhere, join(dir, "src"));
    const r = init(dir);
    expect(r.out).toContain("src/main.jsx is outside this folder, or a link that leads out of it");
    expect(bytes(elsewhere)).toEqual({ "main.jsx": MAIN });
  });

  it("no new file is made behind a link to the folder above", () => {
    const parent = project({ "app/layout.tsx": "export default ({ children }) => <html><body>{children}</body></html>;\n", "site/package.json": pkg({ next: "^16.0.0", ...REACT }) });
    symlinkSync("..", join(parent, "site", "src"));
    const r = init(join(parent, "site"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("is outside this folder, or a link that leads out of it");
    expect(readdirSync(parent).sort()).toEqual(["app", "site"]);
    expect(readdirSync(join(parent, "site")).sort()).toEqual(["package.json", "src"]);
  });

  it("a link to a folder of the project is fine: the file itself is edited, and remove gives it back", () => {
    const dir = project({ ...vite8(MAIN), "web/src/main.jsx": MAIN });
    rmSync(join(dir, "src"), { recursive: true });
    symlinkSync(join("web", "src"), join(dir, "src"));
    expect(init(dir).code).toBe(0);
    expect(readFileSync(join(dir, "web/src/main.jsx"), "utf8")).toContain("genclass:init");
    expect(cli(dir, "remove", "--yes", "--no-install").code).toBe(0);
    expect(readFileSync(join(dir, "web/src/main.jsx"), "utf8")).toBe(MAIN);
    expect(readdirSync(join(dir, "web/src"))).toEqual(["main.jsx"]);
  });

  it("a linked entry whose settings file would not be found is refused", () => {
    const parent = project({ "app/package.json": pkg({ vite: "^8.0.0" }), "app/index.html": HTML("/src/main.js"), "app/src/x.js": "", "app/shared/main.js": "x();\n" });
    const dir = join(parent, "app");
    symlinkSync(join("..", "shared", "main.js"), join(dir, "src/main.js"));
    const before = bytes(join(dir, "shared"));
    const r = init(dir);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("would not find each other, because of a link");
    expect(bytes(join(dir, "shared"))).toEqual(before);
    expect(readdirSync(join(dir, "src")).sort()).toEqual(["main.js", "x.js"]);
  });

  it.each<[string, Files, string, string, string[]]>([
    ["Next's layout, also without options", { ...NEXT14, "shared/layout.jsx": "export default ({ children }) => <html><body>{children}</body></html>;\n", "app/page.jsx": "" }, "../shared/layout.jsx", "app/layout.jsx", ["--no-token"]],
    ["Next's pages folder without _app", { ...NEXT14, "web/pages/index.jsx": "export default () => null;\n", "src/x.js": "" }, "../web/pages", "src/pages", ["--token", TOKEN]],
    ["Nuxt's plugins folder", { "package.json": pkg({ nuxt: "^4.0.0" }), "nuxt.config.ts": "export default defineNuxtConfig({});\n", "app/app.vue": "<template><div /></template>\n", "shared/plugins/a.ts": "export default defineNuxtPlugin(() => {});\n" }, "../shared/plugins", "app/plugins", ["--token", TOKEN]],
  ])("a link that parts the files init touches is refused: %s", (_name, files, target, link, args) => {
    const dir = project(files);
    symlinkSync(target, join(dir, link));
    const before = readdirSync(dir).map((n) => [n, statSync(join(dir, n)).isDirectory() ? readdirSync(join(dir, n)) : ""]);
    const r = cli(dir, "init", "--yes", "--no-install", ...args);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("would not find each other, because of a link");
    expect(readdirSync(dir).map((n) => [n, statSync(join(dir, n)).isDirectory() ? readdirSync(join(dir, n)) : ""])).toEqual(before);
  });

  it.each<[string, Files, string]>([
    ["a plugin's root", { "vite.config.js": 'export default { plugins: [paths({ root: "../../" })] };\n', "index.html": HTML("/src/main.js"), "src/main.js": "x();\n" }, "src/main.js"],
    ["the tests' root", { "vite.config.js": 'export default { test: { root: ".." } };\n', "index.html": HTML("/src/main.js"), "src/main.js": "x();\n" }, "src/main.js"],
    ["`vite build` is no folder, also when build/ holds the last build", { "package.json": pkg({ vite: "^8.0.0" }, { scripts: {"dev":"vite dev","build":"tsc -b && vite build","preview":"vite preview"} }), "vite.config.js": 'export default { build: { outDir: "build" } };\n', "index.html": HTML("/src/main.js"), "src/main.js": "x();\n", "build/index.html": HTML("/assets/index-1a2b.js"), "build/assets/index-1a2b.js": "x()" }, "src/main.js"],
    ["`vite build client`", { "package.json": pkg({ vite: "^8.0.0" }, { scripts: {"build":"vite build client"} }), "client/index.html": HTML("/src/main.js"), "client/src/main.js": "x();\n", "demo/index.html": HTML("/main.js"), "demo/main.js": "x();\n" }, "client/src/main.js"],
    ["`vite demo` beside the app's own page", { "package.json": pkg({ vite: "^8.0.0" }, { scripts: {"dev":"vite","demo":"vite demo"} }), "index.html": HTML("/src/main.js"), "src/main.js": "x();\n", "demo/index.html": HTML("/main.js"), "demo/main.js": "x();\n" }, "src/main.js"],
    ["a commented lib is no library", { "vite.config.js": 'export default {\n  // build: { lib: { entry: "x" } },\n  css: { lib: { a: 1 } },\n};\n', "index.html": HTML("/src/main.js"), "src/main.js": "x();\n" }, "src/main.js"],
    ["a comment about a Node module", { "vite.config.js": "export default {};\n", "src/main.js": '// not from "http", but fetch\nx();\n' }, "src/main.js"],
    ["the page's own entry, with a Node module that is polyfilled", { "vite.config.js": "export default {};\n", "index.html": HTML("/src/main.js"), "src/main.js": 'import http from "http";\nx(http);\n' }, "src/main.js"],
    ["a root in a comment", { "vite.config.js": 'export default {\n  // root: "../web",\n};\n', "index.html": HTML("/src/main.js"), "src/main.js": "x();\n" }, "src/main.js"],
    ["a root through a const", { "vite.config.js": 'const rootDir = path.resolve(__dirname, "client");\nexport default { root: rootDir };\n', "client/index.html": HTML("/src/main.js"), "client/src/main.js": "x();\n" }, "client/src/main.js"],
    ["a typed const over several lines", { "vite.config.ts": 'const root: string = resolve(\n  __dirname,\n  "client",\n);\nexport default defineConfig({ root });\n', "client/index.html": HTML("/src/main.js"), "client/src/main.js": "x();\n" }, "client/src/main.js"],
    ["this folder, with the page from a server", { "vite.config.js": "export default { root: __dirname };\n", "src/main.js": "x();\n" }, "src/main.js"],
    ["a root with no page (Django, Flask)", { "vite.config.js": 'export default { root: "src" };\n', "src/main.js": "x();\n" }, "src/main.js"],
  ])("Vite's own root and nothing else: %s", (_name, files, entry) => {
    const dir = project({ "package.json": pkg({ vite: "^8.0.0" }), ...files });
    const r = init(dir);
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(dir, entry), "utf8")).toContain("genclass:init");
  });

  it("a Vite library is still left alone, and a server's file with a Node import too", () => {
    const lib = project({ "package.json": pkg({ vite: "^8.0.0" }), "vite.config.js": 'export default defineConfig({ build: { lib: { entry: "src/main.js" } } });\n', "src/main.js": "x();\n" });
    expect(init(lib).out).toContain("builds a library (build.lib)");
    const server = project({ "package.json": pkg({ vite: "^8.0.0" }), "vite.config.js": "export default {};\n", "src/main.js": '/* the server */ \nimport http from "http";\nhttp.createServer();\n' });
    expect(init(server).out).toContain('imports "http", so it is Node code');
    for (const dir of [lib, server]) expect(readdirSync(join(dir, "src"))).toEqual(["main.js"]);
  });

  it.each(['"nowhere"', '"../elsewhere"', "findRoot()"])("Vite's root that is not found is not guessed: %s", (root) => {
    const dir = project({ "package.json": pkg({ vite: "^8.0.0" }), "vite.config.js": `export default { root: ${root} };\n`, "client/index.html": HTML("/src/main.js"), "client/src/main.js": "x();\n" });
    const before = bytes(dir);
    const r = init(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("has no index.html that was found from here");
    expect(bytes(dir)).toEqual(before);
  });
});

describe("files are written all or none (bin/lib/text.mjs keepBytes)", () => {
  it("puts back the bytes of every file, also of one a failed write emptied", () => {
    const latin1 = Buffer.concat([Buffer.from("caf"), Buffer.from([0xe9])]);
    const dir = project({ "a.html": latin1, "b.html": "b" });
    const before = bytes(dir);
    const putBack = keepBytes([join(dir, "a.html"), join(dir, "b.html"), join(dir, "new/deep/c.ts")]);
    writeFileSync(join(dir, "a.html"), "");
    mkdirSync(join(dir, "new/deep"), { recursive: true });
    writeFileSync(join(dir, "new/deep/c.ts"), "c");
    expect(putBack()).toEqual([]);
    expect(bytes(dir)).toEqual(before);
    expect(readdirSync(dir)).toEqual(["a.html", "b.html"]);
  });

  it("a file somebody saved after the preview is not written over, and then nothing is written", () => {
    const dir = project({ "a.js": "a\n", "b.js": "b\n" });
    const ch = (name: string) => ({ file: join(dir, name), rel: name, kind: "modify", before: `${name[0]}\n`, after: "new\n" });
    writeFileSync(join(dir, "b.js"), "saved meanwhile\n");
    const made = { file: join(dir, "c.js"), rel: "c.js", kind: "create", before: "", after: "c\n" };
    expect(writeChanges([ch("a.js"), ch("b.js"), made])).toBe("b.js was changed after the preview was made, so nothing was written");
    expect(bytes(dir)).toEqual({ "a.js": Buffer.from("a\n").toString("latin1"), "b.js": Buffer.from("saved meanwhile\n").toString("latin1") });
    writeFileSync(join(dir, "c.js"), "theirs\n");
    expect(writeChanges([made])).toContain("c.js was changed after the preview");
    rmSync(join(dir, "c.js"));
    expect(writeChanges([ch("a.js"), made])).toBeNull();
    expect(readFileSync(join(dir, "a.js"), "utf8")).toBe("new\n");
  });

  it("says which file it could not put back, and where a copy is", () => {
    const dir = project({ "sub/a.html": "a" });
    const file = join(dir, "sub", "a.html");
    const putBack = keepBytes([file]);
    rmSync(join(dir, "sub"), { recursive: true });
    const [lost] = putBack();
    expect(lost.file).toBe(file);
    expect(readFileSync(lost.copy, "utf8")).toBe("a");
    rmSync(dirname(lost.copy), { recursive: true });
  });

  it("remove changes nothing when one of its files is read-only", () => {
    const dir = project({ "a.html": PAGE("a"), "index.html": PAGE("i") });
    expect(init(dir).code).toBe(0);
    const added = bytes(dir);
    chmodSync(join(dir, "index.html"), 0o444);
    const r = cli(dir, "remove", "--yes", "--no-install");
    expect(r.code).toBe(1);
    expect(r.out).toContain("index.html cannot be changed: it is read-only. Nothing was removed.");
    expect(bytes(dir)).toEqual(added);
  });
});

describe("where init cannot make the change", () => {
  it.each([
    ["Docusaurus", { "package.json": pkg({ "@docusaurus/core": "^3.0.0", ...REACT }), "docusaurus.config.js": "export default {};\n" }, "docusaurus.config.js", `"data-token": "${TOKEN}"`],
    ["VitePress", { "package.json": pkg({ vitepress: "^1.0.0" }), ".vitepress/config.mts": "export default {};\n" }, ".vitepress/config", `"data-token": "${TOKEN}"`],
    ["Nuxt 2", { "package.json": pkg({ nuxt: "^2.17.0" }), "nuxt.config.js": "export default {};\n" }, "nuxt.config.js", `"data-token": "${TOKEN}"`],
    ["Ember", { "package.json": pkg({ "ember-source": "^6.0.0", "ember-cli": "^6.0.0" }), "app/index.html": PAGE("x") }, "app/index.html", `data-token="${TOKEN}"`],
  ] as [string, Files, string, string][])("%s: the one line to add, with the app's key in it and where it goes, and exit code 1", (_name, files, where, key) => {
    const dir = project(files);
    const before = bytes(dir);
    const r = init(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(where);
    expect(r.out).toContain(key);
    expect(r.out).toContain("Not connected yet");
    expect(r.out).not.toContain("is set up");
    expect(bytes(dir)).toEqual(before);
  });

  it("a read-only file is found before anything is written", () => {
    const dir = project({ ...VITE, "src/main.jsx": MAIN });
    chmodSync(join(dir, "src/main.jsx"), 0o444);
    const before = bytes(dir);
    const r = init(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("src/main.jsx cannot be changed: it is read-only. Nothing was written.");
    expect(bytes(dir)).toEqual(before);
  });

  it("says why for a project GenClass does not run in, and changes nothing", () => {
    for (const [files, why] of [
      [{ "package.json": pkg({ expo: "^54.0.0", "react-native": "0.81.0" }), "App.js": "" }, "React Native"],
      [{ "package.json": '{\n  "name": "x",\n  "dependencies": {},,\n}\n', "index.html": PAGE("x") }, "not valid JSON"],
      [{ "package.json": pkg({ vite: "^8.0.0" }, { peerDependencies: { react: ">=18" } }), "vite.config.js": 'export default { build: { lib: { entry: "src/index.js" } } };\n', "src/index.js": "export {};\n" }, "library"],
      [{ "wp-config.php": "<?php\n", "wp-content/themes/a/header.php": PAGE("x") }, "WordPress"],
    ] as [Files, string][]) {
      const dir = project(files);
      const before = bytes(dir);
      const r = init(dir);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(why);
      expect(bytes(dir)).toEqual(before);
    }
  });
});

describe("a Content-Security-Policy (README: only script-src and connect-src matter to the default engine)", () => {
  const META = PAGE("x").replace("  <title>", "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'\">\n  <title>");
  it("a script tag needs jsDelivr and the dashboard's address; a bundled app only the second", () => {
    const tag = init(project({ "index.html": META })).out;
    expect(tag).toContain("script-src https://cdn.jsdelivr.net");
    expect(tag).toContain("connect-src https://genclass.dev");
    expect(tag).not.toContain("wasm-unsafe-eval");
    const bundled = init(project({ ...VITE, "src/main.jsx": MAIN, "vercel.json": '{ "headers": [{ "key": "Content-Security-Policy", "value": "default-src \'self\'" }] }\n' })).out;
    expect(bundled).toContain("connect-src https://genclass.dev");
    expect(bundled).not.toContain("script-src https://cdn");
  });

  it("a policy that allows both is not mentioned", () => {
    const ok = META.replace("default-src 'self'", "default-src 'self'; script-src https://cdn.jsdelivr.net; connect-src https://genclass.dev");
    expect(init(project({ "index.html": ok })).out).not.toMatch(/(?:script|connect)-src https:[^;"\n]*$/m);
  });
});

describe("remove, when a person added GenClass too", () => {
  it("names their lines with the place, and does not say GenClass is gone", () => {
    const own = 'import { GenClass } from "@genclass/runtime";\nGenClass.protect("save");\n';
    const dir = project({ ...VITE, "src/main.jsx": MAIN, "src/save.js": own });
    writeFileSync(join(dir, "src/main.jsx"), `import "@genclass/runtime/auto"; // genclass:init\n${MAIN}`);
    const r = cli(dir, "remove", "--yes");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("src/save.js:1");
    expect(r.out).toContain("GenClass is still in your app");
    expect(r.out).not.toContain("GenClass Runtime is removed");
    expect(readFileSync(join(dir, "src/save.js"), "utf8")).toBe(own);
    expect(readFileSync(join(dir, "src/main.jsx"), "utf8")).toBe(MAIN);
  });
});

describe("a workspace's own root (bin/lib/detect.mjs)", () => {
  it("pnpm and Yarn 1 want a flag there, the others and other folders do not", () => {
    const pnpm = project({ "package.json": "{}", "pnpm-workspace.yaml": "packages:\n  - packages/*\n", "packages/a/package.json": "{}" });
    expect(workspaceFlag("pnpm", pnpm)).toBe("-w");
    expect(workspaceFlag("pnpm", join(pnpm, "packages/a"))).toBeNull();
    expect(workspaceFlag("npm", pnpm)).toBeNull();
    // pnpm 10 keeps settings in that file too: no workspace, no flag
    expect(workspaceFlag("pnpm", project({ "package.json": "{}", "pnpm-workspace.yaml": "onlyBuiltDependencies:\n  - esbuild\n" }))).toBeNull();
    const yarn = { "package.json": J({ workspaces: ["packages/*"] }) };
    expect(workspaceFlag("yarn", project({ ...yarn, "yarn.lock": "# yarn lockfile v1\n" }))).toBe("-W");
    expect(workspaceFlag("yarn", project({ ...yarn, "yarn.lock": "__metadata:\n  version: 8\n" }))).toBeNull();
    expect(workspaceFlag("yarn", project({ "package.json": J({ workspaces: ["packages/*"], packageManager: "yarn@4.5.0" }) }))).toBeNull();
  });

  it("the package manager is the one package.json names, and a version comes from the installed copy, a catalog or the range", () => {
    expect(detectPackageManager(project({ "package.json": J({ packageManager: "npm@10.4.1" }), "yarn.lock": "" }))).toBe("npm");
    const mono = project({ "package.json": "{}", "pnpm-workspace.yaml": "packages:\n  - apps/*\ncatalog:\n  next: 14.2.3\ncatalogs:\n  old:\n    next: 13.5.0\n", "apps/web/package.json": "{}" });
    const web = join(mono, "apps/web");
    expect(versionOf(web, "next", "catalog:")).toMatchObject({ major: 14, minor: 2 });
    expect(versionOf(web, "next", "catalog:old")).toMatchObject({ major: 13, minor: 5 });
    mkdirSync(join(mono, "node_modules/next"), { recursive: true });
    writeFileSync(join(mono, "node_modules/next/package.json"), J({ version: "15.1.0" }));
    expect(versionOf(web, "next", "catalog:")).toMatchObject({ major: 15 });
    expect(detectProject(mono).framework).toBeNull();
  });
});

describe("what an app is called (bin/lib/detect.mjs projectName)", () => {
  const named = (files: Files, at = "") => {
    const dir = project(files);
    const cwd = join(dir, at);
    const p = join(cwd, "package.json");
    return projectName(cwd, files[at ? `${at}/package.json` : "package.json"] ? JSON.parse(readFileSync(p, "utf8")) : null);
  };
  const git = (url: string) => ({ ".git/config": `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n` });
  it("its own name in package.json", () => {
    expect(named({ ...git("https://github.com/acme/other.git"), "package.json": J({ name: "bakery-shop" }) })).toBe("bakery-shop");
    expect(named({ "package.json": J({ name: "@acme/checkout" }) })).toBe("@acme/checkout");
  });
  it("not the name an app builder or a starter gives every project: the repository's, or the folder's", () => {
    for (const name of ["vite_react_shadcn_ts", "my-v0-project", "vite-react-typescript-starter", "rest-express", "my-app"]) {
      expect(named({ ...git("https://github.com/sam/cake-orders.git"), "package.json": J({ name }) })).toBe("cake-orders");
      expect(named({ ...git("git@github.com:sam/cake-orders"), "package.json": J({ name }) })).toBe("cake-orders");
      expect(named({ "cake-orders/package.json": J({ name }) }, "cake-orders")).toBe("cake-orders");
    }
  });
  it("a part of a repository says which repository", () => {
    expect(named({ ...git("https://github.com/acme/storefront.git"), "apps/web/package.json": J({ name: "web" }) }, "apps/web")).toBe("storefront web");
    expect(named({ ...git("https://github.com/acme/storefront.git"), "apps/admin/package.json": J({ name: "my-app" }) }, "apps/admin")).toBe("admin");
    expect(named({ "web/package.json": J({ name: "my-app" }) }, "web")).toBe("my-app");
  });
});

describe("package.json keeps its format (bin/lib/json-text.mjs)", () => {
  const FILES: [string, string][] = [
    ["two spaces", '{\n  "name": "a",\n  "dependencies": {\n    "react": "^19",\n    "zod": "1"\n  }\n}\n'],
    ["not sorted, tabs, an array on one line, no final newline", '{\n\t"dependencies": {\n\t\t"zod": "1",\n\t\t"react": "^19"\n\t},\n\t"files": ["a", "b"]\n}'],
    ["CRLF, four spaces, an object on one line", '{\r\n    "name": "a",\r\n    "dependencies": { "react": "^19" }\r\n}\r\n'],
    ["minified", '{"name":"a","dependencies":{"react":"1"}}'],
    ["a byte order mark", '\uFEFF{\n  "name": "a"\n}\n'],
    ["no dependencies", '{\n  "name": "a, \\"b\\": {",\n  "private": true\n}\n'],
    ["an empty object", '{\n  "dependencies": {},\n  "x": [1, 2]\n}\n'],
  ];
  const parse = (t: string) => JSON.parse(t.replace(/^\uFEFF/, ""));
  it.each(FILES)("%s: an entry added and taken out again leaves the same bytes", (_name, text) => {
    const was = parse(text);
    const want = { ...was, scripts: { ...was.scripts, genclass: "genclass" }, dependencies: { "@genclass/runtime": "^1.0.0", ...was.dependencies }, devDependencies: { genclass: "^0.3.0" } };
    const added = rewriteJson(text, want);
    expect(parse(added)).toEqual(want);
    expect(added.startsWith("\uFEFF")).toBe(text.startsWith("\uFEFF"));
    expect(added.includes("\r\n")).toBe(text.includes("\r\n"));
    expect(rewriteJson(added, was)).toBe(text);
  });

  it("what a package manager wrote afresh goes back into the file as it was", () => {
    const [, text] = FILES[1];
    const npm = `${JSON.stringify({ dependencies: { "@genclass/runtime": "^1.0.0", react: "^19", zod: "1" }, files: ["a", "b"] }, null, 2)}\n`;
    expect(keepFormat(text, npm)).toBe('{\n\t"dependencies": {\n\t\t"zod": "1",\n\t\t"react": "^19",\n\t\t"@genclass/runtime": "^1.0.0"\n\t},\n\t"files": ["a", "b"]\n}');
    // not JSON (comments): the package manager's own text stays
    expect(keepFormat("{ // mine\n}\n", npm)).toBe(npm);
  });
});

describe("text in any encoding (bin/lib/text.mjs)", () => {
  it("is written back as it was read", () => {
    for (const b of [Buffer.from("é"), Buffer.from("\uFEFFé"), Buffer.from([0xff, 0xfe, 0x41, 0x00]), Buffer.from([0xfe, 0xff, 0x00, 0x41]), Buffer.from([0x43, 0xe9, 0x80]), Buffer.alloc(0)]) {
      expect(encode(decode(b), encodingOf(b))).toEqual(b);
    }
  });
});
