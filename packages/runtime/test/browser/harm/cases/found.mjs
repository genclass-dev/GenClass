// Pages with a bug that a check of a visit (src/visit) has to find (`tells`), where it takes a real browser to see it: its own
// form checks, what lies on top, the moment between two listeners. Only with --checks; a line "MISSED" is the mistake here.
//   nice node test/browser/harm/run.mjs --workers 2 --checks found.mjs
import { W } from "../lab.mjs";

const V = `const $ = (s, e = document) => e.querySelector(s); const on = (s, t, f) => $(s).addEventListener(t, f); const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());`;
const UP = `requestAnimationFrame(() => (window.__up = true));`;
const CSS = `<style>body{font:16px system-ui;margin:24px;background:#fff;color:#111}button{font:inherit;padding:8px 14px}label{display:block;margin:8px 0}</style>`;
const click = async (p, sel, ms = 900) => {
  const b = await p.locator(sel).first().boundingBox();
  await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await W(ms);
};
const FORM = `${CSS}<h1>Leave a note</h1><form><label>Name <input name="who"></label><button>Send</button></form>`;
const note = `post("/api/notes", { who: $("input").value })`;
const send = async (p) => { await p.locator("input").pressSequentially("Marta", { delay: 40 }); await click(p, "button", 4000); };
const keeps = { state: () => ({ log: [] }), routes: (st, q, json) => (q.method === "GET" || st.log.push(q.body), json(201, { id: st.log.length }, 120)), result: (p, st) => st.log.length };

export default [
  { name: "a script is on the page twice, its listener as well", tells: "write-twice", html: FORM, app: `${V} for (let i = 0; i < 2; i++) on("form", "submit", (e) => { e.preventDefault(); void ${note}; }); ${UP}`, visit: send, ok: (r) => r === 2 },
  { name: "the button sends it, and the form too", tells: "write-twice", html: FORM, app: `${V} on("button", "click", () => void ${note}); on("form", "submit", (e) => { e.preventDefault(); void ${note}; }); ${UP}`, visit: send, ok: (r) => r === 2 },
  {
    name: "React: onClick of the button and onSubmit of the form", tells: "write-twice", lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `import { useState } from "react"; import { createRoot } from "react-dom/client"; const App = () => { const [who, set] = useState(""); const save = async () => { await fetch("/api/notes", { method: "POST", body: JSON.stringify({ who }) }); }; return <form onSubmit={(e) => (e.preventDefault(), save())}><input value={who} onChange={(e) => set(e.target.value)} /><button onClick={save}>Send</button></form>; }; createRoot(document.getElementById("app")).render(<App />); ${UP}`,
    visit: send, ok: (r) => r === 2,
  },
  { name: "a required field stands in a part of the form that is folded away", tells: "form-refused", html: FORM.replace("<button", `<div style="display:none"><input name="company" required></div><button`), app: `${V} on("form", "submit", (e) => { e.preventDefault(); void ${note}; }); ${UP}`, visit: async (p) => { await p.locator("input").first().fill("Marta"); await click(p, "button", 3000); }, ok: (r) => r === 0 },
  { name: "a note that has faded out lies over the button", tells: "press-covered", html: `${FORM}<div style="position:fixed;left:0;top:80px;width:420px;height:200px;opacity:0;background:#222;color:#fff">Saved</div>`, app: `${V} on("form", "submit", (e) => { e.preventDefault(); void ${note}; }); ${UP}`, visit: (p) => click(p, "button", 3000), ok: (r) => r === 0 },
  { name: "an empty layer over the whole window was left behind", tells: "press-covered", html: `${FORM}<div style="position:fixed;inset:0"></div>`, app: `${V} on("form", "submit", (e) => { e.preventDefault(); void ${note}; }); ${UP}`, visit: (p) => click(p, "button", 13_000), ok: (r) => r === 0 },
  { name: "Enter in the last row presses Remove of the first", tells: "enter-removes", html: `${CSS}<form>${["Marta", "Henrik", "Jonas"].map((n) => `<div class="row"><input value="${n}"> <button>Remove</button></div>`).join("")}<button id="save">Save</button></form>`, app: `${V} on("form", "click", (e) => { if (e.target.textContent === "Remove") { e.preventDefault(); e.target.closest(".row").remove(); } }); ${UP}`, visit: async (p) => { await p.locator("input").last().focus(); await p.keyboard.press("Enter"); await W(3000); }, result: (p) => p.locator(".row").count(), ok: (r) => r === 2 },
  // and beside them what one piece of code sends twice on purpose
  { name: "one handler makes two equal notes, one for each side of the card", html: FORM, app: `${V} on("form", "submit", (e) => { e.preventDefault(); for (let i = 0; i < 2; i++) void ${note}; }); ${UP}`, visit: send, ok: (r) => r === 2 },
].map((c) => ({ ...keeps, ...c }));
