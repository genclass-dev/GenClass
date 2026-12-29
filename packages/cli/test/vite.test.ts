// The two build settings an app on Vite 7 or earlier needs with GenClass (src/vite.mjs): written only where it is
// safe, shown first, and taken out again.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectProject } from "../../runtime/bin/lib/detect.mjs";
import { addViteSettings } from "../src/actions.mjs";
import { planLeftovers, remove } from "../src/remove.mjs";
import { planViteRemoval, planViteSettings, VITE_FILE, VITE_MARK } from "../src/vite.mjs";
import { isolate, printed, tempDir, viteApp, write } from "./helpers.js";

isolate();

const app = (vite: string, files: Record<string, string> = {}) => {
  const dir = tempDir();
  viteApp(dir, { devDependencies: { vite, "@vitejs/plugin-react": "^5.0.0" } });
  write(dir, files);
  return dir;
};
const plan = (dir: string) => planViteSettings(dir, detectProject(dir));
const MULTI = 'import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n  server: { port: 3000 },\n});\n';
const noGit = () => null;

describe("genclass: Vite 7 and earlier need two settings (src/vite.mjs)", () => {
  it("Vite 8 needs nothing; neither does another kind of project, or a config that already has the build setting", () => {
    expect(plan(app("^8.3.4", { "vite.config.js": MULTI }))).toBeNull();
    expect(plan(app("^7.0.0", { "vite.config.js": MULTI.replace("plugins: [react()],", 'plugins: [react()],\n  worker: { format: "es" },') }))).toBeNull();
    expect(planViteSettings(tempDir(), { framework: "next", deps: { vite: "^7" } })).toBeNull();
    expect(planViteSettings(tempDir(), { framework: "vite", deps: {} })).toBeNull();
  });

  it("an app with no Vite config gets one, and remove deletes it", () => {
    const dir = app("^7.0.0");
    const p = plan(dir)!;
    expect(p.major).toBe(7);
    expect(p.change).toMatchObject({ file: "vite.config.js", kind: "create", before: "", after: VITE_FILE });
    expect(VITE_FILE).toContain('worker: { format: "es" }');
    expect(VITE_FILE).toContain('optimizeDeps: { exclude: ["@genclass/runtime"] }');
    writeFileSync(p.change!.path, p.change!.after);
    expect(plan(dir)).toBeNull();
    expect(planViteRemoval(dir)).toMatchObject({ file: "vite.config.js", kind: "delete" });
  });

  it("a config in the usual shape gets the two lines as its first keys, in its own indentation, and remove restores it byte for byte", () => {
    for (const [name, text] of [
      ["vite.config.js", MULTI],
      ["vite.config.ts", MULTI.replace(/\n/g, "\r\n")],
      ["vite.config.mjs", 'export default {\n\tplugins: [],\n};\n'],
    ] as const) {
      const dir = app("^6.2.0", { [name]: text });
      const p = plan(dir)!;
      expect(p.change, name).toMatchObject({ file: name, kind: "modify", before: text });
      const after = p.change!.after;
      const lines = after.split(/\r?\n/);
      const i = lines.findIndex((l) => l.includes(VITE_MARK));
      expect(lines[i], name).toMatch(/^\s+worker: \{ format: "es" \}, \/\/ genclass:vite$/);
      expect(lines[i + 1], name).toMatch(/^\s+optimizeDeps: \{ exclude: \["@genclass\/runtime"\] \}, \/\/ genclass:vite$/);
      // same indentation as the key that was first
      expect(/^\s+/.exec(lines[i])![0], name).toBe(/^\s+/.exec(lines[i + 2])![0]);
      expect(after.includes("\r\n"), name).toBe(text.includes("\r\n"));
      writeFileSync(p.change!.path, after);
      expect(plan(dir), name).toBeNull();
      const back = planViteRemoval(dir)!;
      expect(back, name).toMatchObject({ file: name, kind: "modify", after: text });
    }
    // a config on one line stays on one line, and comes back exactly too
    const one = 'import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n';
    const dir = app("^7.0.0", { "vite.config.js": one });
    const after = plan(dir)!.change!.after;
    expect(after).toBe('import { defineConfig } from "vite";\nexport default defineConfig({ worker: { format: "es" }, optimizeDeps: { exclude: ["@genclass/runtime"] }, /* genclass:vite */ plugins: [] });\n');
    writeFileSync(join(dir, "vite.config.js"), after);
    expect(planViteRemoval(dir)!.after).toBe(one);
  });

  // measured 2026-12-29: each of these stops with 'Invalid value "iife" for option "worker.format"' without the settings
  it.each([
    ["SvelteKit", { "@sveltejs/kit": "^2.0.0", svelte: "^5.0.0", vite: "^7.0.0" }, "vite.config.ts", 'import { sveltekit } from "@sveltejs/kit/vite";\n\nexport default defineConfig({\n\tplugins: [sveltekit()]\n});\n', '\tworker: { format: "es" }, // genclass:vite\n'],
    ["React Router", { "react-router": "^7.0.0", "@react-router/dev": "^7.0.0", react: "^19.0.0", vite: "^7.0.0" }, "vite.config.ts", "export default defineConfig({\n  plugins: [reactRouter()],\n});\n", '  worker: { format: "es" }, // genclass:vite\n'],
    ["Astro 5", { astro: "^5.0.0" }, "astro.config.mjs", "// @ts-check\nexport default defineConfig({});\n", 'defineConfig({ vite: { worker: { format: "es" }, optimizeDeps: { exclude: ["@genclass/runtime"] } }, /* genclass:vite */ });'],
    ["Astro 5 with Vite plugins", { astro: "^5.0.0" }, "astro.config.mjs", "export default defineConfig({\n  vite: {\n    plugins: [tailwindcss()],\n  },\n});\n", '  vite: {\n    worker: { format: "es" }, // genclass:vite\n'],
    ["Nuxt 3", { nuxt: "^3.10.0" }, "nuxt.config.ts", "export default defineNuxtConfig({\n  devtools: { enabled: true }\n})\n", '({\n  vite: { worker: { format: "es" }, optimizeDeps: { exclude: ["@genclass/runtime"] } }, // genclass:vite\n'],
  ])("%s takes them where it keeps Vite's settings, and remove gives the file back", (_name, dependencies, file, text, wrote) => {
    const dir = tempDir();
    write(dir, { "package.json": JSON.stringify({ name: "a", private: true, dependencies }), [file]: text });
    const p = plan(dir)!;
    expect(p.change).toMatchObject({ file, kind: "modify", before: text });
    expect(p.change!.after).toContain(wrote);
    writeFileSync(p.change!.path, p.change!.after);
    expect(plan(dir)).toBeNull();
    expect(planViteRemoval(dir)!.after).toBe(text);
  });

  it("a framework whose own Vite is 8 needs nothing, read from the copy it installed", () => {
    const dir = tempDir();
    write(dir, { "package.json": '{ "dependencies": { "astro": "^7.0.0" } }', "astro.config.mjs": "export default defineConfig({});\n", "node_modules/astro/package.json": '{ "version": "7.0.2" }', "node_modules/astro/node_modules/vite/package.json": '{ "version": "8.0.1" }' });
    expect(plan(dir)).toBeNull();
    write(dir, { "node_modules/astro/node_modules/vite/package.json": '{ "version": "7.3.8" }' });
    expect(plan(dir)!.major).toBe(7);
  });

  it("a function config, and settings of the app's own, are edited in place", () => {
    const fn = 'import { defineConfig } from "vite";\nexport default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, ".");\n  return {\n    plugins: [],\n    define: { a: "}" },\n  };\n});\n';
    const dir = app("^7.0.0", { "vite.config.js": fn });
    const after = plan(dir)!.change!.after;
    expect(after).toContain('  return {\n    worker: { format: "es" }, // genclass:vite\n');
    writeFileSync(join(dir, "vite.config.js"), after);
    expect(planViteRemoval(dir)!.after).toBe(fn);
    const mine = MULTI.replace("server: { port: 3000 },", 'worker: { plugins: () => [] },\n  optimizeDeps: { exclude: ["a"] },');
    const own = app("^7.0.0", { "vite.config.js": mine });
    const both = plan(own)!.change!.after;
    expect(both).toContain('worker: { format: "es", /* genclass:vite */ plugins: () => [] },');
    expect(both).toContain('optimizeDeps: { exclude: ["@genclass/runtime", /* genclass:vite */ "a"] },');
    writeFileSync(join(own, "vite.config.js"), both);
    expect(plan(own)).toBeNull();
    expect(planViteRemoval(own)!.after).toBe(mine);
    // a worker the app already starts as a module is bundled as one either way
    const modules = app("^7.0.0", { "vite.config.js": MULTI, "src/thumbs.js": 'export const w = new Worker(new URL("./resize.js", import.meta.url), { type: "module" });\n' });
    expect(plan(modules)!.change).toBeDefined();
  });

  it("a config it cannot edit without guessing is left alone, with the lines to add and why", () => {
    for (const [text, why] of [
      ['export default mergeConfig(base, { plugins: [] });\n', "not edit"],
      ["export default defineConfig(({ command }) => {\n  if (command === 'serve') {\n    return { plugins: [] };\n  }\n  return { base: '/x/' };\n});\n", "not edit"],
      [MULTI.replace("server: { port: 3000 },", 'worker: { format: "iife" },'), "worker.format"],
      [MULTI.replace("server: { port: 3000 },", "worker: shared,"), "worker setting"],
      // what comes later in the file would undo it
      ['import shared from "@acme/vite";\n' + MULTI.replace("server: { port: 3000 },", "...shared,"), "comes from elsewhere"],
      ["const shared = { worker: { plugins: () => [] } };\n" + MULTI.replace("server: { port: 3000 },", "...shared,"), "comes from elsewhere"],
      ['import shared from "@acme/vite";\n' + MULTI.replace("server: { port: 3000 },", "worker: { ...shared },"), "comes from elsewhere"],
      ["const config = { plugins: [] };\nconfig.worker = { format: 'iife' };\nexport default config;\n", "comes from elsewhere"],
    ] as const) {
      const p = plan(app("^7.0.0", { "vite.config.js": text }))!;
      expect(p, text).toMatchObject({ major: 7, file: "vite.config.js" });
      expect(p.change, text).toBeUndefined();
      expect(p.why, text).toContain(why);
      expect(p.lines, text).toEqual(['worker: { format: "es" },', 'optimizeDeps: { exclude: ["@genclass/runtime"] },']);
    }
    const workers = app("^7.0.0", { "vite.config.js": MULTI, "src/thumbs.js": 'export const w = new Worker(new URL("./resize.js", import.meta.url));\n' });
    expect(plan(workers)!.why).toContain("workers of its own");
  });

  it("a spread that plainly holds no worker setting is no reason to stop", () => {
    for (const files of [{ "vite.config.js": MULTI.replace("server: { port: 3000 },", "...(process.env.CI ? { base: '/x/' } : {}),") }, { "vite.config.js": 'import base from "./vite.base.js";\n' + MULTI.replace("server: { port: 3000 },", "...base,"), "vite.base.js": "export default { server: { port: 3000 } };\n" }]) {
      const dir = app("^7.0.0", files);
      expect(plan(dir)!.change!.after).toContain('  worker: { format: "es" }, // genclass:vite\n');
      write(dir, { "vite.base.js": "export default { worker: { plugins: () => [] } };\n" });
    }
  });

  it.each([
    ["a quoted key next door", "...base,", 'import base from "./base.js";\n', { "base.js": 'export default { "worker": { plugins: () => [] } };\n' }],
    ["a .json file", "...base,", 'import base from "./base.json";\n', { "base.json": '{ "worker": {} }\n' }],
    ["set on the object next door", "...base,", 'import { base } from "./base.js";\n', { "base.js": "export const base = {};\nbase.worker = {};\n" }],
    ["a function's result", "...base,", 'import { make } from "./base.js";\nconst base = make();\n', { "base.js": 'const k = "wor" + "ker";\nexport const make = () => ({ [k]: {} });\n' }],
    ["a call in the spread", "...make(),", 'import { make } from "./base.js";\n', { "base.js": "export const make = () => ({});\n" }],
    ["an object a function was given", "...base,", "const base = {};\nfill(base);\n", {}],
    ["a package's object", "...base,", 'import base from "@acme/vite";\n', {}],
    ["a lazy import", "...base,", 'const base = await import("./base.js");\n', { "base.js": "export const x = 1;\n" }],
    ["a quoted key in this file", '...(process.env.CI ? { "worker": {} } : {}),', "", {}],
  ])("a spread that may hold a worker setting goes in by hand: %s", (_name, spread, head, files) => {
    const dir = app("^7.0.0", { "vite.config.js": head + MULTI.replace("server: { port: 3000 },", spread), ...(files as Record<string, string>) });
    expect(plan(dir)!.change).toBeUndefined();
    expect(plan(dir)!.why).toContain("comes from elsewhere");
  });

  it("the config file the build script names is the one that gets them, and remove finds it there", () => {
    const scripts = (s: Record<string, string>) => JSON.stringify({ name: "a", scripts: s, devDependencies: { vite: "^7.0.0" } });
    const files = { "config/vite.prod.js": MULTI, "vite.config.js": MULTI };
    const dir = app("^7.0.0", files);
    write(dir, { "package.json": scripts({ dev: "vite", build: "tsc && vite build --config config/vite.prod.js" }) });
    const ch = plan(dir)!.change!;
    expect(ch).toMatchObject({ file: "config/vite.prod.js", kind: "modify" });
    writeFileSync(ch.path, ch.after);
    expect(plan(dir)).toBeNull();
    expect(planViteRemoval(dir)).toMatchObject({ file: "config/vite.prod.js", after: MULTI });
    // more than one, or one that is not there: named, and nothing is created beside them
    write(dir, { "package.json": scripts({ build: "vite build -c vite.a.js && vite build --config=vite.b.js" }) });
    expect(plan(dir)).toMatchObject({ why: "your build names its own Vite config: vite.a.js, vite.b.js" });
    expect(plan(dir)!.change).toBeUndefined();
    // a second build of a library beside the app's own is no reason to leave the app's config
    write(dir, { "package.json": scripts({ build: "vite build", lib: "vite build --config lib.js" }) });
    expect(plan(dir)!.change!.file).toBe("vite.config.js");
    // a package's config is never edited
    write(dir, { "package.json": scripts({ build: "vite build -c node_modules/@acme/b/vite.config.js" }), "node_modules/@acme/b/vite.config.js": MULTI });
    expect(plan(dir)!.change).toBeUndefined();
    // both files have them (the script was changed since): remove takes them out of both
    write(dir, { "package.json": scripts({ build: "vite build" }), "config/vite.prod.js": MULTI });
    writeFileSync(join(dir, "vite.config.js"), plan(dir)!.change!.after);
    write(dir, { "package.json": scripts({ build: "vite build -c config/vite.prod.js" }) });
    writeFileSync(join(dir, "config/vite.prod.js"), plan(dir)!.change!.after);
    expect(planLeftovers(dir, { runGit: noGit }).changes.map((c) => c.file)).toEqual(["vite.config.js", "config/vite.prod.js"]);
  });

  it("in a config it does not edit, the setting counts when it is there, not in a comment", () => {
    const merged = (inside: string) => `import { mergeConfig } from "vite";\nimport base from "./base.js";\nexport default mergeConfig(base, { ${inside} });\n`;
    expect(plan(app("^7.0.0", { "vite.config.js": merged('worker: { format: "es" }'), "base.js": "export default {};\n" }))).toBeNull();
    expect(plan(app("^7.0.0", { "vite.config.js": merged('/* worker: { format: "es" } */'), "base.js": "export default {};\n" }))!.why).toContain("was left alone");
    expect(plan(app("^7.0.0", { "vite.config.js": merged('worker: { /* format: "es" */ format: "iife" }'), "base.js": "export default {};\n" }))!.why).toContain("was left alone");
    // what the file next to it holds may be set again here: it is shown, not taken as done
    expect(plan(app("^7.0.0", { "vite.config.js": merged(""), "base.js": 'export default { worker: { format: "es" } };\n' }))!.why).toContain("was left alone");
  });

  it.each([
    ["tsc && vite build --config=vite.prod.js --mode x", {}, "vite.prod.js"],
    ["vite build && vite build -c vite.prod.js", {}, "vite.config.js"],
    ["vite build & rollup -c rollup.config.js", {}, "vite.config.js"],
    // not said plainly: the lines go in by hand, and no file is picked
    ["npm-run-all build:*", { "build:app": "vite build -c vite.prod.js" }, null],
    ["turbo run build:app", { "build:app": "vite build -c vite.prod.js" }, null],
    ["concurrently \"tsc -w\" \"vite build -c vite.prod.js\"", {}, null],
    ["concurrently \"vite build\" \"rollup -c rollup.config.js\"", {}, null],
    ["node build.mjs && cp README.md docs", { docs: "vite build -c vite.prod.js" }, null],
    ["vite build -c build/app.js", {}, null],
    ["npm run build:prod", { "build:prod": "vite build -c vite.prod.js", "build:dev": "vite build" }, null],
    ["npm run build:prod", { "build:prod": "vite build" }, "vite.config.js"],
  ])("which config the build reads: %s", (build, more, file) => {
    const dir = app("^7.0.0", { "vite.config.js": MULTI, "vite.prod.js": MULTI, "rollup.config.js": MULTI });
    write(dir, { "package.json": JSON.stringify({ name: "a", scripts: { build, ...more }, devDependencies: { vite: "^7.0.0" } }) });
    expect(plan(dir)!.change?.file ?? null).toBe(file);
    if (!file) expect(plan(dir)!.why).toContain("your build names its own Vite config");
  });

  it.each([
    ["GenClass's Astro integration, in the config itself", { "astro.config.mjs": 'import genclass from "@genclass/astro";\nexport default {\n  integrations: [genclass()],\n};\n' }, "astro.config.mjs"],
    ["a page's module script", { "index.html": '<script type="module">import "@genclass/runtime/auto";</script>\n' }, "index.html"],
    ["an import that is commented out", { "src/a.js": '// import "@genclass/runtime/auto";\n/* import "@genclass/runtime"; */\n' }, null],
    ["one that is commented out in a component", { "src/A.vue": '<script setup>\n// import "@genclass/runtime/auto";\n</script>\n' }, null],
    ["a test", { "src/a.test.js": 'import { GenClass } from "@genclass/runtime";\n' }, null],
    ["a script tag, which Vite leaves alone", { "index.html": '<script src="/genclass.global.min.js"></script>\n' }, null],
  ])("what counts as still using GenClass: %s", (_name, files, by) => {
    const astro = "astro.config.mjs" in files;
    const dir = app("^7.0.0", { ...(astro ? {} : { "vite.config.js": MULTI }), ...(files as Record<string, string>) });
    if (astro) writeFileSync(join(dir, "astro.config.mjs"), readFileSync(join(dir, "astro.config.mjs"), "utf8").replace("export default {\n", 'export default {\n  vite: { worker: { format: "es" }, optimizeDeps: { exclude: ["@genclass/runtime"] } }, // genclass:vite\n'));
    else writeFileSync(join(dir, "vite.config.js"), plan(dir)!.change!.after);
    const left = planLeftovers(dir, { runGit: noGit });
    expect(left.changes.length).toBe(by ? 0 : 1);
    expect(left.kept.map((k) => k.why.split(" ")[0])).toEqual(by ? [by] : []);
  });

  it("remove leaves the settings while the app still uses GenClass, since its build needs them, and the next one takes them", async () => {
    const dir = app("^7.0.0", { "vite.config.js": MULTI, "src/store.js": 'import { GenClass } from "@genclass/runtime";\nGenClass.init();\n' });
    writeFileSync(join(dir, "vite.config.js"), plan(dir)!.change!.after);
    const left = planLeftovers(dir, { runGit: noGit });
    expect(left.changes).toEqual([]);
    expect(left.kept).toEqual([{ file: "vite.config.js", why: "src/store.js still uses GenClass, and your build fails without these two settings. Delete it there, then run remove again" }]);
    write(dir, { "src/store.js": "" });
    expect(planLeftovers(dir, { runGit: noGit }).changes).toMatchObject([{ file: "vite.config.js", after: MULTI }]);
  });

  it("a framework's own Vite counts, not a newer one another tool brought", () => {
    const dir = tempDir();
    write(dir, { "package.json": '{ "dependencies": { "astro": "^5.0.0" } }', "astro.config.mjs": "export default defineConfig({});\n", "node_modules/astro/package.json": '{ "version": "5.1.0" }', "node_modules/astro/node_modules/vite/package.json": '{ "version": "6.0.0" }', "node_modules/vite/package.json": '{ "version": "8.0.0" }' });
    expect(plan(dir)!.major).toBe(6);
  });

  it("the config Vite reads first is the one that is edited, and SolidStart's own Vite config takes the settings as they are", () => {
    expect(plan(app("^7.0.0", { "vite.config.ts": MULTI, "vite.config.js": MULTI }))!.change!.file).toBe("vite.config.js");
    const solid = tempDir();
    write(solid, { "package.json": '{ "dependencies": { "@solidjs/start": "^2.0.0", "vite": "^7.0.0" } }', "vite.config.ts": MULTI });
    expect(plan(solid)!.change!.after).toContain('export default defineConfig({\n  worker: { format: "es" }, // genclass:vite\n');
  });

  it("remove takes the settings out as a formatter wrote them, and names the ones a person changed", () => {
    const one = 'export default defineConfig({\n  integrations: [],\n});\n';
    const dir = tempDir();
    write(dir, { "package.json": '{ "dependencies": { "astro": "^5.0.0" } }', "astro.config.mjs": one.replace("  integrations", "  vite: {\n    worker: { format: 'es' },\n    optimizeDeps: {\n      exclude: ['@genclass/runtime'],\n    },\n  }, // genclass:vite\n  integrations") });
    expect(planViteRemoval(dir)!.after).toBe(one);
    const made = app("^7.0.0", { "vite.config.js": VITE_FILE.replace("export default { ", "export default {\n  ").replace(/"/g, "'").replace(" };", ",\n}") });
    expect(planViteRemoval(made)).toMatchObject({ kind: "delete" });
    const mine = app("^7.0.0", { "vite.config.js": MULTI });
    writeFileSync(join(mine, "vite.config.js"), plan(mine)!.change!.after.replace('format: "es"', 'format: "es", plugins: () => []'));
    expect(planViteRemoval(mine)).toMatchObject({ kind: "kept", why: expect.stringContaining("line 5") });
    const left = planLeftovers(mine, { runGit: noGit });
    expect(left.changes.map((c: { file: string }) => c.file)).not.toContain("vite.config.js");
    expect(left.kept.map((k: { file: string }) => k.file)).toContain("vite.config.js");
  });

  it("the step shows the change and writes it on a yes; remove takes it out with the rest", async () => {
    const dir = app("^7.0.0", { "vite.config.js": MULTI });
    const state = { cwd: dir, steps: [] };
    // not a terminal and no --yes: shown, not written
    const shown = await printed(async () => expect(await addViteSettings(state, {})).toBe("skipped"));
    expect(shown).toContain("Without them your build fails.");
    expect(shown).toContain("vite.config.js");
    expect(readFileSync(join(dir, "vite.config.js"), "utf8")).toBe(MULTI);
    const said = await printed(async () => expect(await addViteSettings(state, { yes: true })).toBe("done"));
    expect(said).toContain("Updated vite.config.js");
    expect(readFileSync(join(dir, "vite.config.js"), "utf8")).toContain(VITE_MARK);
    // nothing more to do the second time
    expect(await printed(async () => expect(await addViteSettings(state, { yes: true })).toBe("done"))).toBe("");
    expect(planLeftovers(dir, { runGit: noGit }).changes.map((ch) => `${ch.kind} ${ch.file}`)).toEqual(["modify vite.config.js"]);
    await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runGit: noGit, installed: () => null })).toBe(0));
    expect(readFileSync(join(dir, "vite.config.js"), "utf8")).toBe(MULTI);
    // a config the command created is deleted
    const bare = app("^7.0.0");
    await printed(async () => expect(await addViteSettings({ cwd: bare, steps: [] }, { yes: true })).toBe("done"));
    expect(readFileSync(join(bare, "vite.config.js"), "utf8")).toBe(VITE_FILE);
    await printed(async () => expect(await remove(["--cwd", bare, "--yes"], { runGit: noGit, installed: () => null })).toBe(0));
    expect(existsSync(join(bare, "vite.config.js"))).toBe(false);
  });
});
