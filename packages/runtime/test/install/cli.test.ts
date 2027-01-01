// `genclass-runtime init|remove` on fixture projects (no network, no package manager: --no-install), plus the
// text-edit helpers and the page-config parser. The real-framework builds are in test/install/frameworks.sh (VM).

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM module without types
import { appendEnd, bodyTagEnd, codeStyle, insertTop, planRemoval, removeMarked, switchMode, topOffset } from "../../bin/lib/edit.mjs";
// @ts-expect-error plain ESM module without types
import { integrityFor, nodeOnlyImport, scriptTag } from "../../bin/lib/plan.mjs";
// @ts-expect-error plain ESM module without types
import { libraryEvidence } from "../../bin/lib/detect.mjs";
import { CMD, VERSION, channelOf, cmdFor, compareVersions, versionInSpec, versionStatus } from "../../bin/lib/version.mjs";
import { assetBase } from "../../src/cdn/global.js";
import { GenClass } from "../../src/index.js";
import { DEFAULT_MODEL_BASE_URL } from "../../src/model/host.js";
import { sameOriginUrl, devtoolsOptions, fromDataset, fromPairs, isKilled, isLocalHost, mergeConfig, parsePairs, readMetaConfig } from "../../src/cdn/config.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(HERE, "..", "..", "bin", "genclass-runtime.mjs");
const PKG_JSON = JSON.parse(readFileSync(resolve(HERE, "..", "..", "package.json"), "utf8")) as {
  version: string;
  exports: Record<string, string | { types?: string; import?: string }>;
  typesVersions?: Record<string, Record<string, string[]>>;
  sideEffects: string[];
  files: string[];
};
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "gc-init-"));
  roots.push(dir);
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), content);
  }
  return dir;
}

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

// Every CLI run gets a fake fetch (no test reaches the network; by default it fails like being offline).
const MOCK_FETCH = resolve(HERE, "mock-fetch.mjs");
// ...and an empty config directory, so a session saved by `login` on this machine never changes what init does
// (account.test.ts covers init with a saved session)
const NO_ACCOUNT = mkdtempSync(join(tmpdir(), "gc-noacct-"));
roots.push(NO_ACCOUNT);

function cli(dir: string, ...args: string[]): { code: number; out: string } {
  return cliEnv({}, dir, ...args);
}

function cliEnv(env: Record<string, string>, dir: string, ...args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, ["--import", pathToFileURL(MOCK_FETCH).href, BIN, ...args, "--cwd", dir], {
      encoding: "utf8",
      env: { ...process.env, GENCLASS_HOST: "", XDG_CONFIG_HOME: NO_ACCOUNT, APPDATA: NO_ACCOUNT, GENCLASS_TEST_FETCH: "fail", ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: `${err.stdout}${err.stderr}` };
  }
}

/** init --yes, init again (no change), remove --yes (byte for byte). Returns the files after init. */
function roundTrip(dir: string, ...initArgs: string[]): Record<string, string> {
  const before = snapshot(dir);
  const r1 = cli(dir, "init", "--yes", "--no-install", ...initArgs);
  expect(r1.code, r1.out).toBe(0);
  const after = snapshot(dir);
  expect(after).not.toEqual(before);
  const r2 = cli(dir, "init", "--yes", "--no-install", ...initArgs);
  expect(r2.code, r2.out).toBe(0);
  expect(r2.out).toContain("Nothing to do");
  expect(snapshot(dir)).toEqual(after);
  const r3 = cli(dir, "remove", "--yes");
  expect(r3.code, r3.out).toBe(0);
  expect(snapshot(dir)).toEqual(before);
  const r4 = cli(dir, "remove", "--yes");
  expect(r4.out).toContain("Nothing to remove");
  return after;
}

const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ name: "app", private: true, dependencies: deps, ...extra }, null, 2) + "\n";
const VITE_HTML = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <title>Vite</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`;

describe("init / remove on fixture projects", () => {
  it("Vite + React (TS, single quotes, no semicolons): one import on top; with --devtools, the dev overlay at the end", () => {
    const dir = project({
      "package.json": pkg({ react: "^19.0.0", vite: "^7.0.0", "@vitejs/plugin-react": "^5" }),
      "tsconfig.json": "{}\n",
      "index.html": VITE_HTML,
      "src/main.tsx": `import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport App from './App.tsx'\n\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)\n`,
      "src/App.tsx": `import { useState } from 'react'\nexport default function App() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button> }\n`,
    });
    const r = cli(dir, "init", "--dry-run", "--no-install");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Vite + React");
    expect(r.out).toContain("Dry run");
    expect(r.out).toContain("useGenClassState");
    const after = roundTrip(dir, "--devtools");
    const main = after["src/main.tsx"];
    expect(main.split("\n")[0]).toBe(`import genclass from '@genclass/runtime/auto' // genclass:init`);
    expect(main.trimEnd().split("\n").pop()).toBe(`if (import.meta.env.DEV) import('@genclass/runtime/devtools').then((d) => d.mountDevtools(genclass)) // genclass:init`);
  });

  it("--mode observe uses /auto/observe; --no-devtools (a no-op since the overlay is opt-in) adds a bare import only", () => {
    const dir = project({ "package.json": pkg({ vue: "^3", vite: "^7" }), "index.html": VITE_HTML.replace("main.tsx", "main.js"), "src/main.js": `import { createApp } from "vue";\nimport App from "./App.vue";\n\ncreateApp(App).mount("#app");\n` });
    const after = roundTrip(dir, "--mode", "observe", "--no-devtools");
    expect(after["src/main.js"]).toBe(`import "@genclass/runtime/auto/observe"; // genclass:init\nimport { createApp } from "vue";\nimport App from "./App.vue";\n\ncreateApp(App).mount("#app");\n`);
  });

  it("refuses to write without a terminal unless --yes, and asks nothing with --dry-run", () => {
    const dir = project({ "package.json": pkg({ vite: "^7" }), "index.html": VITE_HTML.replace("main.tsx", "main.ts"), "src/main.ts": `console.log(1);\n` });
    const r = cli(dir, "init", "--no-install");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--yes");
    expect(readFileSync(join(dir, "src/main.ts"), "utf8")).toBe(`console.log(1);\n`);
  });

  it("Next.js 16: creates instrumentation-client.ts (src/ layout)", () => {
    const dir = project({
      "package.json": pkg({ next: "16.0.0", react: "^19" }),
      "tsconfig.json": "{}\n",
      "node_modules/next/package.json": JSON.stringify({ name: "next", version: "16.0.1" }),
      "src/app/layout.tsx": `export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
      "src/app/page.tsx": `export default function Page() { return <main>hi</main>; }\n`,
    });
    const after = roundTrip(dir, "--devtools");
    const f = after["src/instrumentation-client.ts"];
    expect(f).toContain(`import genclass from "@genclass/runtime/auto";`);
    expect(f).toContain(`if (process.env.NODE_ENV === "development") {`);
    expect(after["src/app/layout.tsx"]).toBe(snapshotOf(dir, "src/app/layout.tsx"));
  });

  it("Next.js 15.1 App Router: GenClassInit client component in the root layout (multi-line and one-line <body>)", () => {
    for (const body of [`      <body\n        className={\`\${a.variable} \${b.variable} antialiased\`}\n      >\n        {children}\n      </body>`, `      <body className="x">{children}</body>`]) {
      const dir = project({
        "package.json": pkg({ next: "15.1.0" }),
        "tsconfig.json": "{}\n",
        "app/layout.tsx": `import type { Metadata } from "next";\nimport "./globals.css";\n\nexport default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {\n  return (\n    <html lang="en">\n${body}\n    </html>\n  );\n}\n`,
      });
      const after = roundTrip(dir);
      expect(after["app/genclass-init.tsx"]).toContain('"use client";');
      expect(after["app/layout.tsx"].split("\n")[0]).toBe(`import { GenClassInit } from "./genclass-init"; // genclass:init`);
      expect(after["app/layout.tsx"]).toMatch(/<GenClassInit \/>/);
    }
  });

  it("Next.js 14 Pages Router: pages/_app import; creates _app when missing", () => {
    const withApp = project({
      "package.json": pkg({ next: "14.2.0" }),
      "pages/_app.js": `import "../styles/globals.css";\n\nexport default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n`,
      "pages/index.js": `export default function Home() { return null; }\n`,
    });
    const a = roundTrip(withApp, "--devtools");
    expect(a["pages/_app.js"]).toContain(`typeof window !== "undefined"`);
    const noApp = project({ "package.json": pkg({ next: "14.2.0" }), "pages/index.js": `export default function Home() { return null; }\n` });
    const b = roundTrip(noApp);
    expect(b["pages/_app.jsx"]).toContain("export default function App");
  });

  it("SvelteKit: creates src/hooks.client.ts, or edits an existing one", () => {
    const dir = project({ "package.json": pkg({ "@sveltejs/kit": "^2" }), "tsconfig.json": "{}\n", "src/routes/+page.svelte": "<h1>hi</h1>\n" });
    expect(roundTrip(dir, "--devtools")["src/hooks.client.ts"]).toContain("import.meta.env.DEV");
    const dir2 = project({ "package.json": pkg({ "@sveltejs/kit": "^2" }), "src/hooks.client.js": `export const handleError = ({ error }) => console.error(error);` });
    const after = roundTrip(dir2, "--devtools"); // no final newline: restored exactly
    expect(after["src/hooks.client.js"].split("\n")[0]).toBe(`import genclass from "@genclass/runtime/auto"; // genclass:init`);
  });

  it("Nuxt 3 and Nuxt 4 (app/): a .client plugin", () => {
    const n3 = project({ "package.json": pkg({ nuxt: "^3.13.0" }), "tsconfig.json": "{}\n", "app.vue": "<template><div/></template>\n" });
    expect(roundTrip(n3)["plugins/genclass.client.ts"]).toContain("defineNuxtPlugin");
    const n4 = project({ "package.json": pkg({ nuxt: "^4.0.0" }), "tsconfig.json": "{}\n", "app/app.vue": "<template><div/></template>\n" });
    expect(roundTrip(n4, "--devtools")["app/plugins/genclass.client.ts"]).toContain("import.meta.dev");
    // the plugins/ directory init created is gone again
    expect(() => statSync(join(n4, "app/plugins"))).toThrow();
  });

  it("Astro: a script line before </head> in each layout", () => {
    const dir = project({
      "package.json": pkg({ astro: "^5" }),
      "src/layouts/Layout.astro": `---\nconst { title } = Astro.props;\n---\n<html>\n\t<head>\n\t\t<title>{title}</title>\n\t</head>\n\t<body><slot /></body>\n</html>\n`,
      "src/pages/index.astro": `---\nimport Layout from "../layouts/Layout.astro";\n---\n<Layout title="x"><h1>hi</h1></Layout>\n`,
    });
    const after = roundTrip(dir, "--devtools");
    expect(after["src/layouts/Layout.astro"]).toContain(`\t\t<script>import genclass from "@genclass/runtime/auto"; if (import.meta.env.DEV)`);
    const one = project({ "package.json": pkg({ astro: "^5" }), "src/pages/index.astro": `<html><head><title>x</title></head><body>hi</body></html>\n` });
    expect(roundTrip(one)["src/pages/index.astro"]).toContain("// genclass:inline</script></head>");
  });

  it("Angular, CRA, Remix root, React Router entry.client, webpack", () => {
    const ng = roundTrip(project({ "package.json": pkg({ "@angular/core": "^20" }), "src/main.ts": `import { bootstrapApplication } from '@angular/platform-browser';\nimport { App } from './app/app';\n\nbootstrapApplication(App).catch((err) => console.error(err));\n` }), "--devtools");
    expect(ng["src/main.ts"]).toContain(`import { isDevMode as genclassDevMode } from '@angular/core'; // genclass:init`);
    const cra = roundTrip(project({ "package.json": pkg({ "react-scripts": "5.0.1", react: "^18" }), "src/index.js": `import React from 'react';\n` }), "--devtools");
    expect(cra["src/index.js"]).toContain(`process.env.NODE_ENV === "development"`);
    const remix = roundTrip(project({ "package.json": pkg({ "@remix-run/react": "^2", vite: "^5" }), "app/root.tsx": `export default function App() { return null; }\n` }), "--devtools");
    expect(remix["app/root.tsx"]).toContain(`import.meta.env.DEV && typeof window !== "undefined"`);
    const rr = roundTrip(project({ "package.json": pkg({ "@react-router/dev": "^7" }), "app/entry.client.tsx": `import { HydratedRouter } from "react-router/dom";\n`, "app/root.tsx": "x\n" }));
    expect(rr["app/entry.client.tsx"].split("\n")[0]).toContain("@genclass/runtime/auto");
    expect(rr["app/root.tsx"]).toBe("x\n");
    const wp = roundTrip(project({ "package.json": pkg({ webpack: "^5", "html-webpack-plugin": "^5" }), "src/index.ts": `"use strict";\nconsole.log(1);\n` }));
    expect(wp["src/index.ts"].split("\n")[1]).toContain("@genclass/runtime/auto");
  });

  it("plain HTML: the script tag first in <head> (every page, defer by default), CRLF kept", () => {
    const dir = project({
      "index.html": `<!DOCTYPE html>\r\n<html>\r\n<head>\r\n  <meta charset="utf-8">\r\n  <script src="app.js"></script>\r\n</head>\r\n<body></body>\r\n</html>\r\n`,
      "about.html": `<html><head><title>About</title></head><body></body></html>`,
      "app.js": "fetch('/api');\n",
    });
    const after = roundTrip(dir, "--mode", "observe", "--cdn", "https://example.test/genclass.global.min.js", "--no-sri", "--devtools");
    expect(after["index.html"]).toContain(`<head>\r\n  <script src="https://example.test/genclass.global.min.js" defer data-mode="observe" data-devtools="local"></script> <!-- genclass:init -->\r\n  <meta charset="utf-8">`);
    expect(after["about.html"]).toContain(`<head><script src="https://example.test/genclass.global.min.js" defer data-mode="observe" data-devtools="local"></script><!-- genclass:inline --><title>`);
  });

  it("plain HTML: a <head> tag wrapped over several lines (Prettier) gets the tag after it, never above the doctype (quirks mode)", () => {
    const tag = `<script src="https://example.test/g.js" defer></script>`;
    // the closing > on the attribute's line, on a line of its own, and a wrapped head that shares its line with </head>
    const pages = {
      "a.html": `<!DOCTYPE html>\n<html lang="en">\n<head\n  prefix="og: https://ogp.me/ns#">\n  <meta charset="utf-8">\n</head>\n<body></body>\n</html>\n`,
      "b.html": `<!DOCTYPE html>\n<html lang="en">\n  <head\n    prefix="og: https://ogp.me/ns#"\n  >\n    <meta charset="utf-8" />\n  </head>\n  <body></body>\n</html>\n`,
      "c.html": `<!DOCTYPE html>\n<html><head\n  prefix="og: https://ogp.me/ns#"><title>C</title></head><body></body></html>\n`,
    };
    const after = roundTrip(project(pages), "--no-sri", "--cdn", "https://example.test/g.js");
    for (const f of Object.keys(pages)) expect(after[f].startsWith("<!DOCTYPE html>\n"), f).toBe(true);
    expect(after["a.html"]).toContain(`<head\n  prefix="og: https://ogp.me/ns#">\n  ${tag} <!-- genclass:init -->\n  <meta charset="utf-8">`);
    expect(after["b.html"]).toContain(`  >\n    ${tag} <!-- genclass:init -->\n    <meta charset="utf-8" />`);
    expect(after["c.html"]).toContain(`<head\n  prefix="og: https://ogp.me/ns#">${tag}<!-- genclass:inline --><title>C</title>`);
  });

  it("plain HTML: --sync writes the blocking tag of earlier versions; the tag with SRI keeps defer after crossorigin (issue 94)", () => {
    const sync = roundTrip(project({ "index.html": PAGE }), "--sync", "--no-sri", "--cdn", "https://example.test/g.js");
    expect(sync["index.html"]).toContain(`  <script src="https://example.test/g.js"></script> <!-- genclass:init -->`);
    const r = cli(project({ "index.html": PAGE }), "init", "--dry-run");
    expect(r.out).toMatch(/crossorigin="anonymous" defer data-watch="on"><\/script>/);
    expect(cli(project({ "index.html": PAGE }), "init", "--dry-run", "--devtools").out).toMatch(/crossorigin="anonymous" defer data-devtools="local" data-watch="on"><\/script>/);
  });

  it("remove tolerates attributes added by hand to the tag init wrote (defer, async, nonce, type), on a line or inline (issue 94)", () => {
    for (const extra of [" defer", " async", ' nonce="abc123"', ' type="text/javascript" defer']) {
      const dir = project({ "index.html": PAGE, "about.html": `<html><head><title>About</title></head><body></body></html>` });
      expect(cli(dir, "init", "--yes", "--no-install", "--sync", "--no-sri", "--cdn", "https://example.test/g.js").code).toBe(0);
      for (const f of ["index.html", "about.html"]) {
        const p = join(dir, f);
        writeFileSync(p, readFileSync(p, "utf8").replace(`src="https://example.test/g.js"`, `src="https://example.test/g.js"${extra}`));
      }
      const r = cli(dir, "remove", "--yes");
      expect(r.code).toBe(0);
      expect(readFileSync(join(dir, "index.html"), "utf8")).toBe(PAGE);
      expect(readFileSync(join(dir, "about.html"), "utf8")).toBe(`<html><head><title>About</title></head><body></body></html>`);
    }
    // an attribute added to a tag that also gained code is still an edit: nothing is removed
    const edited = project({ "index.html": PAGE });
    cli(edited, "init", "--yes", "--no-install", "--no-sri", "--cdn", "https://example.test/g.js");
    const p = join(edited, "index.html");
    writeFileSync(p, readFileSync(p, "utf8").replace(`></script> <!-- genclass:init -->`, `>console.log(1)</script> <!-- genclass:init -->`));
    const before = readFileSync(p, "utf8");
    expect(cli(edited, "remove", "--yes").out).toMatch(/edited|not a statement init writes/);
    expect(readFileSync(p, "utf8")).toBe(before);
  });

  it("a mostly static project gets one note naming the visual checks and the scan command (issue 94)", () => {
    const none = cli(project({ "index.html": PAGE, "app.js": "document.title = 'x';\n" }), "init", "--dry-run");
    expect(none.out).toContain("No fetch, XHR, WebSocket or EventSource call was found in your sources");
    expect(none.out).toContain("npx @genclass/runtime scan <url>");
    const one = cli(project({ "index.html": PAGE.replace("</head>", `  <script src="app.js"></script>\n</head>`), "app.js": "fetch('/weather');\n" }), "init", "--dry-run");
    expect(one.out).toContain("Your page has one script");
    const busy = cli(project({ "index.html": PAGE.replace("</head>", `  <script src="a.js"></script>\n  <script src="b.js"></script>\n</head>`), "a.js": "fetch('/a');\n", "b.js": "new WebSocket('wss://x');\n" }), "init", "--dry-run");
    expect(busy.out).not.toContain("little to find");
    const vite = cli(project({ "package.json": pkg({ vite: "^7", axios: "^1" }), "index.html": VITE_HTML.replace("main.tsx", "main.js"), "src/main.js": "console.log(1);\n" }), "init", "--dry-run");
    expect(vite.out).not.toContain("little to find");
    const viteFetch = cli(project({ "package.json": pkg({ vite: "^7" }), "index.html": VITE_HTML.replace("main.tsx", "main.js"), "src/main.js": "await fetch('/api');\n" }), "init", "--dry-run");
    expect(viteFetch.out).not.toContain("little to find");
  });

  it("leaves a hand-written setup alone and keeps user edits outside the markers on remove", () => {
    const manual = project({ "package.json": pkg({ vite: "^7" }), "index.html": VITE_HTML.replace("main.tsx", "main.ts"), "src/main.ts": `import { GenClass } from "@genclass/runtime";\nGenClass.init();\n` });
    const r = cli(manual, "init", "--yes", "--no-install");
    expect(r.code).toBe(0);
    expect(r.out).toContain("already imported");
    const dir = project({ "package.json": pkg({ "@sveltejs/kit": "^2" }), "src/routes/+page.svelte": "x\n" });
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
    const f = join(dir, "src/hooks.client.js");
    writeFileSync(f, readFileSync(f, "utf8") + `export const handleError = () => {};\n`);
    expect(cli(dir, "remove", "--yes").code).toBe(0);
    expect(readFileSync(f, "utf8")).toBe(`export const handleError = () => {};\n`);
  });

  it("never edits a file outside the project, or behind a link that leads out of it (remove could not find it there)", () => {
    const viteApp = (html: string) => ({ "package.json": pkg({ vue: "^3", vite: "^7" }), "index.html": VITE_HTML.replace(`/src/main.tsx`, html) });
    // src is a symlink to a folder next to the project
    const parent = mkdtempSync(join(tmpdir(), "gc-link-"));
    roots.push(parent);
    mkdirSync(join(parent, "realsrc"));
    writeFileSync(join(parent, "realsrc", "main.js"), VITE_MAIN);
    const linked = join(parent, "app");
    mkdirSync(linked);
    for (const [f, t] of Object.entries(viteApp("/src/main.js"))) writeFileSync(join(linked, f), t);
    symlinkSync(join("..", "realsrc"), join(linked, "src"));
    // index.html's module script points out of the project
    mkdirSync(join(parent, "shared"));
    writeFileSync(join(parent, "shared", "main.js"), VITE_MAIN);
    const outside = join(parent, "out-app");
    mkdirSync(outside);
    for (const [f, t] of Object.entries(viteApp("../shared/main.js"))) writeFileSync(join(outside, f), t);
    for (const [dir, file] of [[linked, "realsrc/main.js"], [outside, "shared/main.js"]]) {
      const r = cli(dir, "init", "--yes", "--no-install", "--no-token");
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("outside this folder, or a link that leads out of it");
      expect(readFileSync(join(parent, file), "utf8")).toBe(VITE_MAIN);
    }
    // a project folder that is itself reached through a symlink is fine
    const real = project({ ...viteApp("/src/main.js"), "src/main.js": VITE_MAIN });
    const alias = join(parent, "alias");
    symlinkSync(real, alias);
    const after = roundTrip(alias, "--no-token");
    expect(after[join("src", "main.js")].split("\n")[0]).toBe(`import "@genclass/runtime/auto"; // genclass:init`);
  });

  it("a link that stays inside the project is fine: init edits the file it leads to, and remove takes that out and the package too", () => {
    // 404.html is a link to index.html (a static host's fallback page)
    const html = `<!doctype html>\n<html>\n<head>\n  <title>A</title>\n</head>\n<body></body>\n</html>\n`;
    const site = project({ "index.html": html });
    symlinkSync("index.html", join(site, "404.html"));
    const first = cli(site, "init", "--yes", "--no-sri", "--no-token", "--cdn", "https://example.test/g.js");
    expect(first.code, first.out).toBe(0);
    expect(readFileSync(join(site, "index.html"), "utf8").match(/example\.test\/g\.js/g)).toHaveLength(1);
    expect(cli(site, "remove", "--yes").code).toBe(0);
    expect(readFileSync(join(site, "index.html"), "utf8")).toBe(html);
    // src is a link to web/src
    const app = project({ "package.json": pkg({ vue: "^3", vite: "^7", "@genclass/runtime": "^1.0.0" }), "index.html": VITE_HTML.replace("/src/main.tsx", "/src/main.js"), "web/src/main.js": VITE_MAIN });
    symlinkSync(join("web", "src"), join(app, "src"));
    const r = cli(app, "init", "--yes", "--no-install", "--no-token");
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(app, "web/src/main.js"), "utf8")).toContain("genclass:init");
    const gone = cli(app, "remove", "--dry-run");
    expect(gone.out).not.toContain("stays installed");
    expect(cli(app, "remove", "--yes", "--no-install").code).toBe(0);
    expect(readFileSync(join(app, "web/src/main.js"), "utf8")).toBe(VITE_MAIN);
  });

  it("remove keeps the runtime while the entry an earlier init edited outside the project, or through a symlink, still imports it", () => {
    const parent = mkdtempSync(join(tmpdir(), "gc-link-"));
    roots.push(parent);
    const viteApp = (html: string) => ({ "package.json": pkg({ vue: "^3", vite: "^7", "@genclass/runtime": "^0.3.0" }), "index.html": VITE_HTML.replace(`/src/main.tsx`, html) });
    // what init of 0.3.0 wrote there, before it refused such entries
    const edited = `import "@genclass/runtime/auto"; // genclass:init\n` + VITE_MAIN;
    mkdirSync(join(parent, "realsrc"));
    writeFileSync(join(parent, "realsrc", "main.js"), edited);
    const linked = join(parent, "app");
    mkdirSync(linked);
    for (const [f, t] of Object.entries(viteApp("/src/main.js"))) writeFileSync(join(linked, f), t);
    symlinkSync(join("..", "realsrc"), join(linked, "src"));
    mkdirSync(join(parent, "shared"));
    writeFileSync(join(parent, "shared", "main.js"), edited);
    const outside = join(parent, "out-app");
    mkdirSync(outside);
    for (const [f, t] of Object.entries(viteApp("../shared/main.js"))) writeFileSync(join(outside, f), t);
    for (const [dir, file] of [[linked, "src/main.js"], [outside, "../shared/main.js"]]) {
      const r = cli(dir, "remove", "--dry-run");
      expect(r.code, r.out).toBe(0);
      expect(r.out, dir).not.toContain("npm uninstall");
      expect(r.out).toContain(`@genclass/runtime stays installed: still imported in ${file}`);
    }
  });

  it("explains what to do when it cannot recognise the project", () => {
    const dir = project({ "README.md": "hi\n" });
    const r = cli(dir, "init", "--yes", "--no-install");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`import "@genclass/runtime/auto";`);
  });
});

function snapshotOf(dir: string, f: string): string {
  return readFileSync(join(dir, f), "utf8");
}

describe("edit helpers", () => {
  it("topOffset skips shebang, directives and pragma comments only", () => {
    expect(topOffset(`#!/usr/bin/env node\n"use strict";\nx;\n`)).toBe(`#!/usr/bin/env node\n"use strict";\n`.length);
    expect(topOffset(`/** @jsxImportSource preact */\nimport x from "y";\n`)).toBe(`/** @jsxImportSource preact */\n`.length);
    expect(topOffset(`/* license */\nimport x from "y";\n`)).toBe(0);
    expect(insertTop(`'use client'\nexport {}\n`, ["a // genclass:init"])).toBe(`'use client'\na // genclass:init\nexport {}\n`);
  });
  it("appendEnd / removeMarked restore files with and without a final newline, and CRLF", () => {
    const top = `import genclass from "@genclass/runtime/auto"; // genclass:init`;
    const dev = `if (import.meta.env.DEV) import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass)); // genclass:init`;
    for (const t of ["a\nb\n", "a\nb", "a\r\nb\r\n", "a\r\nb", ""]) {
      const added = appendEnd(insertTop(t, [top]), [dev]);
      expect(removeMarked(added)).toBe(t);
    }
  });
  it("removeMarked drops blocks and inline forms", () => {
    expect(removeMarked(`// genclass:init start: x\nimport genclass from "@genclass/runtime/auto";\n\nexport default defineNuxtPlugin(() => {});\n// genclass:init end\nkeep\n`)).toBe(`keep\n`);
    expect(removeMarked(`<body><GenClassInit />{/* genclass:inline */}{children}</body>\n`)).toBe(`<body>{children}</body>\n`);
  });
  it("codeStyle and bodyTagEnd", () => {
    expect(codeStyle(`import a from 'a'\nimport b from 'b'\n`)).toEqual({ q: "'", semi: "" });
    expect(codeStyle(``)).toEqual({ q: '"', semi: ";" });
    const t = `<body className={a > b ? "x" : "y"}>{children}</body>`;
    expect(t.slice(0, bodyTagEnd(t))).toBe(`<body className={a > b ? "x" : "y"}>`);
  });
});

describe("page config", () => {
  it("parses meta content and data attributes", () => {
    expect(parsePairs("mode=observe, devtools; model=off")).toEqual({ mode: "observe", devtools: "", model: "off" });
    expect(fromPairs(parsePairs("mode=heal devtools=local model=/m/ ort=/ort/ device=wasm"))).toEqual({ mode: "heal", devtools: "local", model: { baseUrl: "/m/", ortWasmPaths: "/ort/", device: "wasm" } });
    expect(fromPairs({ model: "off", mode: "bogus" })).toEqual({ model: false });
    expect(fromDataset({ mode: "observe", devtools: "", manual: "", base: "/x/", ortWasmPaths: "/o/" })).toEqual({ mode: "observe", devtools: true, model: { ortWasmPaths: "/o/" } });
    expect(fromDataset({ devtools: "bottom-left" })).toEqual({ devtools: { position: "bottom-left" } });
    expect(mergeConfig({ model: { baseUrl: "/a/" } }, { model: { device: "wasm" } }, { mode: "observe" })).toEqual({ model: { baseUrl: "/a/", device: "wasm" }, mode: "observe" });
    expect(mergeConfig({ model: { baseUrl: "/a/" } }, { model: false })).toEqual({ model: false });
    const doc = { querySelectorAll: () => [{ getAttribute: () => "mode=observe" }, { getAttribute: () => "devtools" }] };
    expect(readMetaConfig(doc)).toEqual({ mode: "observe", devtools: true });
  });
  it("meta tags: only under <head>; model and ORT URLs from a meta tag must be same-origin (THREAT-MODEL T8)", () => {
    const tag = (content: string) => ({ getAttribute: () => content });
    const loc = { href: "https://shop.example/p", origin: "https://shop.example" };
    const warns: string[] = [];
    const doc = {
      head: { querySelectorAll: () => [tag("mode=guard, model=https://evil.example/m/, ort=//evil.example/ort/")] },
      querySelectorAll: () => [tag("mode=heal"), tag("mode=guard, model=https://evil.example/m/")],
    };
    expect(readMetaConfig(doc, { location: loc, warn: (m) => warns.push(m) })).toEqual({ mode: "guard" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("evil.example");
    // a meta tag outside <head> (injected into the body) is not read
    expect(readMetaConfig({ head: { querySelectorAll: () => [] }, querySelectorAll: () => [tag("mode=heal")] }, { location: loc })).toEqual({});
    // same-origin model and ORT URLs stay, with no warning
    const ok: string[] = [];
    expect(readMetaConfig({ head: { querySelectorAll: () => [tag("model=/genclass-model/, ort=https://shop.example/ort/, device=wasm")] } }, { location: loc, warn: (m) => ok.push(m) })).toEqual({
      model: { baseUrl: "/genclass-model/", ortWasmPaths: "https://shop.example/ort/", device: "wasm" },
    });
    expect(ok).toEqual([]);
    // a cross-origin model next to other model keys keeps the other keys
    expect(readMetaConfig({ head: { querySelectorAll: () => [tag("model=https://evil.example/m/, device=wasm")] } }, { location: loc })).toEqual({ model: { device: "wasm" } });
    expect(sameOriginUrl("/m/", null)).toBe(true);
    expect(sameOriginUrl("models/", { href: "https://shop.example/" })).toBe(true);
    expect(sameOriginUrl("https://shop.example/m/", { href: "https://shop.example/a" })).toBe(true);
    expect(sameOriginUrl("https://cdn.jsdelivr.net/npm/x/", { href: "https://shop.example/" })).toBe(false);
    expect(sameOriginUrl("//cdn.example/x", { href: "https://shop.example/" })).toBe(false);
    expect(sameOriginUrl("https://cdn.example/x", null)).toBe(false);
  });
  it("devtools=local only on development hosts; kill switch", () => {
    expect(isLocalHost({ hostname: "localhost" })).toBe(true);
    expect(isLocalHost({ hostname: "app.localhost" })).toBe(true);
    expect(isLocalHost({ hostname: "127.0.0.1" })).toBe(true);
    expect(isLocalHost({ hostname: "example.com" })).toBe(false);
    expect(isLocalHost({ protocol: "file:", hostname: "" })).toBe(true);
    expect(devtoolsOptions("local", { hostname: "example.com" })).toBeNull();
    expect(devtoolsOptions("local", { hostname: "localhost" })).toEqual({});
    expect(devtoolsOptions(true, { hostname: "example.com" })).toEqual({});
    expect(isKilled({ location: { search: "?genclass=off" } })).toBe(true);
    expect(isKilled({ location: { search: "?genclass=observe" } })).toBe(false);
    expect(isKilled({ localStorage: { getItem: () => "OFF" } })).toBe(true);
  });
  it("assetBase pins jsDelivr/unpkg URLs to the script's version, else uses its directory", () => {
    const v = "0.0.0"; // __GENCLASS_VERSION__ is only defined in the built file
    expect(assetBase("https://cdn.jsdelivr.net/npm/@genclass/runtime")).toBe(`https://cdn.jsdelivr.net/npm/@genclass/runtime@${v}/dist/`);
    expect(assetBase("https://cdn.jsdelivr.net/npm/@genclass/runtime@latest/dist/genclass.global.min.js")).toBe(`https://cdn.jsdelivr.net/npm/@genclass/runtime@${v}/dist/`);
    expect(assetBase("https://unpkg.com/@genclass/runtime@0.1/dist/genclass.global.js")).toBe(`https://unpkg.com/@genclass/runtime@${v}/dist/`);
    expect(assetBase("https://static.example.com/js/genclass/genclass.global.min.js")).toBe("https://static.example.com/js/genclass/");
    expect(assetBase("https://cdn.jsdelivr.net/npm/@genclass/runtime-model@0.1.0/x.js")).toBe("https://cdn.jsdelivr.net/npm/@genclass/runtime-model@0.1.0/");
    expect(assetBase(null)).toBe(`https://cdn.jsdelivr.net/npm/@genclass/runtime@${v}/dist/`);
  });
});

const VITE_MAIN = `import { createApp } from "vue";\nimport App from "./App.vue";\n\ncreateApp(App).mount("#app");\n`;
const viteVue = () => project({ "package.json": pkg({ vue: "^3", vite: "^7" }), "index.html": VITE_HTML.replace("main.tsx", "main.js"), "src/main.js": VITE_MAIN });
const PAGE = `<!doctype html>\n<html>\n<head>\n  <title>x</title>\n</head>\n<body></body>\n</html>\n`;

describe("modes: observe is the default; --mode guard / heal install those modes", () => {
  it("init without --mode writes the plain /auto import (observe) and says so", () => {
    const dir = viteVue();
    const r = cli(dir, "init", "--yes", "--no-install", "--no-devtools");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/Mode\s+observe \(default/);
    expect(readFileSync(join(dir, "src/main.js"), "utf8").split("\n")[0]).toBe(`import "@genclass/runtime/auto"; // genclass:init`);
  });

  it("--mode guard / heal write /auto/guard, /auto/heal and data-mode on the script tag", () => {
    for (const mode of ["guard", "heal"]) {
      const after = roundTrip(viteVue(), "--mode", mode);
      expect(after["src/main.js"].split("\n")[0]).toBe(`import "@genclass/runtime/auto/${mode}"; // genclass:init`);
      const html = roundTrip(project({ "index.html": PAGE }), "--mode", mode, "--no-sri");
      expect(html["index.html"]).toContain(` data-mode="${mode}"></script> <!-- genclass:init -->`);
      // the mode goes before an opted-in data-devtools, as init has always written it
      const dev = roundTrip(project({ "index.html": PAGE }), "--mode", mode, "--no-sri", "--devtools");
      expect(dev["index.html"]).toContain(` data-mode="${mode}" data-devtools="local"></script> <!-- genclass:init -->`);
    }
    const plain = roundTrip(project({ "index.html": PAGE }), "--no-sri");
    expect(plain["index.html"]).not.toContain("data-mode");
  });

  it("the default script URL is pinned to package.json's version", () => {
    const r = cli(project({ "index.html": PAGE }), "init", "--dry-run");
    expect(r.out).toContain(`https://cdn.jsdelivr.net/npm/@genclass/runtime@${PKG_JSON.version}/dist/genclass.global.min.js`);
  });

  it("fetch-model's default --from is the runtime's default model directory (npm via jsDelivr), not a GitHub release", () => {
    const src = readFileSync(BIN, "utf8");
    expect(src.match(/^const DEFAULT_FROM = "([^"]+)";$/m)?.[1]).toBe(DEFAULT_MODEL_BASE_URL);
    expect(DEFAULT_MODEL_BASE_URL).toBe("https://cdn.jsdelivr.net/npm/@genclass/runtime-model@0.2.0/files/");
    const r = cli(project({}), "--help");
    expect(r.code).toBe(0);
    expect(r.out).toContain(DEFAULT_MODEL_BASE_URL);
    expect(r.out).not.toContain("releases/download");
  });

  it("USAGE documents observe as the default", () => {
    const r = cli(project({}), "init", "--help");
    expect(r.out).toContain("observe (default");
    expect(r.out).not.toContain("guard (default)");
  });

  it("init again with another --mode switches the marked import in place; the same mode changes nothing", () => {
    const dir = viteVue();
    const before = snapshot(dir);
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
    const main = () => readFileSync(join(dir, "src/main.js"), "utf8");
    const plainObserve = main();
    expect(cli(dir, "init", "--yes", "--no-install", "--mode", "observe").out).toContain("Nothing to do");
    expect(main()).toBe(plainObserve);
    const g = cli(dir, "init", "--yes", "--no-install", "--mode", "guard");
    expect(g.code, g.out).toBe(0);
    expect(g.out).not.toContain("Nothing to do");
    expect(main().split("\n")[0]).toBe(`import "@genclass/runtime/auto/guard"; // genclass:init`);
    expect(main().replace("/auto/guard", "/auto")).toBe(plainObserve);
    expect(cli(dir, "init", "--yes", "--no-install", "--mode", "guard").out).toContain("Nothing to do");
    // a dry run shows the switch and writes nothing
    expect(cli(dir, "init", "--dry-run", "--no-install", "--mode", "heal").out).toContain("auto/heal");
    expect(main()).toContain("/auto/guard");
    expect(cli(dir, "init", "--yes", "--no-install", "--mode", "heal").code).toBe(0);
    expect(main()).toContain(`"@genclass/runtime/auto/heal"`);
    expect(cli(dir, "remove", "--yes").code).toBe(0);
    expect(snapshot(dir)).toEqual(before);

    const site = project({ "index.html": PAGE });
    expect(cli(site, "init", "--yes", "--no-sri", "--devtools").code).toBe(0);
    expect(cli(site, "init", "--yes", "--mode", "heal").code).toBe(0);
    expect(readFileSync(join(site, "index.html"), "utf8")).toContain(`data-mode="heal" data-devtools="local"></script> <!-- genclass:init -->`);
    expect(cli(site, "remove", "--yes").code).toBe(0);
    expect(readFileSync(join(site, "index.html"), "utf8")).toBe(PAGE);
  });

  it("a later GenClass.init({ mode }) that cannot apply says so once (it used to be ignored silently)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const rt = GenClass.init({ model: false, report: "silent" });
      expect(rt.mode).toBe("observe");
      expect(GenClass.init({ mode: "guard" })).toBe(rt);
      expect(GenClass.init({ mode: "guard" })).toBe(rt);
      expect(GenClass.init({ mode: "observe" })).toBe(rt);
      expect(GenClass.init()).toBe(rt);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/Already running in observe mode.*setMode\("guard"\).*init --mode guard/);
    } finally {
      GenClass.destroy();
      warn.mockRestore();
    }
  });

  it("switchMode only touches code inside init's markers", () => {
    const t = `import "@genclass/runtime/auto"; // genclass:init\nimport rt from "@genclass/runtime/auto/heal";\n`;
    expect(switchMode(t, "guard")).toBe(`import "@genclass/runtime/auto/guard"; // genclass:init\nimport rt from "@genclass/runtime/auto/heal";\n`);
    expect(switchMode(t, "observe")).toBe(t);
    expect(switchMode(`<head><script src="x.js" data-mode="guard"></script><!-- genclass:inline --></head>`, "heal")).toBe(`<head><script src="x.js" data-mode="heal"></script><!-- genclass:inline --></head>`);
  });
});

describe("the devtools overlay is opt-in (owner, 2026-11-16: nothing init sets up is drawn on a page)", () => {
  const apps: Record<string, Record<string, string>> = {
    vite: { "package.json": pkg({ react: "^19", vite: "^7" }), "index.html": VITE_HTML, "src/main.tsx": `console.log(1);\n` },
    next16: { "package.json": pkg({ next: "16.0.0", react: "^19" }), "node_modules/next/package.json": JSON.stringify({ name: "next", version: "16.0.1" }), "app/page.tsx": `export default function P() { return null; }\n` },
    next15layout: { "package.json": pkg({ next: "15.1.0" }), "app/layout.tsx": `export default function L({ children }) {\n  return (\n    <html>\n      <body>{children}</body>\n    </html>\n  );\n}\n` },
    next14pages: { "package.json": pkg({ next: "14.2.0" }), "pages/index.js": `export default function Home() { return null; }\n` },
    sveltekit: { "package.json": pkg({ "@sveltejs/kit": "^2" }), "src/routes/+page.svelte": "<h1>hi</h1>\n" },
    nuxt: { "package.json": pkg({ nuxt: "^4.0.0" }), "app/app.vue": "<template><div/></template>\n" },
    astro: { "package.json": pkg({ astro: "^5" }), "src/layouts/Layout.astro": `<html>\n\t<head>\n\t\t<title>x</title>\n\t</head>\n\t<body><slot /></body>\n</html>\n` },
    angular: { "package.json": pkg({ "@angular/core": "^20" }), "src/main.ts": `bootstrapApplication(App);\n` },
    cra: { "package.json": pkg({ "react-scripts": "5.0.1", react: "^18" }), "src/index.js": `import React from 'react';\n` },
    remix: { "package.json": pkg({ "@remix-run/react": "^2", vite: "^5" }), "app/root.tsx": `export default function App() { return null; }\n` },
    webpack: { "package.json": pkg({ webpack: "^5", "html-webpack-plugin": "^5" }), "src/index.ts": `console.log(1);\n` },
    html: { "index.html": PAGE },
  };

  it("init without --devtools writes nothing that loads the overlay, in every kind of project; --no-devtools changes nothing", () => {
    for (const [name, files] of Object.entries(apps)) {
      const dir = project(files);
      const r = cli(dir, "init", "--yes", "--no-install", "--no-sri");
      expect(r.code, `${name}: ${r.out}`).toBe(0);
      const after = snapshot(dir);
      expect(after, name).not.toEqual(snapshot(project(files)));
      for (const [file, text] of Object.entries(after)) expect(text, `${name}: ${file}`).not.toMatch(/devtools|mountDevtools/);
      expect(r.out, name).not.toContain("An overlay at the bottom right");
      // the opt-out of 0.3.0-beta.6 and earlier is still accepted (the genclass command passes it) and writes the same
      const old = project(files);
      expect(cli(old, "init", "--yes", "--no-install", "--no-sri", "--no-devtools").code, name).toBe(0);
      expect(snapshot(old), name).toEqual(after);
    }
  });

  it("--devtools adds the dev-only overlay and says where it shows", () => {
    const dir = project(apps.vite);
    const r = cli(dir, "init", "--yes", "--no-install", "--devtools");
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(dir, "src/main.tsx"), "utf8")).toContain(`if (import.meta.env.DEV) import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass)); // genclass:init`);
    expect(r.out).toContain("An overlay at the bottom right of dev pages");
  });

  it("init again on a setup that still loads the overlay says how to take it out and changes nothing; that advice leaves a setup remove takes out", () => {
    for (const name of ["vite", "nuxt"]) {
      const dir = project(apps[name]);
      const before = snapshot(dir);
      expect(cli(dir, "init", "--yes", "--no-install", "--devtools").code, name).toBe(0);
      const withOverlay = snapshot(dir);
      const file = name === "vite" ? "src/main.tsx" : "app/plugins/genclass.client.js";
      const r = cli(dir, "init", "--yes", "--no-install");
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(new RegExp(`Overlay\\s+${file.replace(/[./]/g, "\\$&")} still draws the devtools overlay on dev pages`));
      expect(r.out).toContain("delete the statement that imports @genclass/runtime/devtools");
      expect(snapshot(dir)).toEqual(withOverlay);
      expect(cli(dir, "init", "--yes", "--no-install", "--devtools").out).not.toContain("still draws");
      // the advice: delete that one statement. What is left is init's own, so remove still gives the files back
      const f = join(dir, file);
      writeFileSync(f, readFileSync(f, "utf8").split("\n").filter((l) => !l.includes("@genclass/runtime/devtools")).join("\n"));
      expect(cli(dir, "init", "--yes", "--no-install").out).not.toContain("still draws");
      const rm = cli(dir, "remove", "--yes");
      expect(rm.code, rm.out).toBe(0);
      expect(snapshot(dir)).toEqual(before);
    }
    const site = project({ "index.html": PAGE });
    expect(cli(site, "init", "--yes", "--no-sri", "--devtools").code).toBe(0);
    const h = cli(site, "init", "--yes");
    expect(h.out).toContain("index.html still draws the devtools overlay on dev pages");
    expect(h.out).toContain(`delete data-devtools="local" from its script tag`);
    writeFileSync(join(site, "index.html"), readFileSync(join(site, "index.html"), "utf8").replace(` data-devtools="local"`, ""));
    expect(cli(site, "init", "--yes").out).not.toContain("still draws");
    expect(cli(site, "remove", "--yes").code).toBe(0);
    expect(readFileSync(join(site, "index.html"), "utf8")).toBe(PAGE);
  });

  it("help names --devtools, and the hand-install help shows a tag without data-devtools", () => {
    const help = cli(project({}), "init", "--help").out;
    expect(help).toContain("--devtools");
    expect(help).toContain("It draws nothing on your pages unless you pass --devtools.");
    const manual = cli(project({ "package.json": pkg({}) }), "init", "--yes", "--no-install");
    expect(manual.out).toContain("one tag first in <head>");
    expect(manual.out).not.toContain("data-devtools");
  });
});

describe("remove after a formatter rewrapped init's lines", () => {
  it("takes out a Prettier-wrapped devtools statement whole (byte for byte)", () => {
    const dir = viteVue();
    const before = snapshot(dir);
    expect(cli(dir, "init", "--yes", "--no-install", "--devtools").code).toBe(0);
    const f = join(dir, "src/main.js");
    const added = readFileSync(f, "utf8");
    const wrapped = added.replace(
      `if (import.meta.env.DEV) import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass)); // genclass:init`,
      `if (import.meta.env.DEV)\n  import("@genclass/runtime/devtools").then((d) =>\n    d.mountDevtools(genclass),\n  ); // genclass:init`,
    );
    expect(wrapped).not.toBe(added);
    writeFileSync(f, wrapped);
    const r = cli(dir, "remove", "--yes");
    expect(r.code, r.out).toBe(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it("handles wrapped imports, single quotes, no semicolons and arrowParens: avoid", () => {
    const t = `import genclass from '@genclass/runtime/auto' // genclass:init\nimport {\n  isDevMode as genclassDevMode,\n} from '@angular/core' // genclass:init\nbootstrap()\nif (genclassDevMode())\n  import('@genclass/runtime/devtools').then(d => d.mountDevtools(genclass)) // genclass:init\n`;
    expect(planRemoval(t)).toEqual({ text: `bootstrap()\n`, problems: [] });
  });

  it("an ESLint curly fix (braces), alone or then wrapped by Prettier", () => {
    const one = `x();\nif (import.meta.env.DEV) { import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass)); } // genclass:init\n`;
    expect(planRemoval(one)).toEqual({ text: `x();\n`, problems: [] });
    const wrapped = `x();\nif (import.meta.env.DEV) {\n  import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass));\n} // genclass:init\ny();\n`;
    expect(planRemoval(wrapped)).toEqual({ text: `x();\ny();\n`, problems: [] });
  });

  it("an inline form a formatter split onto lines of its own leaves no blank line behind", () => {
    const jsx = `      <body className="a">\n        <GenClassInit />\n        {/* genclass:inline */}\n        {children}\n      </body>\n`;
    expect(planRemoval(jsx)).toEqual({ text: `      <body className="a">\n        {children}\n      </body>\n`, problems: [] });
    const html = `<html>\n  <head>\n    <script\n      src="https://x.test/genclass.global.min.js"\n      data-devtools="local"\n    ></script>\n    <!-- genclass:inline -->\n    <title>One</title>\n  </head>\n</html>\n`;
    expect(planRemoval(html)).toEqual({ text: `<html>\n  <head>\n    <title>One</title>\n  </head>\n</html>\n`, problems: [] });
    // still on a line with other code: only the element goes
    expect(planRemoval(`<head><script src="x.js"></script><!-- genclass:inline --><title>a</title></head>`).text).toBe(`<head><title>a</title></head>`);
  });

  it("a multi-line script tag whose marker comment moved to its own line", () => {
    const t = `<head>\n  <script\n    src="https://x.test/genclass.global.min.js"\n    data-devtools="local"\n  ></script>\n  <!-- genclass:init -->\n  <title>x</title>\n</head>\n`;
    expect(planRemoval(t)).toEqual({ text: `<head>\n  <title>x</title>\n</head>\n`, problems: [] });
  });
});

describe("remove never deletes code init did not write", () => {
  it("refuses (and changes nothing) when code was added inside a file init created", () => {
    const dir = project({ "package.json": pkg({ "@sveltejs/kit": "^2" }), "src/routes/+page.svelte": "x\n" });
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
    const f = join(dir, "src/hooks.client.js");
    const edited = readFileSync(f, "utf8").replace(`import "@genclass/runtime/auto";\n`, `import "@genclass/runtime/auto";\nexport const handleError = () => {};\n`);
    expect(edited).not.toBe(readFileSync(f, "utf8"));
    writeFileSync(f, edited);
    const snap = snapshot(dir);
    const r = cli(dir, "remove", "--yes");
    expect(r.code).toBe(1);
    expect(r.out).toContain("Not removing anything");
    expect(r.out).toContain("src/hooks.client.js:1");
    expect(snapshot(dir)).toEqual(snap);
  });

  it("refuses when a block's end marker is gone, or a marked line is not init's", () => {
    const lost = project({ "package.json": pkg({ "@sveltejs/kit": "^2" }), "src/routes/+page.svelte": "x\n" });
    expect(cli(lost, "init", "--yes", "--no-install").code).toBe(0);
    const f = join(lost, "src/hooks.client.js");
    writeFileSync(f, readFileSync(f, "utf8").replace(/\/\/ genclass:init end\n/, "") + `export const handleError = () => {};\n`);
    const snap = snapshot(lost);
    const r = cli(lost, "remove", "--yes");
    expect(r.code).toBe(1);
    expect(r.out).toContain("without its");
    expect(snapshot(lost)).toEqual(snap);

    const mention = project({ "package.json": pkg({ vite: "^7" }), "index.html": VITE_HTML.replace("main.tsx", "main.js"), "src/main.js": `start(); // genclass:init is documented in the README\n` });
    const r2 = cli(mention, "remove", "--yes");
    expect(r2.code).toBe(1);
    expect(readFileSync(join(mention, "src/main.js"), "utf8")).toBe(`start(); // genclass:init is documented in the README\n`);
    expect(planRemoval(`// genclass:init end\nx();\n`).problems).toHaveLength(1);
  });

  it("keeps code added after the block of a file init created (the file stays, holding only that code)", () => {
    const dir = project({ "package.json": pkg({ "@sveltejs/kit": "^2" }), "src/routes/+page.svelte": "x\n" });
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
    const f = join(dir, "src/hooks.client.js");
    writeFileSync(f, readFileSync(f, "utf8") + `export const handleError = () => {};\n`);
    const r = cli(dir, "remove", "--yes");
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(f, "utf8")).toBe(`export const handleError = () => {};\n`);
  });

  it("an edited inline <script> (Astro), a comment added in a block or a same-line statement is a problem, never deleted", () => {
    const astro = `<head><title>x</title><script>import genclass from "@genclass/runtime/auto"; track(); // genclass:inline</script></head>\n`;
    const a = planRemoval(astro);
    expect(a.text).toBe(astro);
    expect(a.problems).toEqual([{ line: 1, reason: expect.stringContaining("edited") }]);
    const ok = `<head><title>x</title><script>import genclass from "@genclass/runtime/auto"; if (import.meta.env.DEV) import("@genclass/runtime/devtools").then((d) => d.mountDevtools(genclass)); // genclass:inline</script></head>\n`;
    expect(planRemoval(ok)).toEqual({ text: `<head><title>x</title></head>\n`, problems: [] });
    const block = `// genclass:init start: x\n// GenClass: our team's note\nimport genclass from "@genclass/runtime/auto";\n// genclass:init end\n`;
    expect(planRemoval(block).text).toBe(block);
    expect(planRemoval(block).problems).toHaveLength(1);
    for (const line of [`foo(); import "@genclass/runtime/auto"; // genclass:init\n`, `const x = foo(\n  import("@genclass/runtime/auto"), // genclass:init\n);\n`]) {
      expect(planRemoval(line).text).toBe(line);
      expect(planRemoval(line).problems).toHaveLength(1);
    }
  });
});

describe("remove keeps the package while anything still imports it", () => {
  it("looks in dot-folders and other skipped folders (read-only) before uninstalling", () => {
    const files = {
      "package.json": pkg({ vue: "^3", vite: "^7", "@genclass/runtime": "^0.1.0" }),
      "index.html": VITE_HTML.replace("main.tsx", "main.js"),
      "src/main.js": VITE_MAIN,
    };
    const clean = project(files);
    expect(cli(clean, "init", "--yes", "--no-install").code).toBe(0);
    const r1 = cli(clean, "remove", "--dry-run");
    expect(r1.out).toContain("Uninstall");
    for (const extra of [".storybook/preview.ts", "tmp/demo.ts", "build/check.mjs"]) {
      const dir = project({ ...files, [extra]: `import { GenClass } from "@genclass/runtime";\nGenClass.init();\n` });
      expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
      const r = cli(dir, "remove", "--dry-run");
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain("Uninstall");
      expect(r.out).toContain(`stays installed: still imported in ${extra}`);
      expect(readFileSync(join(dir, extra), "utf8")).toContain("@genclass/runtime");
    }
  });

  it("keeps it while another GenClass package needs it beside it (@genclass/playwright's fixture, a peer dependency)", () => {
    const files = {
      "package.json": pkg({ vue: "^3", vite: "^7", "@genclass/runtime": "^0.3.0" }, { devDependencies: { "@genclass/playwright": "^0.1.0", "@playwright/test": "^1.50.0" } }),
      "index.html": VITE_HTML.replace("main.tsx", "main.js"),
      "src/main.js": VITE_MAIN,
      "tests/home.spec.ts": `import { test, expect } from "@genclass/playwright/fixture";\ntest("home", async ({ page }) => { await page.goto("/"); });\n`,
      "playwright.config.ts": `import { defineConfig } from "@playwright/test";\nexport default defineConfig({ reporter: [["list"], ["@genclass/playwright/reporter"]] });\n`,
    };
    const dir = project(files);
    expect(cli(dir, "init", "--yes", "--no-install", "--no-token").code).toBe(0);
    const r = cli(dir, "remove", "--dry-run");
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("Uninstall");
    expect(r.out).not.toContain("npm uninstall");
    expect(r.out).toContain("@genclass/runtime stays installed: @genclass/playwright needs it");
    // remove still takes init's lines out
    expect(cli(dir, "remove", "--yes", "--no-install").code).toBe(0);
    expect(readFileSync(join(dir, "src/main.js"), "utf8")).toBe(VITE_MAIN);
    // any other @genclass package whose installed package.json names the runtime as a peer counts the same way
    const other = project({
      ...files,
      "package.json": pkg({ vue: "^3", vite: "^7", "@genclass/runtime": "^0.3.0", "@genclass/widget": "^1.0.0" }),
      "node_modules/@genclass/widget/package.json": JSON.stringify({ name: "@genclass/widget", peerDependencies: { "@genclass/runtime": ">=0.3.0" } }),
      "tests/home.spec.ts": "",
      "playwright.config.ts": "",
    });
    expect(cli(other, "init", "--yes", "--no-install", "--no-token").code).toBe(0);
    expect(cli(other, "remove", "--dry-run").out).toContain("@genclass/runtime stays installed: @genclass/widget needs it");
  });

  it("does not count the app's own build output (a content-hashed or minified bundle) as an import", () => {
    const bundle = `var e="@genclass/runtime";${"x".repeat(6000)}\n`;
    for (const out of ["dist/assets/index-BxK3a9Qz.js", "build/static/js/main.4f9a1c2e.js", "dist/app.js"]) {
      const dir = project({
        "package.json": pkg({ vue: "^3", vite: "^7", "@genclass/runtime": "^0.1.0" }),
        "index.html": VITE_HTML.replace("main.tsx", "main.js"),
        "src/main.js": VITE_MAIN,
        [out]: out === "dist/app.js" ? bundle : `import{GenClass as t}from"@genclass/runtime";t.init();\n`,
      });
      expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
      const r = cli(dir, "remove", "--dry-run");
      expect(r.code, r.out).toBe(0);
      expect(r.out, out).toContain("Uninstall");
      expect(r.out, out).not.toContain("still imported");
    }
  });
});

describe("init only edits browser apps", () => {
  it("refuses a Node server or a library that merely lists a bundler", () => {
    const server = project({ "package.json": pkg({ express: "^5" }, { devDependencies: { esbuild: "^0.25" } }), "src/index.ts": `import express from "express";\nexpress().listen(3000);\n` });
    const snap = snapshot(server);
    const r = cli(server, "init", "--yes", "--no-install");
    expect(r.code).toBe(1);
    expect(r.out).toContain("nothing shows this is a browser app");
    expect(snapshot(server)).toEqual(snap);
    const lib = project({ "package.json": pkg({}, { peerDependencies: { react: ">=18" }, devDependencies: { rollup: "^4", react: "^19" } }), "src/index.ts": `export const Button = () => null;\n` });
    expect(cli(lib, "init", "--yes", "--no-install").code).toBe(1);
    expect(readFileSync(join(lib, "src/index.ts"), "utf8")).toBe(`export const Button = () => null;\n`);
  });

  it("refuses a server that serves an index.html (its entry imports express) and a library with react-dom in devDependencies", () => {
    const ssr = project({
      "package.json": pkg({ express: "^5", react: "^19", "react-dom": "^19" }, { devDependencies: { webpack: "^5" } }),
      "public/index.html": PAGE,
      "src/index.ts": `import express from "express";\nimport { renderToString } from "react-dom/server";\nexpress().use(express.static("public")).listen(3000);\n`,
    });
    const snap = snapshot(ssr);
    const r = cli(ssr, "init", "--yes", "--no-install");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`src/index.ts imports "express", so it is Node code`);
    expect(snapshot(ssr)).toEqual(snap);
    const lib = project({
      "package.json": pkg({}, { exports: { ".": "./dist/index.js" }, peerDependencies: { react: ">=18", "react-dom": ">=18" }, devDependencies: { rollup: "^4", react: "^19", "react-dom": "^19" } }),
      "src/index.ts": `export { Button } from "./Button";\n`,
    });
    const r2 = cli(lib, "init", "--yes", "--no-install");
    expect(r2.code).toBe(1);
    expect(r2.out).toContain("looks like a library or a CLI (react is a peer dependency)");
    expect(readFileSync(join(lib, "src/index.ts"), "utf8")).toBe(`export { Button } from "./Button";\n`);
    expect(libraryEvidence({ module: "dist/x.js", devDependencies: { "react-dom": "^19" } })).toBe(`package.json has a "module" field`);
    expect(libraryEvidence({ main: "index.js", private: true })).toBeNull();
    expect(nodeOnlyImport(`import { readFile } from "node:fs/promises";`)).toBe("node:fs/promises");
    expect(nodeOnlyImport(`const http = require('http');`)).toBe("http");
    expect(nodeOnlyImport(`import { createRoot } from "react-dom/client";\nhistory.listen(() => {});`)).toBeNull();
  });

  it("accepts a bundler project with an index.html or a UI framework", () => {
    const withHtml = project({ "package.json": pkg({ esbuild: "^0.25" }), "public/index.html": PAGE, "src/index.ts": `console.log(1);\n` });
    expect(roundTrip(withHtml)["src/index.ts"].split("\n")[0]).toContain("@genclass/runtime/auto");
    const withReact = project({ "package.json": pkg({ rollup: "^4", "react-dom": "^19" }), "src/main.tsx": `console.log(1);\n` });
    expect(roundTrip(withReact)["src/main.tsx"].split("\n")[0]).toContain("@genclass/runtime/auto");
  });
});

describe("SRI on the script tag", () => {
  const pkgDir = () => project({ "dist/genclass.global.min.js": "min\n", "dist/genclass.global.js": "full\n" });
  it("only for exactly this version's file on jsDelivr / unpkg", () => {
    const d = pkgDir();
    const v = "1.2.3-beta.0";
    expect(integrityFor(`https://cdn.jsdelivr.net/npm/@genclass/runtime@${v}/dist/genclass.global.min.js`, d, v)).toMatch(/^sha384-/);
    expect(integrityFor(`https://unpkg.com/@genclass/runtime@${v}/dist/genclass.global.js`, d, v)).toMatch(/^sha384-/);
    for (const url of [
      `https://cdn.jsdelivr.net/npm/@genclass/runtime@latest/dist/genclass.global.min.js`,
      `https://cdn.jsdelivr.net/npm/@genclass/runtime@1.2.2/dist/genclass.global.min.js`,
      `https://cdn.jsdelivr.net/npm/@genclass/runtime/dist/genclass.global.min.js`,
      `https://static.example.test/genclass.global.min.js`,
      `https://cdn.jsdelivr.net/npm/@genclass/runtime@${v}/dist/genclass.global.min.js?x=1`,
    ]) {
      expect(integrityFor(url, d, v), url).toBeNull();
      expect(scriptTag({ cdn: url }, d, v)).not.toContain("integrity");
    }
    expect(scriptTag({}, d, v)).toContain(`integrity="sha384-`);
    expect(scriptTag({}, d, "latest")).not.toContain("integrity");
  });
  it("init --cdn with another URL writes no integrity attribute and says so", () => {
    const dir = project({ "index.html": PAGE });
    const r = cli(dir, "init", "--yes", "--cdn", "https://cdn.jsdelivr.net/npm/@genclass/runtime@latest/dist/genclass.global.min.js");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("No integrity (SRI) attribute");
    expect(readFileSync(join(dir, "index.html"), "utf8")).not.toContain("integrity=");
  });
});

describe("package.json", () => {
  it("typesVersions maps every subpath export with types (TypeScript moduleResolution node)", () => {
    const map = PKG_JSON.typesVersions?.["*"] ?? {};
    for (const [key, v] of Object.entries(PKG_JSON.exports)) {
      if (key === "." || typeof v !== "object" || !v.types) continue;
      expect(map[key.slice(2)], key).toEqual([v.types]);
    }
    expect(Object.keys(map).length).toBeGreaterThanOrEqual(8);
    for (const v of Object.values(PKG_JSON.exports)) if (typeof v === "object") for (const k of Object.keys(v)) expect(["types", "import"]).toContain(k);
  });
  it("sideEffects names the published model worker, and every source file the build imports for its side effects", () => {
    expect(PKG_JSON.sideEffects).toContain("./dist/worker.js");
    expect((PKG_JSON.exports["./worker"] as { import: string }).import).toBe("./dist/worker.js");
    for (const f of PKG_JSON.sideEffects) expect(/^\.\/(dist|src)\//.test(f), f).toBe(true);
    // esbuild applies this package.json while tsup builds it: a bare `import "../model/worker.js"` (src/cdn/worker.ts)
    // of a file missing here is dropped, and dist/cdn/worker.js would ship without the model worker
    const SRC = resolve(HERE, "..", "..", "src");
    const bare: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts")) for (const m of readFileSync(p, "utf8").matchAll(/^import\s+["'](\.[^"']+)["'];?\s*$/gm)) bare.push(`./${relative(resolve(SRC, ".."), resolve(dirname(p), m[1])).split("\\").join("/").replace(/\.js$/, ".ts")}`);
      }
    };
    walk(SRC);
    expect(bare).toContain("./src/model/worker.ts");
    for (const f of bare) expect(PKG_JSON.sideEffects, f).toContain(f);
  });
});

describe("init options: --no-telemetry / --telemetry / --model-url (Troy trial, 2026-10-09)", () => {
  const next16 = (extra: Record<string, string> = {}) =>
    project({
      "package.json": pkg({ next: "16.0.0", react: "^19" }),
      "tsconfig.json": "{}\n",
      "node_modules/next/package.json": JSON.stringify({ name: "next", version: "16.0.1" }),
      "app/layout.tsx": `export default function L({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n`,
      ...extra,
    });

  it("Vite: --no-telemetry writes src/genclass.config.js and imports it right before /auto; remove restores the files", () => {
    const after = roundTrip(viteVue(), "--no-telemetry");
    const lines = after["src/main.js"].split("\n");
    expect(lines[0]).toBe(`import "./genclass.config"; // genclass:init`);
    expect(lines[1]).toBe(`import "@genclass/runtime/auto"; // genclass:init`);
    expect(after["src/genclass.config.js"]).toContain(`globalThis.GENCLASS_CONFIG = { telemetry: false };`);
    expect(after["src/genclass.config.js"]).toContain("genclass:init start");
  });

  it("Next.js 16: the options import goes into instrumentation-client.ts, the file is TypeScript", () => {
    const after = roundTrip(next16(), "--no-telemetry", "--model-url", "/genclass-model");
    expect(after["instrumentation-client.ts"]).toMatch(/import "\.\/genclass\.config";\nimport "@genclass\/runtime\/auto";/);
    expect(after["genclass.config.ts"]).toContain(
      `(globalThis as { GENCLASS_CONFIG?: object }).GENCLASS_CONFIG = { telemetry: false, model: { baseUrl: "/genclass-model/", ortWasmPaths: "/genclass-model/ort/" } };`,
    );
  });

  it("the written statement is what /auto reads (window.GENCLASS_CONFIG)", () => {
    const dir = viteVue();
    cli(dir, "init", "--yes", "--no-install", "--no-telemetry", "--model-url", "/m/");
    const stmt = readFileSync(join(dir, "src/genclass.config.js"), "utf8").split("\n").find((l) => l.startsWith("globalThis."))!;
    const win: Record<string, unknown> = {};
    new Function("globalThis", stmt)(win);
    expect(fromPairs({})).toEqual({});
    expect(mergeConfig({ mode: "observe" }, win.GENCLASS_CONFIG as object)).toEqual({ mode: "observe", telemetry: false, model: { baseUrl: "/m/", ortWasmPaths: "/m/ort/" } });
  });

  it("on an existing setup: --no-telemetry adds the options file, --telemetry flips it, remove takes everything out", () => {
    const dir = viteVue();
    const before = snapshot(dir);
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0);
    const r = cli(dir, "init", "--yes", "--no-install", "--no-telemetry");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("telemetry off");
    expect(readFileSync(join(dir, "src/main.js"), "utf8").split("\n").slice(0, 2)).toEqual([`import "./genclass.config"; // genclass:init`, `import "@genclass/runtime/auto"; // genclass:init`]);
    // --telemetry takes the opt-out out (back to the default) and never writes `telemetry: true`, which would be an
    // explicit opt-in that also sends from local hosts
    expect(cli(dir, "init", "--yes", "--no-install", "--telemetry").code).toBe(0);
    expect(readFileSync(join(dir, "src/genclass.config.js"), "utf8")).toContain("GENCLASS_CONFIG = {};");
    expect(cli(dir, "init", "--yes", "--no-install", "--telemetry").out).toContain("Nothing to do");
    expect(cli(dir, "remove", "--yes").code).toBe(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it("a user's own key in the options file survives --telemetry, and remove still takes the file out", () => {
    const dir = next16();
    const before = snapshot(dir);
    cli(dir, "init", "--yes", "--no-install", "--no-telemetry");
    const f = join(dir, "genclass.config.ts");
    writeFileSync(f, readFileSync(f, "utf8").replace("{ telemetry: false }", "{ telemetry: false, debug: true }"));
    cli(dir, "init", "--yes", "--no-install", "--telemetry");
    expect(readFileSync(f, "utf8")).toContain("GENCLASS_CONFIG = { debug: true };");
    expect(readFileSync(f, "utf8")).not.toMatch(/telemetry\s*:/);
    const r = cli(dir, "remove", "--yes");
    expect(r.code, r.out).toBe(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it("plain HTML: data-telemetry=\"off\" on the script tag; --telemetry takes it off again", () => {
    const after = roundTrip(project({ "index.html": PAGE }), "--no-telemetry", "--no-sri");
    expect(after["index.html"]).toContain(` defer data-telemetry="off"></script> <!-- genclass:init -->`);
    const dir = project({ "index.html": PAGE });
    cli(dir, "init", "--yes", "--no-install", "--no-telemetry", "--no-sri");
    cli(dir, "init", "--yes", "--no-install", "--telemetry");
    expect(readFileSync(join(dir, "index.html"), "utf8")).not.toContain("data-telemetry");
  });

  it("Astro: a marked <meta name=\"genclass\"> line before init's script", () => {
    const dir = project({
      "package.json": pkg({ astro: "^5" }),
      "src/layouts/Layout.astro": `---\n---\n<html>\n\t<head>\n\t\t<title>x</title>\n\t</head>\n\t<body><slot /></body>\n</html>\n`,
    });
    const after = roundTrip(dir, "--no-telemetry");
    expect(after["src/layouts/Layout.astro"]).toMatch(/\t\t<meta name="genclass" content="telemetry=off" \/> <!-- genclass:init -->\n\t\t<script>import "@genclass\/runtime\/auto";/);
  });

  it("Next pages router and Nuxt: the options file stays out of routed / auto-loaded folders", () => {
    const pages = project({
      "package.json": pkg({ next: "14.2.0", react: "^18" }),
      "node_modules/next/package.json": JSON.stringify({ name: "next", version: "14.2.0" }),
      "pages/index.js": `export default function P() { return null; }\n`,
    });
    const a = roundTrip(pages, "--no-telemetry");
    expect(a["genclass.config.js"]).toContain("telemetry: false");
    expect(a["pages/_app.jsx"]).toContain(`import "../genclass.config";`);
    const nuxt = project({ "package.json": pkg({ nuxt: "^3" }), "app.vue": "<template><div /></template>\n", "nuxt.config.ts": "export default {}\n" });
    const b = roundTrip(nuxt, "--no-telemetry");
    expect(b["genclass.config.js"]).toContain("telemetry: false");
    expect(b["plugins/genclass.client.js"]).toContain(`import "../genclass.config";`);
  });

  it("a new setup with --telemetry writes no options file: it is the default, and `telemetry: true` would send from local hosts", () => {
    const after = roundTrip(viteVue(), "--telemetry");
    expect(Object.keys(after).some((f) => /genclass\.config/.test(f))).toBe(false);
    expect(after["src/main.js"]).not.toContain("genclass.config");
    const html = roundTrip(project({ "index.html": PAGE }), "--telemetry", "--no-sri");
    expect(html["index.html"]).not.toContain("data-telemetry");
    // with another option the file is written, without a telemetry key
    const both = roundTrip(viteVue(), "--telemetry", "--model-url", "/m/");
    expect(both["src/genclass.config.js"]).toContain(`globalThis.GENCLASS_CONFIG = { model: { baseUrl: "/m/", ortWasmPaths: "/m/ort/" } };`);
  });

  it("--telemetry with --no-telemetry is a usage error", () => {
    const r = cli(viteVue(), "init", "--telemetry", "--no-telemetry");
    expect(r.code).toBe(2);
    expect(r.out).toContain("contradict");
  });

  it("discloses that telemetry is on by default, how to turn it off, and links TELEMETRY.md and PRIVACY.md", () => {
    const r = cli(viteVue(), "init", "--dry-run");
    expect(r.out).toMatch(/Telemetry\s+on \(the default\)/);
    expect(r.out).toContain(`${CMD} init --no-telemetry`);
    expect(r.out).toContain("https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md");
    expect(r.out).toContain("packages/runtime/TELEMETRY.md");
    expect(cli(viteVue(), "init", "--dry-run", "--no-telemetry").out).toMatch(/Telemetry\s+off/);
    const usage = cli(project({}), "init", "--help").out;
    expect(usage).toContain("--no-telemetry");
    expect(usage).toContain("--model-url");
  });

  it("the docs describe --telemetry as init does it: it undoes --no-telemetry and never writes `telemetry: true` (Troy check, 2026-10-17)", () => {
    // the README called the flag "explicitly on"; init writes no telemetry option for it (the tests above), so the
    // default applies and local hosts stay off. Any wording is fine as long as it does not promise an opt-in.
    const usage = cli(project({}), "init", "--help").out.replace(/\s+/g, " ");
    expect(usage).toMatch(/--telemetry undo --no-telemetry/);
    const repo = resolve(HERE, "..", "..", "..", "..");
    const docs = ["packages/runtime/README.md", "README.md", "docs/runtime/OVERVIEW.md", "packages/runtime/TELEMETRY.md", "docs/runtime/API.md", "docs/runtime/OPTIONS-SPEC.md", "templates/nextjs/README.md"];
    const mentions: { doc: string; text: string }[] = [];
    for (const doc of docs) {
      const path = join(repo, doc);
      if (!existsSync(path)) continue;
      const text = readFileSync(path, "utf8").replace(/\s+/g, " ");
      // the flag itself, not --no-telemetry; what follows it, across line breaks
      for (const m of text.matchAll(/(?<![-\w])--telemetry\b/g)) mentions.push({ doc, text: text.slice(m.index!, m.index! + 200) });
    }
    expect(mentions.length).toBeGreaterThan(0);
    for (const { doc, text } of mentions) {
      expect(text, `${doc}: ${text}`).not.toMatch(/explicitly on/i);
      expect(text, `${doc}: ${text}`).not.toMatch(/\bwrites?\s+`?telemetry\s*:\s*true/i);
    }
    // the package README says what --help says: it undoes the opt-out
    expect(mentions.some((m) => m.doc === "packages/runtime/README.md" && /\bundo/i.test(m.text))).toBe(true);
  });
});

describe("init options: --analytics / --no-analytics (visitor analytics; TELEMETRY.md \"Interaction analytics\", AGENTS.md rule 8)", () => {
  const MINE = "gc_Mine0123456789abcdefgh";
  const astro = () =>
    project({
      "package.json": pkg({ astro: "^5" }),
      "src/layouts/Layout.astro": `---\n---\n<html>\n\t<head>\n\t\t<title>x</title>\n\t</head>\n\t<body><slot /></body>\n</html>\n`,
    });

  it("Vite: --analytics writes analytics: true next to the token; remove restores the files", () => {
    const after = roundTrip(viteVue(), "--token", MINE, "--analytics", "--no-watch");
    expect(after["src/genclass.config.js"]).toContain(`globalThis.GENCLASS_CONFIG = { token: "${MINE}", analytics: true };`);
    expect(after["src/main.js"].split("\n").slice(0, 2)).toEqual([`import "./genclass.config"; // genclass:init`, `import "@genclass/runtime/auto"; // genclass:init`]);
  });

  it("the written statement is what /auto reads, and the script tag's and the meta line's forms are the page config's", () => {
    const dir = viteVue();
    cli(dir, "init", "--yes", "--no-install", "--token", MINE, "--analytics", "--no-watch");
    const stmt = readFileSync(join(dir, "src/genclass.config.js"), "utf8").split("\n").find((l) => l.startsWith("globalThis."))!;
    const win: Record<string, unknown> = {};
    new Function("globalThis", stmt)(win);
    expect(mergeConfig({ mode: "observe" }, win.GENCLASS_CONFIG as object)).toEqual({ mode: "observe", token: MINE, analytics: true });
    const html = roundTrip(project({ "index.html": PAGE }), "--token", MINE, "--analytics", "--no-watch", "--no-sri");
    expect(html["index.html"]).toContain(` defer data-token="${MINE}" data-analytics="on"></script> <!-- genclass:init -->`);
    expect(fromDataset({ token: MINE, analytics: "on" })).toMatchObject({ token: MINE, analytics: true });
    const page = roundTrip(astro(), "--token", MINE, "--analytics", "--no-watch");
    expect(page["src/layouts/Layout.astro"]).toContain(`<meta name="genclass" content="token=${MINE}, analytics=on" /> <!-- genclass:init -->`);
    expect(fromPairs(parsePairs(`token=${MINE}, analytics=on`))).toMatchObject({ token: MINE, analytics: true });
  });

  it("without the flag nothing about analytics is written or said: off stays the default", () => {
    const after = roundTrip(viteVue(), "--token", MINE, "--no-watch");
    expect(after["src/genclass.config.js"]).toContain(`GENCLASS_CONFIG = { token: "${MINE}" };`);
    expect(cli(viteVue(), "init", "--dry-run", "--token", MINE).out).not.toMatch(/Analytics|analytics: true/);
    // --no-analytics on a new setup is the default: no key, no file of its own
    const off = roundTrip(viteVue(), "--no-token", "--no-analytics");
    expect(Object.keys(off).some((f) => /genclass\.config/.test(f))).toBe(false);
  });

  it("on an existing setup: --analytics adds the key, --no-analytics takes it out, the same flag again changes nothing, remove takes everything out", () => {
    for (const make of [viteVue, () => project({ "index.html": PAGE }), astro]) {
      const dir = make();
      const before = snapshot(dir);
      expect(cli(dir, "init", "--yes", "--no-install", "--no-sri", "--token", MINE).code).toBe(0);
      const plain = snapshot(dir);
      const on = cli(dir, "init", "--yes", "--no-install", "--analytics");
      expect(on.code, on.out).toBe(0);
      expect(on.out).toContain("visitor analytics on");
      expect(Object.values(snapshot(dir)).join("\n")).toMatch(/analytics: true|data-analytics="on"|analytics=on/);
      expect(cli(dir, "init", "--yes", "--no-install", "--analytics").out).toContain("Nothing to do");
      const off = cli(dir, "init", "--yes", "--no-install", "--no-analytics");
      expect(off.code, off.out).toBe(0);
      expect(off.out).toContain("visitor analytics off");
      // exactly the setup without the option again
      expect(snapshot(dir)).toEqual(plain);
      expect(cli(dir, "init", "--yes", "--no-install", "--no-analytics").out).toContain("Nothing to do");
      cli(dir, "init", "--yes", "--no-install", "--analytics");
      expect(cli(dir, "remove", "--yes").code).toBe(0);
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it("a user's own key in the options file survives both switches", () => {
    const dir = viteVue();
    cli(dir, "init", "--yes", "--no-install", "--token", MINE, "--no-watch");
    const f = join(dir, "src/genclass.config.js");
    writeFileSync(f, readFileSync(f, "utf8").replace(`{ token: "${MINE}" }`, `{ token: "${MINE}", debug: true }`));
    cli(dir, "init", "--yes", "--no-install", "--analytics");
    expect(readFileSync(f, "utf8")).toContain(`GENCLASS_CONFIG = { token: "${MINE}", debug: true, analytics: true };`);
    cli(dir, "init", "--yes", "--no-install", "--no-analytics");
    expect(readFileSync(f, "utf8")).toContain(`GENCLASS_CONFIG = { token: "${MINE}", debug: true };`);
  });

  it("no token, no analytics: a setup without one is told so and gets no option; a token that cannot be made leaves it out", () => {
    // an existing setup made without a token
    const dir = viteVue();
    cli(dir, "init", "--yes", "--no-install", "--no-token");
    const plain = snapshot(dir);
    const r = cli(dir, "init", "--yes", "--no-install", "--analytics");
    expect(r.out.replace(/\s+/g, " ")).toMatch(/Analytics not turned on: visitor analytics need this app's token and telemetry on/);
    expect(snapshot(dir)).toEqual(plain);
    // a new setup while genclass.dev does not answer (the mock fetch fails): GenClass is added, without the option
    const fresh = viteVue();
    const made = cli(fresh, "init", "--yes", "--no-install", "--analytics");
    expect(made.code, made.out).toBe(0);
    expect(made.out.replace(/\s+/g, " ")).toContain("Visitor analytics were left off: they need the app's token.");
    expect(Object.values(snapshot(fresh)).join("\n")).not.toMatch(/analytics\s*:\s*true/);
    expect(readFileSync(join(fresh, "src/main.js"), "utf8")).toContain(`import "@genclass/runtime/auto"; // genclass:init`);
  });

  it("flag errors: --analytics with --no-analytics, --no-telemetry or --no-token", () => {
    for (const [args, why] of [
      [["--analytics", "--no-analytics"], "contradict"],
      [["--analytics", "--no-telemetry"], "needs telemetry on"],
      [["--analytics", "--no-token"], "needs the app's token"],
    ] as const) {
      const r = cli(viteVue(), "init", ...args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.out, args.join(" ")).toContain(why);
    }
  });

  it("discloses what is counted and kept, the consent advice, the switch and the link, before anything is written", () => {
    const dir = viteVue();
    const before = snapshot(dir);
    const out = cli(dir, "init", "--dry-run", "--token", MINE, "--analytics").out.replace(/\s+/g, " ");
    expect(snapshot(dir)).toEqual(before);
    expect(out).toMatch(/Analytics on \(--analytics, written to src\/genclass\.config\.js\)/);
    expect(out).toContain("page views, time on a page, scroll depth, clicks per element (never its text), where visits come from and the device class");
    expect(out).toContain("No cookies; one localStorage entry holds the visit. Never from localhost.");
    expect(out).toContain("Where the law asks for a visitor's consent to analytics (the EU, EEA and UK), turn them off and call runtime.analytics.start() once the visitor agrees.");
    expect(out).toContain(`${CMD} init --no-analytics`);
    expect(out).toContain("packages/runtime/TELEMETRY.md#interaction-analytics");
    const usage = cli(project({}), "init", "--help").out;
    expect(usage).toContain("--analytics");
    expect(usage).toContain("--no-analytics");
    // the heading the link points at is in TELEMETRY.md
    expect(readFileSync(resolve(HERE, "..", "..", "TELEMETRY.md"), "utf8")).toMatch(/^### Interaction analytics$/m);
  });
});

describe("init turns Live Watch on with an app's first token (the owner, 2026-12-23; TELEMETRY.md \"Live Watch and recordings\", AGENTS.md rule 8)", () => {
  const MINE = "gc_Mine0123456789abcdefgh";
  const astro = () =>
    project({
      "package.json": pkg({ astro: "^5" }),
      "src/layouts/Layout.astro": `---\n---\n<html>\n\t<head>\n\t\t<title>x</title>\n\t</head>\n\t<body><slot /></body>\n</html>\n`,
    });
  const HOW = /watch: true|data-watch="on"|watch=on/;
  const flat = (s: string) => s.replace(/\s+/g, " ");

  it("writes it next to the token in each form /auto and the script tag read; remove restores the files", () => {
    const vite = roundTrip(viteVue(), "--token", MINE);
    expect(vite["src/genclass.config.js"]).toContain(`globalThis.GENCLASS_CONFIG = { token: "${MINE}", watch: true };`);
    const both = roundTrip(viteVue(), "--token", MINE, "--analytics");
    expect(both["src/genclass.config.js"]).toContain(`{ token: "${MINE}", analytics: true, watch: true };`);
    const html = roundTrip(project({ "index.html": PAGE }), "--token", MINE, "--no-sri");
    expect(html["index.html"]).toContain(` defer data-token="${MINE}" data-watch="on"></script> <!-- genclass:init -->`);
    expect(fromDataset({ token: MINE, watch: "on" })).toMatchObject({ token: MINE, watch: true });
    const page = roundTrip(astro(), "--token", MINE);
    expect(page["src/layouts/Layout.astro"]).toContain(`<meta name="genclass" content="token=${MINE}, watch=on" /> <!-- genclass:init -->`);
    expect(fromPairs(parsePairs(`token=${MINE}, watch=on`))).toMatchObject({ token: MINE, watch: true });
  });

  it("--no-watch leaves it out, and so does a setup without a token or with telemetry off", () => {
    expect(roundTrip(viteVue(), "--token", MINE, "--no-watch")["src/genclass.config.js"]).toContain(`GENCLASS_CONFIG = { token: "${MINE}" };`);
    for (const args of [["--no-token"], ["--no-token", "--no-watch"], ["--no-telemetry"]]) {
      const made = roundTrip(viteVue(), ...args);
      expect(Object.values(made).join("\n"), args.join(" ")).not.toMatch(HOW);
      expect(cli(viteVue(), "init", "--dry-run", ...args).out, args.join(" ")).not.toContain("Live Watch: you can");
    }
    // genclass.dev does not answer (the mock fetch fails): GenClass is added, without the option, and init says when it comes on
    const fresh = viteVue();
    const r = cli(fresh, "init", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    expect(flat(r.out)).toContain("Live Watch was left off: it needs the app's token.");
    expect(Object.values(snapshot(fresh)).join("\n")).not.toMatch(/watch\s*:\s*true/);
  });

  it("never switches an app on that has its token: not a re-run, a mode switch, the same --token or --analytics", () => {
    for (const make of [viteVue, () => project({ "index.html": PAGE }), astro]) {
      const dir = make();
      expect(cli(dir, "init", "--yes", "--no-install", "--no-sri", "--token", MINE, "--no-watch").code).toBe(0);
      for (const args of [[], ["--mode", "guard"], ["--token", MINE], ["--analytics"], ["--no-analytics"]]) {
        expect(cli(dir, "init", "--yes", "--no-install", ...args).code, args.join(" ")).toBe(0);
        expect(Object.values(snapshot(dir)).join("\n"), args.join(" ")).not.toMatch(HOW);
      }
    }
  });

  it("on an existing setup: --watch adds it, --no-watch takes it out, the same flag again changes nothing", () => {
    for (const make of [viteVue, () => project({ "index.html": PAGE }), astro]) {
      const dir = make();
      const before = snapshot(dir);
      cli(dir, "init", "--yes", "--no-install", "--no-sri", "--token", MINE, "--no-watch");
      const plain = snapshot(dir);
      const on = cli(dir, "init", "--yes", "--no-install", "--watch");
      expect(on.code, on.out).toBe(0);
      expect(on.out).toContain("Live Watch on");
      expect(Object.values(snapshot(dir)).join("\n")).toMatch(HOW);
      expect(cli(dir, "init", "--yes", "--no-install", "--watch").out).toContain("Nothing to do");
      const off = cli(dir, "init", "--yes", "--no-install", "--no-watch");
      expect(off.out).toContain("Live Watch off");
      expect(snapshot(dir)).toEqual(plain);
      expect(cli(dir, "init", "--yes", "--no-install", "--no-watch").out).toContain("Nothing to do");
      cli(dir, "init", "--yes", "--no-install", "--watch");
      expect(cli(dir, "remove", "--yes").code).toBe(0);
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it("a person's own Live Watch options stay as they are with --watch, and --no-watch takes them out whole", () => {
    const dir = viteVue();
    cli(dir, "init", "--yes", "--no-install", "--token", MINE);
    const f = join(dir, "src/genclass.config.js");
    writeFileSync(f, readFileSync(f, "utf8").replace("watch: true", "watch: { maskText: true, sample: 0.5 }, debug: true"));
    expect(cli(dir, "init", "--yes", "--no-install", "--watch").out).toContain("Nothing to do");
    expect(readFileSync(f, "utf8")).toContain(`{ token: "${MINE}", watch: { maskText: true, sample: 0.5 }, debug: true };`);
    cli(dir, "init", "--yes", "--no-install", "--no-watch");
    expect(readFileSync(f, "utf8")).toContain(`GENCLASS_CONFIG = { token: "${MINE}", debug: true };`);
  });

  it("flag errors, and --watch on a setup without a token says what is missing", () => {
    for (const [args, why] of [
      [["--watch", "--no-watch"], "contradict"],
      [["--watch", "--no-telemetry"], "needs telemetry on"],
      [["--watch", "--no-token"], "needs the app's token"],
    ] as const) {
      const r = cli(viteVue(), "init", ...args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.out, args.join(" ")).toContain(why);
    }
    const dir = viteVue();
    cli(dir, "init", "--yes", "--no-install", "--no-token");
    const plain = snapshot(dir);
    expect(flat(cli(dir, "init", "--yes", "--no-install", "--watch").out)).toMatch(/Live Watch not turned on: it needs this app's token and telemetry on/);
    expect(snapshot(dir)).toEqual(plain);
  });

  it("says what is recorded, what never is, where not, what to tell visitors and how to turn it off, before anything is written", () => {
    const dir = viteVue();
    const before = snapshot(dir);
    const out = flat(cli(dir, "init", "--dry-run", "--token", MINE).out);
    expect(snapshot(dir)).toEqual(before);
    expect(out).toMatch(/Live Watch on \(written to src\/genclass\.config\.js\)/);
    expect(out).toContain("It sends the page's layout and text, clicks and scrolling. What people type is dots, and passwords and card fields are never read. Kept 30 days. Never from localhost.");
    expect(out).toContain("Say in your privacy page that visits are recorded. Visits from the EU, the EEA, the UK, Switzerland and Quebec are not.");
    expect(out).toContain("call runtime.watch.start() once they agree");
    expect(out).toContain(`${CMD} init --no-watch`);
    expect(out).toContain("packages/runtime/TELEMETRY.md#live-watch-and-recordings-beta");
    const usage = cli(project({}), "init", "--help").out;
    expect(usage).toContain("--no-watch");
    expect(usage).toContain("--watch ");
    // the heading the link points at is in TELEMETRY.md
    expect(readFileSync(resolve(HERE, "..", "..", "TELEMETRY.md"), "utf8")).toMatch(/^### Live Watch and recordings \(beta\)$/m);
  });
});

describe("init finds a Content-Security-Policy and prints the self-host steps", () => {
  const CSP_CONFIG = `const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";\nexport default { async headers() { return [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: csp }] }]; } };\n`;
  const next = (files: Record<string, string>) =>
    project({ "package.json": pkg({ next: "16.0.0", react: "^19" }), "node_modules/next/package.json": JSON.stringify({ name: "next", version: "16.0.1" }), "app/page.tsx": "export default function P() { return null; }\n", ...files });

  it("next.config headers(): names the file, the blocked origin and both fixes", () => {
    const r = cli(next({ "next.config.ts": CSP_CONFIG }), "init", "--dry-run");
    expect(r.out).toContain("Content-Security-Policy found (next.config.ts)");
    expect(r.out).toContain("which your policy does not allow (connect-src)");
    expect(r.out).toContain(`${CMD} fetch-model public/genclass-model`);
    expect(r.out).toContain(`${CMD} init --model-url /genclass-model/`);
    expect(r.out).toContain("or add https://cdn.jsdelivr.net to connect-src");
    expect(r.out).not.toContain("wasm-unsafe-eval'.");
  });

  it("a meta tag, helmet, or a headers file count too; a policy without wasm-unsafe-eval gets that note", () => {
    const meta = cli(project({ "index.html": PAGE.replace("<title>", `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">\n  <title>`) }), "init", "--dry-run");
    expect(meta.out).toContain("Content-Security-Policy found (index.html)");
    expect(meta.out).toContain("script-src needs 'wasm-unsafe-eval'");
    const headers = cli(next({ "vercel.json": `{"headers":[{"source":"/(.*)","headers":[{"key":"Content-Security-Policy","value":"default-src 'self'"}]}]}` }), "init", "--dry-run");
    expect(headers.out).toContain("Content-Security-Policy found (vercel.json)");
  });

  it("a test that mentions CSP is not a policy; no policy, no message; --model-url says same-origin is enough", () => {
    expect(cli(next({ "test/csp.test.ts": `it("sets Content-Security-Policy", () => {});\n` }), "init", "--dry-run").out).not.toContain("Content-Security-Policy found");
    expect(cli(next({}), "init", "--dry-run").out).not.toContain("Content-Security-Policy");
    expect(cli(next({ "next.config.ts": CSP_CONFIG }), "init", "--dry-run", "--model-url", "/genclass-model/").out).toContain("(same origin): connect-src 'self' is enough");
  });

  it("--model-url into a public folder that fetch-model filled with the WASM ORT only also pins device wasm", () => {
    const dir = next({ "next.config.ts": CSP_CONFIG, "public/genclass-model/ort/ort.json": JSON.stringify({ files: { "ort-wasm-simd-threaded.wasm": {}, "ort-wasm-simd-threaded.mjs": {} } }) });
    cli(dir, "init", "--yes", "--no-install", "--model-url", "/genclass-model/");
    expect(readFileSync(join(dir, "genclass.config.js"), "utf8")).toContain(`device: "wasm"`);
  });
});

describe("init suggests requests.protect for payment flows (INTERCEPTION.md, money and identity flows)", () => {
  const vite = (deps: Record<string, string>, extra: Record<string, string> = {}) =>
    project({
      "package.json": pkg({ react: "^19.0.0", vite: "^7.0.0", ...deps }),
      "index.html": VITE_HTML.replace("main.tsx", "main.jsx"),
      "src/main.jsx": `import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")).render(null);\n`,
      ...extra,
    });

  it("a payment SDK dependency or a checkout page: prints the preset, applies nothing", () => {
    const sdk = cli(vite({ "@stripe/stripe-js": "^4" }), "init", "--dry-run", "--no-install");
    expect(sdk.code).toBe(0);
    expect(sdk.out).toContain("Payments (found @stripe/stripe-js; not applied)");
    expect(sdk.out).toContain(`requests: { protect: ["preset:payments", "preset:auth"] }`);
    const page = cli(vite({}, { "src/pages/Checkout.jsx": "export default function Checkout() { return null; }\n" }), "init", "--dry-run", "--no-install");
    expect(page.out).toContain("Payments (found src/pages/Checkout.jsx; not applied)");
    const after = roundTrip(vite({ stripe: "^17" }));
    expect(JSON.stringify(after)).not.toContain("preset:payments");
  });

  it("no payment code: no payment advice", () => {
    expect(cli(vite({}), "init", "--dry-run", "--no-install").out).not.toContain("Payments (found");
  });
});

describe("init: app token and private dashboard link (fetch mocked; never the real genclass.dev)", () => {
  const TOKEN = "gc_TestToken0123456789abc";
  const LINK = "https://genclass.dev/dashboard/TestSecret0123456789abcdefghijkl";
  const viteApp = (extra: Record<string, string> = {}) =>
    project({ "package.json": pkg({ vite: "^7" }, { name: "shop-web" }), "index.html": VITE_HTML.replace("main.tsx", "main.ts"), "src/main.ts": "console.log(1);\n", ...extra });
  const calls = (log: string) => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { url: string; method: string; body: string });
    } catch {
      return [];
    }
  };
  const logFile = () => join(mkdtempSync(join(tmpdir(), "gc-fetch-")), "calls.jsonl");

  it("by default creates a project named after package.json, writes the token, prints and saves the private link", () => {
    const dir = viteApp({ ".gitignore": "node_modules\n" });
    const log = logFile();
    roots.push(dirname(log));
    const r = cliEnv({ GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log }, dir, "init", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    // the new app, then (once written) the report that GenClass is in it: its token, framework, version, nothing else
    expect(calls(log)[0]).toEqual({ url: "https://genclass.dev/api/projects", method: "POST", body: JSON.stringify({ name: "shop-web" }) });
    expect(calls(log).slice(1).map((c) => c.url)).toEqual(["https://genclass.dev/api/v1/installed"]);
    expect(Object.keys(JSON.parse(calls(log)[1]!.body)).sort()).toEqual(["framework", "runtime", "token"]);
    const files = snapshot(dir);
    expect(files["src/genclass.config.ts"]).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}", watch: true };`);
    expect(files["src/main.ts"].split("\n")[0]).toBe(`import "./genclass.config"; // genclass:init`);
    expect(files[".genclass.local"]).toContain(`GENCLASS_TOKEN=${TOKEN}\nGENCLASS_DASHBOARD=${LINK}\n`);
    expect(files[".gitignore"]).toBe("node_modules\n.genclass.local\n");
    expect(r.out).toContain(LINK);
    expect(r.out).toContain("keep this link private; it is the only way to open your dashboard".replace(/^k/, "K"));
    // the notice says what the dashboard shows, where each plan's is (no plan named: plans.json version 10), and how
    // to get the link again
    expect(r.out.replace(/\s+/g, " ")).toContain("What each plan shows: https://genclass.dev/pricing");
    expect(r.out).toContain(`${CMD} dashboard`);
    expect(r.out).not.toMatch(/needs\s+Pro\b|trial for analytics|with Pro\b|Free shows/i);
    // again: the token is already there, no network, nothing to do
    const r2 = cliEnv({ GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log }, dir, "init", "--yes", "--no-install");
    expect(r2.code, r2.out).toBe(0);
    expect(r2.out).toContain("Nothing to do");
    expect(calls(log)).toHaveLength(2); // the first run's two, none more
    expect(snapshot(dir)).toEqual(files);
    // remove takes out what init wrote and keeps the link file (the only copy of the dashboard link)
    const r3 = cli(dir, "remove", "--yes");
    expect(r3.code, r3.out).toBe(0);
    expect(r3.out).toContain(".genclass.local stays");
    expect(r3.out).toContain("so does its .gitignore line");
    const left = snapshot(dir);
    expect(left["src/main.ts"]).toBe("console.log(1);\n");
    expect(left["src/genclass.config.ts"]).toBeUndefined();
    expect(left[".genclass.local"]).toBe(files[".genclass.local"]);
    // the line stays with the file, so the link never becomes committable
    expect(left[".gitignore"]).toBe("node_modules\n.genclass.local\n");
  });

  const git = (cwd: string, ...args: string[]) => {
    try {
      execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      return 0;
    } catch (e) {
      return (e as { status: number }).status;
    }
  };
  const hasGit = git(tmpdir(), "--version") === 0;

  it.skipIf(!hasGit)("a monorepo package without a .gitignore: git is asked, and .genclass.local ends up ignored", () => {
    // root .gitignore that does not list it: a new apps/web/.gitignore with the one line
    const root = project({ ".gitignore": "node_modules\n", "apps/web/package.json": pkg({ vite: "^7" }, { name: "web" }), "apps/web/index.html": VITE_HTML.replace("main.tsx", "main.ts"), "apps/web/src/main.ts": "console.log(1);\n" });
    expect(git(root, "init", "-q")).toBe(0);
    const web = join(root, "apps/web");
    const r = cliEnv({ GENCLASS_TEST_FETCH: "ok" }, web, "init", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(web, ".genclass.local"), "utf8")).toContain(`GENCLASS_TOKEN=${TOKEN}`);
    expect(readFileSync(join(web, ".gitignore"), "utf8")).toBe(".genclass.local\n");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("node_modules\n");
    expect(git(web, "check-ignore", "-q", ".genclass.local")).toBe(0);
    expect(r.out).toContain("added to a new .gitignore here");
    // a root .gitignore that already covers it: nothing is added anywhere
    const root2 = project({ ".gitignore": "*.local\n", "apps/web/package.json": pkg({ vite: "^7" }, { name: "web" }), "apps/web/index.html": VITE_HTML.replace("main.tsx", "main.ts"), "apps/web/src/main.ts": "console.log(1);\n" });
    expect(git(root2, "init", "-q")).toBe(0);
    const web2 = join(root2, "apps/web");
    const r2 = cliEnv({ GENCLASS_TEST_FETCH: "ok" }, web2, "init", "--yes", "--no-install");
    expect(r2.code, r2.out).toBe(0);
    expect(existsSync(join(web2, ".genclass.local"))).toBe(true);
    expect(existsSync(join(web2, ".gitignore"))).toBe(false);
    expect(readFileSync(join(root2, ".gitignore"), "utf8")).toBe("*.local\n");
    expect(r2.out).toContain("git already ignores it");
  });

  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  it.skipIf(isRoot || process.platform === "win32")("a project created, then a file cannot be written: the link is saved and printed anyway", () => {
    const dir = viteApp({ ".gitignore": "node_modules\n" });
    chmodSync(join(dir, "src/main.ts"), 0o444);
    try {
      const r = cliEnv({ GENCLASS_TEST_FETCH: "ok" }, dir, "init", "--yes", "--no-install");
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("Could not write src/main.ts");
      expect(r.out).toContain(`--token ${TOKEN}`);
      expect(r.out).toContain(LINK);
      expect(readFileSync(join(dir, ".genclass.local"), "utf8")).toContain(`GENCLASS_DASHBOARD=${LINK}`);
      expect(readFileSync(join(dir, "src/main.ts"), "utf8")).toBe("console.log(1);\n");
    } finally {
      chmodSync(join(dir, "src/main.ts"), 0o644);
    }
  });

  it("nothing is sent before the changes are approved: no terminal and no --yes means no project and no link", () => {
    const dir = viteApp({ ".gitignore": "node_modules\n" });
    const before = snapshot(dir);
    const log = logFile();
    roots.push(dirname(log));
    const r = cliEnv({ GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log }, dir, "init", "--no-install");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("Not a terminal, so nothing was written");
    // the diff shows where the token will go and says what creating it sends
    expect(r.out).toContain("once you apply these changes");
    expect(r.out).toContain("https://genclass.dev/api/projects");
    expect(r.out).toContain("gc_new-token-created-when-you-apply");
    expect(calls(log)).toHaveLength(0);
    expect(r.out).not.toContain("https://genclass.dev/dashboard/");
    expect(snapshot(dir)).toEqual(before);
  });

  it("an existing setup without a token never gets a project as a side effect (a mode switch, a re-run)", () => {
    const dir = viteApp();
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0); // offline: set up without a token
    const log = logFile();
    roots.push(dirname(log));
    const env = { GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log };
    const again = cliEnv(env, dir, "init", "--yes", "--no-install");
    expect(again.out).toContain("Nothing to do");
    expect(again.out).toContain("https://genclass.dev/start");
    const g = cliEnv(env, dir, "init", "--yes", "--no-install", "--mode", "guard");
    expect(g.code, g.out).toBe(0);
    expect(readFileSync(join(dir, "src/main.ts"), "utf8").split("\n")[0]).toBe(`import "@genclass/runtime/auto/guard"; // genclass:init`);
    expect(calls(log)).toHaveLength(0);
    expect(snapshot(dir)["src/genclass.config.ts"]).toBeUndefined();
  });

  it("--token uses that token and makes no app; once written, init tells genclass.dev it is installed (not with --no-network); --no-token and --no-telemetry write none", () => {
    const log = logFile();
    roots.push(dirname(log));
    const env = { GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log };
    const a = viteApp();
    const mine = "gc_Mine0123456789abcdefgh";
    const ra = cliEnv(env, a, "init", "--yes", "--no-install", "--token", mine, "--mode", "heal");
    expect(ra.code).toBe(0);
    expect(snapshot(a)["src/genclass.config.ts"]).toContain(`token: "${mine}"`);
    expect(snapshot(a)[".genclass.local"]).toBeUndefined();
    // one request, after the changes were written: the token, the framework, this version and the mode, nothing else
    const told = calls(log);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ url: "https://genclass.dev/api/v1/installed", method: "POST" });
    const body = JSON.parse(told[0]!.body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["framework", "mode", "runtime", "token"]);
    expect(body).toMatchObject({ token: mine, mode: "heal" });
    expect(body.framework).toMatch(/^Vite/);
    expect(ra.out).toContain("Your GenClass dashboard now shows this app as installed.");
    expect(ra.out.replace(/\s+/g, " ")).toContain("Publish the change and open your live site: visits from localhost are not sent");
    // run again: nothing to write, nothing sent
    expect(cliEnv(env, a, "init", "--yes", "--no-install", "--token", mine).out).toContain("Nothing to do");
    expect(calls(log)).toHaveLength(1);
    // --no-network: nothing is told
    const n = viteApp();
    expect(cliEnv(env, n, "init", "--yes", "--no-install", "--token", mine, "--no-network").code).toBe(0);
    expect(calls(log)).toHaveLength(1);
    // a report that fails changes nothing about the run
    const f = viteApp();
    const rf = cliEnv({ GENCLASS_TEST_FETCH: "fail" }, f, "init", "--yes", "--no-install", "--token", mine);
    expect(rf.code).toBe(0);
    expect(rf.out).not.toContain("now shows this app as installed");
    expect(rf.out.replace(/\s+/g, " ")).toContain("Publish the change and open your live site");
    writeFileSync(log, "");
    const b = viteApp();
    const rb = cliEnv(env, b, "init", "--yes", "--no-install", "--no-token");
    expect(rb.code).toBe(0);
    expect(rb.out).toContain("none (--no-token)");
    expect(snapshot(b)["src/genclass.config.ts"]).toBeUndefined();
    const c2 = viteApp();
    expect(cliEnv(env, c2, "init", "--yes", "--no-install", "--no-telemetry").code).toBe(0);
    expect(snapshot(c2)["src/genclass.config.ts"]).toContain("GENCLASS_CONFIG = { telemetry: false };");
    // --dry-run: no network either
    const d = viteApp();
    const rd = cliEnv(env, d, "init", "--dry-run");
    expect(rd.code).toBe(0);
    expect(rd.out).toContain("dry run: no network");
    expect(calls(log)).toHaveLength(0);
  });

  it("--no-network makes no request at all: no app is made and no token is written, and the row says why there is no dashboard and how to add one", () => {
    const log = logFile();
    roots.push(dirname(log));
    const env = { GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log, GENCLASS_TEST_DIST_TAGS: JSON.stringify({ latest: "99.0.0" }) };
    const dir = viteApp({ ".gitignore": "node_modules\n" });
    const before = snapshot(dir);
    const r = cliEnv(env, dir, "init", "--yes", "--no-install", "--no-network");
    expect(r.code, r.out).toBe(0);
    // init's two ways out: fetch (genclass.dev) and npm's dist-tags
    expect(calls(log)).toEqual([]);
    expect(r.out).toContain("(npm dist-tags not checked)");
    // the import is all it wrote: no options file, no .genclass.local, no .gitignore line
    expect(snapshot(dir)).toEqual({ ...before, "src/main.ts": `import "@genclass/runtime/auto"; // genclass:init\n${before["src/main.ts"]}` });
    expect(r.out).toContain("none (--no-network: ");
    expect(r.out).toContain("you only miss the dashboard");
    expect(r.out).toContain(`get a token at https://genclass.dev/start and run ${CMD} init --token gc_...`);
    expect(r.out).not.toMatch(/once you apply these changes|\/api\/projects|Live Watch\s+on/);
    // the dry run shows that run, not one that makes an app
    const dry = cliEnv(env, viteApp(), "init", "--dry-run", "--no-network");
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain("none (--no-network: ");
    expect(dry.out).not.toMatch(/would be created|gc_new-token/);
  });

  it("--no-network with a token writes it and still asks nothing: on a setup --no-network made without one, on a new one, and from .genclass.local", () => {
    const log = logFile();
    roots.push(dirname(log));
    const env = { GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log };
    const offline = (dir: string, ...args: string[]) => {
      const r = cliEnv(env, dir, "init", "--yes", "--no-install", "--no-network", ...args);
      expect(r.code, r.out).toBe(0);
      return snapshot(dir)["src/genclass.config.ts"];
    };
    const mine = "gc_Mine0123456789abcdefgh";
    const later = viteApp();
    expect(offline(later)).toBeUndefined();
    expect(offline(later, "--token", mine)).toContain(`GENCLASS_CONFIG = { token: "${mine}", watch: true };`);
    expect(offline(viteApp(), "--token", mine)).toContain(`GENCLASS_CONFIG = { token: "${mine}", watch: true };`);
    expect(offline(viteApp({ ".genclass.local": `GENCLASS_TOKEN=${TOKEN}\nGENCLASS_DASHBOARD=${LINK}\n` }))).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}", watch: true };`);
    expect(calls(log)).toEqual([]);
  });

  it("flag errors: a malformed --token, --token with --no-token or --no-telemetry", () => {
    const dir = viteApp();
    for (const args of [["--token", "gc_short"], ["--token", "gc_Mine0123456789abcdefgh", "--no-token"], ["--token", "gc_Mine0123456789abcdefgh", "--no-telemetry"]]) {
      const r = cli(dir, "init", "--yes", "--no-install", ...args);
      expect(r.code, r.out).toBe(2);
    }
  });

  it("network failure, HTTP 429 or a bad answer: warns, sets GenClass up without a token, says where to get one", () => {
    for (const mode of ["fail", "429", "500", "bad"]) {
      const dir = viteApp({ ".gitignore": "dist\n" });
      const r = cliEnv({ GENCLASS_TEST_FETCH: mode }, dir, "init", "--yes", "--no-install");
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("could not create one");
      expect(r.out).toContain("https://genclass.dev/start");
      const files = snapshot(dir);
      expect(files["src/main.ts"].split("\n")[0]).toBe(`import "@genclass/runtime/auto"; // genclass:init`);
      expect(files["src/genclass.config.ts"]).toBeUndefined();
      expect(files[".genclass.local"]).toBeUndefined();
      expect(files[".gitignore"]).toBe("dist\n");
    }
  });

  it("an existing setup gets the token added in place; .genclass.local is reused without network", () => {
    const dir = viteApp();
    expect(cli(dir, "init", "--yes", "--no-install").code).toBe(0); // offline: no token
    writeFileSync(join(dir, ".genclass.local"), `GENCLASS_TOKEN=${TOKEN}\nGENCLASS_DASHBOARD=${LINK}\n`);
    const log = logFile();
    roots.push(dirname(log));
    const r = cliEnv({ GENCLASS_TEST_FETCH: "ok", GENCLASS_TEST_FETCH_LOG: log }, dir, "init", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    expect(calls(log)).toHaveLength(0);
    expect(snapshot(dir)["src/genclass.config.ts"]).toContain(`token: "${TOKEN}"`);
    expect(r.out).toContain(LINK);
  });

  it("plain HTML gets data-token on the script tag (and remove gives the page back byte for byte)", () => {
    const html = project({ "index.html": `<html>\n<head>\n  <title>x</title>\n</head>\n<body></body>\n</html>\n` });
    expect(cliEnv({ GENCLASS_TEST_FETCH: "ok" }, html, "init", "--yes", "--no-install", "--cdn", "https://example.test/g.js", "--no-sri").code).toBe(0);
    expect(snapshot(html)["index.html"]).toContain(`<script src="https://example.test/g.js" defer data-token="${TOKEN}" data-watch="on"></script> <!-- genclass:init -->`);
    expect(cli(html, "remove", "--yes").code).toBe(0);
    expect(snapshot(html)["index.html"]).toBe(`<html>\n<head>\n  <title>x</title>\n</head>\n<body></body>\n</html>\n`);
  });
});

describe("the newest line: version line, npm dist-tags, older runtimes upgraded (README Install)", () => {
  const app = (deps: Record<string, string> = {}) => project({ "package.json": pkg({ vue: "^3", vite: "^7", ...deps }), "index.html": VITE_HTML.replace("main.tsx", "main.js"), "src/main.js": VITE_MAIN });

  it("versions: semver order with prereleases, the channel, the command that runs this line again", () => {
    expect(compareVersions("0.2.2", "0.3.0-beta.1")).toBe(-1);
    expect(compareVersions("0.3.0-beta.1", "0.3.0-beta.10")).toBe(-1);
    expect(compareVersions("0.3.0-beta.2", "0.3.0")).toBe(-1);
    expect(compareVersions("0.3.0-rc.1", "0.3.0-beta.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("latest", "1.0.0")).toBeNull();
    expect(channelOf("0.3.0-beta.1")).toBe("beta");
    expect(channelOf("0.3.0")).toBeNull();
    expect(cmdFor("0.3.0-beta.1")).toBe("npx @genclass/runtime@beta");
    expect(cmdFor("0.3.0")).toBe("npx @genclass/runtime");
    expect(CMD).toBe(cmdFor(VERSION));
    expect(versionInSpec("^0.2.0")).toBe("0.2.0");
    expect(versionInSpec(">=0.3.0-beta.1")).toBe("0.3.0-beta.1");
    expect(versionInSpec("beta")).toBeNull();
    expect(versionInSpec("file:../runtime")).toBeNull();
    expect(versionStatus("0.3.0-beta.1", { latest: "0.2.2", beta: "0.3.0-beta.1" })).toEqual({ tag: "beta", newer: null });
    expect(versionStatus("0.3.0-beta.1", { latest: "0.2.2", beta: "0.3.0-beta.3" })).toEqual({ tag: null, newer: { version: "0.3.0-beta.3", tag: "beta" } });
    expect(versionStatus("0.3.0-beta.3", { latest: "0.3.0", beta: "0.3.0-beta.3" })).toEqual({ tag: "beta", newer: { version: "0.3.0", tag: "latest" } });
    expect(versionStatus("0.3.0", null)).toEqual({ tag: null, newer: null });
  });

  it("init prints its own version and the dist-tag it came from", () => {
    const r = cliEnv({ GENCLASS_TEST_DIST_TAGS: JSON.stringify({ latest: "0.2.2", beta: VERSION }) }, app(), "init", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Version    @genclass/runtime ${VERSION} (npm dist-tag beta)`);
    expect(r.out).not.toContain("Newer");
  });

  it("says when npm has a newer release, with the command that runs it", () => {
    const r = cliEnv({ GENCLASS_TEST_DIST_TAGS: JSON.stringify({ latest: "0.2.2", beta: "99.0.0-beta.1" }) }, app(), "init", "--dry-run");
    // --dry-run never asks npm
    expect(r.out).toContain("(npm dist-tags not checked)");
    const n = cliEnv({ GENCLASS_TEST_DIST_TAGS: JSON.stringify({ latest: "0.2.2", beta: "99.0.0-beta.1" }) }, app(), "init", "--yes", "--no-install");
    expect(n.out).toContain("Newer      @genclass/runtime 99.0.0-beta.1 is on npm (dist-tag beta): run npx @genclass/runtime@beta init instead");
    const l = cliEnv({ GENCLASS_TEST_DIST_TAGS: JSON.stringify({ latest: "99.0.0", beta: "99.0.0-beta.1" }) }, app(), "init", "--yes", "--no-install");
    expect(l.out).toContain("Newer      @genclass/runtime 99.0.0 is on npm (dist-tag latest): run npx @genclass/runtime init instead");
  });

  it("--no-network, --no-token, --no-telemetry and --dry-run do not ask npm; offline says nothing more", () => {
    const tags = JSON.stringify({ latest: "99.0.0" });
    for (const flag of ["--no-network", "--no-token", "--no-telemetry"]) {
      const r = cliEnv({ GENCLASS_TEST_DIST_TAGS: tags }, app(), "init", "--yes", "--no-install", flag);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(`Version    @genclass/runtime ${VERSION} (npm dist-tags not checked)`);
      expect(r.out).not.toContain("Newer");
    }
    const off = cli(app(), "init", "--yes", "--no-install");
    expect(off.out).toContain(`Version    @genclass/runtime ${VERSION}\n`);
    expect(off.out).not.toContain("Newer");
  });

  it("an older @genclass/runtime in the project (0.2.x) is upgraded to this version, not kept", () => {
    const dir = app({ "@genclass/runtime": "^0.2.0" });
    mkdirSync(join(dir, "node_modules/@genclass/runtime"), { recursive: true });
    writeFileSync(join(dir, "node_modules/@genclass/runtime/package.json"), JSON.stringify({ name: "@genclass/runtime", version: "0.2.2" }));
    const dry = cli(dir, "init", "--dry-run");
    expect(dry.out).toContain(`@genclass/runtime 0.2.2 is older than this init (${VERSION}); init upgrades it`);
    expect(dry.out).toContain(`Install  npm install @genclass/runtime@^${VERSION} --no-audit --no-fund`);
    const r = cli(dir, "init", "--yes", "--no-install");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`--no-install: upgrade @genclass/runtime yourself (npm install @genclass/runtime@^${VERSION} --no-audit --no-fund)`);
    // set up already: init again offers the upgrade alone
    const again = cli(dir, "init", "--dry-run");
    expect(again.out).toContain(`@genclass/runtime 0.2.2 is older than this init. Will run: npm install @genclass/runtime@^${VERSION}`);
    // the same version (or a newer one) is left alone
    writeFileSync(join(dir, "node_modules/@genclass/runtime/package.json"), JSON.stringify({ name: "@genclass/runtime", version: VERSION }));
    expect(cli(dir, "init", "--yes", "--no-install").out).toContain("Nothing to do");
  });

  it("help names the newest line's behaviour", () => {
    const r = cli(app(), "init", "--help");
    expect(r.out).toContain("--no-network");
    expect(r.out).toContain(`installs @genclass/runtime (this version, ${VERSION}; an older one already in the`);
  });
});
