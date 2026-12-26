// What the script tag says when a visitor leaves a page that has requests open, in a real browser. The browser breaks
// them off and the page hears "Failed to fetch": that is no failure, so nothing may be told, by the console, a sink of
// the app's own or the counts. A request that really failed is told all the same, also when the visitor leaves then.
//   PLAYWRIGHT_BROWSERS_PATH=… node test/browser/leaving.mjs [dist] [--browser chromium|firefox|webkit] [--only <text>] [--runs 1] [--workers 6] [--order]
// --order: print when the page heard of what, in ms since the act.
// One line per case and mode; exit code 1 when one of them told something else than it should. The rule is tested with
// an injected clock in test/leaving.test.ts; this is the browser's own order of events, which that test copies.
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as pw from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, other) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? other : args.splice(i, 2)[1];
};
const BROWSER = opt("browser", "chromium");
const ONLY = opt("only", "");
const RUNS = Number(opt("runs", 1));
const WORKERS = Number(opt("workers", 6));
const ORDER = args.includes("--order") && !!args.splice(args.indexOf("--order"), 1);
const DIST = resolve(args[0] ?? join(HERE, "../../dist"));
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json" };

// ---------------------------------------------------------------- the page: a list, and a request the server holds open
const POLL = `(async () => { for (;;) { try { const r = await fetch("hold"); t.textContent = await r.text(); } catch { break; } } })();`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const link = (p) => p.click("#next");
const reload = (p) => p.reload();
const back = (p) => p.evaluate(() => void setTimeout(() => history.back(), 0)); // (Playwright's own waits for a load, which a kept page does not do)
const other = (p, u) => p.goto(u.replace("//localhost", "//127.0.0.1") + "next");
const close = (p) => p.close({ runBeforeUnload: true });
/** The visitor looks at another tab and comes back (a headless page is never hidden by itself). */
const tab = (p) =>
  p.evaluate(async () => {
    for (const v of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((r) => setTimeout(r, 200));
    }
    delete document.visibilityState;
  });

/** `js`: the page's script; `act`: what the visitor does after 1.2 s; `told`: whether a failure must be told. */
const CASES = {
  "a link": { js: POLL, act: link },
  "a reload": { js: POLL, act: reload },
  back: { js: POLL, act: back },
  "another site": { js: POLL, act: other },
  "the tab is closed": { js: POLL, act: close },
  "the tab was hidden once, then a link": { js: POLL, act: async (p) => (await tab(p), await link(p)) },
  "the tab was hidden once, then a reload": { js: POLL, act: async (p) => (await tab(p), await reload(p)) },
  // (its error event runs first, and lets the promise of the fetch reject before pagehide)
  "an event stream is open too, a link": { js: `new EventSource("events").onerror = () => {};` + POLL, act: link },
  "an event stream is open too, a reload": { js: `new EventSource("events").onerror = () => {};` + POLL, act: reload },
  "nobody catches the error": { js: `fetch("hold").then((r) => r.text());`, act: reload },
  "four requests": { js: `for (let i = 0; i < 4; i++) fetch("hold?" + i).catch(() => {});`, act: link },
  "a write": { js: `fetch("hold", { method: "POST", body: '{"a":1}' }).catch(() => {});`, act: link },
  "an XHR": { js: `const x = new XMLHttpRequest(); x.open("GET", "hold"); x.onerror = () => {}; x.send();`, act: link },
  "asked again at once": { js: `const again = (n) => fetch("hold?" + n).catch(() => n < 3 && again(n + 1)); again(0);`, act: reload },
  "the next page is slow, and the connection breaks as the link is pressed": { js: POLL, slow: 900, cut: 20, act: link },
  "the next page is slow, and nobody catches the error": { js: `fetch("hold").then((r) => r.text());`, slow: 2000, act: link },
  "the next page is slow, and it is a reload": { js: POLL, slow: 2000, again: true, act: reload },
  "an error of the page's own as the link is pressed": { js: `next.onclick = () => setTimeout(() => nothing.here(), 30);`, slow: 1500, act: link, told: "error" },
  "a real failure, then a link": { js: `setTimeout(() => fetch("broken").catch(() => {}), 200);`, act: async (p) => (await wait(2000), await link(p)), told: true },
  "a server error, and the page reloads at once": { js: `setTimeout(() => fetch("bad").then(() => location.reload()), 400);`, once: true, act: () => wait(300), told: /HTTP 500/ },
  "a download, then a real failure": { js: `b.onclick = () => fetch("broken").catch(() => {});`, act: async (p) => (await p.click("#file"), await wait(1300), await p.click("#b"), await wait(2500)), told: true },
  "a real failure right after the press on a download": { js: `file.onclick = () => setTimeout(() => fetch("broken").catch(() => {}), 40);`, act: async (p) => (await p.click("#file"), await wait(10_500)), told: true, modes: ["observe"] },
  "the visitor stays after all, then a real failure": {
    js: `var stay = true; addEventListener("beforeunload", (e) => stay && e.preventDefault()); b.onclick = () => fetch("broken").catch(() => {});`,
    act: async (p) => (p.on("dialog", (d) => d.dismiss()), await p.click("#t"), await link(p), await wait(1300), await p.click("#b"), await wait(2500), await p.evaluate("stay = false")),
    told: true,
  },
  "back from the back/forward cache, then a real failure": {
    js: `addEventListener("pageshow", (e) => { if (e.persisted) navigator.sendBeacon("console", "KEPT"); }); b.onclick = () => fetch("broken").catch(() => {});`,
    act: async (p) => (await link(p), await wait(300), await back(p), await wait(400), await p.click("#b"), await wait(2500)),
    told: true, kept: true,
  },
};

const NOTES = `<script>{ const note = (w) => navigator.sendBeacon("order", w + "@" + Date.now());
for (const t of ["beforeunload", "pagehide", "pageshow"]) addEventListener(t, () => note(t));
document.addEventListener("visibilitychange", () => note(document.visibilityState)); window.navigation?.addEventListener("navigate", (e) => note("navigate " + e.navigationType));
const f = fetch; window.fetch = function () { const p = f.apply(this, arguments); p.catch(() => note("broken off")); return p; }; }</script>`;
const html = (c, mode, next) => `<!doctype html><meta charset="utf-8"><title>page</title>
${ORDER && !next ? NOTES : ""}<script>for (const k of ["log", "info", "warn", "debug", "group", "groupCollapsed"]) { const f = console[k]; console[k] = function (a) { if (/\\[GenClass\\]/.test(a)) navigator.sendBeacon("console", String(a)); return f.apply(this, arguments); }; }
window.GENCLASS_CONFIG = { mode: "${mode}", telemetry: { enabled: true, endpoint: new URL("telemetry", location.href).href }, sinks: [(r) => void navigator.sendBeacon("sink", JSON.stringify(r))], learn: { persist: false } };</script>
<script src="/dist/genclass.global.min.js"></script><p id="t">Loading</p><button id="b">Go</button> <a id="next" href="next">Next</a> <a id="file" href="file">File</a>
<script>const t = document.querySelector("#t"), b = document.querySelector("#b");${next ? "" : `fetch("list").then((r) => r.json()).then((j) => { t.textContent = j.items.join(", "); });${c.js}`}</script>`;

// ---------------------------------------------------------------- the server: every visit has its own folder
const visits = new Map();
const server = http.createServer((q, s) => {
  const u = new URL(q.url, "http://x");
  const send = (code, type, body) => (s.writeHead(code, { "content-type": type }), s.end(body));
  if (u.pathname.startsWith("/dist/")) {
    const f = join(DIST, u.pathname.slice(6));
    return existsSync(f) ? send(200, TYPES[extname(f)] ?? "application/octet-stream", readFileSync(f)) : send(404, "text/plain", "");
  }
  const [, id, what] = u.pathname.split("/");
  const v = visits.get(id);
  if (!v) return send(404, "text/plain", "");
  if (/^(console|sink|telemetry|order)$/.test(what)) {
    let body = "";
    q.on("data", (d) => (body += d));
    q.on("end", () => (v[what].push(body), send(204, "text/plain", "")));
    return;
  }
  if (what === "hold") return void v.open.add(q.socket);
  if (what === "events") return void s.writeHead(200, { "content-type": "text/event-stream" }).write(": hello\n\n");
  if (what === "list") return send(200, "application/json", '{"items":["a","b"]}');
  if (what === "bad") return void setTimeout(() => send(500, "application/json", "{}"), 300);
  if (what === "broken") return void setTimeout(() => q.socket.destroy(), 60); // (Firefox asks up to ten times)
  if (what === "file") return void s.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=a.bin" }).end("a");
  const next = what === "next" || (v.c.once && v.pages > 0);
  if (what === "page") v.pages++;
  if (what === "next" && v.c.cut) setTimeout(() => v.open.forEach((x) => x.destroy()), v.c.cut);
  setTimeout(() => send(200, "text/html", html(v.c, v.mode, next)), what === "next" || (v.c.again && v.pages > 1) ? (v.c.slow ?? 0) : 0);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://localhost:${server.address().port}/`;

// The whole Chromium, headless, twice: with the back/forward cache a page that is left by a link is put aside with its
// requests, without it they are broken off. (The headless shell never keeps a page.)
const start = (cache) => pw[BROWSER].launch({ headless: true, ...(BROWSER === "chromium" ? { channel: "chromium", ...(cache ? { ignoreDefaultArgs: ["--disable-back-forward-cache"] } : {}) } : {}) });
const browsers = BROWSER === "chromium" ? { "no cache": await start(false), cache: await start(true) } : { "": await start() };

const FAILURE = /transient|failing|request failure|Failed to fetch|NetworkError|Load failed/;
let n = 0;
async function visit(c, mode, browser) {
  const id = `v${++n}`;
  const v = { c, mode, console: [], sink: [], telemetry: [], order: [], open: new Set(), pages: 0 };
  visits.set(id, v);
  const context = await browser.newContext();
  const page = await context.newPage();
  const url = `${base}${id}/`;
  await page.goto(`${url}next`);
  await page.goto(`${url}page`);
  await wait(1200);
  const at = Date.now();
  await c.act(page, url);
  await wait(1000 + (c.slow ?? 0));
  // (telemetry goes out as a page is left)
  if (!page.isClosed()) await page.close({ runBeforeUnload: true });
  const sent = () => /"t":"(detect|act|error)"/.test(v.telemetry.join());
  for (let i = 0; i < (c.told && c.told !== "error" ? 20 : 3) && !(c.told && sent()); i++) await wait(100);
  await context.close();
  visits.delete(id);
  v.open.forEach((x) => x.destroy());
  const lines = v.console.filter((x) => /Flagged|Recovered|Retried|Uncaught|Unhandled/.test(x));
  const records = v.sink.map((x) => JSON.parse(x)).filter((r) => r.kind !== "summary" || FAILURE.test(JSON.stringify(r)));
  const events = v.telemetry.join("\n").match(/\{"t":"(detect|act|error)"[^{}]*/g) ?? [];
  const counts = (v.telemetry.join("\n").match(/"(detections|possibleDetections|acted|errors)":[1-9]/g) ?? []).join(" ");
  const heard = v.telemetry.length > 0; // (telemetry of the first page alone says that it is on)
  const kept = v.console.includes("KEPT");
  const ok = heard && (c.told ? (c.kept && !kept) || (lines.length && (c.told === "error" || (records.length && events.length)) && (!c.told.test || c.told.test(lines[0]))) : !lines.length && !records.length && !events.length && !counts);
  const order = v.order.map((x) => x.split("@")).map(([w, t]) => `${w} ${t - at}`).join(", ");
  return { ok: !!ok, kept, order, got: { lines: lines.map((x) => x.slice(0, 150)), records: records.map((r) => `${r.kind} ${r.diagnosis ?? ""}`), events: events.map((x) => x.slice(0, 80)), counts } };
}

const jobs = [];
for (const [cache, browser] of Object.entries(browsers))
  for (const mode of ["observe", "guard", "heal"])
    for (const [name, c] of Object.entries(CASES)) if (name.includes(ONLY) && (!c.modes || c.modes.includes(mode)) && !(c.kept && cache === "no cache")) jobs.push({ cache, browser, mode, name, c, runs: [] });
const todo = jobs.flatMap((j) => Array.from({ length: RUNS }, () => j));
await Promise.all(Array.from({ length: WORKERS }, async () => {
  for (let j; (j = todo.shift()); ) j.runs.push(await visit(j.c, j.mode, j.browser).catch((e) => ({ ok: false, got: String(e).slice(0, 200) })));
}));
let bad = 0;
for (const j of jobs) {
  const right = j.runs.filter((r) => r.ok).length;
  if (right < RUNS) bad++;
  if (ORDER) for (const r of j.runs) console.log(`      ${r.order}`);
  console.log(`${right === RUNS ? "ok " : "NOT"} ${j.cache.padEnd(8)} ${j.mode.padEnd(8)} ${j.name.padEnd(74)} ${right}/${RUNS}${j.c.kept && j.runs.some((r) => r.kept === false) ? " (this browser did not keep the page)" : ""}${right === RUNS ? "" : ` ${JSON.stringify(j.runs.find((r) => !r.ok).got)}`}`);
}
console.log(`${jobs.length - bad} of ${jobs.length} ok (${BROWSER} ${Object.values(browsers)[0].version()})`);
for (const b of Object.values(browsers)) await b.close();
server.close();
server.closeAllConnections();
process.exit(bad ? 1 : 0);
