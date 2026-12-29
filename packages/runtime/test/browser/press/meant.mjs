// Presses that the visitor means, on correct pages, in a real Chromium: with a decider that skips whenever `can.skip` lets
// it, none of them may be lost. Each case runs without GenClass first, which has to give the same: the page is correct.
//
//   node test/browser/press/meant.mjs [part of a name]     (as run.mjs)
//   CPU=6 node test/browser/press/meant.mjs                as on a device that is 6 times slower
//   node test/browser/press/meant.mjs cost                 what the sense costs on big pages
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MODULES = fileURLToPath(new URL("../../../../../realapps/node_modules/", import.meta.url));
const req = createRequire(join(MODULES, "x.js"));
const esbuild = req("esbuild");
const { chromium } = req("playwright");
const out = mkdtempSync(join(tmpdir(), "meant-"));
const want = process.argv[2] ?? "";
await Promise.all(["lib.ts", "meant.js"].map((f) => esbuild.build({ entryPoints: [join(HERE, f)], outfile: join(out, f.replace(/ts$/, "js")), bundle: true, format: "iife", logLevel: "error", define: { "process.env.NODE_ENV": '"production"' }, loader: { ".bin": "binary" } })));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = http.createServer((q, r) => {
  const path = q.url.split("?")[0];
  if (path.endsWith(".js")) return void (r.writeHead(200, { "content-type": "text/javascript" }), r.end(readFileSync(join(out, path.slice(1)))));
  if (path.startsWith("/api/")) return void setTimeout(() => (r.writeHead(200, { "content-type": "application/json" }), r.end("{}")), 4000);
  r.writeHead(200, { "content-type": "text/html", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
  r.end(path === "/" ? `<!doctype html><meta charset="utf-8"><body><div id="app"></div><script src="/lib.js"></script><script src="/meant.js"></script>` : "<!doctype html>");
});
await new Promise((r) => server.listen(0, r));
const at = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();
const plain = await browser.newContext();
const touch = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 400, height: 700 } });

class Hand {
  constructor(p) { this.p = p; }
  did = () => this.p.evaluate(() => window.did);
  asked = () => this.p.evaluate(() => window.asked ?? []);
  async mid(q) { const b = await this.p.locator(q).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; }
  async tap(x, y) { await this.p.mouse.move(x, y); await this.p.mouse.down(); await wait(40); await this.p.mouse.up(); }
  /** One press, as slow as you like, on the middle of what is there now. */
  async press(q) { await this.tap(...(await this.mid(q))); }
  async key(k) { await this.p.keyboard.press(k); }
}

let failed = 0, broken = 0, ran = 0;
/** `quick`: the presses have to be less than 0.3 s apart, or nothing would be asked anyway. `asked`: how often it has to be. */
async function test(name, query, f, right, { context = plain, quick = true, asked, without = right } = {}) {
  if (want && !name.includes(want)) return;
  const got = {};
  for (const d of ["off", "skip"]) {
    const h = new Hand(await context.newPage());
    await h.p.goto(`${at}?case=${query}&d=${d}`);
    await h.p.waitForFunction(() => window.heard);
    if (process.env.CPU) await (await context.newCDPSession(h.p)).send("Emulation.setCPUThrottlingRate", { rate: +process.env.CPU });
    const r = await f(h).catch((e) => String(e));
    got[d] = { r: JSON.stringify(r ?? (await h.did())), asked: (await h.asked()).map((a) => `${a.same}, ${a.gap} ms, can.skip: ${a.why ?? "yes"}`), gap: await h.p.evaluate(() => Math.min(...window.downs.map((t, i, all) => t - (all[i - 1] ?? -Infinity)))) };
    await h.p.close();
  }
  ran++;
  const [say, alone] = [right, without].map((x) => JSON.stringify(x));
  if (got.off.r !== alone) return void (broken++, console.log(`?    ${name}\n       the page itself: ${got.off.r}, not ${alone}`));
  if (quick !== got.skip.gap < 300) return void (broken++, console.log(`?    ${name}\n       the presses were ${Math.round(got.skip.gap)} ms apart`));
  const ok = got.skip.r === say && (asked === undefined || got.skip.asked.length === asked);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "LOST"} ${name}${ok ? "" : `\n       the app heard ${got.skip.r}, not ${say}`}${got.skip.asked.map((x) => `\n       asked: ${x}`).join("")}`);
}

if (want !== "cost") {
  // whatever the page shows since: later than 0.3 s every press is heard and nothing is asked. Sooner it is asked about,
  // and skipped here, which also shows that this file can tell
  for (const [name, query, first, second, right] of [
    ["the button says something else now", "steps", "#b", "#b", ["continue", "confirm"]],
    ["it is about the next post now", "queue", "#ok", "#ok", ["approve 1", "approve 2"]],
    ["the next row moved up to it", "people", ".b", ".b", ["Ana Silva", "Ben Okafor"]],
    ["a dialog came up over it, whose button says the same", "sameword", "#del", "#yes", ["ask", "delete"]],
    ["a + that is drawn anew at each press", "basket", ".more", ".more", ["more", "more"]],
    ["nothing on the page tells", "slides", "#b", "#b", [1, 2]],
  ]) for (const later of [false, true])
    await test(`${name}: pressed again ${later ? "after 0.3 s" : "sooner"}`, query, async (h) => {
      await h.press(first);
      await wait(later ? 300 : 80);
      await h.press(second);
    }, later ? right : right.slice(0, 1), { quick: !later, asked: later ? 0 : 1, without: right });

  // sooner than 0.3 s, and meant
  await test("clicks that code makes (Cypress, extensions)", "count", async (h) => {
    await h.p.evaluate(() => { for (let i = 0; i < 3; i++) i % 2 ? document.querySelector("#more").click() : document.querySelector("#more").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
    return h.p.evaluate(() => document.querySelector("#n").textContent);
  }, "4", { quick: false, asked: 0 });
  await test("two pads, a finger on each", "pads", async (h) => {
    const cdp = await h.p.context().newCDPSession(h.p);
    const [a, b] = [{ x: 70, y: 350, id: 1 }, { x: 190, y: 350, id: 2 }];
    for (let i = 0; i < 3; i++) for (const f of [a, b]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [f] });
      await wait(30);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await wait(90);
    }
  }, ["A", "B", "A", "B", "A", "B"], { context: touch });
  await test("Save, + by touch (it prevents the click), Save", "thumbs", async (h) => {
    const at = [];
    for (const q of ["#b", "#plus", "#b"]) at.push(await h.mid(q));
    for (const [x, y] of at) (await h.p.touchscreen.tap(x, y), await wait(60));
  }, ["save 1", "save 2"], { context: touch });
  await test("another row, after its box was scrolled", "scroller", async (h) => {
    const [x, y] = await h.mid("[data-n='1']");
    await h.tap(x, y);
    await h.p.mouse.wheel(0, 100);
    await wait(120);
    await h.tap(x, y);
  }, ["add 1", "add 3"]);
  await test("Archive the next letter, after the key for it", "mail", async (h) => {
    await h.press("#archive");
    await h.key("j");
    await wait(80);
    await h.press("#archive");
  }, ["archive 1", "archive 2"]);
  await test("a menu under the pointer, by the right button", "rightmenu", async (h) => {
    const [x, y] = await h.mid("#f");
    await h.tap(x, y);
    await h.p.mouse.click(x, y, { button: "right" });
    await wait(80);
    await h.tap(x, y);
  }, ["show", "rename"]);
  await test("the heart and the basket of one card, which is one link", "card", async (h) => {
    await h.press("#heart");
    await wait(80);
    await h.press("#basket");
  }, ["heart", "basket"]);
  await test("more, then less: pictures without a name, on a page that is drawn anew", "icons", async (h) => {
    await h.press("[data-by='1']");
    await wait(80);
    await h.press("[data-by='-1']");
  }, ["1", "-1"]);
  await test("a menu that opens as the button goes down, on a busy page", "menu", async (h) => {
    const [x, y] = await h.mid("#b");
    const cdp = await h.p.context().newCDPSession(h.p);
    const o = { x, y, button: "left", clickCount: 1 };
    await cdp.send("Input.dispatchMouseEvent", { ...o, type: "mouseMoved", button: "none" });
    const all = [];
    for (const g of [0, 200]) {
      await wait(g);
      for (const type of ["mousePressed", "mouseReleased"]) all.push(cdp.send("Input.dispatchMouseEvent", { ...o, type }));
    }
    await Promise.all(all);
  }, ["open", "click", "close", "click"]);
  await test("a word typed on the screen's own keyboard", "keyboard", async (h) => {
    for (const c of "hello") (await h.press(`.key:text-is("${c}")`), await wait(150));
    return h.p.evaluate(() => document.querySelector("#q").value);
  }, "hello");
  await test("a sum typed on a till", "till", async (h) => {
    for (const c of ["1", "5", "5", "9", "00", "00"]) (await h.press(`.k:text-is("${c}")`), await wait(150));
    return (await h.did()).join("");
  }, "15590000");
  await test("the click that opens a file by its count (detail 2)", "files", async (h) => {
    const [x, y] = await h.mid("#f");
    await h.p.mouse.dblclick(x, y, { delay: 30 });
  }, ["show", "open"]);
  for (const how of ["", "&keep"]) await test(`a visitor who goes on pressing + after two were ignored${how ? " (the button stays the same node)" : ""}`, `basket${how}`, async (h) => {
    // (from then on that control is left alone)
    for (let i = 0; i < 16; i++) (await h.press(".more"), await wait(160));
    return (await h.did()).length;
  }, 14, { without: 16 });
  // a press and its slip, against one press without GenClass: what the browser itself keeps
  if (!want || "native".includes(want)) for (const [q, how] of [["#box"], ["#ltext"], ["#lbox"], ["#half"], ["#r2"], ["#r3l"], ["#reset"], ["#go"], ["#pic"], ["#popper"], ["#cmd"], ["#hash"], ["#box", "Space"], ["#go", "Enter"], ["#go", "Space"], ["#t", "Enter"], ["#popper", "Enter"]]) {
    const got = [];
    // (where the focus is: as after two presses without GenClass, since the button going down moves it)
    for (const [d, n] of [["off", 1], ["off", 2], ["skip", 2]]) {
      const h = new Hand(await plain.newPage());
      await h.p.goto(`${at}?case=native&d=${d}`);
      await h.p.waitForFunction(() => window.heard);
      const [x, y] = await h.mid(q);
      if (how) await h.p.locator(q).focus();
      for (let i = 0; i < n; i++) {
        if (how) await h.key(how);
        else (await h.p.mouse.move(x, y), await h.p.mouse.down({ clickCount: i + 1 }), await h.p.mouse.up({ clickCount: i + 1 }));
        await wait(120);
      }
      const { focus, ...rest } = await h.p.evaluate(() => window.state());
      got.push([JSON.stringify(rest), focus, (await h.asked()).length]);
      await h.p.close();
    }
    ran++;
    const ok = got[0][0] === got[2][0] && got[1][1] === got[2][1] && got[2][2] > 0;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "LOST"} native ${q}${how ? ` by ${how}` : ""}${ok ? "" : `\n       without GenClass: ${got[0][0]}, focus on "${got[1][1]}"\n       with a slip skipped: ${got[2][0]}, focus on "${got[2][1]}" (${got[2][2]} asked)`}`);
  }
  // what the model is told: a box to tick looks the same, whether it is the browser's own or a built one
  if (!want || "numbers".includes(want)) {
    const on = [];
    for (const k of ["built", "own"]) {
      const h = new Hand(await plain.newPage());
      await h.p.goto(`${at}?case=tick&in=${k}&d=hear`);
      await h.p.waitForFunction(() => window.heard);
      await h.press("#b");
      await wait(120);
      await h.press("#b");
      on.push((await h.asked()).map((a) => a.x["k.on"]));
      await h.p.close();
    }
    ran++;
    const ok = JSON.stringify(on) === "[[1],[1]]";
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "LOST"} numbers of a checkbox, two ways to write it\n       k.on: ${JSON.stringify(on)}`);
  }
  console.log(`${ran - failed - broken} of ${ran} ok, ${failed} lost${broken ? `, ${broken} not a fair test` : ""}`);
}
else {
  // the time inside the sense itself, as it hears a press
  const probe = () => {
    const now = () => performance.now();
    const s = window.rt.second;
    const f = s.heard.bind(s);
    window.spent = 0;
    s.heard = (...x) => { const t = now(); try { return f(...x); } finally { if (x[1].kind === "click") window.spent += now() - t; } };
  };
  for (const [name, rows, what, sel] of [
    ["a small page, a press of its own", 20, "none", (i) => `tr:nth-child(${(i % 15) + 1}) .b`],
    ["a small page, a question", 20, "none", () => "#b"],
    ["the last rows of 5,000, a press of its own", 5000, "none", (i) => `tr:nth-child(${4900 + (i % 90)}) .b`],
    ["the last row of 5,000, a question", 5000, "none", () => "tr:last-child .b"],
    ["a button above 2,000 rows drawn anew, a question", 2000, "anew", () => "#b"],
  ]) {
    const h = new Hand(await plain.newPage());
    await h.p.goto(`${at}?case=heavy&rows=${rows}&what=${what}&d=cost`);
    await h.p.waitForFunction(() => window.heard);
    await h.p.evaluate(probe);
    await wait(800);
    const all = [];
    for (let i = 0; i < 60; i++) {
      const x = await h.p.evaluate(async ([q, x]) => { window.spent = 0; window.at = x; window.press(q, x); await new Promise((r) => setTimeout(r)); return window.spent; }, [sel(i), i % 15 * 40]);
      if (i >= 10) all.push(x);
      await wait(20);
    }
    const asked = (await h.asked()).length;
    all.sort((a, b) => a - b);
    console.log(`${name} (${asked} of 60 asked): ${[0.2, 0.5, 0.95].map((q) => all[Math.floor(all.length * q)].toFixed(3)).join(" / ")} ms (p20 / p50 / p95)`);
    await h.p.close();
  }
}
await browser.close();
server.close();
process.exit(failed || broken ? 1 : 0);
