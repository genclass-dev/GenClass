// One small page in several frameworks, for run.mjs: a button that saves, a form, a list whose rows go at once, a
// checkbox with a label, a stepper, and a delete button that asks first. `window.heard` counts what the app heard.
import * as React from "react";
import { createRoot } from "react-dom/client";
import * as Vue from "vue";
import { mount } from "svelte";
import $ from "jquery";
import Page from "./Page.svelte";

export const heard = (window.heard = {});
export const hear = (k) => (heard[k] = (heard[k] ?? 0) + 1);
export const send = (method, path, body) => fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
export const ROWS = ["Tea", "Milk", "Rice", "Salt", "Oats"];

/** What the page does, for the frameworks that keep a state and draw from it. */
export const acts = (get, set) => ({
  save: () => (hear("save"), send("POST", "/api/save").then(() => set({ saved: get().saved + 1 }))),
  order: (e) => (e.preventDefault(), hear("order"), send("POST", "/api/order", { text: "x" }).then(() => set({ orders: get().orders + 1 }))),
  drop: (name) => (hear("drop"), set({ rows: get().rows.filter((x) => x !== name) }), send("DELETE", `/api/rows/${name}`)),
  tick: () => (hear("tick"), set({ done: !get().done }), send("PUT", "/api/todo", { done: get().done })),
  step: (by) => (hear("step"), set({ qty: get().qty + by }), send("POST", "/api/qty", { delta: by })),
  erase: () => (hear("erase"), get().sure ? set({ sure: false, erased: get().erased + 1 }) : set({ sure: true }), send("POST", "/api/erase")),
});
export const START = { saved: 0, orders: 0, rows: ROWS, done: false, qty: 1, sure: false, erased: 0 };

const el = document.querySelector("#app");
const lib = new URLSearchParams(location.search).get("lib");

if (lib === "react") {
  const h = React.createElement;
  const App = () => {
    const [s, setS] = React.useState(START);
    const now = React.useRef(s);
    const a = React.useMemo(() => acts(() => now.current, (p) => setS((now.current = { ...now.current, ...p }))), []);
    return h("main", null,
      h("p", null, h("button", { id: "save", onClick: a.save }, "Save"), h("i", { id: "saved" }, s.saved)),
      h("form", { id: "form", onSubmit: a.order }, h("input", { id: "text" }), h("button", { id: "send" }, "Send"), h("i", { id: "orders" }, s.orders)),
      h("ul", { id: "rows" }, s.rows.map((r) => h("li", { key: r }, h("span", null, r), h("button", { className: "drop", onClick: () => a.drop(r) }, "Delete")))),
      h("label", { id: "label" }, h("input", { type: "checkbox", id: "tick", checked: s.done, onChange: a.tick }), h("span", { id: "name" }, "Water the plants")),
      h("p", null, h("button", { id: "minus", onClick: () => a.step(-1) }, "−"), h("i", { id: "qty" }, s.qty), h("button", { id: "plus", onClick: () => a.step(1) }, "+")),
      h("p", null, h("button", { id: "erase", onClick: a.erase }, s.sure ? "Sure?" : "Erase"), h("i", { id: "erased" }, s.erased)));
  };
  createRoot(el).render(h(App));
} else if (lib === "vue") {
  const { h } = Vue;
  Vue.createApp({
    setup() {
      const s = Vue.reactive({ ...START });
      const a = acts(() => s, (p) => Object.assign(s, p));
      return () => h("main", [
        h("p", [h("button", { id: "save", onClick: a.save }, "Save"), h("i", { id: "saved" }, s.saved)]),
        h("form", { id: "form", onSubmit: a.order }, [h("input", { id: "text" }), h("button", { id: "send" }, "Send"), h("i", { id: "orders" }, s.orders)]),
        h("ul", { id: "rows" }, s.rows.map((r) => h("li", { key: r }, [h("span", r), h("button", { class: "drop", onClick: () => a.drop(r) }, "Delete")]))),
        h("label", { id: "label" }, [h("input", { type: "checkbox", id: "tick", checked: s.done, onChange: a.tick }), h("span", { id: "name" }, "Water the plants")]),
        h("p", [h("button", { id: "minus", onClick: () => a.step(-1) }, "−"), h("i", { id: "qty" }, s.qty), h("button", { id: "plus", onClick: () => a.step(1) }, "+")]),
        h("p", [h("button", { id: "erase", onClick: a.erase }, s.sure ? "Sure?" : "Erase"), h("i", { id: "erased" }, s.erased)]),
      ]);
    },
  }).mount(el);
} else if (lib === "svelte") mount(Page, { target: el });
else {
  // the page is drawn anew at each change ("html"), or changed where it needs to be ("jquery")
  let s = START;
  const html = () => `<main><p><button id="save">Save</button><i id="saved">${s.saved}</i></p>
    <form id="form"><input id="text"><button id="send">Send</button><i id="orders">${s.orders}</i></form>
    <ul id="rows">${s.rows.map((r) => `<li><span>${r}</span><button class="drop" data-name="${r}">Delete</button></li>`).join("")}</ul>
    <label id="label"><input type="checkbox" id="tick" ${s.done ? "checked" : ""}><span id="name">Water the plants</span></label>
    <p><button id="minus">−</button><i id="qty">${s.qty}</i><button id="plus">+</button></p>
    <p><button id="erase">${s.sure ? "Sure?" : "Erase"}</button><i id="erased">${s.erased}</i></p></main>`;
  const draw = () => {
    if (lib === "html" || !el.firstChild) return void (el.innerHTML = html());
    for (const k of ["saved", "orders", "qty", "erased"]) $(`#${k}`).text(s[k]);
    $("#erase").text(s.sure ? "Sure?" : "Erase");
    $("#rows li").each((_, li) => void (s.rows.includes($(li).children("span").text()) || $(li).remove()));
  };
  const a = acts(() => s, (p) => ((s = { ...s, ...p }), draw()));
  draw();
  const on = lib === "jquery" ? (t, q, f) => $(el).on(t, q, f) : (t, q, f) => el.addEventListener(t, (e) => { const x = e.target.closest(q); if (x) f.call(x, e); });
  on("click", "#save", a.save);
  on("submit", "#form", a.order);
  on("click", ".drop", function () { a.drop(this.dataset.name); });
  on("change", "#tick", a.tick);
  on("click", "#minus", () => a.step(-1));
  on("click", "#plus", () => a.step(1));
  on("click", "#erase", a.erase);
}
