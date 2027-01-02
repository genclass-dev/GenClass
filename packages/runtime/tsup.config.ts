import { readdirSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { defineConfig, type Options } from "tsup";

// tsup runs in the package directory (the entries below are relative to it too).
const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { version: string; dependencies: Record<string, string> };

// dist/cdn/ort-*.js bundle onnxruntime-web, and the runtime fetches the wasm for the version it bundled (from
// jsDelivr, or a self-hosted ortWasmPaths that `fetch-model` fills for package.json's version): the installed copy
// must be exactly the pinned one.
{
  const want = pkg.dependencies["onnxruntime-web"];
  const req = createRequire(resolve("package.json"));
  const main = req.resolve("onnxruntime-web"); // its exports hide ./package.json
  const dir = main.slice(0, main.lastIndexOf(`${sep}onnxruntime-web${sep}`) + `${sep}onnxruntime-web`.length);
  const have = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string }).version;
  if (have !== want) throw new Error(`onnxruntime-web ${have} is installed, package.json pins ${want}: run npm install`);
}

// The script-tag builds write into dist/ next to the main build, whose clean leaves them alone (the configs run in
// parallel): remove their old outputs here, before any build starts.
try {
  for (const f of readdirSync("dist")) if (f.startsWith("genclass.global") || f.startsWith("text-")) rmSync(join("dist", f), { force: true });
} catch {
  /* no dist yet */
}

// The CDN pieces bundle onnxruntime-web. The model worker's `import("onnxruntime-web/webgpu" | "/wasm")` is mapped
// to src/cdn/ort-*.ts (which import the real package and prepare it for a cross-origin script).
const cdnOrt = {
  name: "genclass-cdn-ort",
  setup(build: { onResolve(o: { filter: RegExp }, cb: (a: { path: string; importer: string }) => { path: string } | undefined): void }) {
    build.onResolve({ filter: /^onnxruntime-web\/(webgpu|wasm)$/ }, (args) =>
      args.importer.includes(`${sep}src${sep}cdn${sep}`) ? undefined : { path: resolve(`src/cdn/ort-${args.path.endsWith("/wasm") ? "wasm" : "webgpu"}.ts`) },
    );
  },
};

// Consumers' bundlers (webpack, Turbopack, Rollup/Vite, Parcel) emit every `new URL("<file>", import.meta.url)` they
// find as a static asset. onnxruntime-web's bundles hold four: its two .wasm builds (14 and 27 MB) and its own .mjs
// (for a proxy worker). The runtime never lets ORT fetch those (it hands ORT the wasm bytes itself, from
// `ortWasmPaths` or jsDelivr: src/model/backend.ts -> prefetchWasm), so they were 41 MB of dead weight in every app
// build (and the 27 MB file is over the 25 MiB per-file limit of some static hosts). Reading import.meta.url through a
// variable hides the pattern from every bundler; the value at runtime is the same. Not a plain alias
// (`const u = import.meta.url`): Turbopack propagates that constant and still resolves `new URL("<file>", u)`
// (found with Next 16.3 in a pilot app); an array element read is opaque to it, webpack and Rollup/Vite.
export const ORT_URL_VAR = "__genclassOrtUrl";
const ortNoAssets = {
  name: "genclass-ort-no-assets",
  setup(build: { onLoad(o: { filter: RegExp }, cb: (a: { path: string }) => Promise<{ contents: string; loader: "js" }>): void }) {
    build.onLoad({ filter: /[\\/]onnxruntime-web[\\/]dist[\\/][^\\/]+\.m?js$/ }, async (args) => {
      const src = await readFile(args.path, "utf8");
      // Its Node branches go through a `typeof require ? require : ...` shim. An ES module has no `require` but a global
      // one: named so, esbuild no longer sees one here and leaves its own copy of the shim out of an app's first load.
      const text = src.replace(/(typeof |\?|return )require\b/g, "$1globalThis.require");
      return { contents: `const ${ORT_URL_VAR} = [import.meta.url][0];\n${text.split("import.meta.url").join(ORT_URL_VAR)}`, loader: "js" };
    });
  },
};

// The ESM build's model worker and inline fallback load onnxruntime-web through the prepared copies in dist/cdn/
// (ort-webgpu.js, ort-wasm.js: the bundles above, built once by the CDN config below), never from the app's
// node_modules: so an app's bundler only ever sees those, as two lazy chunks, and no wasm. Every chunk that imports
// them sits in dist/ (tsup puts split chunks at the root of outDir).
const ortFromCdnDir = {
  name: "genclass-ort-from-cdn-dir",
  setup(build: { onResolve(o: { filter: RegExp }, cb: (a: { path: string }) => { path: string; external: boolean }): void }) {
    build.onResolve({ filter: /^onnxruntime-web\/(webgpu|wasm)$/ }, (args) => ({ path: `./cdn/ort-${args.path.endsWith("/wasm") ? "wasm" : "webgpu"}.js`, external: true }));
  },
};

// The text model's host is a build of its own (dist/text-model.js and its text-* chunks). In the main build it would
// share chunks with the runtime, and every app would load it at start although only src/model/start.ts asks for it, when
// an app uses the text model.
// Its error classes are the main build's (dist/model/errors.js): `instanceof` on the exported classes would fail on a copy.
const sharedErrors = {
  name: "genclass-shared-errors",
  setup(build: { onResolve(o: { filter: RegExp }, cb: (a: { path: string; importer: string }) => { path: string; external: boolean } | undefined): void }) {
    build.onResolve({ filter: /^\.\/error-types\.js$/ }, (args) => (args.importer.includes(`${sep}src${sep}model${sep}`) ? { path: "./model/errors.js", external: true } : undefined));
  },
};
const textModel = {
  name: "genclass-text-model",
  setup(build: { onResolve(o: { filter: RegExp }, cb: (a: { path: string }) => { path: string; external: boolean; sideEffects: boolean }): void }) {
    build.onResolve({ filter: /^\.\/(model\/)?lazy\.js$/ }, () => ({ path: "./text-model.js", external: true, sideEffects: false }));
  },
};

// The default model (dist/reflex/index.js), the flow expectations (dist/learn/flows.js) and the situation code
// (dist/situation/index.js) are builds of their own for the same reason: they use some of the runtime's helpers
// (src/situation/, src/util.ts). Shared with the main build,
// those helpers became files of their own in every app's first load, each compressed alone (1.5 KB gzip more). Here each
// file carries its own copy of the few it needs (6 KB gzip in the model's, which loads after init) and imports nothing;
// the copies hold no state the runtime would miss.
const ownFiles = {
  name: "genclass-own-files",
  setup(build: { onResolve(o: { filter: RegExp }, cb: (a: { path: string; importer: string; kind: string }) => { path: string; external: boolean } | undefined): void }) {
    build.onResolve({ filter: /^\.\/(index|learn\/flows|situation\/index)\.js$/ }, (args) => {
      if (args.kind !== "dynamic-import") return undefined;
      if (args.path !== "./index.js") return { path: args.path, external: true };
      return args.importer.endsWith(`${sep}reflex${sep}start.ts`) ? { path: "./reflex/index.js", external: true } : undefined;
    });
    // the weights stay a file next to the model (src/reflex/index.ts `load`)
    build.onResolve({ filter: /^\.\/weights\.js$/ }, (args) => (args.kind === "dynamic-import" ? { path: args.path, external: true } : undefined));
  },
};

// The script-tag build never contains onnxruntime-web: the host's inline-fallback `import("onnxruntime-web/...")` is
// left as is (never called there: the global build passes its own ortLoader). tsup ignores `external` for iife.
const ortExternal = {
  name: "genclass-ort-external",
  setup(build: { onResolve(o: { filter: RegExp }, cb: (a: { path: string }) => { path: string; external: boolean }): void }) {
    build.onResolve({ filter: /^onnxruntime-web(\/.*)?$/ }, (args) => ({ path: args.path, external: true }));
  },
};

// The vendor-neutral sink adapters (@genclass/runtime/sinks/*): entries of their own (importable, and what /auto's lazy
// chunks and the script tag's `data-sink` load from dist/sinks/), never part of the first-load bundle. There is no
// Sentry, PostHog or Datadog adapter: forwarding to those tools is not in the free runtime.
const SINK_ENTRIES = {
  "sinks/index": "src/sinks/index.ts",
  "sinks/console-json": "src/sinks/console-json.ts",
  "sinks/webhook": "src/sinks/webhook.ts",
};

// The measured visual checks are a lazy chunk (dist/visual/index.js, docs/runtime/VISUAL.md section 13). esbuild
// inlines dynamic imports in IIFE output, which would put the whole chunk in the script tag: the stub's
// `import("./index.js")` stays external there (never called: src/cdn/global.ts registers a loader that fetches
// dist/visual/index.js from the script's base URL, as for the devtools overlay).
// The interaction analytics chunk (dist/analytics/index.js, docs/runtime/ANALYTICS.md) is kept out the same way. The
// situation code (src/situation/index.ts) too, also for the tag's createRuntime(), which the ESM one has inside. And the
// text model's code (dist/text-model.js) and the flow expectations (dist/learn/flows.js): few pages turn them on.
// Live Watch's recorder and the monitor (dist/monitor/index.js, TELEMETRY.md "Monitor") are kept out too.
const visualExternal = {
  name: "genclass-visual-external",
  setup(build: {
    onResolve(o: { filter: RegExp }, cb: (a: { path: string; importer: string; kind: string }) => { path: string; external?: boolean; namespace?: string } | undefined): void;
    onLoad(o: { filter: RegExp; namespace: string }, cb: () => { contents: string }): void;
  }) {
    build.onResolve({ filter: /^\.\/index\.js$/ }, (args) => {
      for (const dir of ["visual", "analytics", "watch", "monitor", "reflex"]) if (args.importer.endsWith(`${sep}${dir}${sep}start.ts`)) return { path: `./${dir}/index.js`, external: true };
      return undefined;
    });
    build.onResolve({ filter: /^\.\/situation\/index\.js$/ }, (args) => (args.kind === "dynamic-import" ? { path: args.path, external: true } : { path: args.path, namespace: "genclass-none" }));
    build.onResolve({ filter: /^\.\/(lazy|learn\/flows)\.js$/ }, (args) => (args.kind === "dynamic-import" ? { path: args.path, external: true } : undefined));
    build.onLoad({ filter: /.*/, namespace: "genclass-none" }, () => ({ contents: "export const situationCode = undefined;" }));
  },
};

// Script-tag build (INSTALL): window.GenClass, auto-init from data attributes. onnxruntime-web stays out of it; the
// worker and the inline fallback load dist/cdn/* on demand.
const globalBuild = (minify: boolean): Options => ({
  entry: { genclass: "src/cdn/global.ts" },
  format: ["iife"],
  outExtension: () => ({ js: minify ? ".global.min.js" : ".global.js" }),
  target: "es2020",
  platform: "browser",
  minify,
  // the unminified file is its own source; the .min.js gets a map
  sourcemap: minify,
  clean: false,
  dts: false,
  treeshake: true,
  define: { __GENCLASS_VERSION__: JSON.stringify(pkg.version) },
  esbuildPlugins: [ortExternal as never, visualExternal as never],
});

export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
      auto: "src/auto.ts",
      "auto/observe": "src/cdn/auto-observe.ts",
      "auto/guard": "src/cdn/auto-guard.ts",
      "auto/heal": "src/cdn/auto-heal.ts",
      "adapters/react": "src/adapters/react.ts",
      "adapters/redux": "src/adapters/redux.ts",
      "adapters/zustand": "src/adapters/zustand.ts",
      "devtools/index": "src/devtools/index.ts",
      discover: "src/discover/entry.ts",
      worker: "src/model/worker.ts",
      "model/errors": "src/model/error-types.ts",
      ...SINK_ENTRIES,
      // measured visual checks: the lazy chunk (one file, no static imports) and the public checkPage entry
      "visual/index": "src/visual/index.ts",
      visual: "src/visual/entry.ts",
      // interaction analytics: the lazy chunk (one file, no static imports), loaded only when an app turns them on
      "analytics/index": "src/analytics/index.ts",
      // Live Watch and recordings (docs/runtime/LIVE-WATCH.md): the lazy recorder, loaded only when an app turns it on
      "watch/index": "src/watch/index.ts",
      // errors, page speed and traces (TELEMETRY.md "Monitor"): the lazy chunk, no static imports of runtime code
      "monitor/index": "src/monitor/index.ts",
      // the coding-agent link (docs/runtime/AGENT.md): one file, no static imports of runtime code (only types), so it
      // shares no chunk with the first load; apps import it from a development-only branch. @genclass/playwright runs
      // it without a module loader: its shape is held by test/agent-file.test.ts
      agent: "src/agent/index.ts",
    },
    format: ["esm"],
    dts: { entry: { index: "src/index.ts", auto: "src/auto.ts", "auto/observe": "src/cdn/auto-observe.ts", "auto/guard": "src/cdn/auto-guard.ts", "auto/heal": "src/cdn/auto-heal.ts", "adapters/react": "src/adapters/react.ts", "adapters/redux": "src/adapters/redux.ts", "adapters/zustand": "src/adapters/zustand.ts", "devtools/index": "src/devtools/index.ts", discover: "src/discover/entry.ts", visual: "src/visual/entry.ts", agent: "src/agent/index.ts", ...SINK_ENTRIES } },
    target: "es2022",
    platform: "browser",
    splitting: true,
    sourcemap: true,
    // the builds below write into dist/ too, in parallel
    clean: ["!cdn/**", "!genclass.global*", "!text-*", "!reflex/**", "!learn/**", "!situation/**"],
    // a chunk is imported only for what it exports (package.json "sideEffects" says the same to an app's bundler): a bare
    // `import "./chunk"` that is left over would put, for example, the text model's error classes into every first load
    treeshake: { moduleSideEffects: "no-external" },
    external: ["react", "redux", "zustand"],
    // onnxruntime-web is a dependency, which tsup would leave external as is: ortFromCdnDir rewrites it instead
    noExternal: [/^onnxruntime-web/],
    esbuildPlugins: [ortFromCdnDir as never, textModel as never, ownFiles as never],
    // the version as a constant for modules that must not import src/version.ts (src/sinks/webhook.ts: an adapter
    // that shared a chunk with the runtime would split that chunk out of every app's first load)
    define: { __GENCLASS_PKG_VERSION__: JSON.stringify(pkg.version) },
  },
  {
    entry: { "text-model": "src/model/lazy.ts" },
    format: ["esm"],
    target: "es2022",
    platform: "browser",
    splitting: true,
    sourcemap: true,
    clean: false,
    dts: false,
    treeshake: true,
    noExternal: [/^onnxruntime-web/],
    esbuildPlugins: [ortFromCdnDir as never, sharedErrors as never],
    esbuildOptions: (o) => void (o.chunkNames = "text-[name]-[hash]"),
  },
  {
    entry: {
      // the default model, loaded right after init: features, inference and request order first, its int8 weights next
      "reflex/index": "src/reflex/index.ts",
      "reflex/weights": "src/reflex/weights.ts",
      // the flow expectations, loaded only with learn.expectations
      "learn/flows": "src/learn/flows.ts",
      // the situation code, loaded with the text model or an app's own decider (Reflex carries its own copy)
      "situation/index": "src/situation/index.ts",
    },
    format: ["esm"],
    target: "es2022",
    platform: "browser",
    splitting: false, // one file each: no chunk between them either
    minify: true, // the script tag loads them as they are
    sourcemap: true,
    clean: false,
    dts: false,
    treeshake: true,
    esbuildPlugins: [ownFiles as never],
  },
  globalBuild(false),
  globalBuild(true),
  {
    // CDN module worker + onnxruntime-web (INSTALL): dist/cdn/{worker,ort-webgpu,ort-wasm}.js and shared chunks.
    entry: { worker: "src/cdn/worker.ts", "ort-webgpu": "src/cdn/ort-webgpu.ts", "ort-wasm": "src/cdn/ort-wasm.ts" },
    outDir: "dist/cdn",
    format: ["esm"],
    target: "es2022",
    platform: "browser",
    splitting: true,
    minify: true,
    sourcemap: false,
    clean: true,
    dts: false,
    treeshake: true,
    noExternal: [/^onnxruntime-web/],
    esbuildPlugins: [cdnOrt as never, ortNoAssets as never],
  },
]);
