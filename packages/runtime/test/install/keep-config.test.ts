// `init` in an app whose package.json says `"sideEffects": false` (Lovable's TanStack Start template does): the options
// file genclass.config.(ts|js) is imported only for its effect, so a production build drops it and the app's key with
// it. init lists that one file in "sideEffects"; remove puts the field back. Real esbuild and Vite builds, no network.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { keepChange, keptFor, keepInBuild, unkeep } from "../../bin/lib/side-effects.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(HERE, "..", "..", "bin", "genclass-runtime.mjs");
const MOCK_FETCH = pathToFileURL(resolve(HERE, "mock-fetch.mjs")).href;
const roots: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), name)));
  roots.push(d);
  return d;
};
const NO_ACCOUNT = temp("gc-noacct-");
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function project(files: Record<string, string>): string {
  const dir = temp("gc-keep-");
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
      if (e === "node_modules") continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

function cli(dir: string, ...args: string[]): string {
  return execFileSync(process.execPath, ["--import", MOCK_FETCH, BIN, ...args, "--cwd", dir], {
    encoding: "utf8",
    env: { ...process.env, GENCLASS_HOST: "", XDG_CONFIG_HOME: NO_ACCOUNT, APPDATA: NO_ACCOUNT, GENCLASS_TEST_FETCH: "fail", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const KEY = `gc_${"k".repeat(22)}`;
const HTML = `<!doctype html>\n<html>\n  <head><title>x</title></head>\n  <body>\n    <script type="module" src="/src/main.ts"></script>\n  </body>\n</html>\n`;
const pkgText = (sideEffects?: unknown, extra = "") => `{\n  "name": "app",\n  "private": true,\n${sideEffects === undefined ? "" : `  "sideEffects": ${JSON.stringify(sideEffects)},\n`}  "type": "module",${extra}\n  "devDependencies": {\n    "vite": "^7.0.0"\n  }\n}\n`;
const app = (sideEffects?: unknown) => project({ "package.json": pkgText(sideEffects), "index.html": HTML, "src/main.ts": `document.body.append("app");\n` });
const init = (dir: string, ...more: string[]) => cli(dir, "init", "--yes", "--no-install", "--token", KEY, ...more);

/** The app's production bundle, built by esbuild with a stand-in for the runtime (what matters is the app's own files). */
async function bundle(dir: string, entry = "src/main.ts"): Promise<string> {
  const esbuild = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
  const r = await esbuild.build({ entryPoints: [join(dir, entry)], absWorkingDir: dir, bundle: true, minify: true, write: false, format: "esm", logLevel: "silent", external: ["@genclass/*", "react", "react/*", "react-dom/*", "@tanstack/*"] });
  return r.outputFiles[0].text;
}

describe("the options file survives a production build with sideEffects: false", () => {
  it.each([
    ["false", false],
    ["an array that does not name it", ["*.css"]],
    ["an empty array", []],
    ["true", true],
    ["no field", undefined],
  ])("%s", async (_name, value) => {
    const dir = app(value);
    init(dir);
    expect(existsSync(join(dir, "src/genclass.config.ts"))).toBe(true);
    expect(await bundle(dir)).toContain(KEY);
  });

  it("a Vite build keeps it too", async () => {
    const dir = app(false);
    init(dir);
    mkdirSync(join(dir, "node_modules/@genclass"), { recursive: true });
    symlinkSync(resolve(HERE, "..", ".."), join(dir, "node_modules/@genclass/runtime"));
    const { build } = (await import("vite")) as typeof import("vite");
    const r = (await build({ root: dir, configFile: false, logLevel: "silent", build: { write: false, rollupOptions: { external: [/^@genclass\//] } } })) as { output: { code?: string }[] };
    expect(r.output.map((o) => o.code ?? "").join("\n")).toContain(KEY);
  });

  it("changes only that field, says why, and remove puts it back byte for byte", () => {
    for (const value of [false, ["*.css"], ["./src/polyfills.ts", "**/*.css"]]) {
      const dir = app(value);
      const before = snapshot(dir);
      const out = init(dir);
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      expect(pkg).toEqual({ ...JSON.parse(before["package.json"]), sideEffects: [...(value || []), "./src/genclass.config.ts"] });
      expect(out).toContain("package.json");
      expect(out).toMatch(/production build/);
      expect(cli(dir, "init", "--yes", "--no-install")).toContain("Nothing to do");
      cli(dir, "remove", "--yes", "--keep-package");
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it("leaves package.json alone when nothing would be dropped", () => {
    for (const value of [undefined, true, ["./src/*.ts"], ["**/*.ts", "*.css"], ["genclass.config.ts"]]) {
      const dir = app(value);
      const before = readFileSync(join(dir, "package.json"), "utf8");
      init(dir);
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(before);
    }
  });

  it("repairs a setup an earlier init left without its key: init again adds the exception, once", async () => {
    const dir = app(false);
    init(dir);
    writeFileSync(join(dir, "package.json"), pkgText(false)); // as 0.3.3 and earlier left it
    expect(await bundle(dir)).not.toContain(KEY);
    const out = cli(dir, "init", "--yes", "--no-install");
    expect(out).toContain("package.json");
    expect(out).not.toContain("Nothing to do");
    expect(await bundle(dir)).toContain(KEY);
    expect(cli(dir, "init", "--yes", "--no-install")).toContain("Nothing to do");
  });

  it("options added later to a setup made without any get the exception too", async () => {
    const dir = app(false);
    cli(dir, "init", "--yes", "--no-install", "--no-token");
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).sideEffects).toBe(false);
    init(dir);
    expect(await bundle(dir)).toContain(KEY);
  });

  it("keeps what the package manager wrote to package.json while it installed", () => {
    const dir = app(false);
    const ch = keepChange(join(dir, "src/genclass.config.ts"), dir);
    const installed = pkgText(false).replace(`"vite": "^7.0.0"`, `"@genclass/runtime": "^0.3.2",\n    "vite": "^7.0.0"`);
    const written = JSON.parse(ch.edit(installed));
    expect(written.devDependencies["@genclass/runtime"]).toBe("^0.3.2");
    expect(written.sideEffects).toEqual(["./src/genclass.config.ts"]);
  });

  it("--dry-run shows it and writes nothing", () => {
    const dir = app(false);
    const before = snapshot(dir);
    expect(cli(dir, "init", "--dry-run", "--no-install", "--token", KEY)).toContain("./src/genclass.config.ts");
    expect(snapshot(dir)).toEqual(before);
  });
});

describe("TanStack Start", () => {
  const DEFAULT = `import { StrictMode, startTransition } from 'react'\nimport { hydrateRoot } from 'react-dom/client'\nimport { StartClient } from '@tanstack/react-start/client'\n\nstartTransition(() => {\n  hydrateRoot(\n    document,\n    <StrictMode>\n      <StartClient />\n    </StrictMode>,\n  )\n})\n`;
  const start = (files: Record<string, string> = {}, version = "^1.170.0") =>
    project({
      "package.json": `{\n  "name": "tanstack_start_ts",\n  "sideEffects": false,\n  "type": "module",\n  "dependencies": {\n    "@tanstack/react-start": "${version}",\n    "vite": "^8.0.0"\n  }\n}\n`,
      "tsconfig.json": "{}\n",
      "src/router.tsx": `export const getRouter = () => null;\n`,
      "src/routes/__root.tsx": `export const Route = null;\n`,
      ...files,
    });
  const INSTALLED = "node_modules/@tanstack/react-start/dist/plugin/default-entry/client.tsx";

  it("without a client entry: writes the framework's own, after GenClass's imports; the key is in the build; remove takes it out", async () => {
    for (const files of [{ [INSTALLED]: DEFAULT }, {}]) {
      const dir = start(files);
      const before = snapshot(dir);
      expect(init(dir)).toContain("TanStack Start");
      const client = readFileSync(join(dir, "src/client.tsx"), "utf8");
      const code = client.split("\n").filter((l) => l && !l.startsWith("//"));
      expect(code.slice(0, 2)).toEqual([`import "./genclass.config";`, `import "@genclass/runtime/auto";`]);
      expect(client).toContain("<StartClient />");
      const built = await bundle(dir, "src/client.tsx");
      expect(built).toContain(KEY);
      expect(cli(dir, "init", "--yes", "--no-install")).toContain("Nothing to do");
      cli(dir, "remove", "--yes", "--keep-package");
      expect(snapshot(dir)).toEqual(before);
    }
  });

  it("an app's own client entry gets the imports on top; the overlay and the agent link work as in other Vite apps", () => {
    const dir = start({ "src/client.tsx": DEFAULT });
    const before = snapshot(dir);
    init(dir, "--devtools", "--agent-link");
    const client = readFileSync(join(dir, "src/client.tsx"), "utf8");
    expect(client.split("\n").slice(0, 2)).toEqual([`import './genclass.config' // genclass:init`, `import genclass from '@genclass/runtime/auto' // genclass:init`]);
    expect(client).toContain("if (import.meta.env.DEV) import('@genclass/runtime/devtools')");
    expect(client).toContain("connectAgent(GenClass.runtime)");
    cli(dir, "remove", "--yes", "--keep-package");
    expect(snapshot(dir)).toEqual(before);
    const fresh = start();
    const was = snapshot(fresh);
    init(fresh, "--devtools", "--agent-link");
    cli(fresh, "remove", "--yes", "--keep-package");
    expect(snapshot(fresh)).toEqual(was);
  });

  it("never overrides a default entry it does not know, and says what to do", () => {
    for (const dir of [start({ [INSTALLED]: DEFAULT.replace("<StartClient />", "<StartClient router={router} />") }), start({}, "^1.120.0")]) {
      const before = snapshot(dir);
      let out = "";
      try {
        out = init(dir);
      } catch (e) {
        out = String((e as { stdout: string }).stdout);
      }
      expect(out).toContain("Create src/client.tsx");
      expect(snapshot(dir)).toEqual(before);
    }
  });
});

describe("the edit of package.json", () => {
  const FILE = "src/genclass.config.ts";
  it("keeps the file's own formatting, line ends and other keys", () => {
    expect(keepInBuild(`{"name":"a","sideEffects":false,"x":1}`, FILE)).toBe(`{"name":"a","sideEffects":["./src/genclass.config.ts"],"x":1}`);
    expect(keepInBuild(`{\r\n\t"sideEffects": false\r\n}\r\n`, FILE)).toBe(`{\r\n\t"sideEffects": ["./src/genclass.config.ts"]\r\n}\r\n`);
    const many = `{\n  "sideEffects": [\n    "*.css",\n    "./a.js"\n  ]\n}\n`;
    const kept = keepInBuild(many, FILE);
    expect(JSON.parse(kept).sideEffects).toEqual(["*.css", "./a.js", "./src/genclass.config.ts"]);
    expect(unkeep(kept, FILE)).toBe(many);
  });

  it("only touches the top-level field, and gives up on text it cannot edit safely", () => {
    const nested = `{"config":{"sideEffects":false},"sideEffects":false}`;
    expect(JSON.parse(keepInBuild(nested, FILE))).toEqual({ config: { sideEffects: false }, sideEffects: ["./src/genclass.config.ts"] });
    expect(keepInBuild(`{"config":{"sideEffects":false}}`, FILE)).toBeNull();
    expect(keepInBuild(`{ not json, "sideEffects": false }`, FILE)).toBeNull();
    expect(unkeep(`{"sideEffects":false}`, FILE)).toBeNull();
  });

  it("reads the patterns bundlers accept", () => {
    for (const p of ["*.config.ts", "genclass.config.*", "./src/genclass.config.ts", "src/**", "**/*.{js,ts}", "./src/**/*.ts"]) expect(keptFor([p], FILE), p).toBe(true);
    for (const p of ["*.css", "./genclass.config.ts", "lib/**", "./src/*.js"]) expect(keptFor([p], FILE), p).toBe(false);
  });
});
