// genclass doctor (src/doctor.mjs): each thing that keeps a setup from working is found and comes with its fix, a good
// setup is said to be good, and --fix writes only GenClass's own marked lines, after showing them.
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUILD } from "../src/assets.mjs";
import { run } from "../src/cli.mjs";
import { checkSetup, doctor, importedFirst, repaired } from "../src/doctor.mjs";
import { isolate, printed, tempDir, TOKEN, viteApp, write } from "./helpers.js";

isolate();

const CONFIG = 'import "../genclass.config"; // genclass:init\n';
const AUTO = 'import "@genclass/runtime/auto"; // genclass:init\n';
const REST = 'import { createRoot } from "react-dom/client";\n\ncreateRoot(document.getElementById("root")).render("Shop");\n';
const OPTIONS = `// genclass:init start\nglobalThis.GENCLASS_CONFIG = { token: "${TOKEN}", analytics: true, watch: true };\n// genclass:init end\n`;
const TAG = (at = "@1.0.0", more = "") => `<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime${at}/dist/genclass.global.min.js"${more} defer data-token="${TOKEN}"></script> <!-- genclass:init -->`;
const page = (head: string) => `<!doctype html>\n<html>\n  <head>\n    <title>Shop</title>\n${head}\n  </head>\n  <body><p>Hi</p></body>\n</html>\n`;

/** A Vite app with GenClass as setup writes it, `files` on top. */
function app(files: Record<string, string> = {}, { version = "1.0.0" as string | null, pkg = {} } = {}): string {
  const dir = tempDir();
  viteApp(dir, { dependencies: { react: "^19.0.0", "@genclass/runtime": "^1.0.0" }, ...pkg });
  write(dir, { "src/main.jsx": CONFIG + AUTO + REST, "genclass.config.js": OPTIONS, ...(version ? { "node_modules/@genclass/runtime/package.json": JSON.stringify({ version }) } : {}), ...files });
  return dir;
}
const site = (html: string, files: Record<string, string> = {}) => {
  const dir = tempDir();
  write(dir, { "index.html": html, ...files });
  return dir;
};
const deps = { node: "22.1.0", tags: async () => ({ latest: "1.0.0" }) };
type Row = { id: string; state: string; detail: string; fix?: string };
const rows = async (dir: string, d: object = {}) => ((await checkSetup({ cwd: dir }, { ...deps, ...d })).rows as Row[]).filter((r) => r.state !== "ok");
const ids = async (dir: string, d: object = {}) => (await rows(dir, d)).map((r) => `${r.id} ${r.state}`);
const one = async (dir: string, id: string) => (await rows(dir)).find((r) => r.id === id)!;
const flat = (s: string) => s.replace(/\s+/g, " ");
const text = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

describe("genclass doctor: a setup that works", () => {
  it("what setup writes passes every check, exit 0, with the line about localhost", async () => {
    const dir = app();
    expect(await ids(dir)).toEqual([]);
    const said = flat(await printed(async () => expect(await doctor({ cwd: dir }, deps)).toBe(0)));
    expect(said).toContain("GenClass is set up correctly in these files.");
    expect(said).toContain("Nothing is sent from localhost");
    // not where no dashboard fills: no key, or telemetry off
    for (const c of ["{}", `{ token: "${TOKEN}", telemetry: false }`]) expect(await printed(() => doctor({ cwd: app({ "genclass.config.js": `globalThis.GENCLASS_CONFIG = ${c};\n` }) }, deps))).not.toContain("your dashboard fills");
  });

  it("so does a pinned script tag, and an import after comments, a directive, styles and types", async () => {
    expect(await ids(site(page(`    ${TAG()}`)))).toEqual([]);
    expect(importedFirst(`"use client";\n// import x from "y"\n/*\nimport z from "z"\n*/\nimport type { A } from "./a";\nimport "./index.css";\n${AUTO}${REST}`)).toBe(true);
    expect(importedFirst(REST + AUTO)).toBe(false);
    expect(importedFirst(`import genclass, {\n  GenClass,\n} from "@genclass/runtime/auto";\n${REST}`)).toBe(true);
    expect(importedFirst(`import {\n  a,\n} from "./a";\n${AUTO}`)).toBe(false);
  });

  it("nor is any of these said to be wrong: a manual tag with GenClass.init(), an options script before the tag, GenClass's own copy, a committed build", async () => {
    const manual = '<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js" data-manual></script>';
    expect(await ids(site(page(`${manual}\n<script>GenClass.init({ token: "${TOKEN}" });</script>`)))).toEqual([]);
    expect(await ids(site(page(`${manual}\n<script src="app.js"></script>`), { "app.js": `GenClass.init({ token: "${TOKEN}" });\n` }))).toEqual([]);
    expect(await ids(site(page(`<script src="genclass.config.js"></script>\n${TAG().replace(/ data-token="[^"]*"/, "")}`), { "genclass.config.js": OPTIONS }))).toEqual([]);
    const runtime = 'warn("window.GENCLASS_CONFIG"); warn("allow it in your Content-Security-Policy"); GenClass.init(o);';
    expect(await ids(site(page(`<script src="/genclass.global.min.js" data-token="${TOKEN}" defer></script>`), { "genclass.global.min.js": runtime }))).toEqual([]);
    expect(await ids(app({ "docs/assets/index-BxK3a9Qz.js": `${"a=1;".repeat(1500)}${runtime}` }))).toEqual([]);
  });
});

describe("genclass doctor: what goes wrong", () => {
  it("Node too old, no app here, GenClass not set up, the package there but not started", async () => {
    expect(await ids(app(), { node: "18.19.0" })).toEqual(["node bad"]);
    const root = tempDir();
    write(root, { "package.json": "{}" });
    viteApp(join(root, "apps", "shop"));
    expect((await rows(root))[0]).toMatchObject({ id: "app", state: "bad", fix: "npx genclass doctor --cwd apps/shop" });
    expect((await rows(join(root, "apps", "shop")))[0]).toMatchObject({ id: "start", state: "bad", detail: "It is not in this app yet.", fix: "npx genclass setup" });
    expect((await one(app({ "src/main.jsx": REST, "genclass.config.js": "" }), "start")).detail).toContain("no file starts it");
  });

  it("the package missing from package.json, not installed, or behind npm's latest (offline: this command's)", async () => {
    expect(await one(app({}, { version: null, pkg: { dependencies: { react: "^19.0.0" } } }), "package")).toMatchObject({ state: "bad", fix: "npm install @genclass/runtime" });
    expect(await one(app({}, { version: null }), "package")).toMatchObject({ state: "bad", fix: "npm install" });
    const old = app({ "pnpm-lock.yaml": "" }, { version: "0.9.0" });
    expect(await one(old, "package")).toMatchObject({ state: "warn", detail: expect.stringContaining("0.9.0 is installed. The newest is 1.0.0"), fix: "pnpm add @genclass/runtime@latest" });
    expect(await ids(old, { tags: async () => null })).toContain("package warn");
    expect(await ids(app({}, { version: "1.1.0-beta.1" }))).toEqual([]);
    expect(await ids(app({ ".pnp.cjs": "" }, { version: null }))).toEqual([]);
  });

  it("imported late, options imported without GenClass, options set in GenClass's own file", async () => {
    expect(await one(app({ "src/main.jsx": REST.replace("\n\n", `\n${CONFIG}${AUTO}\n`) }), "order")).toMatchObject({ state: "warn", fix: "npx genclass doctor --fix" });
    expect(await one(app({ "src/main.jsx": CONFIG + REST }), "start")).toMatchObject({ state: "bad", fix: "npx genclass doctor --fix" });
    expect(await one(app({ "src/main.jsx": `import "@genclass/runtime/auto";\n${REST}globalThis.GENCLASS_CONFIG = { token: "${TOKEN}" };\n`, "genclass.config.js": "" }), "key")).toMatchObject({ state: "bad", detail: expect.stringContaining("Imports run first") });
  });

  it("the options imported after GenClass (an import sorter does it), or not at all: GenClass starts without the key", async () => {
    const sorted = app({ "src/main.jsx": AUTO + REST.replace("\n\n", `\n${CONFIG}\n`) });
    expect(await rows(sorted)).toMatchObject([{ id: "key", state: "bad", detail: expect.stringContaining("src/main.jsx imports genclass.config.js after GenClass"), fix: "npx genclass doctor --fix" }]);
    await printed(async () => expect(await doctor({ cwd: sorted, fix: true, yes: true }, deps)).toBe(0));
    expect(text(sorted, "src/main.jsx")).toBe(CONFIG + AUTO + REST);
    expect((await one(app({ "src/main.jsx": (AUTO + CONFIG + REST).replaceAll(" // genclass:init", "") }), "key")).fix).toBe("Move that import to the line above GenClass's.");
    expect(await rows(app({ "src/main.jsx": AUTO + REST }))).toMatchObject([{ id: "key", state: "warn", detail: expect.stringContaining("No file read here imports genclass.config.js") }]);
  });

  it("started twice, and options in GenClass.init() after it started by itself", async () => {
    expect(await one(app({ "index.html": page(`    ${TAG()}`) }), "twice")).toMatchObject({ state: "warn", detail: expect.stringContaining("counted twice") });
    expect(await one(app({ "src/other.js": 'import { GenClass } from "@genclass/runtime";\nGenClass.init({ mode: "guard" });\n' }), "options")).toMatchObject({ state: "warn", detail: expect.stringContaining("src/other.js:2") });
  });

  it("a script tag with no fixed version or an old one, and one after another script", async () => {
    expect((await one(site(page(`    ${TAG("")}`)), "tag")).detail).toContain("names no fixed version");
    expect((await one(site(page(`    ${TAG("@latest")}`)), "tag")).detail).toContain("names no fixed version");
    expect((await one(site(page(`    ${TAG("@0.3.5")}`)), "tag")).detail).toContain("loads 0.3.5");
    expect(await ids(site(page(`    <script src="/a.js"></script>\n    ${TAG()}`)))).toEqual(["order warn"]);
    expect(await ids(site(page(`    <script async src="/a.js"></script>\n    <script>theme()</script>\n    ${TAG()}`)))).toEqual([]);
  });

  it("the key: missing, only on this computer (.genclass.local, .env.local), not a key, dropped by the build", async () => {
    const none = { "genclass.config.js": "globalThis.GENCLASS_CONFIG = {};\n" };
    expect(await one(app(none), "key")).toMatchObject({ state: "warn", fix: "npx genclass setup" });
    expect(await one(app({ ...none, ".genclass.local": `GENCLASS_TOKEN=${TOKEN}\n` }), "key")).toMatchObject({ state: "bad", detail: expect.stringContaining("only in .genclass.local"), fix: "npx genclass init" });
    const env = { "genclass.config.js": "globalThis.GENCLASS_CONFIG = { token: import.meta.env.VITE_KEY };\n" };
    expect(await one(app({ ...env, ".env.local": `VITE_KEY=${TOKEN}\n` }), "key")).toMatchObject({ state: "warn", detail: expect.stringContaining("only .env.local sets it"), fix: expect.stringContaining("your host's settings") });
    expect(await one(app({ ...env, ".env": `VITE_KEY=${TOKEN}\n` }), "key")).toMatchObject({ state: "warn", detail: expect.stringContaining("genclass.config.js:1") });
    expect(await one(app({ "genclass.config.js": 'globalThis.GENCLASS_CONFIG = { token: "gc_short" };\n' }), "key")).toMatchObject({ state: "bad" });
    expect(await one(app({}, { pkg: { sideEffects: false } }), "key")).toMatchObject({ state: "bad", detail: expect.stringContaining("sideEffects"), fix: "npx genclass init" });
    expect(await one(app({ "genclass.config.js": OPTIONS.replace("analytics", "telemetry: false, analytics") }), "telemetry")).toMatchObject({ state: "warn" });
  });

  it("GenClass started in a way that is not followed is not said to be missing", async () => {
    const dir = site(page(""), { "load.js": 'const s = document.createElement("script");\ns.src = "https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js";\n' });
    expect(await ids(dir)).toEqual(["key warn"]);
    expect((await one(dir, "key")).detail).toContain("load.js:2");
  });

  it("Vite 7's settings, and an old server pinned for the coding agent", async () => {
    expect(await one(app({}, { pkg: { devDependencies: { vite: "^7.0.0" } } }), "vite")).toMatchObject({ state: "warn", fix: "npx genclass setup" });
    const mcp = (v: string) => app({ ".mcp.json": JSON.stringify({ mcpServers: { genclass: { command: "npx", args: ["-y", `@genclass/mcp@${v}`] } } }) });
    expect(await one(mcp("0.1.0"), "agent")).toMatchObject({ state: "warn", fix: `Write @genclass/mcp@${BUILD.mcpVersion} there.` });
    expect(await ids(mcp(BUILD.mcpVersion))).toEqual([]);
  });
});

describe("genclass doctor: a setup it cannot follow is something to look at, never broken", () => {
  const NPM = 'import { GenClass } from "@genclass/runtime";\n';
  const NONE = { "genclass.config.js": "" };

  it("GenClass.init under another name is a start", async () => {
    for (const main of [`${NPM}const { init } = GenClass;\ninit({ token: "${TOKEN}" });\n`, `import gc from "@genclass/runtime";\ngc.init({ token: "${TOKEN}" });\n`]) expect([main, await ids(app({ "src/main.jsx": main, ...NONE }))]).toEqual([main, []]);
  });

  it("GenClass handed to the app's own code, imported from an address, or in a file with a very long line", async () => {
    for (const [f, body, at] of [
      ["src/main.jsx", `${NPM}boot(GenClass);\n`, "src/main.jsx:1"],
      ["src/main.jsx", 'import("https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/auto.js");\n', "src/main.jsx:1"],
      ["src/main.jsx", `const img = "${"A".repeat(6000)}";\nGenClass.init({});\n`, "src/main.jsx"],
    ] as const) {
      const dir = app({ [f]: body, ...NONE });
      expect(await rows(dir)).toMatchObject([{ id: "start", state: "warn", detail: expect.stringContaining(`but ${at} may start it`), fix: expect.stringContaining("npx genclass setup") }]);
      expect(flat(await printed(async () => expect(await doctor({ cwd: dir }, deps)).toBe(0)))).toContain("Nothing here is broken. 1 thing to look at.");
    }
  });

  it("GenClass started by a package of the repository, by its other code, or by an installed package", async () => {
    const root = tempDir();
    const shop = (deps_: object, main = 'import "@acme/ui";\n') => {
      viteApp(join(root, "apps/shop"), { dependencies: { react: "^19.0.0", ...deps_ } });
      write(root, { "apps/shop/src/main.jsx": main });
      return join(root, "apps/shop");
    };
    write(root, {
      "pnpm-workspace.yaml": "packages: [apps/*, packages/*]\n",
      "packages/ui/package.json": '{"name":"@acme/ui","dependencies":{"@acme/monitor":"workspace:*"},"devDependencies":{"vite":"^8.0.0"}}',
      "packages/monitor/package.json": '{"name":"@acme/monitor","dependencies":{"@genclass/runtime":"^1.0.0"}}',
      "packages/monitor/src/index.js": `${NPM}\nGenClass.init({ token: "${TOKEN}" });\n`,
    });
    expect(await rows(shop({ "@acme/ui": "workspace:*" }))).toMatchObject([{ id: "start", state: "warn", detail: expect.stringContaining("../../packages/monitor/src/index.js:3") }]);
    // not used by this app: GenClass is not here
    expect(await rows(shop({}, ""))).toMatchObject([{ id: "start", state: "bad" }]);
    write(root, { "shared/start.js": `${NPM}GenClass.init({ token: "${TOKEN}" });\n` });
    expect(await rows(shop({}, 'import "../../../shared/start";\n'))).toMatchObject([{ id: "start", state: "warn", detail: expect.stringContaining("../../shared/start.js:2") }]);
    const dir = app({ "src/main.jsx": 'import "@acme/monitor";\n', ...NONE, "node_modules/@acme/monitor/package.json": '{"name":"@acme/monitor","dependencies":{"@genclass/runtime":"^1.0.0"}}' }, { version: null, pkg: { dependencies: { react: "^19.0.0", "@acme/monitor": "^2.0.0" } } });
    expect(await rows(dir)).toMatchObject([{ id: "start", state: "warn", detail: expect.stringContaining("the package @acme/monitor") }]);
  });

  it("a key that the build fills in, the package from an import map, GenClass.init() of a tag that is not in these files", async () => {
    const tag = '<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js" data-token="%VITE_KEY%"></script>';
    expect(await ids(site(page(tag)))).toEqual(["key warn"]);
    expect(await ids(app({ "genclass.config.js": 'globalThis.GENCLASS_CONFIG = { token: "__GENCLASS_KEY__" };\n' }))).toEqual(["key warn"]);
    const map = '<script type="importmap">{ "imports": { "@genclass/runtime/auto": "https://esm.sh/@genclass/runtime@1.0.0/auto" } }</script>';
    expect(await ids(site(page(map), { "src/main.js": CONFIG + AUTO, "genclass.config.js": OPTIONS }))).toEqual([]);
    expect(await ids(site(page('<script src="app.js"></script>'), { "app.js": `GenClass.init({ token: "${TOKEN}" });\n` }))).toEqual([]);
  });
});

describe("genclass doctor: exit 1 is for what is certainly broken", () => {
  const NOKEY = CONFIG + AUTO;
  const PLAIN = '<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js"></script>';
  const LOCAL = { ".genclass.local": `GENCLASS_TOKEN=${TOKEN}\n` };
  const START = { "src/main.jsx": 'import "@genclass/runtime/auto";\n' };
  const meta = (content: string) => ({ "index.html": page(`<meta name="genclass" content="${content}">`).replace("<p>Hi</p>", '<script type="module" src="/src/main.jsx"></script>') });
  const key = (token: string) => ({ "src/main.jsx": NOKEY, "genclass.config.js": `globalThis.GENCLASS_CONFIG = { token: "${token}" };\n` });
  const none = { "src/main.jsx": REST, "genclass.config.js": "" };

  it.each<[string, () => string, string[]]>([
    ["a tag in a page over 1 MB", () => site(page(`${TAG()}\n<!-- ${"x".repeat(1_000_100)} -->`)), ["start warn"]],
    ["a tag without quotes and https:", () => site(page(`<script src=//cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js data-token=${TOKEN}></script>`)), []],
    ["a tag in a server's template", () => app({ ...none, "resources/views/app.blade.php": PLAIN }), ["start warn"]],
    ["a tag in an .ejs template", () => app({ ...none, "views/layout.ejs": PLAIN }), ["start warn"]],
    ["a start in a folder named test", () => app({ ...none, "src/test/setup.js": AUTO }), ["start warn"]],
    ["a start named in package.json", () => app({ ...none, "package.json": '{"name":"shop","browser":"@genclass/runtime/auto","dependencies":{"@genclass/runtime":"^1.0.0"},"devDependencies":{"vite":"^8.0.0"}}' }), ["start warn"]],
    ["a script named in angular.json", () => app({ ...none, "package.json": '{"name":"shop","dependencies":{"@angular/core":"^21.0.0","@genclass/runtime":"^1.0.0"}}', "angular.json": '{"scripts":["node_modules/@genclass/runtime/dist/genclass.global.min.js"]}' }), ["start warn"]],
    ["a kind of app that setup does not know", () => site("", { "package.json": '{"name":"docs"}', ".vitepress/theme/index.ts": AUTO }), ["app warn"]],
    ["a key in a server's template and in .genclass.local", () => app({ ...LOCAL, ...START, "genclass.config.js": "", "resources/views/app.blade.php": '<meta name="genclass" content="token={{ $key }}">' }), ["key warn"]],
    ["a key the build fills in and .genclass.local", () => app({ ...LOCAL, ...START, "genclass.config.js": "", ...meta("%VITE_GENCLASS%") }), ["key warn"]],
    ["a key with spaces around it", () => app(key(` ${TOKEN} `)), []],
    ["a placeholder for the key", () => app(key("REPLACE_WITH_GENCLASS_TOKEN")), ["key warn"]],
  ])("%s exits 0", async (_name, dir, said) => {
    const d = dir();
    expect(await ids(d)).toEqual(said);
    await printed(async () => expect(await doctor({ cwd: d }, deps)).toBe(0));
    // while a key with letters missing is broken
    expect(await ids(app(key("gc_short")))).toEqual(["key bad"]);
  });

  it("60,000 empty lines, or an import and 1,500 blanks, keep it no longer than any file", async () => {
    for (const main of ["\n".repeat(60000) + REST + CONFIG + AUTO, `${REST}${CONFIG}${AUTO}import ${" ".repeat(1500)}x;\n`]) {
      const dir = app({ "src/main.jsx": main });
      const t = Date.now();
      expect(await ids(dir)).toEqual(["order warn"]);
      expect(Date.now() - t).toBeLessThan(1000);
    }
  });

  it("the package listed further up in the repository is not missing", async () => {
    const root = tempDir();
    write(root, { "nx.json": "{}", "package.json": '{"dependencies":{"@genclass/runtime":"^1.0.0"}}', "node_modules/@genclass/runtime/package.json": '{"version":"1.0.0"}' });
    const dir = join(root, "apps", "shop");
    viteApp(dir);
    write(dir, { "src/main.jsx": CONFIG + AUTO, "genclass.config.js": OPTIONS });
    expect(await ids(dir)).toEqual([]);
  });

  it("a file that no browser gets, as far as the files show, is something to look at", async () => {
    const server = app({ "src/main.jsx": REST, "server.js": `import express from "express";\n${AUTO}express().listen(3000);\n` });
    expect(await one(server, "start")).toMatchObject({ state: "warn", detail: "server.js imports express, so it runs on a server. GenClass only works in a browser." });
    const unused = app({ "src/main.jsx": REST, "src/unused.js": CONFIG + AUTO });
    expect(await one(unused, "start")).toMatchObject({ state: "warn", detail: "No file read here loads src/unused.js, so GenClass may never start." });
    expect(await ids(app({ "src/main.jsx": `import "./setup";\n${REST}`, "src/setup.js": CONFIG + AUTO }))).toEqual([]);
  });

  it("GenClass.init({ telemetry: false }) in an opt-out button is not to be made the app's own options", async () => {
    const button = (o: string) => one(app({ "src/privacy.js": `import { GenClass } from "@genclass/runtime";\nexport const optOut = () => GenClass.init(${o});\n` }), "options");
    for (const o of ["{ telemetry: false }", "{ telemetry: allowed }"]) {
      const { fix } = await button(o);
      expect(fix).toContain('localStorage.setItem("genclass.telemetry", "off")');
      expect(fix).toContain("Do not move them to window.GENCLASS_CONFIG");
    }
    expect((await button('{ mode: "guard" }')).fix).toBe("Put them in window.GENCLASS_CONFIG, in a file imported before GenClass.");
  });
});

describe("genclass doctor: a Content-Security-Policy", () => {
  const csp = async (file: string, body: string) => (await rows(app({ [file]: body })))[0] ?? null;
  const headers = (policy: string) => `/*\n  Content-Security-Policy: ${policy}\n`;

  it("says it blocks GenClass only when the files show it", async () => {
    expect(await csp("_headers", headers("default-src 'self'; connect-src 'self' https://api.example.com"))).toMatchObject({ id: "csp", state: "bad", fix: "Allow https://genclass.dev in connect-src." });
    expect(await csp("_headers", headers("default-src 'self'"))).toMatchObject({ state: "bad" });
    expect(await csp("index.html", page(`<meta http-equiv="Content-Security-Policy" content="connect-src 'self'">`))).toMatchObject({ state: "bad" });
  });

  it("a policy that may be for the API, an admin page or images only is not said to break the app", async () => {
    for (const [f, body] of [
      ["server.js", `import helmet from "helmet";\napp.use(helmet({ contentSecurityPolicy: { directives: { connectSrc: ["'self'"] } } }));\n`],
      ["vercel.json", JSON.stringify({ headers: [{ source: "/api/(.*)", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'" }] }] })],
      ["_headers", "/admin/*\n  Content-Security-Policy: default-src 'self'\n"],
      ["embed.html", page(`<meta http-equiv="Content-Security-Policy" content="connect-src 'self'">`)],
    ] as const) expect([f, await csp(f, body)]).toEqual([f, expect.objectContaining({ id: "csp", state: "warn", detail: expect.stringContaining("On a page it covers"), fix: "If it covers your pages, allow https://genclass.dev in connect-src." })]);
    expect(await csp("next.config.js", `module.exports = { images: { contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;" } };\n`)).toBeNull();
  });

  it("is quiet when the policy lets it through", async () => {
    for (const p of ["connect-src 'self' https://genclass.dev", "default-src 'self'; connect-src https:", "default-src *", "connect-src 'self'\n    https://genclass.dev", "script-src 'self'"]) expect([p, await csp("_headers", headers(p))]).toEqual([p, null]);
    expect(await csp("server.js", `// Content-Security-Policy: connect-src 'self'\n`)).toBeNull();
  });

  it("says it could not be read for certain when code makes it, it only reports, or there are two", async () => {
    for (const [f, body] of [
      ["next.config.js", 'const csp = `default-src \'self\'; connect-src \'self\' ${hosts}`;\nexport const h = { key: "Content-Security-Policy", value: csp };\n'],
      ["middleware.js", 'headers.set("Content-Security-Policy", "connect-src " + hosts);\n'],
      ["server.js", 'app.use(helmet({ contentSecurityPolicy: { directives: { connectSrc: hosts } } }));\n'],
      ["server.js", "app.use(helmet());\n"],
      ["_headers", "/*\n  Content-Security-Policy-Report-Only: connect-src 'self'\n"],
      ["_headers", "/a\n  Content-Security-Policy: connect-src 'self'\n/b\n  Content-Security-Policy: connect-src https://genclass.dev\n"],
    ] as const) expect([body, await csp(f, body)]).toEqual([body, expect.objectContaining({ id: "csp", state: "warn", fix: expect.stringContaining("https://genclass.dev in connect-src") })]);
  });

  it("a script tag needs its host too, and a runtime before 1.0.0 the text model's", async () => {
    const dir = site(page(`    ${TAG()}`), { _headers: headers("script-src 'self'; connect-src https://genclass.dev") });
    expect(await one(dir, "csp")).toMatchObject({ state: "bad", fix: "Allow https://cdn.jsdelivr.net in script-src." });
    expect((await one(app({ _headers: headers("connect-src https://genclass.dev; script-src 'self'") }, { version: "0.3.5" }), "csp")).fix).toContain("'wasm-unsafe-eval' in script-src");
  });
});

describe("genclass doctor: the sources a policy allows", () => {
  const html = (policy: string, tag = TAG()) => site(page(`<meta http-equiv="Content-Security-Policy" content="${policy}">\n${tag}`));

  it("every host, however it is written, lets GenClass through; another host's pattern does not", async () => {
    for (const source of ["https://*", "https://*:443", "https://*:*", "*:*", "*", "https:"]) expect([source, await ids(html(`default-src 'self' ${source}`))]).toEqual([source, []]);
    expect(await one(html("default-src 'self' https://*.dev"), "csp")).toMatchObject({ state: "bad", fix: "Allow https://cdn.jsdelivr.net in script-src." });
  });

  it("'self' may be the collector's own address; it is never genclass.dev's", async () => {
    const own = (to: string) => `<script src="/genclass.global.min.js" data-manual></script><script>GenClass.init({ token: "${TOKEN}", telemetry: { endpoint: "https://${to}/v1" } });</script>`;
    expect(await ids(html("default-src 'self' 'unsafe-inline'", own("shop.example")))).toEqual(["csp warn"]);
    expect(await ids(html("default-src 'self' 'unsafe-inline'", own("genclass.dev")))).toEqual(["csp bad"]);
  });
});

describe("genclass doctor --fix", () => {
  const late = `import x from "./x"; // mine\n${CONFIG}${AUTO}${REST}`;

  it("puts the marked lines first, brings GenClass's import back, pins the marked tag, and touches nothing else", async () => {
    expect(repaired(late)).toBe(`${CONFIG}${AUTO}import x from "./x"; // mine\n${REST}`);
    expect(repaired(`"use client";\r\n${(REST + CONFIG).replace(/\n/g, "\r\n")}`)).toBe(`"use client";\r\n${(CONFIG + AUTO + REST).replace(/\n/g, "\r\n")}`);
    // lines without the marker are the person's own
    const mine = REST + AUTO.replace(" // genclass:init", "");
    expect(repaired(mine)).toBe(mine);
    const dir = site(page(`    ${TAG("")}`));
    await printed(async () => expect(await doctor({ cwd: dir, fix: true, yes: true }, deps)).toBe(0));
    expect(text(dir, "index.html")).toBe(page(`    ${TAG()}`));
    const two = site(page(`    ${TAG()}`), { "about.html": page(`    ${TAG("@0.3.5")}`), "help.html": page(`    ${TAG("")}`) });
    expect((await one(two, "tag")).detail).toBe("about.html:5 (and 1 more) loads 0.3.5. The newest is 1.0.0.");
    await printed(async () => expect(await doctor({ cwd: two, fix: true, yes: true }, deps)).toBe(0));
    expect(await ids(two)).toEqual([]);
    // a tag with an integrity attribute is not rewritten: the hash is that version's
    const fixed = site(page(`    ${TAG("@0.3.5", ' integrity="sha384-x"')}`));
    expect((await checkSetup({ cwd: fixed }, deps)).changes).toEqual([]);
  });

  it("leaves every other byte alone: line endings, a commented copy of the tag, a line in a string, a file in another encoding", async () => {
    expect(repaired(`import x from "./x";\r\n${AUTO}const a = 1;\nconst b = 2;\r\n`)).toBe(`${AUTO.trim()}\r\nimport x from "./x";\r\nconst a = 1;\nconst b = 2;\r\n`);
    const quoted = `const s = \`\n${AUTO}\`;\nimport x from "./x";\n${CONFIG}${AUTO}`;
    expect(repaired(quoted)).toBe(quoted);
    // the live tags are pinned, each at its own place, and not the copy in the comment
    const html = (a: string, b: string) => page(`<!--\n${TAG("@0.3.5")}\n-->\n${TAG(a)}\n${TAG(b)}`);
    const two = site(html("@0.3.5", ""));
    await printed(async () => expect(await doctor({ cwd: two, fix: true, yes: true }, deps)).toBe(0));
    expect(text(two, "index.html")).toBe(html("@1.0.0", "@1.0.0"));
    const dir = app();
    const latin1 = Buffer.concat([Buffer.from([0x2f, 0x2f, 0xe9, 0x0a]), Buffer.from(REST + CONFIG + AUTO)]);
    writeFileSync(join(dir, "src/main.jsx"), latin1);
    expect(flat(await printed(() => doctor({ cwd: dir, fix: true, yes: true }, deps)))).toContain("A file was left as it was");
    expect(readFileSync(join(dir, "src/main.jsx")).equals(latin1)).toBe(true);
    // a file that cannot be written stops nothing
    const locked = app({ "src/main.jsx": AUTO + CONFIG + REST });
    chmodSync(join(locked, "src/main.jsx"), 0o444);
    expect(flat(await printed(async () => expect(await doctor({ cwd: locked, fix: true, yes: true }, deps)).toBe(1)))).toContain("A file was left as it was");
  });

  it("leaves a line alone that holds more than setup wrote there, and a file with a byte order mark, and says so", async () => {
    const LATE = 'import "./polyfills";\n';
    const kept = async (files: Record<string, string>, dir = app(files)) => {
      const before = Object.keys(files).map((f) => text(dir, f));
      const said = flat(await printed(() => doctor({ cwd: dir, fix: true, yes: true }, deps)));
      expect(Object.keys(files).map((f) => text(dir, f))).toEqual(before);
      return said;
    };
    expect(await kept({ "src/main.jsx": `${LATE}${CONFIG}import "@genclass/runtime/auto"; import "./x"; // genclass:init\n` })).toContain("--fix leaves this file alone: a line marked genclass:init holds other code too.");
    expect(await kept({ "src/main.jsx": `\uFEFF${LATE}${CONFIG}${AUTO}` })).toContain("--fix leaves this file alone: it starts with an invisible mark (a byte order mark).");
    const line = { "index.html": `<!doctype html>\n<html><head>${TAG("@0.3.5")}<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@0.3.5/dist/genclass.global.js" data-manual></script></head><body></body></html>\n` };
    await kept(line, site(line["index.html"]));
    expect((await one(site(line["index.html"]), "tag")).fix).toContain("--fix leaves this one alone");
  });

  it("the change it shows holds no whole key", async () => {
    const said = await printed(() => doctor({ cwd: site(page(`    ${TAG("@0.3.5")}`)), fix: true }, deps));
    expect(said).toContain("genclass.global.min.js");
    expect(said).not.toContain(TOKEN);
  });

  it("shows the change and writes nothing without --yes when there is no terminal; writes with it, then checks again", async () => {
    const dir = app({ "src/main.jsx": late });
    const said = flat(await printed(async () => expect(await doctor({ cwd: dir, fix: true }, deps)).toBe(1)));
    expect(said).toContain("src/main.jsx (modify)");
    expect(said).toContain("Nothing was written");
    expect(text(dir, "src/main.jsx")).toBe(late);
    const j = JSON.parse(await printed(async () => expect(await doctor({ cwd: dir, fix: true, yes: true, json: true }, deps)).toBe(0)));
    expect(j).toMatchObject({ ok: true, wrote: 1, fixable: [] });
    expect(text(dir, "src/main.jsx")).toBe(repaired(late));
    expect(flat(await printed(async () => expect(await doctor({ cwd: dir, fix: true, yes: true }, deps)).toBe(0)))).toContain("nothing here that --fix can write");
  });

  it("without --fix nothing is written", async () => {
    const dir = app({ "src/main.jsx": late, _headers: "/*\n  Content-Security-Policy: default-src 'self'\n" });
    const tree = () => (readdirSync(dir, { recursive: true }) as string[]).sort().map((f) => [f, statSync(join(dir, f)).mtimeMs]);
    const before = tree();
    await printed(async () => expect(await doctor({ cwd: dir, yes: true }, deps)).toBe(1));
    expect(tree()).toEqual(before);
  });
});

describe("genclass doctor: how it runs", () => {
  it("through the command, with no account: --json as data, --fix only here, exit 2 for a wrong option", async () => {
    vi.stubEnv("GENCLASS_TEST_DIST_TAGS", '{"latest":"1.0.0"}');
    const net = vi.spyOn(globalThis, "fetch");
    const j = JSON.parse(await printed(async () => expect(await run(["doctor", "--json", "--cwd", app()])).toBe(0)));
    expect(j).toMatchObject({ ok: true, app: "shop", framework: "Vite + React", wrote: 0 });
    expect(j.checks.every((r: Row) => r.state === "ok")).toBe(true);
    expect(net).not.toHaveBeenCalled();
    vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
    expect(await run(["doctor", "--frob"])).toBe(2);
    expect(await run(["doctor", "extra"])).toBe(2);
    expect(await run(["status", "--fix"])).toBe(2);
    vi.unstubAllEnvs();
  });

  it("fits 58 columns, with no dash in its words", async () => {
    vi.stubEnv("COLUMNS", "58");
    const dir = app({ "src/main.jsx": `import x from "./x";\n${CONFIG}${AUTO}${REST}`, "genclass.config.js": "globalThis.GENCLASS_CONFIG = {};\n", ".genclass.local": `GENCLASS_TOKEN=${TOKEN}\n`, _headers: "/*\n  Content-Security-Policy: default-src 'self'\n", ".mcp.json": '{"x":"@genclass/mcp@0.1.0"}' }, { version: "0.3.0" });
    const said = await printed(() => doctor({ cwd: dir }, deps));
    vi.unstubAllEnvs();
    expect(said).not.toMatch(/[\u2013\u2014]/);
    for (const l of said.split("\n")) expect([l, l.length <= 58]).toEqual([l, true]);
  });
});
