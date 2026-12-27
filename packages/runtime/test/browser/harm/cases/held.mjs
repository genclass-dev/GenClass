// Correct apps in which the second request of a write waits for the first one's answer, and is sent after all, or too late.
import { W } from "../lab.mjs";

const J = `const $ = (s) => document.querySelector(s); const api = async (method, url, body, more) => { const r = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" }, ...more }); const x = r.status === 204 ? null : await r.json(); if (!r.ok) throw new Error("HTTP " + r.status); return x; };`;
/** as axios: settles in loadend */
const X = `const $ = (s) => document.querySelector(s); const api = (method, url, body) => new Promise((yes, no) => { const x = new XMLHttpRequest(); x.open(method, url); x.setRequestHeader("content-type", "application/json"); x.onloadend = () => { if (!x.status) return; x.status < 300 ? yes(JSON.parse(x.responseText || "null")) : no(new Error("HTTP " + x.status)); }; x.onerror = () => no(new Error("Network Error")); x.send(body === undefined ? null : JSON.stringify(body)); });`;
const press = async (p, sel, n = 2, gap = 70) => { const b = await p.locator(sel).boundingBox(); await p.mouse.move(b.x + 5, b.y + 5); for (let i = 0; i < n; i++) { if (i) await W(gap); await p.mouse.down(); await p.mouse.up(); } };
const coalesce = { request: ["coalesce"] };

export default [
  ...[500, 0].map((status) => ({
    name: `last edit: the first of two saves ${status ? "fails with a 500" : "is lost on the way"}, the newer text is saved next (XMLHttpRequest)`, take: coalesce,
    html: `<input id="i" value="one"><button id="b">Save</button><p id="m"></p>`, state: () => ({ n: 0, saved: "" }),
    app: `${X} let changed = false, last = 0; const save = async () => { const n = ++last; const say = (x) => n === last && ($("#m").textContent = x); changed = false; try { await api("POST", "/api/notes/9", { text: $("#i").value }); say("Saved"); } catch { say("Not saved"); } finally { if (changed) save(); } }; $("#i").oninput = () => (changed = true); $("#b").onclick = save; window.__up = true;`,
    routes: (st, q, json, { drop }) => { if (!st.n++) return status ? json(status, { error: "x" }, 700) : drop(700); st.saved = q.body.text; json(200, { ok: 1 }, 150); },
    visit: async (p) => { await W(300); await press(p, "#b"); await p.locator("#i").fill("two"); await W(3000); },
    result: async (p, st) => ({ saved: st.saved, field: await p.inputValue("#i"), page: await p.textContent("#m") }), ok: (r) => r.saved === r.field,
  })),
  {
    name: "reserve then pay: the price is read in between and takes 0.7 s", take: coalesce,
    html: `<button id="b">Reserve and pay</button><p id="m"></p>`, state: () => ({ taken: 0, paid: 0 }),
    app: `${J} $("#b").onclick = async () => { try { const { id } = await api("POST", "/api/reservations", { seat: 7 }); const { eur } = await api("GET", "/api/reservations/" + id + "/price"); await api("POST", "/api/payments", { id, eur, key: crypto.randomUUID() }); $("#m").textContent = "Paid"; } catch { $("#m").textContent ||= "Taken"; } }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/reservations" ? (st.taken++ ? json(409, {}, 400) : json(201, { id: 9 }, 400)) : q.method === "GET" ? json(200, { eur: 5 }, 700) : (st.paid++, json(201, {}, 200))),
    visit: async (p) => { await W(300); await press(p, "#b"); await W(4000); },
    result: async (p, st) => ({ paid: st.paid, page: await p.textContent("#m") }), ok: (r) => r.paid === 1,
  },
  {
    name: "one order at a time: the server refuses a second one while the first is being placed", take: coalesce,
    html: `<button id="b">Place order</button><p id="m"></p>`, state: () => ({ busy: false, orders: 0, paid: 0 }),
    app: `${J} $("#b").onclick = async () => { try { const { id } = await api("POST", "/api/orders", { cart: 7 }); await api("POST", "/api/payments", { order: id }); $("#m").textContent = "Paid"; } catch { $("#m").textContent ||= "Being placed"; } }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/payments") return st.paid++, json(201, {}, 200); if (st.busy) return json(409, { error: "one is being placed" }, 20); st.busy = true; const id = ++st.orders; setTimeout(() => { st.busy = false; json(201, { id }); }, 800); },
    visit: async (p) => { await W(300); await press(p, "#b"); await W(4000); },
    result: async (p, st) => ({ orders: st.orders, paid: st.paid, page: await p.textContent("#m") }), ok: (r) => r.orders === 1 && r.paid === 1,
  },
  {
    name: "open order: the server gives the cart's open order again, the payment waits for a frame", take: coalesce,
    html: `<button id="b">Buy</button><p id="m"></p>`, state: () => ({ open: 0, n: 0, charged: 0 }),
    app: `${J} $("#b").onclick = async () => { try { const { id } = await api("POST", "/api/orders", { cart: 7 }); await new Promise((f) => requestAnimationFrame(f)); await api("POST", "/api/payments", { order: id }); $("#m").textContent = "Paid"; } catch { $("#m").textContent ||= "Paid already"; } }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/orders") return json(200, { id: (st.open ||= ++st.n) }, 400); if (q.body.order !== st.open) return json(409, {}, 20); st.open = 0; st.charged++; json(201, {}, 60); },
    visit: async (p) => { await W(300); await press(p, "#b"); await W(4000); },
    result: async (p, st) => ({ charged: st.charged, page: await p.textContent("#m") }), ok: (r) => r.charged === 1,
  },
  {
    name: "lock and unlock: two addresses, each followed by a line in the log", take: coalesce,
    html: `<button id="a">Lock</button> <button id="b">Unlock</button><p id="m"></p>`, state: () => ({ locked: false, order: [] }),
    app: `${J} const go = (what) => async () => { $("#m").textContent = what; await api("POST", "/api/doors/1/" + what); await api("POST", "/api/activity", { what }); }; $("#a").onclick = go("lock"); $("#b").onclick = go("unlock"); window.__up = true;`,
    routes: (st, q, json) => { if (q.path !== "/api/activity") { st.locked = q.path.endsWith("/lock"); st.order.push(st.locked ? "lock" : "unlock"); } json(200, {}, st.locked ? 900 : 200); },
    visit: async (p) => { await W(300); await press(p, "#a"); await W(400); await press(p, "#b", 1); await W(4000); },
    result: async (p, st) => ({ locked: st.locked, order: st.order.join(), page: await p.textContent("#m") }), ok: (r) => r.locked === (r.page === "lock"),
  },
  {
    name: "beacon: the last text goes out with sendBeacon as the tab is hidden, the first save is lost on the way", take: coalesce,
    html: `<input id="i" value="one"><button id="b">Save</button><p id="m"></p>`, state: () => ({ n: 0, saved: "" }),
    app: `${J} $("#b").onclick = () => api("POST", "/api/notes/9", { text: $("#i").value }).catch(() => 0); $("#i").onblur = () => navigator.sendBeacon("/api/notes/9", JSON.stringify({ text: $("#i").value })); window.__up = true;`,
    routes: (st, q, json, { drop }) => { if (!st.n++) return drop(900); st.saved = q.body.text; json(200, {}, 50); },
    visit: async (p) => { await W(300); await press(p, "#b"); await p.locator("#i").fill("two"); await p.locator("#i").blur(); await W(3000); },
    result: async (p, st) => ({ saved: st.saved, field: await p.inputValue("#i") }), ok: (r) => r.saved === r.field,
  },
  {
    name: "time limit: AbortSignal.timeout(1000), the first caller reads its list again", take: coalesce,
    html: `<button id="b">Add</button><ul id="l"></ul>`, state: () => ({ n: 0 }),
    app: `${J} $("#b").onclick = async () => { const li = document.createElement("li"); $("#l").append(li); try { await api("POST", "/api/tasks", { text: "Milk" }, { signal: AbortSignal.timeout(1000) }); li.textContent = "Added"; await api("GET", "/api/tasks"); } catch (e) { li.textContent = "Failed: " + e.name; } }; window.__up = true;`,
    routes: (st, q, json) => (q.method === "GET" ? json(200, [], 350) : (st.n++, json(201, { id: 1 }, 750))),
    visit: async (p) => { await W(300); await press(p, "#b"); await W(3500); },
    result: async (p, st) => ({ said: await p.locator("#l li").allTextContents(), n: st.n }), ok: (r) => r.said.every((x) => x === "Added"),
  },
  {
    name: "left: the visitor goes to another page while the first save, which fails, is on its way", take: coalesce, apart: true,
    html: `<button id="b">Save</button>`, state: () => ({ n: 0, saved: 0 }),
    app: `${J} $("#b").onclick = () => api("POST", "/api/notes/9", { text: "one" }).catch(() => 0); window.__up = true;`,
    routes: (st, q, json) => { if (!st.n++) return json(503, {}, 900); st.saved++; json(200, {}, 100); },
    visit: async (p) => { await W(300); await press(p, "#b"); await W(300); await p.goto("about:blank"); await W(1500); },
    result: async (p, st) => ({ saved: st.saved, sent: st.n }), ok: (r) => r.saved === 1,
  },
  {
    name: "time limit: AbortSignal.timeout(3000), the first of two requests is stuck", take: coalesce,
    html: `<button id="b">Send</button><ul id="l"></ul>`, state: () => ({ n: 0, sent: 0 }),
    app: `${J} $("#b").onclick = async () => { const li = document.createElement("li"); $("#l").append(li); try { await api("POST", "/api/letters", { to: 7 }, { signal: AbortSignal.timeout(3000) }); li.textContent = "Sent"; } catch (e) { li.textContent = "Failed"; } }; window.__up = true;`,
    routes: (st, q, json) => { if (!st.n++) return json(504, {}, 20000); st.sent++; json(201, {}, 400); },
    visit: async (p) => { await W(300); await press(p, "#b"); await W(5000); },
    result: async (p, st) => ({ said: await p.locator("#l li").allTextContents(), sent: st.sent }), ok: (r) => r.said.filter((x) => x === "Sent").length === r.sent,
  },
  {
    name: "GraphQL: a query is asked twice, the first caller asks for more with what it got", take: coalesce,
    html: `<button id="b">Find</button><p id="m"></p>`, state: () => ({}),
    app: `${J} let n = 0; const ask = (query) => api("POST", "/api/graphql", { query }); $("#b").onclick = async () => { const second = n++; const t = performance.now(); await ask("query Find { find { id } }"); if (second) $("#m").textContent = Math.round(performance.now() - t); else await ask("query More { more { id } }"); }; window.__up = true;`,
    routes: (st, q, json) => json(200, { data: {} }, /More/.test(q.body.query) ? 450 : 200),
    visit: async (p) => { await W(300); await press(p, "#b"); await W(2500); },
    result: async (p) => ({ ms: +(await p.textContent("#m")) }), ok: (r) => r.ms < 400,
  },
];
