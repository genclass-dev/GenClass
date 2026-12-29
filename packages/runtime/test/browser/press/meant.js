// Correct small pages for meant.mjs, one at a time (`?case=`). Each works as it should without GenClass; `window.did` is
// what the app heard, in words.
const did = (window.did = []);
const send = (method, path, body) => fetch(path, method === "GET" ? {} : { method, body: JSON.stringify(body ?? {}) });
const $ = (q, e = document) => e.querySelector(q);
const root = $("#app");
const draw = (html) => (root.innerHTML = html);
const make = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const on = (t, type, f, how) => (typeof t === "string" ? $(t) : t).addEventListener(type, f, how);
/** When a button went down: how far apart the presses were. */
window.downs = [];
addEventListener("pointerdown", (e) => window.downs.push(e.timeStamp), true);
const FIXED = "position:fixed;left:100px;top:200px;width:160px;height:40px";

const CASES = {
  // a shop's list in a box of its own that scrolls
  scroller() {
    draw(`<div id="box" style="height:200px;width:300px;overflow:auto">${Array.from({ length: 40 }, (_, i) => `<div class="line" style="height:50px"><b>Item ${i + 1}</b> <button data-n="${i + 1}">Add</button></div>`).join("")}</div>`);
    on("#box", "click", (e) => { if (e.target.dataset.n) (did.push(`add ${e.target.dataset.n}`), send("POST", "/api/cart", { id: e.target.dataset.n })); });
  },
  // mail: Archive in the toolbar, "j" for the next letter
  mail() {
    let at = 1;
    draw(`<div><button id="archive">Archive</button></div><div id="letter">Letter 1</div>`);
    on(window, "keydown", (e) => { if (e.key === "j") $("#letter").textContent = `Letter ${++at}`; });
    on("#archive", "click", () => (did.push(`archive ${at}`), send("POST", `/api/letters/${at}/archive`)));
  },
  // a product that is one link, with a heart and a basket in it
  card() {
    draw(`<a id="card" href="/p/tea" style="display:block;width:300px;height:120px;position:relative">Green tea <span id="heart" style="position:absolute;left:10px;bottom:10px;width:30px;height:30px">♡</span><span id="basket" style="position:absolute;right:10px;bottom:10px;width:30px;height:30px">🛒</span></a>`);
    for (const k of ["heart", "basket"]) on(`#${k}`, "click", (e) => (e.preventDefault(), e.stopPropagation(), did.push(k), send("POST", `/api/${k}`)));
  },
  // a button that is another step now
  steps() {
    draw(`<h1>Transfer</h1><button id="b">Continue</button>`);
    let step = 0;
    on("#b", "click", () => {
      did.push(["continue", "confirm"][step]);
      send("POST", `/api/transfer/${step}`);
      if (step++ === 0) ($("h1").textContent = "You send 500 to Ana. Is this right?"), ($("#b").textContent = "Confirm");
    });
  },
  // the dialog's button says what the button under it says
  sameword() {
    draw(`<button id="del" style="${FIXED}">Delete</button>`);
    on("#del", "click", () => {
      did.push("ask");
      send("GET", "/api/uses");
      const d = make(`<div role="dialog" aria-modal="true" style="position:fixed;left:50px;top:100px;width:300px;height:200px;background:#fff">Delete 3 files? This cannot be undone.<button id="yes" style="${FIXED}">Delete</button></div>`);
      document.body.append(d);
      on("#yes", "click", () => (did.push("delete"), d.remove(), send("DELETE", "/api/files")));
    });
  },
  // a basket that is drawn anew at each press
  basket() {
    let n = 1;
    const keep = new URLSearchParams(location.search).has("keep");
    const html = () => (keep && $("#n") ? ($("#n").textContent = String(n)) : draw(`<ul><li>Apples <b id="n">${n}</b> <button class="more">+</button></li><li>Pears <b>1</b> <button class="more">+</button></li></ul>`));
    html();
    on(root, "click", (e) => { if (e.target.className === "more") (did.push("more"), n++, html(), send("POST", "/api/basket", { add: 1 })); });
  },
  // the button going down opens the menu and loads it, the click puts the focus in it or takes it back out; the page is busy at first
  menu() {
    draw(`<button id="b">Menu</button><div id="list" hidden>Items</div>`);
    on("#b", "pointerdown", () => { const l = $("#list"); l.hidden = !l.hidden; did.push(l.hidden ? "close" : "open"); if (!l.hidden) send("GET", "/api/items"); else send("POST", "/api/closed"); });
    on("#b", "click", () => { did.push("click"); const t = performance.now(); while (performance.now() - t < 500); });
  },
  // one thing after the other to approve
  queue() {
    const all = ["Holiday photos of a family by the sea", "An advert for cheap watches, sent 40 times", "A question about a broken bicycle", "Song words, and a link to a shop"];
    let i = 0;
    draw(`<main><p id="post">${all[0]}</p><button id="ok">Approve</button><button id="no">Remove</button></main>`);
    on("#ok", "click", () => { did.push(`approve ${i + 1}`); send("POST", `/api/posts/${i + 1}/approve`); $("#post").textContent = all[++i] ?? "Done"; });
  },
  // a counter
  count() {
    draw(`<div><button id="less">−</button><span id="n">1</span><button id="more">+</button></div>`);
    let n = 1;
    on("#more", "click", () => { did.push("more"); $("#n").textContent = String(++n); send("POST", "/api/basket", { add: 1 }); });
  },
  // a box to tick, the browser's own or one that is built
  tick() {
    const own = new URLSearchParams(location.search).get("in") === "own";
    draw(own ? `<div><input type="checkbox" id="b" aria-label="Milk"></div>` : `<div><span role="checkbox" id="b" aria-checked="false" aria-label="Milk" style="display:inline-block;width:20px;height:20px;background:#ccc"></span></div>`);
    on("#b", "click", () => { did.push("tick"); if (!own) $("#b").setAttribute("aria-checked", String($("#b").getAttribute("aria-checked") !== "true")); send("PUT", "/api/milk"); });
  },
  // two buttons that are only a picture, on a page that is drawn anew
  icons() {
    let n = 5;
    const pic = (d) => `<svg width="20" height="20"><path d="${d}" stroke="#000"></path></svg>`;
    const html = () => draw(`<p><button class="btn" data-by="-1">${pic("M2 10H18")}</button> <span style="display:inline-block;width:60px">${n}</span> <button class="btn" data-by="1">${pic("M2 10H18M10 2V18")}</button></p>`);
    html();
    on(root, "click", (e) => { const b = e.target.closest("button"); if (b) (did.push(b.dataset.by), (n += Number(b.dataset.by)), html(), send("POST", "/api/qty", { by: b.dataset.by })); });
  },
  // a keyboard on the screen, with suggestions at each letter
  keyboard() {
    draw(`<input id="q" readonly><div>${[..."helo"].map((c) => `<button class="key" style="width:40px">${c}</button>`).join("")}</div>`);
    on(root, "click", (e) => { if (e.target.className !== "key") return; $("#q").value += e.target.textContent; did.push(e.target.textContent); send("GET", `/api/suggest?q=${$("#q").value}`); });
  },
  // pads to play on with two fingers
  pads() {
    draw(["A", "B"].map((x, i) => `<button data-x="${x}" style="position:absolute;top:300px;left:${20 + i * 120}px;width:100px;height:100px">${x}</button>`).join(""));
    on(root, "click", (e) => { if (e.target.dataset.x) (did.push(e.target.dataset.x), send("POST", "/api/beat")); });
  },
  // a menu of the page's own, where the right button was pressed
  rightmenu() {
    draw(`<ul><li id="f" style="width:200px">Report.pdf</li></ul>`);
    on("#f", "click", () => (did.push("show"), send("GET", "/api/f")));
    on("#f", "contextmenu", (e) => { e.preventDefault(); const m = make(`<div role="menu" style="position:fixed;left:${e.clientX - 5}px;top:${e.clientY - 5}px;background:#fff"><div role="menuitem">Rename</div></div>`); document.body.append(m); on(m, "click", () => (did.push("rename"), m.remove())); });
  },
  // the browser's own controls, each with something the app sends: a slip must leave them as one press does
  native() {
    draw(`<form id="f"><input type="checkbox" id="box" name="box"><label id="lab"><input type="checkbox" id="lbox" name="lbox"><span id="ltext">Milk</span></label>
      <input type="checkbox" id="half" name="half"><input type="radio" id="r1" name="r" value="1" checked><input type="radio" id="r2" name="r" value="2"><label for="r3" id="r3l">three</label><input type="radio" id="r3" name="r" value="3">
      <input id="t" name="t" value="a"><button type="reset" id="reset">Reset</button><button id="go" name="go" value="1">Go</button><input type="image" id="pic" alt="Pic" width="30" height="30"></form>
      <button id="popper" popovertarget="pop">More</button><div id="pop" popover style="top:300px">Pop</div>
      <button id="cmd" command="show-modal" commandfor="dlg">Ask</button><dialog id="dlg" style="margin-top:350px"><form method="dialog"><button id="fine" value="fine">Fine</button></form></dialog>
      <a id="hash" href="#there">There</a><details id="det"><summary id="sum">Sum</summary>x</details><p id="right">right click</p>`);
    $("#half").indeterminate = true;
    for (const t of ["input", "change", "submit", "reset", "toggle", "close", "contextmenu"]) document.addEventListener(t, (e) => { if (t === "submit" && e.target.method !== "dialog") e.preventDefault(); did.push(`${t} ${e.target.id}`); }, true);
    document.addEventListener("click", () => send("POST", "/api/x"));
    window.state = () => ({
      box: ["box", "lbox", "half", "r1", "r2", "r3"].map((i) => $(`#${i}`).checked), half: $("#half").indeterminate, data: [...new FormData($("#f"))].join("&"),
      pop: $("#pop").matches(":popover-open"), dlg: $("#dlg").open, said: $("#dlg").returnValue, det: $("#det").open, hash: location.hash, focus: document.activeElement?.id, active: !!$("button:active,input:active,a:active,label:active"), did });
  },
  // pages that cost: a button above a long table, and what a press does to it
  heavy() {
    const q = new URLSearchParams(location.search);
    const rows = Number(q.get("rows"));
    const what = q.get("what");
    let n = 0;
    const row = (i) => `<tr class="r"><td>Item ${i}</td><td class="v">${i + n}</td><td><button class="b">Open</button></td></tr>`;
    draw(`<main><div><p><button id="b">Sort</button></p><table><tbody id="t">${Array.from({ length: rows }, (_, i) => row(i)).join("")}</tbody></table></div></main>`);
    const act = () => {
      n++;
      if (what === "anew") $("#t").innerHTML = Array.from({ length: rows }, (_, i) => row(i)).join("");
      send("POST", "/api/x");
    };
    on("#t", "click", act);
    on("#b", "click", act);
    window.press = (sel, x = 5) => {
      const b = $(sel);
      const o = { bubbles: true, cancelable: true, composed: true, clientX: sel === "#b" || sel.includes("last") ? 5 : x, clientY: 5, detail: 1 };
      b.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerType: "mouse" }));
      b.dispatchEvent(new MouseEvent("click", o));
    };
  },
  // files: one click shows a file, the second of a double click opens it (the browser says which it is)
  files() {
    draw(`<ul><li id="f">Report.pdf</li></ul>`);
    on("#f", "click", (e) => { if (e.detail === 1) (did.push("show"), send("GET", "/api/f/head")); else if (e.detail === 2) (did.push("open"), send("GET", "/api/f")); });
  },
  // a till: its keys send what was typed so far, and the sum is drawn on a canvas
  till() {
    draw(`<canvas id="c" width="200" height="40"></canvas><div>${[..."123456789"].map((x) => `<span><button class="k">${x}</button></span>`).join("")}<span><button class="k">00</button></span></div>`);
    on(root, "click", (e) => { if (e.target.className === "k") (did.push(e.target.textContent), $("#c").getContext("2d").fillText(did.join(""), 5, 20), send("PUT", "/api/sum", { sum: did.join("") })); });
  },
  // a quantity for thumbs: it works at the touch, and prevents the click that would follow
  thumbs() {
    let n = 1;
    draw(`<div style="display:flex;gap:10px"><b id="n">1</b><button id="plus" style="width:44px;height:44px;padding:0">+</button><button id="b" style="width:44px;height:44px;padding:0">Save</button></div>`);
    on("#plus", "touchstart", (e) => { e.preventDefault(); $("#n").textContent = ++n; }, { passive: false });
    on("#b", "click", () => (did.push(`save ${n}`), send("PUT", "/api/basket", { n })));
  },
  // a list drawn by position: the rows stay, their one or two words move up
  people() {
    let l = ["Ana Silva", "Ben Okafor", "Eve", "Ida"];
    draw(`<ul>${l.map(() => `<li><i></i> <button class="b">Delete</button></li>`).join("")}</ul>`);
    const show = () => document.querySelectorAll("li").forEach((r, i) => (l[i] ? ($("i", r).textContent = l[i]) : r.remove()));
    show();
    on("ul", "click", (e) => { if (e.target.className !== "b") return; const x = $("i", e.target.parentElement).textContent; did.push(x); send("DELETE", `/api/people/${x}`); l = l.filter((y) => y !== x); show(); });
  },
  // slides on a canvas: nothing in the page tells that the next one is there
  slides() {
    const slides = ["Where shall we send it", "How shall it travel", "Who pays"];
    draw(`<main><h1>Slides</h1><canvas width="200" height="40"></canvas><button id="b">Next</button></main>`);
    let n = 0;
    on("#b", "click", () => { $("canvas").getContext("2d").fillText(slides[++n], 5, 20 + n); did.push(n); send("PUT", "/api/draft", { n }); });
  },
};
CASES[new URLSearchParams(location.search).get("case")]();
window.heard = {};
if (!root.textContent) root.append(" ");
