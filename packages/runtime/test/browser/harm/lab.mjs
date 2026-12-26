// Correct apps, visited twice in a real Chromium: without GenClass, and with GenClass taking every repair it offers
// (gc.ts). A case is harmed when the visit without GenClass ends as its app should and the one with it does not.
// `limit`: a harm that is known and written down (RESULTS.md); it is run and counted apart.
//   node test/browser/harm/run.mjs [words of a case's name] [--show] [--model]
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIBS = resolve(HERE, "../../../../../realapps/node_modules");
const req = createRequire(join(LIBS, "x.js"));
const { WebSocketServer } = createRequire(resolve(HERE, "../../../../../package.json"))("ws");
export const W = (ms) => new Promise((r) => setTimeout(r, ms));

const bundles = new Map();
async function bundle(key, code, loader) {
  if (!bundles.has(key)) {
    const plugins = loader === "svelte" ? [(await import(join(LIBS, "esbuild-svelte/dist/index.mjs"))).default({ compilerOptions: { css: "injected" } })] : [];
    const o = await build({
      ...(loader === "file" ? { entryPoints: [code] } : { stdin: { contents: code, resolveDir: LIBS, loader: loader === "svelte" ? "js" : (loader ?? "js") } }),
      bundle: true, write: false, format: "iife", jsx: "automatic", logLevel: "error", nodePaths: [LIBS], absWorkingDir: HERE, minify: false,
      define: { "process.env.NODE_ENV": '"production"', __GENCLASS_PKG_VERSION__: '"lab"', __VUE_OPTIONS_API__: "true", __VUE_PROD_DEVTOOLS__: "false", __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false" },
      external: ["onnxruntime-web", "onnxruntime-web/*"], conditions: ["svelte", "browser"], mainFields: ["svelte", "browser", "module", "main"], plugins,
    });
    bundles.set(key, o.outputFiles[0].text);
  }
  return bundles.get(key);
}

const vars = { "process.env.NODE_ENV": '"production"', __VUE_OPTIONS_API__: "true", __VUE_PROD_DEVTOOLS__: "false", __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false" };
/**
 * The app as its bundler would make it: modules, and with GenClass the one line first (gc-auto.ts). What GenClass
 * fetches later are files of their own (`late`), as they are for everybody.
 */
async function modules(c, gc) {
  const key = `modules ${gc} ${c.lang} ${c.app}`;
  if (!bundles.has(key)) {
    const plugins = [
      {
        name: "app",
        setup(b) {
          b.onResolve({ filter: /^the-app$/ }, () => ({ path: "app", namespace: "lab" }));
          // (package.json's sideEffects name dist/auto.js, not this file: it would be left out)
          b.onResolve({ filter: /^genclass$/ }, () => ({ path: join(HERE, "gc-auto.ts"), sideEffects: true }));
          b.onLoad({ filter: /.*/, namespace: "lab" }, () => ({ contents: c.app, resolveDir: LIBS, loader: c.lang === "svelte" ? "js" : (c.lang ?? "js") }));
        },
      },
      ...(c.lang === "svelte" ? [(await import(join(LIBS, "esbuild-svelte/dist/index.mjs"))).default({ compilerOptions: { css: "injected" } })] : []),
    ];
    const o = await build({
      stdin: { contents: `${gc ? `import "genclass";` : ""}import "the-app";`, resolveDir: HERE, sourcefile: "entry.js" },
      bundle: true, write: false, metafile: true, format: "esm", splitting: true, outdir: "/m", absWorkingDir: HERE, jsx: "automatic", logLevel: "error", nodePaths: [LIBS], define: vars,
      external: ["onnxruntime-web", "onnxruntime-web/*"], conditions: ["svelte", "browser"], mainFields: ["svelte", "browser", "module", "main"], plugins,
    });
    const name = (x) => x.split("/").pop();
    const outs = new Map(Object.entries(o.metafile.outputs).map(([k, v]) => [name(k), v.imports]));
    const first = new Set(["stdin.js"]);
    for (const f of first) for (const i of outs.get(f) ?? []) if (i.kind === "import-statement") first.add(name(i.path));
    bundles.set(key, { files: new Map(o.outputFiles.map((f) => [name(f.path), f.text])), late: new Set([...outs.keys()].filter((f) => !first.has(f))) });
  }
  return bundles.get(key);
}

/** What the page showed, when, and after which of the visitor's events: [events so far, ms since the last, text]. */
/** A case about what two presses send (`apart`): whether the second one is heard at all is another question, asked in quick.mjs and test/browser/press. */
const APART = { policy: { deny: ["skip"] } };
const WATCH = `<script>(() => { let n = 0, last = 0, was; const all = (window.__shown = []); for (const t of ["pointerdown", "keydown"]) addEventListener(t, () => (n++, (last = performance.now())), true);
  const look = () => { const x = document.body && [...document.body.children].filter((e) => !/^(SCRIPT|STYLE)$/.test(e.tagName)).map((e) => e.textContent + [...e.querySelectorAll("input,textarea,select")].map((i) => " [" + (/box|radio/.test(i.type) ? i.checked : i.value) + "]").join("")).join(" | ").replace(/\\s+/g, " ").trim(); if (x != null && x !== was) all.push([n, Math.round(performance.now() - last), (was = x)]); };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true }); })()</script>`;

let browser;
export const open = async () => (browser ??= await chromium.launch());
export const close = async () => browser?.close();

/**
 * One visit. A case has: name, html, app (the script; `lang` jsx or js), routes(st, q, res, body, json) → true when it
 * answered, take (the only actions that are taken, by trigger; all of them without it), ws(st, socket), state() → the server's state, visit(page, st, tools) and result(page, st) → what is compared
 * by ok(result). `auto`: GenClass is installed with its one line, in the app's own bundle, from dist/ (npx tsup first), and
 * the visit starts when its engine is there; `engine`: the visit starts at once, and the engine's files take that many ms
 * longer than they would. `slow`: how many times slower the device is. `config`: more of GENCLASS_CONFIG.
 * `tag`: the script tag is on the page as well (a second GenClass). `files`: more files of the site, path → [type, text].
 * `o`: the same for a run of all cases, and the mode and level; `checks`: with the checks of a visit (src/visit).
 */
export async function visit(c, gc, model = false, o = {}) {
  const st = { hits: [], ...(c.state?.() ?? {}) };
  const auto = c.auto || o.auto ? await modules(c, gc) : null;
  const app = auto ? "" : await bundle(c.app, c.app, c.lang);
  const rt = gc && !auto ? await bundle("gc", join(HERE, "gc.ts"), "file") : "";
  const engine = o.engine ?? c.engine;
  const server = http.createServer(async (q, r) => {
    const chunks = [];
    for await (const x of q) chunks.push(x);
    const body = Buffer.concat(chunks).toString();
    const u = new URL(q.url, "http://x");
    r.shouldKeepAlive = false; // Chrome itself sends a request again when a connection it reuses turns out dead
    const send = (type, x) => (r.writeHead(200, { "content-type": type, ...(c.headers ?? {}) }), r.end(x));
    if (u.pathname === "/gc.js") return send("text/javascript", rt);
    if (u.pathname === "/app.js") return send("text/javascript", app);
    if (u.pathname.startsWith("/m/")) {
      const f = u.pathname.slice(3);
      return void setTimeout(() => send("text/javascript", auto.files.get(f) ?? ""), gc && auto.late.has(f) ? (engine ?? 0) : 0);
    }
    if (u.pathname.startsWith("/dist/")) {
      const f = resolve(HERE, "../../..", `.${u.pathname}`);
      return existsSync(f) ? send("text/javascript", readFileSync(f)) : void r.writeHead(404).end();
    }
    if (c.files?.[u.pathname]) return send(...c.files[u.pathname]);
    if (u.pathname === "/favicon.ico") return void r.writeHead(204).end();
    if (u.pathname.startsWith("/api") || u.pathname.startsWith("/logout")) {
      const json = (s, x, ms = 0, h = {}) => void setTimeout(() => (r.destroyed || r.writeHead(s, { "content-type": "application/json", ...h }), r.end(x === undefined ? "" : JSON.stringify(x))), ms);
      const drop = (ms = 0) => void setTimeout(() => q.socket.destroy(), ms);
      let o;
      try { o = JSON.parse(body); } catch { o = undefined; }
      st.hits.push({ t: Date.now(), k: `${q.method} ${q.url}`, body });
      return void (await c.routes(st, { method: q.method, path: u.pathname, query: u.searchParams, body: o, text: body, headers: q.headers, key: `${q.method} ${u.pathname}` }, json, { drop, res: r, req: q }));
    }
    if (auto) {
      const config = { mode: o.mode ?? "heal", telemetry: false, visual: o.checks ? "local" : false, ...(o.level ?? c.level ? { aggressiveness: o.level ?? c.level } : {}), ...(c.apart ? APART : {}), ...c.config };
      return send("text/html", `<!doctype html><meta charset="utf-8"><title>${c.title ?? "app"}</title>${o.trace ? WATCH : ""}<script>window.__log=[];${gc ? `window.__told=[];window.GENCLASS_CONFIG={...${JSON.stringify(config)},report:(r)=>{if(r.kind!=="status")__told.push(r.kind+": "+r.message)}};window.__model=${model};${c.take ? `window.__take=${JSON.stringify(c.take)};` : ""}` : ""}</script>${gc && c.tag ? `<script src="/dist/genclass.global.min.js"></script>` : ""}${c.html ?? '<div id="app"></div>'}<script type="module" src="/m/stdin.js"></script>`);
    }
    send("text/html", `<!doctype html><meta charset="utf-8"><title>${c.title ?? "app"}</title>${o.trace ? WATCH : ""}${c.html ?? '<div id="app"></div>'}${gc ? `<script>window.__gcOptions={...${JSON.stringify({ mode: o.mode ?? "heal", ...(o.level ?? c.level ? { aggressiveness: o.level ?? c.level } : {}), ...(o.checks ? { visual: "local" } : {}), ...(c.apart ? APART : {}) })},...window.__gcOptions};window.__model=${model};${c.take ? `window.__take=${JSON.stringify(c.take)}` : ""}</script><script src="/gc.js"></script>` : ""}<script>window.__log=[]</script><script>(async()=>{await window.__ready;const s=document.createElement("script");s.src="/app.js";document.body.append(s)})()</script>`);
  });
  if (c.ws) new WebSocketServer({ server }).on("connection", (s, q) => c.ws(st, s, q));
  await new Promise((f) => server.listen(0, "127.0.0.1", f));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ctx = await (await open()).newContext();
  // a page that reads a word out would do so through the speakers of whoever runs this: no sound, ever
  await ctx.addInitScript(() => { if (self.SpeechSynthesis) SpeechSynthesis.prototype.speak = function () {}; });
  const page = await ctx.newPage();
  const slow = o.slow ?? c.slow;
  if (slow) await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slow });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  let did = [], asked = [], why = [], told = [], shown = [], found = [], decided = [], stores = [], checks = [];
  const note = async () => {
    try {
      shown = await page.evaluate(() => window.__shown);
      const x = await page.evaluate(() => (window.__rt ? { told: window.__told ?? [], found: window.__rt.decisions().filter((d) => d.detection).map((d) => `${d.loading ? "(loading) " : ""}${d.detection} ${d.diagnosis}: ${d.trigger} ${d.subject}`), did: window.__rt.interventions().map((a) => a.error ?? a.changed), asked: window.__asked, why: window.__rt.decisions().filter((d) => d.reason).map((d) => `${d.trigger}: ${d.reason}`), decided: window.__rt.decisions().map((d) => `${d.loading ? "(loading) " : ""}${d.subject}: ${d.diagnosis} ${Math.round(100 * (d.diagnosisProbabilities?.[d.diagnosis] ?? 0))}%, best ${d.candidate} ${d.gain?.toFixed(1)}/${d.margin}, ran ${d.ran}`), stores: window.__rt.stores().map((s) => s.name), checks: window.__rt.checks().filter((f) => [...(window.__rt.visit?.told ?? [])].some((k) => k.startsWith(`${f.kind}|`))).map((f) => `${f.kind}: ${f.message}`) } : null));
      if (x) ({ did, asked, why, told, found, decided, stores, checks } = x);
    } catch { /* the page went away */ }
  };
  try {
    await page.goto(base + (c.path ?? "/"));
    await page.waitForFunction(() => window.__up === true, null, { timeout: 30_000 });
    if (gc && !(await page.evaluate(() => !!window.__rt))) throw new Error("GenClass is not on the page");
    if (auto && gc && engine === undefined) await page.evaluate(() => window.__ready);
    await c.visit(page, st, { W, base, ctx, note });
    await note();
    const result = await c.result(page, st);
    return { ok: !!c.ok(result), result, did, asked, why, told, found, decided, stores, checks, shown, errors, hits: st.hits.map((h) => `${h.t - st.hits[0].t} ${h.k} ${h.body.slice(0, 90)}`) };
  } finally {
    await ctx.close();
    server.closeAllConnections?.();
    server.close();
  }
}
export const lib = req;
