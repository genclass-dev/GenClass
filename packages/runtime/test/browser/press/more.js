// The rest of the page of run.mjs, in plain JavaScript: what a browser makes of a press, and what apps do with it.
const heard = (window.heard = {});
const hear = (k) => (heard[k] = (heard[k] ?? 0) + 1);
const send = (method = "POST", path = "/api/x") => fetch(path, method === "GET" ? {} : { method, body: "{}" });
const $ = (q) => document.querySelector(q);
const on = (q, t, f) => $(q).addEventListener(t, f);
document.querySelector("#app").innerHTML = `
  <div id="card"><h2>Card title words</h2><p>Some <b id="words">words</b> to select</p></div>
  <div id="twice" role="button">Opens on a double click</div>
  <button id="menu">Menu</button>
  <button id="busy">Pay</button>
  <button id="slow">Work</button>
  <button id="proxy">Proxy</button><button id="real">Real</button>
  <form id="late"><input id="l1"><button id="check" type="button">Check and send</button></form>
  <form id="bare"><input id="b1"></form>
  <a id="spa" href="/other">Open</a> <a id="far" href="#far">Far</a>
  <div id="box" style="width:300px;height:60px;background:#eee">drag me</div>
  <div id="pad">${[1, 2, 3, 4].map((d) => `<button class="k">${d}</button>`).join("")}<b id="pin"></b></div>
  <button id="ask">Remove account</button>
  <button id="icon"><svg width="40" height="30"><path d="M0 0h40v30H0z"/></svg></button>
  <button id="calc">Total</button>
  <button id="month">Next month</button>
  <x-like></x-like> <x-shut></x-shut>
  <iframe id="frame" srcdoc="<button id=in onclick=&quot;parent.inner=(parent.inner||0)+1;parent.fetch('/api/x',{method:'POST'})&quot;>In</button>" style="width:120px;height:50px"></iframe>`;

on("#card", "click", () => (hear("card"), send()));
on("#twice", "click", () => (hear("select"), send()));
on("#twice", "dblclick", () => hear("open"));
// (as menus of component libraries do: it opens as the button goes down)
on("#menu", "pointerdown", () => (hear("menu"), send()));
on("#menu", "click", () => hear("menu click"));
on("#busy", "click", (e) => (hear("busy"), (e.target.disabled = true), send().finally(() => (e.target.disabled = false))));
// a handler that keeps the page busy: the second press is handled late
on("#slow", "click", () => { hear("slow"); void send(); const t = performance.now(); while (performance.now() - t < 500); });
on("#icon", "click", () => (hear("icon"), send()));
// (as much to do as a page has whose state is large: the slower the device, the longer it takes)
let sum = 0;
on("#calc", "click", (e) => { hear("calc"); (window.times ??= []).push(e.timeStamp); for (let i = 0; i < 2.5e7; i++) sum += Math.sqrt(i); $("#calc").dataset.sum = `${sum}`; void send("POST", "/api/total"); });
on("#proxy", "click", () => $("#real").click());
on("#real", "click", () => (hear("real"), send()));
on("#check", "click", () => (hear("check"), send("GET").then(() => $("#late").requestSubmit())));
on("#late", "submit", (e) => (e.preventDefault(), hear("late"), send()));
on("#bare", "submit", (e) => (e.preventDefault(), hear("bare"), send()));
on("#spa", "click", (e) => (e.preventDefault(), hear("spa"), history.pushState({}, "", "/other"), send()));
on("#month", "click", () => (hear("month"), send("GET")));
on("#far", "click", () => (hear("far"), send("GET")));
on("#box", "click", () => (hear("box"), send()));
on("#pad", "click", (e) => { if (e.target.className !== "k") return; hear("key"); $("#pin").textContent += e.target.textContent; void send(); });
on("#ask", "click", () => {
  hear("ask");
  void send("GET");
  const d = document.createElement("dialog");
  // it comes up under the pointer
  const r = $("#ask").getBoundingClientRect();
  d.innerHTML = `<button id="yes" style="width:${r.width}px;height:${r.height}px">Yes, remove it</button>`;
  d.style.cssText = `position:fixed;margin:0;padding:0;border:0;left:${r.left}px;top:${r.top}px`;
  document.body.append(d);
  d.showModal();
  d.querySelector("button").addEventListener("click", () => (hear("yes"), d.remove(), send("DELETE")));
});
customElements.define("x-like", class extends HTMLElement {
  connectedCallback() {
    const r = this.attachShadow({ mode: "open" });
    r.innerHTML = `<button id="like">Like</button><form><input id="note"><button id="add">Add</button></form>`;
    r.querySelector("#like").addEventListener("click", () => (hear("like"), send()));
    r.querySelector("form").addEventListener("submit", (e) => (e.preventDefault(), hear("note"), send()));
  }
});
// (nobody outside can see what is in it)
customElements.define("x-shut", class extends HTMLElement {
  connectedCallback() {
    const r = this.attachShadow({ mode: "closed" });
    r.innerHTML = `<button id="up" style="width:80px">Up</button><button id="down" style="width:80px">Down</button>`;
    for (const k of ["up", "down"]) r.querySelector(`#${k}`).addEventListener("click", () => (hear(k), send()));
  }
});
