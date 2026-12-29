// Correct pages on which something fails that the visitor's press sent along (a visit counter, a "seen" mark). GenClass
// takes what the press changed for a change that was not saved, and tells the page that its tab came back. It never went.
// A browser tells "hidden" before it tells "visible", always; pages rely on that.
import { W } from "../lab.mjs";

const PRESS = `document.querySelector("#tab").onclick = () => { document.querySelector("#tab").setAttribute("aria-selected", "true"); document.querySelector("#panel").textContent = "Opening hours: 9 to 17"; fetch("/api/track", { method: "POST", body: JSON.stringify({ event: "open hours" }) }).catch(() => {}); };`;
const HTML = `<button id="tab" role="tab">Hours</button><section id="panel">Welcome</section>`;
/** The counter answers "no" (an expired consent, a full disk, a blocker in between). */
const track = (status) => (st, q, json) => { if (q.path === "/api/track") return void (st.tracks = (st.tracks ?? 0) + 1, json(status, {}, 20)); if (q.path === "/api/queue") return void (st.polls.push(Date.now()), json(200, { waiting: 4 })); json(200, {}); };
const press = async (p) => { await W(600); await p.click("#tab"); };

export default [
  {
    name: "chat: closes its socket when the tab is hidden and opens one when it is back",
    state: () => ({ open: new Set() }),
    html: HTML + `<ul id="l"></ul>`,
    app: `${PRESS} let ws; const connect = () => { ws = new WebSocket("ws://" + location.host + "/chat"); ws.onmessage = (e) => { const li = document.createElement("li"); li.textContent = JSON.parse(e.data).text; document.querySelector("#l").append(li); }; ws.onopen = () => (window.__up = true); };
      document.addEventListener("visibilitychange", () => (document.hidden ? ws.close() : connect())); connect();`,
    ws: (st, s) => { st.open.add(s); s.on("close", () => st.open.delete(s)); },
    routes: track(403),
    visit: async (p, st) => { await press(p); await W(2500); for (const s of st.open) s.send(JSON.stringify({ text: "Hello from Ann" })); await W(400); },
    result: async (p, st) => ({ sockets: st.open.size, shown: await p.evaluate(() => [...document.querySelectorAll("#l li")].map((x) => x.textContent)) }),
    ok: (r) => r.sockets === 1 && r.shown.length === 1,
  },
  {
    name: "auction clock: stops its timer when the tab is hidden and starts it when it is back",
    html: HTML + `<p id="c">60</p>`,
    app: `${PRESS} let left = 60, t; const tick = () => { document.querySelector("#c").textContent = --left; }; const start = () => (t = setInterval(tick, 200)); 
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") clearInterval(t); else start(); }); start(); window.__up = true;`,
    routes: track(403),
    visit: async (p) => { await press(p); await W(2000); const a = Number(await p.textContent("#c")); await W(2000); p.__rate = a - Number(await p.textContent("#c")); },
    result: async (p) => ({ ticksIn2s: p.__rate }),
    ok: (r) => r.ticksIn2s <= 12,
  },
  {
    name: "waiting room: polls every 8 s while the tab is shown",
    state: () => ({ polls: [] }),
    html: HTML + `<p id="q"></p>`,
    app: `${PRESS} let t; const poll = async () => { document.querySelector("#q").textContent = (await (await fetch("/api/queue")).json()).waiting + " waiting"; }; const start = () => { poll(); t = setInterval(poll, 8000); };
      document.addEventListener("visibilitychange", () => (document.hidden ? clearInterval(t) : start())); start(); window.__up = true;`,
    routes: track(403),
    visit: async (p, st) => { await press(p); await W(6500); st.from = Date.now(); await W(16_500); },
    result: async (p, st) => ({ pollsIn16s: st.polls.filter((t) => t > st.from).length }),
    ok: (r) => r.pollsIn16s <= 3,
  },
  {
    name: "exam: a visit to another tab is written down when the visitor is back",
    html: HTML + `<p id="w"></p>`,
    app: `${PRESS} let left = 0; document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { left++; document.querySelector("#w").textContent = "You left the exam " + left + " time(s). This was reported."; } }); window.__up = true;`,
    routes: track(403),
    visit: async (p) => { await press(p); await W(2500); },
    result: async (p) => ({ warning: await p.textContent("#w") }),
    ok: (r) => r.warning === "",
  },
  {
    name: "game: paused by the player, goes on when the tab is back",
    html: HTML + `<button id="pause">Pause</button><p id="s">0</p>`,
    app: `${PRESS} let on = true, n = 0; setInterval(() => { if (on) document.querySelector("#s").textContent = ++n; }, 100); document.querySelector("#pause").onclick = () => (on = false);
      document.addEventListener("visibilitychange", () => (on = !document.hidden)); window.__up = true;`,
    routes: track(403),
    visit: async (p) => { await p.click("#pause"); await W(700); await press(p); await W(2500); },
    result: async (p) => ({ moved: Number(await p.textContent("#s")) }),
    ok: (r) => r.moved < 8,
  },
];
