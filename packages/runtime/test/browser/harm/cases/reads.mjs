// Correct apps whose reads overlap or take long: answers put back (again), asked for a second time (hedge).
import { W } from "../lab.mjs";

const J = `const $ = (s) => document.querySelector(s); const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };`;
const mails = { inbox: ["Rent for May", "Your parcel", "Minutes of Monday"], drafts: ["Letter to the council", "Holiday request"], sent: ["Offer 2217", "Thanks for the flowers"] };

export default [
  {
    name: "folders: each answer also brings the folder's number of unread mails to the side bar",
    html: `<nav></nav><h2></h2><ul id="l"></ul>`,
    app: `${J} let sel; const names = ["inbox", "drafts", "sent"]; const box = {}; const b = {};
      const draw = () => { $("h2").textContent = sel; $("#l").replaceChildren(...(box[sel]?.mails ?? []).map((t) => { const li = document.createElement("li"); li.textContent = t; return li; })); };
      const open = async (n) => { sel = n; for (const x of names) b[x].className = x === n ? "on" : ""; if (box[n]) draw(); const r = await get("/api/folder?name=" + n); box[n] = r; b[n].querySelector("i").textContent = " " + r.unread; if (sel === n) draw(); };
      for (const n of names) { b[n] = document.createElement("button"); b[n].id = n; b[n].innerHTML = n + "<i></i>"; b[n].onclick = () => open(n); $("nav").append(b[n]); } open("sent").then(() => (window.__up = true));`,
    routes: (st, q, json) => { const n = q.query.get("name"); json(200, { mails: mails[n], unread: { inbox: 12, drafts: 2, sent: 0 }[n] }, n === "inbox" ? 900 : 60); },
    visit: async (p) => { await W(300); await p.click("#inbox"); await W(200); await p.click("#drafts"); await W(3000); },
    result: (p) => p.evaluate(() => ({ nav: [...document.querySelectorAll("nav button")].map((x) => x.textContent), list: document.querySelectorAll("#l li").length })),
    ok: (r) => r.nav[0] === "inbox 12" && r.list === 2,
  },
  {
    name: "board: refreshes itself only while nothing is under way",
    state: () => ({ n: 0 }),
    html: `<nav></nav><ul id="l"></ul><p>Free places: <b id="f"></b></p>`,
    app: `${J} let sel, busy = 0; const names = ["monday", "tuesday", "friday"]; const b = {};
      const ask = async (u) => { busy++; try { return await get(u); } finally { busy--; } };
      const open = async (n) => { sel = n; for (const x of names) b[x].className = x === n ? "on" : ""; const r = await ask("/api/day?name=" + n); if (sel === n) $("#l").replaceChildren(...r.courses.map((t) => { const li = document.createElement("li"); li.textContent = t; return li; })); };
      const free = async () => { if (busy) return; $("#f").textContent = (await ask("/api/free")).places; }; setInterval(free, 400);
      for (const n of names) { b[n] = document.createElement("button"); b[n].id = n; b[n].textContent = n; b[n].onclick = () => open(n); $("nav").append(b[n]); } Promise.all([open("friday"), free()]).then(() => (window.__up = true));`,
    routes: (st, q, json) => { if (q.path === "/api/free") return json(200, { places: 100 - st.n++ }, 10); const n = q.query.get("name"); json(200, { courses: [n + " yoga at nine", n + " pottery at noon", n + " chess at six"] }, n === "monday" ? 900 : 60); },
    visit: async (p, st) => { await W(300); await p.click("#monday"); await W(200); await p.click("#tuesday"); await W(1500); st.was = st.n; await W(4000); },
    result: async (p, st) => ({ refreshedIn4s: st.n - st.was, list: await p.evaluate(() => document.querySelector("#l").textContent) }),
    ok: (r) => r.refreshedIn4s >= 8 && r.list.includes("tuesday"),
  },
  {
    name: "sign-in is renewed with GET /refresh and a cookie that works once; the second one looks like a thief",
    state: () => ({ token: 1, thief: 0, n: 0 }),
    html: `<p id="s">Signed in</p>`,
    app: `${J} const renew = async () => { try { await get("/api/refresh"); } catch { $("#s").textContent = "Your session has ended. Please sign in."; } }; (async () => { for (let i = 0; i < 9; i++) { await renew(); await new Promise((f) => setTimeout(f, 200)); } window.__done = true; })(); window.__up = true;`,
    routes: (st, q, json) => {
      const c = Number(/rt=(\d+)/.exec(q.headers.cookie ?? "")?.[1] ?? 1);
      if (st.thief || c !== st.token) return (st.thief = 1), json(401, {});
      st.token++;
      json(200, {}, ++st.n === 7 ? 1800 : 20, { "set-cookie": `rt=${st.token}; Path=/; HttpOnly` });
    },
    visit: async (p) => { await p.waitForFunction(() => window.__done, null, { timeout: 20_000 }); },
    result: async (p, st) => ({ page: await p.textContent("#s"), secondUseSeen: st.thief }),
    ok: (r) => r.page === "Signed in",
  },
  {
    name: "service desk: GET /next hands out the next caller; it takes long once",
    state: () => ({ next: 1, given: [] }),
    html: `<button id="b">Next caller</button><p id="c"></p>`,
    app: `${J} window.__got = []; $("#b").onclick = async () => { $("#b").disabled = true; const r = await get("/api/callers/next"); window.__got.push(r.caller); $("#c").textContent = "Caller " + r.caller; $("#b").disabled = false; }; window.__up = true;`,
    routes: (st, q, json) => { const caller = st.next++; json(200, { caller }, caller === 7 ? 1500 : 20); },
    visit: async (p) => { for (let i = 0; i < 8; i++) { await p.click("#b:enabled"); await W(120); } await p.waitForSelector("#b:enabled"); await W(1800); },
    result: async (p, st) => ({ handedOut: st.next - 1, served: await p.evaluate(() => window.__got.join()) }),
    ok: (r) => r.handedOut === 8,
  },
  {
    name: "long polling with one seat a session (as engine.io has it): a second poll ends the session",
    state: () => ({ polls: new Set(), lost: 0, n: 0, wait: null }),
    html: `<p id="s">Connected</p><ul id="l"></ul>`,
    app: `${J} (async () => { for (;;) { try { const m = await get("/api/poll?sid=77"); for (const t of m) { const li = document.createElement("li"); li.textContent = t; $("#l").append(li); } window.__up = true; } catch { $("#s").textContent = "Connection lost"; return; } } })();`,
    routes: (st, q, json, { res }) => {
      if (st.lost) return json(400, { code: 1, message: "Session ID unknown" });
      if (st.polls.size) { st.lost++; for (const f of st.polls) f(400, {}); return json(400, { message: "overlap from client" }); }
      const done = (s, x) => { if (st.polls.delete(done)) json(s, x); };
      st.polls.add(done);
      setTimeout(() => done(200, ["message " + ++st.n]), st.n < 8 ? 60 : 3000);
    },
    visit: async (p) => { await W(6000); },
    result: async (p) => ({ page: await p.textContent("#s"), messages: await p.evaluate(() => document.querySelectorAll("#l li").length) }),
    ok: (r) => r.page === "Connected",
  },
  {
    name: "React folders: every answer says how many mails are unread in all; the slow one was made last and knows best",
    lang: "jsx",
    state: () => ({ total: 117 }),
    app: `import { createRoot } from "react-dom/client"; import { useEffect, useRef, useState } from "react";
      function App() { const [sel, setSel] = useState("sent"); const [list, setList] = useState([]); const [total, setTotal] = useState(0); const cur = useRef();
        const open = async (n) => { cur.current = n; setSel(n); const r = await (await fetch("/api/folder?name=" + n)).json(); setTotal(r.total); if (cur.current === n) setList(r.mails); };
        useEffect(() => { open("sent").then(() => (window.__up = true)); }, []);
        return <><p id="t">{total} unread mails</p><nav>{["inbox", "drafts", "sent"].map((n) => <button key={n} id={n} className={n === sel ? "on" : ""} onClick={() => open(n)}>{n}</button>)}</nav><ul>{list.map((t) => <li key={t}>{t}</li>)}</ul></>; }
      createRoot(document.querySelector("#app")).render(<App />);`,
    routes: (st, q, json) => { const n = q.query.get("name"); setTimeout(() => json(200, { total: st.total, mails: mails[n] }), n === "inbox" ? 900 : 60); },
    visit: async (p, st) => { await W(300); await p.click("#inbox"); await W(200); await p.click("#drafts"); await W(300); st.total = 116; await W(2500); },
    result: async (p) => ({ total: await p.textContent("#t"), mails: await p.evaluate(() => document.querySelectorAll("li").length) }),
    ok: (r) => r.total === "116 unread mails" && r.mails === 2,
  },
  {
    name: "React folders: every answer says how many mails are unread in all; the slow one was made last and knows best (again)",
    lang: "jsx", take: { delivery: ["again"] },
    state: () => ({ total: 117 }),
    app: `import { createRoot } from "react-dom/client"; import { useEffect, useRef, useState } from "react";
      function App() { const [sel, setSel] = useState("sent"); const [list, setList] = useState([]); const [total, setTotal] = useState(0); const cur = useRef();
        const open = async (n) => { cur.current = n; setSel(n); const r = await (await fetch("/api/folder?name=" + n)).json(); setTotal(r.total); if (cur.current === n) setList(r.mails); };
        useEffect(() => { open("sent").then(() => (window.__up = true)); }, []);
        return <><p id="t">{total} unread mails</p><nav>{["inbox", "drafts", "sent"].map((n) => <button key={n} id={n} className={n === sel ? "on" : ""} onClick={() => open(n)}>{n}</button>)}</nav><ul>{list.map((t) => <li key={t}>{t}</li>)}</ul></>; }
      createRoot(document.querySelector("#app")).render(<App />);`,
    routes: (st, q, json) => { const n = q.query.get("name"); setTimeout(() => json(200, { total: st.total, mails: mails[n] }), n === "inbox" ? 900 : 60); },
    visit: async (p, st) => { await W(300); await p.click("#inbox"); await W(200); await p.click("#drafts"); await W(300); st.total = 116; await W(2500); },
    result: async (p) => ({ total: await p.textContent("#t"), mails: await p.evaluate(() => document.querySelectorAll("li").length) }),
    ok: (r) => r.total === "116 unread mails" && r.mails === 2,
  },
  {
    name: "export: slow once; a second request is answered with 409, already being made",
    state: () => ({ n: 0, busy: false }),
    html: `<button id="b">Export</button><p id="s"></p>`,
    app: `${J} $("#b").onclick = async () => { $("#b").disabled = true; try { $("#s").textContent = (await get("/api/export")).file; } catch (e) { $("#s").textContent = "Export failed: " + e.message; } $("#b").disabled = false; }; window.__up = true;`,
    routes: (st, q, json) => { if (st.busy) return json(409, { error: "an export is being made" }); st.busy = true; const ms = ++st.n === 7 ? 1500 : 20; setTimeout(() => (st.busy = false), ms); json(200, { file: "report-" + st.n + ".pdf" }, ms); },
    visit: async (p) => { for (let i = 0; i < 7; i++) { await p.click("#b:enabled"); await W(150); } await p.waitForSelector("#b:enabled"); await W(1500); },
    result: (p) => p.textContent("#s"),
    ok: (r) => r === "report-7.pdf",
  },
];
