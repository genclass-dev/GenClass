// Whole visits of apps whose state GenClass finds by itself (Redux Toolkit, Zustand, React) and that do with it what is
// right but looks odd from outside: a relation between two fields that ends, the same step twice, an old answer that is
// still needed, a value that comes back. One-line install (dist/auto.js).
import { W } from "../lab.mjs";
import { API, send, texts } from "./whole-react.mjs";

const REDUX = `import { createRoot } from "react-dom/client"; import { useEffect, useRef, useState } from "react"; import { configureStore, createAsyncThunk, createEntityAdapter, createSlice } from "@reduxjs/toolkit"; import { Provider, useDispatch, useSelector } from "react-redux"; ${API} const up = () => { window.__up = true; }; const start = (store, x) => createRoot(document.querySelector("#app")).render(<Provider store={store}>{x}</Provider>);`;
const ZUSTAND = `import { createRoot } from "react-dom/client"; import { useEffect, useRef, useState } from "react"; import { create } from "zustand"; ${API} const up = () => { window.__up = true; }; const show = (x) => createRoot(document.querySelector("#app")).render(x);`;

export default [
  {
    name: "bell: the badge counts all unread, the list shows the newest five; equal until the sixth comes",
    auto: true, quiet: true, lang: "jsx", state: () => ({ n: 0 }),
    app: `${REDUX} const s = createSlice({ name: "bell", initialState: { unreadCount: 0, items: [] }, reducers: { got: (s, a) => { s.unreadCount = a.payload.unreadCount; s.items = a.payload.items; }, read: (s) => { s.unreadCount = 0; s.items = []; } } }); const store = configureStore({ reducer: { bell: s.reducer } });
      function Bell() { const { unreadCount, items } = useSelector((x) => x.bell); const d = useDispatch(); useEffect(() => { const ws = new WebSocket("ws://" + location.host + "/bell"); ws.onmessage = (e) => d(s.actions.got(JSON.parse(e.data))); ws.onopen = up; }, [d]); const read = () => { d(s.actions.read()); api("POST", "/api/read"); };
        return <><button id="b" onClick={read}>Read all</button><b id="n">{unreadCount}</b><ul>{items.map((i) => <li key={i.id}>{i.text}</li>)}</ul></>; } start(store, <Bell />);`,
    ws: (st, s) => { st.s = s; }, routes: (st, q, json) => { st.n = 0; json(200, {}); },
    visit: async (p, st) => { let id = 0; const more = async (k) => { for (let i = 0; i < k; i++) { st.n++; id++; send(st.s, { unreadCount: st.n, items: Array.from({ length: Math.min(5, st.n) }, (_, j) => ({ id: id - j, text: `Note ${id - j}` })) }); await W(220); } }; await more(9); await p.click("#b"); await W(400); await more(7); await W(400); },
    result: async (p, st) => ({ n: +(await p.textContent("#n")), list: await texts(p, "li") }),
    ok: (r) => r.n === 7 && r.list.join() === "Note 16,Note 15,Note 14,Note 13,Note 12",
  },
  {
    name: "basket: total = sum of pieces x price over many changes, then a gift voucher makes it less; the server does the sums",
    auto: true, quiet: true, lang: "jsx", state: () => ({ items: { lamp: 1, chair: 1 }, gift: 0 }),
    app: `${REDUX} const get = createAsyncThunk("basket/change", ([m, u, b]) => api(m, u, b)); const s = createSlice({ name: "basket", initialState: { items: [], total: 0, busy: 0 }, reducers: {}, extraReducers: (b) => b.addCase(get.pending, (s) => { s.busy++; }).addCase(get.rejected, (s) => { s.busy--; }).addCase(get.fulfilled, (s, a) => { s.busy--; s.items = a.payload.items; s.total = a.payload.total; }) }); const store = configureStore({ reducer: { basket: s.reducer } });
      function Basket() { const { items, total, busy } = useSelector((x) => x.basket); const d = useDispatch(); useEffect(() => { d(get(["GET", "/api/basket"])).then(up); }, [d]);
        return <><ul>{items.map((i) => <li key={i.id}>{i.id} {i.qty} x {i.price} <button id={i.id} disabled={busy > 0} onClick={() => d(get(["PUT", "/api/basket/" + i.id, { qty: i.qty + 1 }]))}>+</button></li>)}</ul><button id="gift" disabled={busy > 0} onClick={() => d(get(["POST", "/api/basket/voucher", { code: "GIFT20" }]))}>Use voucher</button><p id="t">{total}</p></>; } start(store, <Basket />);`,
    routes: (st, q, json) => { const id = q.path.split("/").pop(); if (q.method === "PUT") st.items[id] = q.body.qty; if (q.method === "POST") st.gift = 20; const items = Object.entries(st.items).map(([id, qty]) => ({ id, qty, price: id === "lamp" ? 40 : 90 })); json(200, { items, total: items.reduce((x, i) => x + i.qty * i.price, 0) - st.gift }, 80); },
    visit: async (p) => { for (let i = 0; i < 8; i++) { await p.click(i % 3 ? "#lamp" : "#chair"); await W(300); } await p.click("#gift"); await W(600); await p.click("#lamp"); await W(300); await p.click("#chair"); await W(900); },
    result: async (p, st) => ({ items: st.items, page: await texts(p, "li"), total: await p.textContent("#t") }),
    ok: (r) => r.items.lamp === 7 && r.items.chair === 5 && r.total === String(7 * 40 + 5 * 90 - 20) && r.page[0].startsWith("lamp 7"),
  },
  {
    name: "mail: the open letter stays open while a search leaves it out of the list, then nothing is open",
    auto: true, quiet: true, lang: "jsx",
    app: `${REDUX} const find = createAsyncThunk("mail/find", (q) => api("GET", "/api/mails?q=" + q)); const s = createSlice({ name: "mail", initialState: { items: [], selectedId: null, asked: "" }, reducers: { open: (s, a) => { s.selectedId = a.payload; } }, extraReducers: (b) => b.addCase(find.pending, (s, a) => { s.asked = a.meta.requestId; }).addCase(find.fulfilled, (s, a) => { if (s.asked === a.meta.requestId) s.items = a.payload; }) }); const store = configureStore({ reducer: { mail: s.reducer } }); const names = {};
      function Mail() { const { items, selectedId } = useSelector((x) => x.mail); const d = useDispatch(); useEffect(() => { d(find("")).then(up); }, [d]); for (const i of items) names[i.id] = i.title;
        return <><input id="q" onChange={(e) => d(find(e.target.value))} /><ul>{items.map((i) => <li key={i.id}><button id={"m" + i.id} onClick={() => d(s.actions.open(i.id))}>{i.title}</button></li>)}</ul><article>{selectedId ? names[selectedId] : "Nothing open"}</article><button id="close" onClick={() => d(s.actions.open(null))}>Close</button></>; } start(store, <Mail />);`,
    routes: (st, q, json) => { const w = q.query.get("q"); json(200, ["Offer for the roof", "Oil bill", "Holiday plans", "Old photos", "Other matters"].map((title, i) => ({ id: i + 1, title })).filter((x) => x.title.toLowerCase().includes(w)), w.length === 1 ? 400 : 60); },
    visit: async (p) => { for (const i of [1, 2, 3, 4, 5, 3]) { await p.click("#m" + i); await W(220); } await p.click("#q"); await p.keyboard.type("oil", { delay: 90 }); await W(900); },
    result: async (p) => ({ list: await texts(p, "li"), open: await p.textContent("article") }),
    ok: (r) => r.list.join() === "Oil bill" && r.open === "Holiday plans",
  },
  {
    name: "scoreboard: two goals worth the same reach the page a moment apart, then the match starts over",
    auto: true, quiet: true, lang: "jsx",
    app: `${REDUX} const s = createSlice({ name: "match", initialState: { home: 0, away: 0, events: 0 }, reducers: { goal: (s, a) => { s[a.payload.side] += a.payload.points; s.events++; }, over: () => ({ home: 0, away: 0, events: 0 }) } }); const store = configureStore({ reducer: { match: s.reducer } }); const ws = new WebSocket("ws://" + location.host + "/match"); ws.onopen = up; ws.onmessage = (e) => { const m = JSON.parse(e.data); store.dispatch(m.type === "over" ? s.actions.over() : s.actions.goal(m)); };
      function Board() { const m = useSelector((x) => x.match); return <><b id="h">{m.home}</b> : <b id="a">{m.away}</b><i>{m.events} events</i></>; } start(store, <Board />);`,
    ws: (st, s) => { st.s = s; }, routes: (st, q, json) => json(404, {}),
    visit: async (p, st) => { const g = (side, points) => send(st.s, { type: "goal", side, points }); for (let r = 0; r < 2; r++) { g("home", 2); await W(400); g("home", 2); g("home", 2); await W(300); g("away", 2); await W(20); g("away", 2); await W(400); g("home", 3); await W(500); if (!r) send(st.s, { type: "over" }); await W(300); } },
    result: async (p) => `${await p.textContent("#h")}:${await p.textContent("#a")} ${await p.textContent("i")}`,
    ok: (r) => r === "9:4 6 events",
  },
  {
    name: "contacts: one table of people, two lists that name them; the slow list's answer is late and still needed",
    auto: true, engine: 200, quiet: true, lang: "jsx",
    app: `${REDUX} const load = createAsyncThunk("people/load", (list) => api("GET", "/api/lists/" + list)); const ad = createEntityAdapter(); const s = createSlice({ name: "people", initialState: ad.getInitialState({ lists: {}, open: 0, last: null }), reducers: {}, extraReducers: (b) => b.addCase(load.pending, (s) => { s.open++; }).addCase(load.fulfilled, (s, a) => { s.open--; s.last = a.meta.arg; s.lists[a.meta.arg] = a.payload.map((x) => x.id); ad.upsertMany(s, a.payload); }) }); const store = configureStore({ reducer: { people: s.reducer } });
      function Lists() { const [list, setList] = useState("family"); const p = useSelector((x) => x.people); const d = useDispatch(); useEffect(() => { d(load(list)).then(up); }, [list, d]); return <>{["family", "friends", "work"].map((l) => <button key={l} id={l} onClick={() => setList(l)}>{l}</button>)}<h1>{list}</h1><ul>{(p.lists[list] ?? []).map((id) => <li key={id}>{p.entities[id].name}, {p.entities[id].town}</li>)}</ul><i>{p.open ? "Loading" : ""}</i></>; } start(store, <Lists />);`,
    routes: (st, q, json) => { const l = q.path.split("/").pop(); const P = [["Ann", "Bern"], ["Bo", "Oslo"], ["Cy", "Lyon"], ["Di", "Rome"], ["Ed", "Cork"]].map(([name, town], i) => ({ id: i + 1, name, town })); json(200, { family: [P[0], P[1]], friends: [P[1], P[2], P[3]], work: [P[0], P[3], P[4]] }[l], l === "friends" ? 900 : 70); },
    visit: async (p) => { await W(300); for (let i = 0; i < 2; i++) { await p.click("#friends"); await W(250); await p.click("#work"); await W(1200); await p.click("#friends"); await W(150); await p.click("#family"); await W(100); await p.click("#friends"); await W(1900); } },
    result: async (p) => ({ h: await p.textContent("h1"), list: await texts(p, "li"), busy: await p.textContent("i") }),
    ok: (r) => r.h === "friends" && r.list.join("; ") === "Bo, Oslo; Cy, Lyon; Di, Rome" && r.busy === "",
  },
  {
    name: "stock list: Zustand and axios; an item is deleted, brought back and deleted again; the saves go one after the other",
    auto: true, quiet: true, lang: "jsx", state: () => ({ gone: [], n: 0 }),
    app: `${ZUSTAND} import axios from "axios"; let line = Promise.resolve(); const push = (f) => (line = line.then(f)); const useStock = create((set, get) => ({ items: [], undo: null, load: async () => set({ items: (await axios.get("/api/items")).data }), remove: (id) => { const i = get().items.findIndex((x) => x.id === id); set((s) => ({ undo: { at: i, item: s.items[i] }, items: s.items.filter((x) => x.id !== id) })); push(() => axios.delete("/api/items/" + id)); }, back: () => { const { undo } = get(); set((s) => ({ undo: null, items: s.items.toSpliced(undo.at, 0, undo.item) })); push(() => axios.post("/api/items/" + undo.item.id + "/restore")); } }));
      function Stock() { const { items, undo, load, remove, back } = useStock(); useEffect(() => { load().then(up); }, [load]); return <><ul>{items.map((i) => <li key={i.id}>{i.name} <button id={"d" + i.id} onClick={() => remove(i.id)}>Delete</button></li>)}</ul>{undo && <button id="undo" onClick={back}>Bring back {undo.item.name}</button>}</>; } show(<Stock />);`,
    routes: (st, q, json) => { const all = ["Nails", "Screws", "Glue", "Tape"].map((name, i) => ({ id: i + 1, name })); if (q.method === "GET") return json(200, all.filter((x) => !st.gone.includes(x.id)), 40); const id = +q.path.split("/")[3]; st.n++; st.gone = q.method === "DELETE" ? [...st.gone, id] : st.gone.filter((x) => x !== id); json(200, {}, 350); },
    visit: async (p) => { await p.click("#d2"); await W(500); await p.click("#undo"); await W(300); await p.click("#d2"); await W(250); await p.click("#undo"); await W(700); await p.click("#d2"); await W(150); await p.click("#d3"); await W(300); await p.click("#undo"); await W(2500); },
    result: async (p, st) => ({ gone: st.gone, writes: st.n, page: (await texts(p, "li")).map((t) => t.split(" ")[0]) }),
    ok: (r) => r.gone.join() === "2" && r.writes === 7 && r.page.join() === "Nails,Glue,Tape",
  },
  {
    name: "pomodoro: a clock that counts down, is stopped, set back to its start and started again; every fifth tick is saved",
    auto: true, engine: 900, quiet: true, lang: "jsx", state: () => ({ left: null }),
    app: `${ZUSTAND} const useClock = create((set, get) => ({ left: 60, on: false, tick: () => { const left = get().left - 1; set({ left }); if (left % 5 === 0) api("PUT", "/api/clock", { left }); }, go: () => set({ on: true }), stop: () => set({ on: false }), reset: () => { set({ left: 60, on: false }); api("PUT", "/api/clock", { left: 60 }); } }));
      function Clock() { const s = useClock(); useEffect(up, []); useEffect(() => { if (!s.on) return; const t = setInterval(s.tick, 100); return () => clearInterval(t); }, [s.on]); return <><b>{s.left}</b><button id="go" onClick={s.on ? s.stop : s.go}>{s.on ? "Stop" : "Start"}</button><button id="reset" onClick={s.reset}>Start over</button></>; } show(<Clock />);`,
    routes: (st, q, json) => { st.left = q.body.left; json(200, {}, 120); },
    visit: async (p) => { await p.click("#go"); await W(1700); await p.click("#go"); await W(200); await p.click("#reset"); await W(200); await p.click("#go"); await W(1300); await p.click("#reset"); await W(700); },
    result: async (p, st) => ({ page: await p.textContent("b"), server: st.left }),
    ok: (r) => r.page === "60" && r.server === 60,
  },
  {
    name: "chores: five ticked rows are deleted at once, one of them is refused and comes back; the list is polled",
    auto: true, quiet: false, lang: "jsx", state: () => ({ ids: [1, 2, 3, 4, 5, 6, 7], v: 1 }),
    app: `${REDUX} const s = createSlice({ name: "chores", initialState: { rows: [], open: 0, v: 0, msg: "" }, reducers: { list: (s, a) => { if (!s.open && a.payload.v >= s.v) { s.rows = a.payload.rows; s.v = a.payload.v; } }, begin: (s, a) => { s.open++; s.msg = ""; s.rows = s.rows.filter((r) => !a.payload.includes(r.id)); }, end: (s, a) => { s.open--; s.v = a.payload.v; if (a.payload.back.length) { s.msg = a.payload.back.map((r) => r.name).join() + " could not be deleted"; s.rows = [...s.rows, ...a.payload.back].sort((x, y) => x.id - y.id); } } } }); const { list, begin, end } = s.actions; const store = configureStore({ reducer: { chores: s.reducer } });
      function Chores() { const { rows, msg } = useSelector((x) => x.chores); const d = useDispatch(); const [on, setOn] = useState([]); useEffect(() => { const f = async () => { d(list(await api("GET", "/api/chores"))); up(); }; f(); const t = setInterval(f, 700); return () => clearInterval(t); }, [d]);
        const del = async () => { const mine = rows.filter((r) => on.includes(r.id)); setOn([]); d(begin(on)); const r = await Promise.allSettled(mine.map((x) => api("DELETE", "/api/chores/" + x.id))); d(end({ back: mine.filter((_, i) => r[i].status === "rejected"), v: Math.max(0, ...r.map((x) => x.value?.v ?? 0)) })); };
        return <><ul>{rows.map((r) => <li key={r.id}><label><input type="checkbox" id={"c" + r.id} checked={on.includes(r.id)} onChange={() => setOn(on.includes(r.id) ? on.filter((x) => x !== r.id) : [...on, r.id])} />{r.name}</label></li>)}</ul><button id="del" onClick={del}>Delete</button><p id="m">{msg}</p></>; } start(store, <Chores />);`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { v: st.v, rows: st.ids.map((id) => ({ id, name: `Chore ${id}` })) }, 60); const id = +q.path.split("/").pop(); if (id === 3) return json(409, {}, 200); st.ids = st.ids.filter((x) => x !== id); json(200, { v: ++st.v }, 100 + id * 90); },
    visit: async (p) => { for (const i of [1, 2, 3, 4, 5]) { await p.click("#c" + i); await W(60); } await p.click("#del"); await W(2200); },
    result: async (p, st) => ({ server: st.ids, page: await texts(p, "li"), msg: await p.textContent("#m") }),
    ok: (r) => r.server.join() === "3,6,7" && r.page.join() === "Chore 3,Chore 6,Chore 7" && r.msg === "Chore 3 could not be deleted",
  },
  {
    name: "account: the balance goes below nothing (an overdraft) after many payments, and a payment is booked back",
    auto: true, quiet: true, lang: "jsx", state: () => ({ list: [], bal: 100 }),
    app: `${REDUX} const s = createSlice({ name: "account", initialState: { balance: 0, count: 0, entries: [] }, reducers: { got: (s, a) => ({ ...a.payload }) } }); const store = configureStore({ reducer: { account: s.reducer } }); const run = async (m, b) => { store.dispatch(s.actions.got(await api(m, "/api/account", b))); up(); }; run("GET");
      function Account() { const a = useSelector((x) => x.account); return <><b id="n">{a.balance}</b><button id="pay" onClick={() => run("POST", { pay: 15, n: a.count + 1 })}>Pay 15</button><button id="back" onClick={() => run("POST", { back: a.entries.at(-1).id })}>Book the last one back</button><ul>{a.entries.map((e) => <li key={e.id}>{e.sum}</li>)}</ul></>; } start(store, <Account />);`,
    routes: (st, q, json) => { if (q.body?.pay) st.list.push({ id: st.list.length + 1, sum: -q.body.pay }); if (q.body?.back) st.list = st.list.filter((x) => x.id !== q.body.back); const balance = st.list.reduce((x, e) => x + e.sum, st.bal); json(200, { balance, count: st.list.length, entries: st.list }, 90); },
    visit: async (p) => { for (let i = 0; i < 8; i++) { await p.click("#pay"); await W(300); } await p.click("#back"); await W(500); await p.click("#pay"); await W(300); await p.click("#pay"); await W(900); },
    result: async (p, st) => ({ server: st.list.length, page: await p.textContent("#n"), rows: (await texts(p, "li")).length }),
    ok: (r) => r.server === 9 && r.page === "-35" && r.rows === 9,
  },
  {
    name: "settings: a switch is set on, off and on again; every save says what the server has, numbered, late ones are passed over",
    auto: true, engine: 1200, quiet: true, lang: "jsx", state: () => ({ dark: false, n: 0 }),
    app: `${ZUSTAND} const useSet = create((set, get) => ({ dark: false, sent: 0, heard: 0, flip: async () => { const n = get().sent + 1; const dark = !get().dark; set({ dark, sent: n }); const r = await api("PUT", "/api/settings", { dark, n }); set((s) => (r.n > s.heard ? { heard: r.n, ...(r.n === s.sent ? { dark: r.dark } : {}) } : {})); } }));
      function Settings() { const { dark, flip, sent, heard } = useSet(); useEffect(up, []); return <><button id="b" role="switch" aria-checked={dark} onClick={flip}>Dark {dark ? "on" : "off"}</button><i>{sent === heard ? "Saved" : "Saving"}</i></>; } show(<Settings />);`,
    routes: (st, q, json) => { const { n, dark } = q.body; setTimeout(() => { if (n > st.n) Object.assign(st, { n, dark }); }, 20); json(200, { n, dark }, n % 3 === 1 ? 900 : 120); },
    visit: async (p) => { for (const ms of [350, 300, 1500, 300, 260, 300, 1800]) { await p.click("#b"); await W(ms); } },
    result: async (p, st) => ({ server: st.dark, page: await p.textContent("#b"), says: await p.textContent("i") }),
    ok: (r) => r.server === true && r.page === "Dark on" && r.says === "Saved",
  },
];
