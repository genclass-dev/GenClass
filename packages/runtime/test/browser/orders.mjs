// An order button pressed twice on a page that has nothing but the script tag, by a real mouse in a real Chromium: one order
// has to reach the server. And what must stay two: "+" pressed twice, a second order half a second later, observe mode.
//
//   PLAYWRIGHT_BROWSERS_PATH=… node test/browser/orders.mjs [dist] [part of a name] [--workers 5]
//
// Runtime 0.3.5 flagged the double order and let it through, with and without protect() (found on 2026-12-25; here 64 of 65).
// The presses are at most 0.2 s apart: nearer to 0.3 s the network stops fewer of them (docs/runtime/RESULTS.md).
// Exit code 1 when a page got another number of orders than it should.
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const i = args.indexOf("--workers");
const WORKERS = i < 0 ? 5 : Number(args.splice(i, 2)[1]);
const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(args[0] && existsSync(args[0]) ? args.shift() : join(HERE, "../../dist"));
const part = args[0] ?? "";

const POST = `const send = (more) => fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ item: "Sourdough loaf", qty: 1, ...more }) });`;
const button = (says) => `<button id="b">${says}</button>`;
/** What a press does. */
const HOW = {
  plain: `b.onclick = async () => { const r = await send(); t.textContent = r.ok ? "Order placed" : "Try again"; };`,
  "protect()": `const place = GenClass.protect("place-order", async () => { const r = await send(); t.textContent = r.ok ? "Order placed" : "Try again"; }, { effect: "write" }); b.onclick = () => place();`,
  "protect() as the listener": `b.addEventListener("click", GenClass.protect("place-order", () => send(), { effect: "write" }));`,
  "it says so at once": `b.onclick = async () => { t.textContent = "Placing your order..."; await send(); t.textContent = "Order placed"; };`,
  "an id of its own each time": `b.onclick = () => send({ id: crypto.randomUUID() }).then(() => { t.textContent = "Order placed"; });`,
  XMLHttpRequest: `b.onclick = () => { const x = new XMLHttpRequest(); x.open("POST", "/api/orders"); x.onload = () => { t.textContent = "Order placed"; }; x.send('{"item":"Sourdough loaf","qty":1}'); };`,
  "a form": `b.form.onsubmit = async (e) => { e.preventDefault(); await send(); t.textContent = "Order placed"; };`,
};
const form = (says) => `<form><input name="qty" value="1">${button(says)}</form>`;

const PAGES = [];
const page = (name, o) => PAGES.push({ name, how: "plain", says: "Place order", gaps: [0, 90, 150], at: 1500, late: 400, mode: "heal", want: 1, ...o });
for (const how of Object.keys(HOW)) page(how, { how, ...(how === "a form" ? { html: form, gaps: [0, 90, 130] } : {}) });
for (const says of ["Order", "Buy now", "Checkout", "Pay $12.00", "Submit", "Send", "Bestellen"]) for (const how of ["plain", "protect()"]) page(`"${says}", ${how}`, { says, how, gaps: [120, 190] });
for (const late of [5, 1200]) page(`a server that takes ${late} ms`, { late, gaps: [120, 190] });
for (const at of [0, 150]) for (const how of ["plain", "protect()"]) page(`${at} ms after the page loaded, ${how}`, { at, how, gaps: [120, 190] });
page("guard mode", { mode: "guard", gaps: [120] });
// what stays two
page("+ pressed twice", { says: "+", gaps: [170, 250], want: 2 });
page("Add one more, protect()", { says: "Add one more", how: "protect()", gaps: [200], want: 2 });
page("ordered again half a second later", { gaps: [500], late: 100, want: 2 });
page("ordered again half a second later, protect()", { gaps: [500], late: 100, how: "protect()", want: 2 });
page("observe mode changes nothing", { mode: "observe", gaps: [120], want: 2 });

const live = new Map();
const of = (url = "") => live.get(/[?&]i=(\d+)/.exec(url)?.[1]);
const server = http.createServer((q, r) => {
  const path = q.url.split("?")[0];
  if (path.startsWith("/gc/")) {
    const f = join(DIST, path.slice(4));
    r.writeHead(existsSync(f) ? 200 : 404, { "content-type": "text/javascript" });
    return void r.end(existsSync(f) ? readFileSync(f) : "");
  }
  if (path === "/api/orders") {
    const v = of(q.headers.referer);
    q.resume();
    return void q.on("end", () => {
      const n = ++v.orders;
      setTimeout(() => (r.writeHead(201, { "content-type": "application/json" }), r.end(`{"ok":true,"order":${n}}`)), v.late);
    });
  }
  r.writeHead(200, { "content-type": "text/html" });
  r.end(of(q.url)?.html ?? "");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://localhost:${server.address().port}/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch();

let ids = 0;
async function visit(p, gap) {
  const id = String(++ids);
  const v = { orders: 0, late: p.late };
  v.html = `<!doctype html><html><head><meta charset="utf-8"><title>Corner Shop</title><script src="/gc/genclass.global.min.js" data-mode="${p.mode}" data-telemetry="off" data-visual="off"></script></head><body><h1>Corner Shop</h1><p>Sourdough loaf, $12.00</p>${(p.html ?? button)(p.says)}<p id="t"></p><script>${POST}
const b = document.getElementById("b"), t = document.getElementById("t");
${HOW[p.how]}</script></body></html>`;
  live.set(id, v);
  const context = await browser.newContext();
  try {
    await context.route((u) => u.hostname !== "localhost", (x) => x.abort());
    await context.addInitScript(() => { window.downs = []; addEventListener("pointerdown", (e) => window.downs.push(e.timeStamp), true); });
    const tab = await context.newPage();
    await tab.goto(`${base}?i=${id}`, { waitUntil: "load" });
    await wait(p.at);
    const box = await tab.locator("#b").boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await tab.mouse.move(x, y);
    if (!gap) await tab.mouse.dblclick(x, y);
    else for (let k = 0, from = performance.now(); k < 2; k++) {
      if (k) await wait(Math.max(0, gap - (performance.now() - from)));
      await tab.mouse.down();
      await wait(30);
      await tab.mouse.up();
    }
    await wait(p.late + 500);
    return { orders: v.orders, gap: await tab.evaluate(() => Math.round(window.downs[1] - window.downs[0])) };
  } finally {
    await context.close();
  }
}

const jobs = PAGES.filter((p) => p.name.includes(part)).flatMap((p) => p.gaps.map((gap) => ({ p, gap })));
const total = jobs.length;
let wrong = 0;
await Promise.all(Array.from({ length: WORKERS }, async () => {
  for (let j; (j = jobs.shift()); ) {
    // (a busy computer presses later than it was told: such a visit says nothing and is made again)
    let r;
    for (let k = 0; k < 4 && !(r && Math.abs(r.gap - j.gap) <= 25); k++) r = await visit(j.p, j.gap);
    const ok = r.orders === j.p.want;
    if (!ok) wrong++;
    if (!ok || part) console.log(`${ok ? "ok   " : "WRONG"} ${j.p.name}: ${r.orders} order${r.orders === 1 ? "" : "s"} from two presses ${r.gap} ms apart${ok ? "" : `, not ${j.p.want}`}`);
  }
}));
console.log(`${total} visits, ${wrong} wrong`);
await browser.close();
server.close();
process.exit(wrong ? 1 : 0);
