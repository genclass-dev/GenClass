// The second press in a real Chromium: real mouse, touch and keyboard on small pages in React, Vue, Svelte, jQuery and
// plain JavaScript, with a decider that skips whenever it may. Everything is counted by the page's own handlers.
//
//   node test/browser/press/run.mjs [part of a name]     (needs realapps/node_modules; PLAYWRIGHT_BROWSERS_PATH if the
//                                                         browser is elsewhere; REACT18=<node_modules> adds React 18)
//   CPU=6 node test/browser/press/run.mjs                as on a device that is 6 times slower
//   node test/browser/press/run.mjs cost                 what a click costs
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MODULES = fileURLToPath(new URL("../../../../../realapps/node_modules/", import.meta.url));
const req = createRequire(join(MODULES, "x.js"));
const esbuild = req("esbuild");
const { chromium } = req("playwright");
const svelte = (await import(pathToFileURL(join(MODULES, "esbuild-svelte/dist/index.mjs")))).default;
const out = mkdtempSync(join(tmpdir(), "press-"));
const want = process.argv[2] ?? "";
const R18 = process.env.REACT18;

const build = (entry, file, modules = MODULES) =>
  esbuild.build({
    entryPoints: [join(HERE, entry)],
    outfile: join(out, file),
    bundle: true,
    format: "iife",
    logLevel: "error",
    define: { "process.env.NODE_ENV": '"production"', __VUE_OPTIONS_API__: "false", __VUE_PROD_DEVTOOLS__: "false", __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false" },
    conditions: ["svelte", "browser"],
    mainFields: ["svelte", "browser", "module", "main"],
    nodePaths: [modules, MODULES],
    loader: { ".bin": "binary" },
    plugins: [svelte({ compilerOptions: { css: "injected" } })],
  });
await Promise.all([build("lib.ts", "lib.js"), build("app.js", "app.js"), build("more.js", "more.js"), ...(R18 ? [build("app.js", "app18.js", R18)] : [])]);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let sent = [];
const server = http.createServer((q, r) => {
  const path = q.url.split("?")[0];
  if (path.endsWith(".js")) return void (r.writeHead(200, { "content-type": "text/javascript" }), r.end(readFileSync(join(out, path.slice(1)))));
  if (path.startsWith("/api/")) {
    sent.push(`${q.method} ${path}`);
    return void setTimeout(() => (r.writeHead(200, { "content-type": "application/json" }), r.end("{}")), 300);
  }
  const app = new URL(q.url, "http://x").searchParams.get("app") ?? "app";
  // (isolated: its clock tells microseconds)
  r.writeHead(200, { "content-type": "text/html", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
  r.end(`<!doctype html><meta charset="utf-8"><body><div id="app"></div><script src="/lib.js"></script><script src="/${app}.js"></script>`);
});
await new Promise((r) => server.listen(0, r));
const at = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();
const touch = await browser.newContext({ hasTouch: true });
const plain = await browser.newContext();

/** What a page can be asked and done to. */
class Hand {
  constructor(p) {
    this.p = p;
    this.errors = [];
    p.on("pageerror", (e) => this.errors.push(String(e)));
  }
  heard = async (k) => (await this.p.evaluate(() => window.heard))[k] ?? 0;
  asked = () => this.p.evaluate(() => window.asked);
  text = (q) => this.p.evaluate((s) => document.querySelector(s)?.textContent, q);
  /** Presses on the middle of what is there now; the pointer stays where it is for the next ones. */
  async press(q, gaps = [0]) {
    const b = await this.p.locator(q).first().boundingBox();
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await this.p.mouse.move(x, y);
    for (let i = 0; i < gaps.length; i++) {
      await wait(gaps[i]);
      await this.p.mouse.down({ clickCount: gaps[i] && gaps[i] < 400 ? i + 1 : 1 });
      await this.p.mouse.up({ clickCount: gaps[i] && gaps[i] < 400 ? i + 1 : 1 });
    }
  }
  /** Presses that do not wait for the page to be done with the one before. */
  async fast(q, gaps) {
    const b = await this.p.locator(q).boundingBox();
    const cdp = await this.p.context().newCDPSession(this.p);
    const o = { x: b.x + 5, y: b.y + 5, button: "left", clickCount: 1 };
    await cdp.send("Input.dispatchMouseEvent", { ...o, type: "mouseMoved", button: "none" });
    const all = [];
    for (const g of gaps) {
      await wait(g);
      for (const type of ["mousePressed", "mouseReleased"]) all.push(cdp.send("Input.dispatchMouseEvent", { ...o, type }));
    }
    await Promise.all(all);
  }
  async key(q, k, gaps = [0]) {
    await this.p.locator(q).first().focus();
    for (const g of gaps) {
      await wait(g);
      await this.p.keyboard.press(k);
    }
  }
  async hold(q, k, times) {
    await this.p.locator(q).first().focus();
    // (down again without up: event.repeat)
    for (let i = 0; i < times; i++) {
      await this.p.keyboard.down(k);
      await wait(33);
    }
    await this.p.keyboard.up(k);
  }
}
/** As on a device that is so many times slower. */
const slow = async (h, rate) => (await h.p.context().newCDPSession(h.p)).send("Emulation.setCPUThrottlingRate", { rate });
let failed = 0;
let ran = 0;
async function test(name, query, f, context = plain) {
  if (want && !name.includes(want)) return;
  sent = [];
  const h = new Hand(await context.newPage());
  await h.p.goto(`${at}?${query}`);
  await h.p.waitForFunction(() => window.heard && document.querySelector("#app").textContent);
  if (process.env.CPU) await slow(h, +process.env.CPU);
  const wrong = [];
  const is = (what, got, right) => JSON.stringify(got) === JSON.stringify(right) || wrong.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(right)}`);
  try {
    await f(h, is);
  } catch (e) {
    wrong.push(String(e));
  }
  is("errors", h.errors, []);
  ran++;
  if (wrong.length) failed++;
  console.log(`${wrong.length ? "FAIL" : "ok  "} ${name}${wrong.map((x) => `\n       ${x}`).join("")}`);
  await h.p.close();
}
const TWICE = [0, 120];
const why = async (h) => (await h.asked()).map((a) => a.why);

if (want !== "cost") {
  const LIBS = [...(R18 ? ["react 18"] : []), "react", "vue", "svelte", "jquery", "html"];
  for (const lib of LIBS) {
    const q = lib === "react 18" ? "app=app18&lib=react" : `lib=${lib}`;
    const skip = `${q}&d=skip`;
    const hear = `${q}&d=hear`;
    await test(`${lib}: without GenClass a double click counts twice`, `${q}&d=off`, async (h, is) => {
      await h.press("#save", TWICE);
      is("save", await h.heard("save"), 2);
    });
    await test(`${lib}: a double click`, skip, async (h, is) => {
      await h.press("#save", TWICE);
      is("save", await h.heard("save"), 1);
      await wait(500);
      is("saved", await h.text("#saved"), "1");
      is("sent", sent, ["POST /api/save"]);
      // pressing again always works
      await h.press("#save");
      is("save", await h.heard("save"), 2);
    });
    await test(`${lib}: a form's button`, skip, async (h, is) => {
      await h.press("#send", TWICE);
      is("order", await h.heard("order"), 1);
      is("address", h.p.url().endsWith(skip), true);
    });
    await test(`${lib}: Enter in a field`, skip, async (h, is) => {
      await h.key("#text", "Enter", TWICE);
      is("order", await h.heard("order"), 1);
      is("asked", (await h.asked()).map((a) => [a.why, a.x["k.enter"], a.x["k.el"]]), [[null, 1, 1]]);
      is("address", h.p.url().endsWith(skip), true);
    });
    await test(`${lib}: Enter held down`, skip, async (h, is) => {
      await h.hold("#text", "Enter", 40);
      is("order", await h.heard("order"), 1);
      is("asked", (await h.asked()).length, 1);
    });
    await test(`${lib}: the row that moved up`, skip, async (h, is) => {
      await h.press(".drop", TWICE);
      is("drop", await h.heard("drop"), 1);
      await wait(400);
      is("rows", await h.p.locator("#rows li").count(), 4);
      is("asked", (await h.asked()).map((a) => a.same), ["place"]);
      is("sent", sent, ["DELETE /api/rows/Tea"]);
    });
    await test(`${lib}: a label is one press, and its checkbox stays right`, skip, async (h, is) => {
      await h.press("#name");
      is("tick", await h.heard("tick"), 1);
      is("asked", await why(h), []);
      is("checked", await h.p.isChecked("#tick"), true);
      await wait(150);
      await h.press("#name");
      is("tick", await h.heard("tick"), 1);
      is("checked", await h.p.isChecked("#tick"), true);
      await wait(700);
      await h.press("#tick");
      is("tick", await h.heard("tick"), 2);
      is("checked", await h.p.isChecked("#tick"), false);
    });
    await test(`${lib}: a stepper the model wants heard`, hear, async (h, is) => {
      await h.press("#plus", [0, 150, 150, 150]);
      is("qty", await h.text("#qty"), "5");
      const x = (await h.asked()).at(-1).x;
      is("numbers", [x["k.plus"], x["k.num"], x["k.text"], x["k.by"], x["k.nth"]], [1, 0, 0, 1, 4]);
    });
    await test(`${lib}: minus right after plus is nothing to ask about`, skip, async (h, is) => {
      await h.press("#plus");
      await wait(100);
      await h.press("#minus");
      is("step", await h.heard("step"), 2);
      is("asked", await why(h), []);
    });
    await test(`${lib}: a button that asks first`, skip, async (h, is) => {
      await h.press("#erase", TWICE);
      is("erased", await h.text("#erased"), "0");
      await wait(350);
      await h.press("#erase");
      is("erased", await h.text("#erased"), "1");
      is("asked", await why(h), [null]);
    });
    await test(`${lib}: by keyboard`, skip, async (h, is) => {
      for (const k of ["Enter", "Space"]) {
        const n = await h.heard("save");
        await h.key("#save", k, TWICE);
        is(k, (await h.heard("save")) - n, 1);
        await h.press("#name");
        await wait(100);
      }
    });
    await test(`${lib}: by touch`, skip, async (h, is) => {
      const b = await h.p.locator("#save").boundingBox();
      for (const g of [0, 150]) {
        await wait(g);
        await h.p.touchscreen.tap(b.x + 10, b.y + 8);
      }
      is("save", await h.heard("save"), 1);
      is("touch", (await h.asked()).map((a) => a.x["k.touch"]), [1]);
    }, touch);
  }

  const skip = "app=more&d=skip";
  await test("a double click still selects a word, and is left to what is no control", skip, async (h, is) => {
    await h.press("#words", TWICE);
    is("card", await h.heard("card"), 2);
    is("asked", await why(h), ["a double click may open it"]);
    is("selected", (await h.p.evaluate(() => getSelection().toString())).trim(), "words");
  });
  await test("a dblclick handler still runs", skip, async (h, is) => {
    await h.press("#twice", TWICE);
    is("select, open", [await h.heard("select"), await h.heard("open")], [1, 1]);
  });
  await test("a menu that opens as the button goes down", skip, async (h, is) => {
    await h.press("#menu", TWICE);
    is("menu, click", [await h.heard("menu"), await h.heard("menu click")], [2, 2]);
    is("asked", await why(h), ["the app has acted on this press already"]);
  });
  await test("a disabled button: the browser sends no click", skip, async (h, is) => {
    await h.press("#busy", TWICE);
    is("busy", await h.heard("busy"), 1);
    is("asked", await why(h), []);
  });
  await test("a busy page hears late, and counts from when it was pressed", skip, async (h, is) => {
    await h.fast("#slow", [0, 150]);
    is("slow", await h.heard("slow"), 1);
    const [{ gap }] = await h.asked();
    is(`gap ${gap}`, gap >= 100 && gap < 300, true);
  });
  await test("a slow device: the same numbers, however long the app's code takes", "app=more&d=hear", async (h, is) => {
    const told = [];
    for (const rate of [1, 6]) {
      if (rate > 1) await h.p.reload(), await h.p.waitForFunction(() => window.heard);
      await slow(h, rate);
      await h.fast("#calc", [0, 200]);
      await wait(1500);
      const [asked, requests, times] = await h.p.evaluate(() => [window.asked, window.requests, window.times]);
      const gap = times[1] - times[0];
      is(`asked at ${rate}`, [asked.length, requests.length], [1, 1]);
      const [p, q] = [asked[0].x, requests[0]];
      for (const [k, x] of [["q.age", p], ["r.uGap", q], ["t.gap", q]]) is(`${k} at ${rate}: ${Math.expm1(x[k])} ms, pressed ${gap} ms apart`, Math.abs(Math.expm1(x[k]) - gap) < 2, true);
      is(`o.uAge at ${rate}: ${Math.expm1(q["o.uAge"])} ms`, Math.expm1(q["o.uAge"]) < 2, true);
      told.push([p, q]);
    }
    const off = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !(a[k] === b[k] || Math.abs(a[k] - b[k]) < 0.2)).map((k) => `${k} ${a[k]} ${b[k]}`);
    is("the press at both", off(told[0][0], told[1][0]), []);
    is("its request at both", off(told[0][1], told[1][1]), []);
  });
  await test("an icon in a button", skip, async (h, is) => {
    await h.press("#icon path", TWICE);
    is("icon", await h.heard("icon"), 1);
    await wait(700);
    await h.press("#icon svg");
    is("icon", await h.heard("icon"), 2);
  });
  await test("in a shadow root that is closed: two buttons are two, and one is one", skip, async (h, is) => {
    const b = await h.p.locator("x-shut").boundingBox();
    const at = async (x, gaps) => {
      await h.p.mouse.move(b.x + x, b.y + 10);
      for (const g of gaps) await wait(g), await h.p.mouse.click(b.x + x, b.y + 10);
    };
    await at(40, [0]);
    await at(120, [120]);
    is("up, down", [await h.heard("up"), await h.heard("down")], [1, 1]);
    await wait(700);
    await at(40, TWICE);
    is("up, down", [await h.heard("up"), await h.heard("down")], [2, 1]);
    await wait(700);
    await at(40, [0]);
    is("up, down", [await h.heard("up"), await h.heard("down")], [3, 1]);
  });
  await test("the app presses another button itself", skip, async (h, is) => {
    await h.press("#proxy", TWICE);
    is("real", await h.heard("real"), 1);
    is("asked", await why(h), [null]);
  });
  await test("the app sends its form after a look-up", skip, async (h, is) => {
    await h.press("#check");
    await wait(500);
    is("check, late", [await h.heard("check"), await h.heard("late")], [1, 1]);
    is("asked", await why(h), []);
  });
  await test("Enter in a form without a button", skip, async (h, is) => {
    await h.key("#b1", "Enter", TWICE);
    is("bare", await h.heard("bare"), 1);
    await wait(700);
    await h.hold("#b1", "Enter", 30);
    is("bare, held", await h.heard("bare"), 32 - 1);
  });
  await test("Enter held down in a form without a button", skip, async (h, is) => {
    await h.hold("#b1", "Enter", 30);
    is("bare", await h.heard("bare"), 1);
  });
  await test("a link the app opens itself: skipped, and the browser does not open it either", skip, async (h, is) => {
    await h.press("#spa", TWICE);
    await wait(200);
    is("spa", await h.heard("spa"), 1);
    is("address", h.p.url(), `${at}other`);
    is("still the same page", await h.p.evaluate(() => !!window.heard.spa), true);
  });
  await test("a drag is no second press", skip, async (h, is) => {
    const b = await h.p.locator("#box").boundingBox();
    for (let i = 0; i < 2; i++) {
      await h.p.mouse.move(b.x + 10, b.y + 10);
      await h.p.mouse.down();
      await h.p.mouse.move(b.x + 120, b.y + 20, { steps: 4 });
      await h.p.mouse.up();
    }
    is("box", await h.heard("box"), 2);
    is("asked", await why(h), []);
  });
  await test("a keypad", "app=more&d=hear", async (h, is) => {
    for (const [i, g] of [[0, [0, 150]], [2, [0]], [2, [150]]]) await h.press(`.k >> nth=${i}`, g);
    is("pin", await h.text("#pin"), "1133");
    is("digit", (await h.asked()).map((a) => a.x["k.digit"]), [1, 1]);
  });
  await test("a dialog that comes up under the pointer", skip, async (h, is) => {
    await h.press("#ask", TWICE);
    is("ask, yes", [await h.heard("ask"), await h.heard("yes")], [1, 0]);
    is("open", await h.p.locator("dialog").count(), 1);
    await wait(700);
    await h.press("#yes");
    is("yes", await h.heard("yes"), 1);
  });
  await test("a button that only reads: next month, twice", skip, async (h, is) => {
    await h.press("#month", TWICE);
    is("month", await h.heard("month"), 2);
    is("asked", await why(h), []);
  });
  await test("in a shadow root", skip, async (h, is) => {
    await h.press("x-like #like", TWICE);
    is("like", await h.heard("like"), 1);
    await h.press("x-like #note", [0]);
    await h.key("x-like #note", "Enter", TWICE);
    is("note", await h.heard("note"), 1);
  });
  await test("in a frame of its own: not seen", skip, async (h, is) => {
    const b = await h.p.locator("#frame").boundingBox();
    for (const g of TWICE) {
      await wait(g);
      await h.p.mouse.click(b.x + 25, b.y + 20);
    }
    is("inner", await h.p.evaluate(() => window.inner), 2);
    is("asked", await why(h), []);
    // (and the page's own presses are asked about as before)
    await h.press("x-like #like", TWICE);
    is("like", await h.heard("like"), 1);
    is("asked", await why(h), [null]);
  });
  console.log(`${ran - failed} of ${ran} ok`);
} else {
  // the time of a whole dispatch, listeners and all, less that of the same page without GenClass
  const cost = async (d, question) => {
    const p = await plain.newPage();
    await p.goto(`${at}?app=more&d=${d}`);
    await wait(800);
    const all = [];
    // (each from here: what a page's own timer dispatches is no press)
    for (let i = 0; i < 300; i++) {
      await p.evaluate(({ i, ask }) => {
        const b = document.querySelector("#app").appendChild(document.createElement("button"));
        b.textContent = `Button ${i % 7}`;
        if (ask) b.addEventListener("click", () => void fetch("/api/x", { method: "POST", body: "{}" }), { once: true });
        const o = { bubbles: true, cancelable: true, composed: true, clientX: i, clientY: 5, detail: 1 };
        window.press = () => (b.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerType: "mouse" })), b.dispatchEvent(new MouseEvent("click", o)));
        window.press();
      }, { i, ask: question });
      await wait(8);
      all.push(await p.evaluate(() => {
        const t = performance.now();
        window.press();
        return performance.now() - t;
      }));
    }
    const asked = (await p.evaluate(() => window.asked ?? [])).length;
    all.splice(0, 50);
    all.sort((a, b) => a - b);
    const r = { ms: all.reduce((a, b) => a + b) / all.length, p50: all[all.length >> 1], p95: all[Math.floor(all.length * 0.95)], asked };
    await p.close();
    return r;
  };
  for (const [name, d, q] of [["without GenClass", "off", false], ["without the sense", "less", false], ["no question", "cost", false], ["without the sense, after a request", "less", true], ["a question", "cost", true]]) console.log(name, await cost(d, q));
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
