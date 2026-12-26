// What GenClass's hooks cost the main thread of a heavy page, in a real Chromium: a table of 5,000 rows, a WebSocket with
// 1,000 messages a second that each change one row, and a visitor who types in a search box (overlapping GETs that draw
// the whole table again) and presses a button whose save fails. The same page and the same input without GenClass, in
// observe and in heal.
//   node test/browser/hooks-perf.mjs [dist] [--seconds 6] [--rate 1000] [--rows 5000] [--runs 2] [--profile 1]
// Prints main-thread time per second of page time (CDP Performance.getMetrics) and the longest tasks. Not a test: numbers
// depend on the machine and on what else runs, so read the differences between the rows of one run.
// --profile 1: heal only, with the functions of dist that took the most time of their own while the messages came in (the
// lazy files are built minified: turn `minify` off in tsup.config.ts while you look, if you need their names).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : Number(process.argv[i + 1]);
};
const first = process.argv[2];
const DIST = resolve(first && !first.startsWith("--") ? first : join(HERE, "../../dist"));
const SECONDS = arg("seconds", 6), RATE = arg("rate", 1000), ROWS = arg("rows", 5000), RUNS = arg("runs", 2), PROFILE = arg("profile", 0);

const files = new Map();
const out = await build({
  stdin: { contents: `import { GenClass } from ${JSON.stringify(join(DIST, "index.js"))}; const m = new URLSearchParams(location.search).get("m"); if (m) window.rt = GenClass.init({ mode: m, telemetry: false, report: "silent", visual: false }); await import("app");`, resolveDir: DIST, loader: "js" },
  bundle: true, splitting: true, format: "esm", minify: !PROFILE, write: false, outdir: "/x", entryNames: "main", logLevel: "error", external: ["react", "redux", "zustand", "app"],
});
for (const f of out.outputFiles) files.set("/" + f.path.split("/").pop(), f.text);

const APP = `
const rows = Array.from({ length: ${ROWS} }, (_, i) => ({ id: i, name: "Item " + i + " of the list", price: 100 + i }));
const body = document.querySelector("tbody"); const cells = new Map();
function draw(list) { cells.clear(); body.replaceChildren(...list.map((r) => { const tr = document.createElement("tr"); for (const v of [r.id, r.name, r.price]) { const td = document.createElement("td"); td.textContent = v; tr.append(td); } cells.set(r.id, tr.lastChild); return tr; })); }
draw(rows); window.got = 0;
const ws = new WebSocket("ws://" + location.host + "/feed");
ws.onmessage = (e) => { const m = JSON.parse(e.data); window.got++; const c = cells.get(m.id); if (c) c.textContent = m.price; };
document.querySelector("#q").addEventListener("input", async (e) => { const r = await fetch("/api/items?q=" + encodeURIComponent(e.target.value)); draw(await r.json()); });
document.querySelector("#star").addEventListener("click", async (e) => { const b = e.currentTarget; b.classList.toggle("on"); b.textContent = b.classList.contains("on") ? "Starred" : "Star"; await fetch("/api/star", { method: "POST", headers: { "content-type": "application/json" }, body: '{"on":true}' }).catch(() => 0); });
window.ready = true;`;
const HTML = `<!doctype html><meta charset="utf-8"><title>feed</title><script type="importmap">{"imports":{"app":"/app.js"}}</script><input id="q" aria-label="Search"><button id="star">Star</button><table><tbody></tbody></table><script type="module" src="/main.js"></script>`;
const items = JSON.stringify(Array.from({ length: ROWS }, (_, i) => ({ id: i, name: `Item ${i} of the list`, price: 100 + i })));

let n = 0;
const server = http.createServer((q, s) => {
  const path = q.url.split("?")[0];
  if (path === "/api/items") return void setTimeout(() => (s.setHeader("content-type", "application/json"), s.end(items)), 40 + ((n++ * 97) % 260));
  if (path === "/api/star") return void setTimeout(() => ((s.statusCode = 503), s.end("{}")), 80);
  const text = path === "/" ? HTML : path === "/app.js" ? APP : files.get(path);
  if (text === undefined) return void ((s.statusCode = 404), s.end());
  s.setHeader("content-type", path === "/" ? "text/html" : "text/javascript");
  s.end(text);
});
/** Text frames from the server, up to 125 bytes: all this page needs of WebSocket. */
server.on("upgrade", (q, sock) => {
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64")}\r\n\r\n`);
  let i = 0, sent = 0;
  const t0 = performance.now();
  const timer = setInterval(() => {
    const due = ((performance.now() - t0) * RATE) / 1000;
    for (; sent < due; sent++, i++) {
      const p = Buffer.from(JSON.stringify({ type: "price", seq: i, id: (i * 7919) % ROWS, price: 100 + ((i * 31) % 900) }));
      sock.write(Buffer.concat([Buffer.from([0x81, p.length]), p]));
    }
  }, 5);
  sock.on("close", () => clearInterval(timer)).on("error", () => clearInterval(timer)).on("data", () => undefined);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;
if (!existsSync(join(DIST, "index.js"))) throw new Error(`no build in ${DIST}`);

const browser = await chromium.launch();
async function run(mode) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.long = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.long.push(e.duration))).observe({ type: "longtask" });
  });
  await page.goto(mode ? `${base}?m=${mode}` : base);
  await page.waitForFunction(() => window.ready);
  if (mode) await page.evaluate(() => window.rt.ready.catch(() => undefined));
  await page.waitForTimeout(700);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  /** Main-thread time (ms per second of page time) while `during` acts. */
  const phase = async (during) => {
    await page.evaluate(() => (window.long.length = 0));
    const a = await read(), g0 = await page.evaluate(() => window.got);
    await during();
    const b = await read(), s = b.Timestamp - a.Timestamp;
    const { long, got } = await page.evaluate(() => ({ long: window.long, got: window.got }));
    return { main: ((b.TaskDuration - a.TaskDuration) * 1000) / s, script: ((b.ScriptDuration - a.ScriptDuration) * 1000) / s, layout: ((b.LayoutDuration + b.RecalcStyleDuration - a.LayoutDuration - a.RecalcStyleDuration) * 1000) / s, longest: Math.max(0, ...long), rate: (got - g0) / s };
  };
  if (PROFILE) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
  }
  const feed = await phase(() => page.waitForTimeout(SECONDS * 1000));
  if (PROFILE) {
    const { profile } = await cdp.send("Profiler.stop");
    const own = new Map(), at = new Map(profile.nodes.map((x) => [x.id, x]));
    profile.samples.forEach((id, i) => {
      const c = at.get(id).callFrame;
      const k = `${c.functionName || "(anonymous)"} ${c.url.split("/").pop()}:${c.lineNumber + 1}:${c.columnNumber}`;
      own.set(k, (own.get(k) ?? 0) + profile.timeDeltas[i] / 1000 / SECONDS);
    });
    for (const [k, v] of [...own].filter(([k]) => !/^\((idle|program|root)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`${v.toFixed(2).padStart(7)} ms/s  ${k}`);
  }
  const visit = await phase(async () => {
    for (let k = 0; k < SECONDS; k++) {
      await page.locator("#q").pressSequentially("abc", { delay: 90 });
      await page.locator("#star").click();
      await page.waitForTimeout(500);
    }
  });
  const decisions = mode ? await page.evaluate(() => window.rt.summary().decisions ?? window.rt.decisions().length) : 0;
  await page.close();
  return { feed, visit, decisions, errors };
}
const f = (x) => x.toFixed(1).padStart(6);
console.log(`${ROWS} rows, ${RATE} messages/s, ${SECONDS} s per phase; main-thread ms per second of page time, longest task\n`);
// one run of each in turn, so that a machine that gets busier hits all three alike; the best of each counts
const runs = PROFILE ? { heal: [] } : { "": [], observe: [], heal: [] };
for (let i = 0; i < RUNS; i++) for (const mode of Object.keys(runs)) runs[mode].push(await run(mode));
for (const [mode, all] of Object.entries(runs)) {
  const best = (k, m) => Math.min(...all.map((r) => r[k][m]));
  for (const k of ["feed", "visit"]) console.log(`${(mode || "without").padEnd(8)} ${k === "feed" ? "messages only     " : "typing and presses"} ${f(best(k, "main"))} (script ${f(best(k, "script"))}, layout ${f(best(k, "layout"))})  longest ${f(best(k, "longest"))} ms   ${Math.round(all[0][k].rate)} messages/s`);
  if (mode) console.log(`         decisions ${all.map((r) => r.decisions).join(", ")}; page errors ${all.flatMap((r) => r.errors).length}`);
}
await browser.close();
server.close();
