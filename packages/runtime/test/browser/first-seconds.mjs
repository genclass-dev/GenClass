// What the script tag reports of a page's first seconds, in a real Chromium: errors nobody handled, and requests that
// fail before GenClass's lazy files are there (they come 300 ms late, or never). And what it must not report: errors
// the page handles itself, given-up requests, notices, a healthy start.
//   PLAYWRIGHT_BROWSERS_PATH=… node test/browser/first-seconds.mjs [dist] [--runs 2]
// One line per page and mode; exit code 1 when one of them reported something else than it should. The rules are tested
// with an injected clock in test/errors.test.ts and test/loading-moments.test.ts; this is the browser's own events.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const i = args.indexOf("--runs");
const RUNS = i < 0 ? 2 : Number(args.splice(i, 2)[1]);
const DIST = resolve(args[0] ?? join(HERE, "../../dist"));
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json" };

const press = (p) => p.click("#b");
/** page script, what the visitor does and when (`at`, 500 ms), how late the lazy files are (ms; null: 404), the report lines it must give (after 1.2 s and `more`). */
const PAGES = {
  "a click throws": { js: `b.onclick = () => { const o = undefined; t.textContent = o.items.length; }`, act: press, want: [["error", /^\[GenClass\] Uncaught error at \w+:\d+:\d+: TypeError: Cannot read properties of undefined.*after user clicked button "Go"/]] },
  "a click's promise rejects": { js: `b.onclick = async () => { const j = await (await fetch("/api/ok")).json(); t.textContent = j.items.length; }`, act: press, want: [["error", /^\[GenClass\] Unhandled promise rejection at .*TypeError.*GET \/api\/ok ended \(200\)/]] },
  "the same error 30 times": { js: `let k = 0; const h = setInterval(() => { if (++k === 30) clearInterval(h); throw new Error("tick " + k); }, 10)`, want: [["error", /tick 1\./]] },
  "a request fails before the engine is there": { late: 300, js: `fetch("/api/bad").then((r) => { t.textContent = r.ok ? "Hello" : "Could not load"; })`, want: [["detect", /request failure/]] },
  "an error before the engine is there": { late: 300, js: `setTimeout(() => { throw new TypeError("early failure"); }, 1)`, want: [["error", /early failure/]] },
  "the engine never comes": { late: null, js: `fetch("/api/bad").then(() => { throw new RangeError("told all the same"); })`, want: [["error", /told all the same/]] },
  "handled by the page: onerror, a late catch, preventDefault": {
    js: `window.onerror = () => true; addEventListener("unhandledrejection", (e) => { if (e.reason.message === "mine") e.preventDefault(); });
      b.onclick = () => { const p = Promise.reject(new Error("caught later")); setTimeout(() => p.catch(() => 0), 60); Promise.reject(new Error("mine")); throw new Error("taken"); }`,
    act: press, want: [],
  },
  "a rejection looked at after a pause of the page's": {
    js: `b.onclick = async () => { const p = fetch("/api/none").then((r) => { throw new Error("HTTP " + r.status); }); await new Promise((r) => setTimeout(r, 1000)); try { await p; } catch { t.textContent = "Nothing for you yet"; } }`,
    act: press, more: 1000, want: [],
  },
  "a rejection looked at much later is taken back": {
    js: `b.onclick = () => { const p = Promise.reject(new Error("too early")); setTimeout(() => p.catch(() => 0), 6000); }`,
    act: press, more: 6000, want: [["error", /^\[GenClass\] Unhandled promise rejection at page:\d+:\d+: too early/], ["error", /^\[GenClass\] No error after all: .*too early/]],
  },
  "a token in the page's address": {
    path: "/page/reset/tok_9f8e7d6c5b4a39281706", js: `b.textContent = "Resend to jane@shop.example"; b.onclick = () => { throw new TypeError("oops"); }`,
    act: press, want: [["error", /^\[GenClass\] Uncaught error at page:\d+:\d+: TypeError: oops\. It came \S+ after user clicked button "Resend to \[redacted\]" \(#1\)\.$/]],
  },
  "a report listener that fails itself": {
    js: `GenClass.runtime.on("report", async (r) => { if (r.kind === "error") throw new Error("listener " + performance.now().toString(36).replace(/\\d/g, "")); }); b.onclick = () => { throw new TypeError("first"); }`,
    act: press, more: 1500, want: [["error", /first/]],
  },
  "an endpoint that fails from the start on, the engine late": {
    late: 300, js: `let k = 0; const h = setInterval(() => { if (++k === 5) clearInterval(h); fetch("/api/bad").then((r) => r.status); }, 400)`, more: 2000,
    // (once as what it is by itself, then as one that keeps failing, each time)
    want: (got) => got.length >= 4 && got.every(([kind]) => kind === "detect") && got.filter(([, x]) => /failing/.test(x)).length >= 3,
  },
  "given-up requests and notices": {
    js: `const c = new AbortController(); fetch("/api/ok", { signal: c.signal }); setTimeout(() => c.abort(), 20);
      new ResizeObserver(() => { t.style.width = t.offsetWidth + 1 + "px"; }).observe(t);`,
    want: [],
  },
  "+1 pressed twice on purpose before the engine is there": {
    late: 700, at: 50,
    js: `let k = 1; t.textContent = k; b.onclick = () => { t.textContent = ++k; fetch("/api/ok", { method: "POST", body: '{"add":1}' }); }`,
    act: async (p) => { await press(p); await p.waitForTimeout(150); await press(p); },
    want: [],
  },
  "a healthy start, the engine late": { late: 300, js: `for (const p of ["/api/ok", "/api/ok?2", "/api/ok?3"]) fetch(p).then((r) => r.json()).then(() => { t.textContent = "Hello"; }); b.onclick = () => fetch("/api/ok", { method: "POST", body: "{}" })`, act: press, want: [] },
};

let late = 0;
const html = (name, mode) => `<!doctype html><meta charset="utf-8"><title>first seconds</title>
<script>window.GENCLASS_CONFIG = { mode: "${mode}", telemetry: false, report: (r) => { if (r.kind !== "status") (window.lines ??= []).push([r.kind, r.message]); }, learn: { persist: false } }</script>
<script src="/dist/genclass.global.min.js"></script><p id="t">Loading</p><button id="b">Go</button><script>const t = document.querySelector("#t"), b = document.querySelector("#b");
${PAGES[name].js}</script>`;
const server = http.createServer((q, s) => {
  const u = new URL(q.url, "http://x");
  const send = (code, type, body) => (s.writeHead(code, { "content-type": type }), s.end(body));
  if (u.pathname.startsWith("/page")) return send(200, "text/html", html(u.searchParams.get("name"), u.searchParams.get("mode")));
  if (u.pathname.startsWith("/dist/")) {
    const f = join(DIST, u.pathname.slice(6));
    const first = u.pathname.includes("global");
    if (!existsSync(f) || (!first && late === null)) return send(404, "text/plain", "");
    return void setTimeout(() => send(200, TYPES[extname(f)] ?? "application/octet-stream", readFileSync(f)), first ? 0 : late);
  }
  if (u.pathname === "/api/ok") return void setTimeout(() => send(200, "application/json", '{"ok":true}'), 120);
  if (u.pathname === "/api/bad") return void setTimeout(() => send(500, "application/json", "{}"), 40);
  send(404, "text/plain", "");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// (the headless shell alone may be installed, under the name of another Playwright's revision)
const dir = process.env.PLAYWRIGHT_BROWSERS_PATH;
const shell = dir && existsSync(dir) ? readdirSync(dir).filter((d) => /headless_shell/.test(d)).flatMap((d) => readdirSync(join(dir, d)).map((x) => join(dir, d, x, "chrome-headless-shell"))).find((f) => existsSync(f)) : undefined;
const browser = await chromium.launch({ headless: true, ...(shell ? { executablePath: shell } : {}) });
let bad = 0;
for (const mode of ["observe", "guard", "heal"])
  for (const [name, c] of Object.entries(PAGES)) {
    let right = 0;
    let got = [];
    for (let n = 0; n < RUNS; n++) {
      late = c.late === undefined ? 0 : c.late;
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${base}${c.path ?? "/page"}?${new URLSearchParams({ name, mode })}`);
      await page.waitForTimeout(c.at ?? 500);
      if (c.act) await c.act(page);
      await page.waitForTimeout(1200 + 2 * (late ?? 0) + (c.more ?? 0));
      got = await page.evaluate(() => window.lines ?? []);
      if (typeof c.want === "function" ? c.want(got) : got.length === c.want.length && c.want.every(([kind, text], k) => got[k][0] === kind && text.test(got[k][1]))) right++;
      await page.context().close();
    }
    if (right < RUNS) bad++;
    console.log(`${right === RUNS ? "ok " : "NOT"} ${mode.padEnd(8)} ${name.padEnd(60)} ${right}/${RUNS}${right === RUNS ? "" : ` ${JSON.stringify(got)}`}`);
  }
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
