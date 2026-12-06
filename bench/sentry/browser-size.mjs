#!/usr/bin/env node
// What each browser SDK adds to an app's JavaScript, measured the same way for both: esbuild (the repository's) bundles a one-line
// app that sets the SDK up (minified, ES modules, code splitting, for the browser), then each output is gzipped at
// level 9. "First load" is the entry chunk and what it imports statically; "later" is what loads with a dynamic
// import() after the page starts (GenClass's monitor chunk), counted apart.
//
//   node bench/sentry/browser-size.mjs
//
// Sentry: @sentry/browser at the version in package.json, with Sentry.init as its documentation shows for errors,
// for tracing (browserTracingIntegration), for Session Replay (replayIntegration), and both. GenClass: this
// repository's build of @genclass/runtime (npm run build -w @genclass/runtime first): the zero-code `/auto` entry and
// GenClass.init({ token, monitor: true }) from the main entry; the monitor's chunk is what loads when the app turns
// the monitor on. GenClass's first load is the whole runtime (observation, the situation engine, the policy gate), not
// only monitoring; that is said next to the numbers wherever they are quoted.
//
// Writes results/browser-size.json and prints a table.

import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../..");
const RUNTIME = join(ROOT, "packages/runtime/dist");
// esbuild from the repository (a tsup dependency), so the bench adds nothing to install
const { build, version: esbuildVersion } = createRequire(join(ROOT, "packages/runtime/package.json"))("esbuild");
const sentryVersion = createRequire(join(HERE, "package.json"))("@sentry/browser/package.json").version;

const DSN = "https://0123456789abcdef0123456789abcdef@o0.ingest.sentry.io/0";
const VARIANTS = {
  "sentry-errors": `import * as Sentry from "@sentry/browser";\nSentry.init({ dsn: "${DSN}" });`,
  "sentry-tracing": `import * as Sentry from "@sentry/browser";\nSentry.init({ dsn: "${DSN}", integrations: [Sentry.browserTracingIntegration()], tracesSampleRate: 0.1 });`,
  "sentry-replay": `import * as Sentry from "@sentry/browser";\nSentry.init({ dsn: "${DSN}", integrations: [Sentry.replayIntegration()], replaysSessionSampleRate: 0.1, replaysOnErrorSampleRate: 1 });`,
  "sentry-tracing-replay": `import * as Sentry from "@sentry/browser";\nSentry.init({ dsn: "${DSN}", integrations: [Sentry.browserTracingIntegration(), Sentry.replayIntegration()], tracesSampleRate: 0.1, replaysSessionSampleRate: 0.1, replaysOnErrorSampleRate: 1 });`,
  "genclass-auto": `import ${JSON.stringify(join(RUNTIME, "auto.js"))};`,
  "genclass-init-monitor": `import { GenClass } from ${JSON.stringify(join(RUNTIME, "index.js"))};\nGenClass.init({ token: "gc_0123456789abcdefghijkl", monitor: true });`,
};

async function measure(contents) {
  const r = await build({
    stdin: { contents, resolveDir: HERE, loader: "js" },
    bundle: true,
    splitting: true,
    format: "esm",
    minify: true,
    write: false,
    outdir: "/out",
    metafile: true,
    platform: "browser",
    external: ["react", "redux", "zustand"],
    logLevel: "silent",
    absWorkingDir: HERE,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const outs = r.metafile.outputs;
  const bytes = new Map(r.outputFiles.map((f) => [f.path, f.contents]));
  const get = (k) => bytes.get(resolve(HERE, k)) ?? bytes.get(resolve("/", k));
  const gz = (k) => gzipSync(get(k), { level: 9 }).length;
  const first = new Set();
  const walk = (k) => {
    if (first.has(k)) return;
    first.add(k);
    for (const i of outs[k].imports) if (i.kind === "import-statement" && outs[i.path]) walk(i.path);
  };
  walk(Object.keys(outs).find((k) => outs[k].entryPoint === "<stdin>"));
  const js = Object.keys(outs).filter((k) => k.endsWith(".js"));
  const firstKB = [...first].reduce((n, k) => n + gz(k), 0) / 1024;
  // later chunks: the ones a page loads with import() (the monitor's, the model host's, the visual checks'...); the
  // monitor's is named apart, the rest are summed
  const later = js.filter((k) => !first.has(k));
  const monitor = later.filter((k) => Object.keys(outs[k].inputs).some((i) => i.includes("dist/monitor/")));
  return {
    firstKB,
    monitorKB: monitor.reduce((n, k) => n + gz(k), 0) / 1024,
    otherLaterKB: later.filter((k) => !monitor.includes(k)).reduce((n, k) => n + gz(k), 0) / 1024,
  };
}

const out = { when: new Date().toISOString(), node: process.version, esbuild: esbuildVersion, sentryBrowser: sentryVersion, sizes: {} };
for (const [name, src] of Object.entries(VARIANTS)) out.sizes[name] = await measure(src);
mkdirSync(join(HERE, "results"), { recursive: true });
writeFileSync(join(HERE, "results", "browser-size.json"), `${JSON.stringify(out, null, 2)}\n`);

const f = (n) => (n ? n.toFixed(2) : "-");
console.log(`\n@sentry/browser ${sentryVersion}, esbuild ${esbuildVersion}, minified + gzip -9, KB\n`);
console.log("| variant | first load | monitor chunk (later) | other later chunks |");
console.log("|---|---|---|---|");
for (const [k, v] of Object.entries(out.sizes)) console.log(`| ${k} | ${f(v.firstKB)} | ${f(v.monitorKB)} | ${f(v.otherLaterKB)} |`);
