// Correct apps that do more with an answer than show it, or wait in memory until all of them are there. The older of two
// overlapping answers takes long: whatever GenClass does about it, the app must get it like any answer that takes long.
import { W } from "../lab.mjs";

const J = `const $ = (s) => document.querySelector(s); const get = async (u, o) => { const r = await fetch(u, o); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };`;
const li = `const li = (t) => { const x = document.createElement("li"); x.textContent = t; return x; };`;
/** Tabs of days: only the answer for the day that is open is shown. `busy` counts what is under way, in memory only. */
const days = (more = "", then = "") => `${J} ${li} let sel, busy = 0; const names = ["monday", "tuesday", "friday"]; const b = {};
  const ask = async (u, o) => { busy++; try { return await get(u, o); } finally { busy--; } };
  const open = async (n) => { sel = n; for (const x of names) b[x].className = x === n ? "on" : ""; const r = await ask("/api/day?name=" + n); ${then} if (sel === n) $("#l").replaceChildren(...r.courses.map(li)); };
  for (const n of names) { b[n] = document.createElement("button"); b[n].id = n; b[n].textContent = n; b[n].onclick = () => open(n); $("nav").append(b[n]); }
  ${more} open("friday").then(() => (window.__up = true));`;
const day = (n) => ({ courses: [n + " yoga at nine", n + " pottery at noon", n + " chess at six"] });
const slow = (n) => (n === "monday" ? 900 : 60);
const two = async (p) => { await W(300); await p.click("#monday"); await W(200); await p.click("#tuesday"); await W(1500); };

export default [
  {
    name: "timetable: 'More' does nothing while anything is under way (a number in memory)",
    html: `<nav></nav><ul id="l"></ul><button id="more">More</button>`,
    app: days(`$("#more").onclick = async () => { if (busy) return; const r = await ask("/api/more?name=" + sel); $("#l").append(...r.courses.map(li)); };`),
    routes: (st, q, json) => { const n = q.query.get("name"); q.path === "/api/more" ? json(200, { courses: [n + " choir at eight"] }, 40) : json(200, day(n), slow(n)); },
    visit: async (p) => { await two(p); await p.click("#more"); await W(600); },
    result: (p) => p.evaluate(() => [...document.querySelectorAll("#l li")].map((x) => x.textContent)),
    ok: (r) => r.length === 4 && r.every((t) => t.startsWith("tuesday")),
  },
  {
    name: "timetable with a note: it is saved by itself as soon as nothing else is under way",
    state: () => ({ notes: [] }),
    html: `<nav></nav><ul id="l"></ul><input id="note">`,
    app: days(`let dirty = false; $("#note").oninput = () => (dirty = true); setInterval(() => { if (!dirty || busy) return; dirty = false; void ask("/api/note", { method: "PUT", body: JSON.stringify({ text: $("#note").value }) }); }, 300);`),
    routes: (st, q, json) => { if (q.path === "/api/note") return st.notes.push(q.body.text), json(200, {}, 30); const n = q.query.get("name"); json(200, day(n), slow(n)); },
    visit: async (p) => { await two(p); await p.fill("#note", "bring towels"); await W(1500); },
    result: async (p, st) => ({ saved: st.notes.at(-1) ?? null }),
    ok: (r) => r.saved === "bring towels",
  },
  {
    name: "timetable for the train: every answer is also written down on the device",
    html: `<nav></nav><ul id="l"></ul>`,
    app: days("", `localStorage.setItem(n, r.courses.length);`),
    routes: (st, q, json) => { const n = q.query.get("name"); json(200, day(n), slow(n)); },
    visit: two,
    result: (p) => p.evaluate(() => ({ kept: ["monday", "tuesday", "friday"].filter((n) => localStorage.getItem(n)), list: document.querySelector("#l").textContent.includes("tuesday") })),
    ok: (r) => r.kept.length === 3 && r.list,
  },
  {
    name: "jQuery: the page is counted as read when all requests are done ($.active, ajaxStop)",
    lang: "js",
    state: () => ({ done: 0 }),
    html: `<nav></nav><ul id="l"></ul>`,
    app: `import $ from "jquery"; let sel; const names = ["monday", "tuesday", "friday"];
      const open = (n) => { sel = n; $("nav button").removeClass("on").filter("#" + n).addClass("on"); return $.getJSON("/api/day?name=" + n).then((r) => { if (sel === n) $("#l").empty().append(r.courses.map((t) => $("<li>").text(t))); }); };
      for (const n of names) $("<button>").attr("id", n).text(n).on("click", () => open(n)).appendTo("nav");
      $(document).on("ajaxStop", () => navigator.sendBeacon("/api/read?day=" + sel)); open("friday").then(() => (window.__up = true));`,
    routes: (st, q, json) => { if (q.path === "/api/read") return st.done++, json(200, {}); const n = q.query.get("name"); json(200, day(n), slow(n)); },
    visit: async (p, st) => { await two(p); st.was = st.done; await p.click("#friday"); await W(600); },
    result: async (p, st) => ({ afterTheRace: st.was, afterOneMore: st.done, list: await p.evaluate(() => document.querySelector("#l").textContent.includes("friday")) }),
    ok: (r) => r.afterTheRace === 2 && r.afterOneMore === 3 && r.list,
  },
  {
    name: "jobs: an answer that was made later also says what became of a row that both lists have",
    state: () => ({ t: 0 }),
    html: `<nav></nav><ul id="l"></ul>`,
    app: `${J} ${li} let sel; const names = ["all", "mine", "new"]; const b = {}; const jobs = new Map(); const lists = {};
      const draw = () => $("#l").replaceChildren(...(lists[sel] ?? []).map((i) => li(jobs.get(i).name + ": " + jobs.get(i).state)));
      const open = async (n) => { sel = n; for (const x of names) b[x].className = x === n ? "on" : ""; const r = await get("/api/jobs?list=" + n); lists[n] = r.map((j) => j.id); for (const j of r) if (j.rev >= (jobs.get(j.id)?.rev ?? 0)) jobs.set(j.id, j); draw(); };
      for (const n of names) { b[n] = document.createElement("button"); b[n].id = n; b[n].textContent = n; b[n].onclick = () => open(n); $("nav").append(b[n]); } open("new").then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      const n = q.query.get("list");
      setTimeout(() => json(200, [{ id: 1, name: "Roof of the barn", state: "open", rev: 1 }, { id: 2, name: "Fence by the road", state: st.t ? "done" : "open", rev: 1 + st.t }, { id: 3, name: "Gate", state: "open", rev: 1 }].filter((j) => n === "all" || (n === "mine" ? j.id < 3 : j.id === 3))), n === "all" ? 2000 : 60);
    },
    visit: async (p, st) => { await W(300); await p.click("#all"); await W(200); await p.click("#mine"); await W(300); st.t = 1; await W(2500); },
    result: (p) => p.evaluate(() => [...document.querySelectorAll("#l li")].map((x) => x.textContent)),
    ok: (r) => r.length === 2 && r[1] === "Fence by the road: done",
  },
  {
    name: "search as you type: three questions, the first answer comes when only the last is still open; a count in memory",
    state: () => ({ n: 0 }),
    html: `<input id="q"><ul id="l"><li>Popular one</li><li>Popular two</li></ul><p>Free places: <b id="f"></b></p>`,
    app: `${J} ${li} let busy = 0, last = 0; const ask = async (u) => { busy++; try { return await get(u); } finally { busy--; } };
      $("#q").oninput = async () => { const me = ++last; const r = await ask("/api/search?q=" + $("#q").value); if (me === last) $("#l").replaceChildren(...r.items.map(li)); };
      const free = async () => { if (!busy) $("#f").textContent = (await ask("/api/free")).places; }; setInterval(free, 200); window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/free") return json(200, { places: 100 - st.n++ }, 10); const v = q.query.get("q"); json(200, { items: ["street", "avenue", "square"].map((x) => v + " " + x) }, { b: 500, be: 60, ber: 700 }[v]); },
    visit: async (p, st) => { await p.focus("#q"); await p.keyboard.type("b"); await W(100); await p.keyboard.type("e"); await W(200); await p.keyboard.type("r"); await W(1200); st.was = st.n; await W(2000); },
    result: async (p, st) => ({ refreshedIn2s: st.n - st.was, list: await p.evaluate(() => document.querySelector("#l").textContent) }),
    ok: (r) => r.refreshedIn2s >= 7 && r.list.includes("ber square"),
  },
];
